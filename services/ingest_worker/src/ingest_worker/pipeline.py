"""One job, start to finish. Every outcome leaves the queue consistent."""

from __future__ import annotations

import asyncio
import random
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from time import perf_counter

from opentelemetry.trace import StatusCode

from core_api.domain.ingestion import IndexedChunk, backoff_seconds, batched, is_permanent
from core_api.ports.jobs import Blob, IngestionStore, Job, JobQueue
from ingest_worker.telemetry import Outcome, ingestion_stage, job_link, record_claim, record_job
from ldk_core.errors import to_service_error
from ldk_core.observability import correlation_scope, get_logger
from ldk_core.observability.telemetry import operation, safe_event
from ldk_core.ports import Chunker, DocumentLoader, Embedder
from ldk_core.ports.chunker import MAX_CHUNKS_PER_DOCUMENT, check_chunk_count

_log = get_logger(__name__)
DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _is_docx(blob: Blob) -> bool:
    return blob.media_type == DOCX_MEDIA_TYPE or blob.filename.lower().endswith(".docx")


async def _report_progress(
    queue: JobQueue, job: Job, stage: str, *, current: int = 0, total: int = 0
) -> None:
    reporter = getattr(queue, "report_progress", None)
    if callable(reporter):
        await reporter(job, stage, current=current, total=total)


async def process_next(
    *,
    queue: JobQueue,
    store: IngestionStore,
    loader: DocumentLoader,
    chunker: Chunker,
    embedder: Embedder,
    worker_id: str,
    batch_size: int = 32,
    rand: Callable[[], float] = random.random,
    loaders: Mapping[str, DocumentLoader] | None = None,
    chunkers: Mapping[str, Chunker] | None = None,
) -> Outcome | None:
    """Claim one due job and run it. ``None`` when the queue has nothing due."""
    job = await queue.claim(worker_id)
    if job is None:
        return None
    started = perf_counter()
    with (
        correlation_scope(f"job-{job.id}"),
        operation("ingestion.process", links=job_link(job.traceparent)) as span,
    ):
        age = (datetime.now(UTC) - job.created_at).total_seconds() if job.created_at else None
        record_claim(age_seconds=age, attempts=job.attempts)
        try:
            chunks = await _index(
                job,
                store,
                loader,
                chunker,
                embedder,
                batch_size,
                queue=queue,
                loaders=loaders,
                chunkers=chunkers,
            )
        except Exception as exc:  # noqa: BLE001 - every failure must settle the job
            outcome = await _settle_failure(queue, job, exc, rand)
        else:
            await _report_progress(queue, job, "index", current=len(chunks), total=len(chunks))
            with ingestion_stage("index"):
                indexed = await store.replace_chunks(job, chunks, embedder.model)
            if indexed:
                _log.info(
                    "document indexed",
                    job=job.id,
                    document=str(job.document_id),
                    chunks=len(chunks),
                )
                outcome = "succeeded"
            else:
                _log.warning("lease lost before commit; another worker owns the job", job=job.id)
                outcome = "lease_lost"
        span.set_attribute("ldk.outcome", outcome)
        record_job(perf_counter() - started, outcome)
        if outcome != "succeeded":
            span.set_status(StatusCode.ERROR)
            safe_event(
                "Operation failed",
                {"ldk.operation": "ingestion.process", "ldk.outcome": outcome},
                error=True,
            )
        return outcome


async def _index(
    job: Job,
    store: IngestionStore,
    loader: DocumentLoader,
    chunker: Chunker,
    embedder: Embedder,
    batch_size: int,
    *,
    queue: JobQueue | None = None,
    loaders: Mapping[str, DocumentLoader] | None = None,
    chunkers: Mapping[str, Chunker] | None = None,
) -> list[IndexedChunk]:
    if queue is not None:
        await _report_progress(queue, job, "download", current=0, total=0)
    with ingestion_stage("download"):
        blob = await store.blob_of(job.document_id)
    if blob is None:
        raise LookupError(f"document {job.document_id} has no stored upload")

    loader_key = "docx" if _is_docx(blob) else "pdf"
    selected_loader = loaders.get(loader_key, loader) if loaders is not None else loader
    chunker_key = "recursive" if job.chunker == "recursive" else "fixed"
    selected_chunker = chunkers.get(chunker_key, chunker) if chunkers is not None else chunker

    # Parsing and chunking are CPU-bound pure Python. Running them in a thread
    # keeps this process's event loop responsive. loader.pdf parses in a child
    # process it kills at its time limit, well inside the lease, and its limit
    # errors are invalid_request, so the job fails at once instead of retrying.
    if queue is not None:
        await _report_progress(queue, job, "parse", current=0, total=0)
    with ingestion_stage("parse"):
        document = await asyncio.to_thread(selected_loader.load, blob.data, filename=blob.filename)
    if queue is not None:
        await _report_progress(queue, job, "chunk", current=0, total=0)
    with ingestion_stage("chunk"):
        pieces = check_chunk_count(
            await asyncio.to_thread(selected_chunker.chunk, document), MAX_CHUNKS_PER_DOCUMENT
        )

    total = len(pieces)
    if queue is not None:
        await _report_progress(queue, job, "embed", current=0, total=total)
    indexed: list[IndexedChunk] = []
    for batch in batched(pieces, batch_size):
        with ingestion_stage("embed"):
            vectors = await embedder.embed([piece.text for piece in batch])
        indexed.extend(
            IndexedChunk(ord=piece.index, text=piece.text, page=piece.page, embedding=vector)
            for piece, vector in zip(batch, vectors, strict=True)
        )
        if queue is not None:
            await _report_progress(queue, job, "embed", current=len(indexed), total=total)
    return indexed


async def _settle_failure(
    queue: JobQueue, job: Job, exc: BaseException, rand: Callable[[], float]
) -> Outcome:
    code = to_service_error(exc).code.value
    if is_permanent(exc) or job.attempts >= job.max_attempts:
        settled = await queue.fail(job, code)
        _log.warning("job failed", job=job.id, attempts=job.attempts, code=code)
        return "failed" if settled else "lease_lost"
    delay = backoff_seconds(job.attempts, rand)
    settled = await queue.retry_later(job, code, datetime.now(UTC) + timedelta(seconds=delay))
    _log.info(
        "job will retry", job=job.id, attempts=job.attempts, in_seconds=round(delay, 1), code=code
    )
    return "retrying" if settled else "lease_lost"
