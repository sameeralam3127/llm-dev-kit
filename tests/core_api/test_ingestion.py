"""Ingestion end to end: upload → queue → worker → chunks, against a real Postgres."""

import asyncio
import hashlib
import itertools
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import psycopg
import pytest
from core_api_helpers import FakeEmbedder, add_member, as_user, bearer, new_key, new_workspace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from pdfs import make_pdf, make_shared_stream_pdf
from postgres import CORE_API, INGEST_WORKER, role_url
from psycopg_pool import AsyncConnectionPool

from core_api.adapters.postgres import PostgresStore
from core_api.api.documents import DocumentOut, IngestionJobOut
from core_api.ports.jobs import Job, JobQueue
from core_api.ports.stores import DocumentRecord, IngestionJobRecord
from ingest_worker import pipeline
from ingest_worker.pipeline import process_next
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.observability import telemetry
from ldk_plugin_chunker_fixed import FixedWindowChunker
from ldk_plugin_loader_pdf import PdfLoader

# Long enough to make several chunks with the default 500-character window.
LONG_TEXT = " ".join(f"Sentence {i} about the BLUEFIN-42 launch on 14 March." for i in range(60))


UNAVAILABLE = ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "model-gateway unreachable")


def test_job_failure_persists_and_logs_only_the_error_code(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    queue = AsyncMock(spec=JobQueue)
    queue.fail.return_value = True
    logger = Mock()
    monkeypatch.setattr(pipeline, "_log", logger)
    job = Job(
        id=1,
        document_id=uuid4(),
        workspace_id=uuid4(),
        attempts=1,
        max_attempts=1,
        locked_by="worker",
    )
    upstream_error = ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "synthetic-job-detail")
    assert asyncio.run(pipeline._settle_failure(queue, job, upstream_error, lambda: 0)) == "failed"
    queue.fail.assert_awaited_once_with(job, "upstream_unavailable")
    logger.warning.assert_called_once_with(
        "job failed", job=job.id, attempts=job.attempts, code="upstream_unavailable"
    )


def test_failed_document_never_returns_a_legacy_error_string() -> None:
    now = datetime.now(UTC)
    record = DocumentRecord(
        id=uuid4(),
        workspace_id=uuid4(),
        source_type="upload",
        source_uri="example.pdf",
        title="Example",
        status="failed",
        chunk_count=0,
        created_by="test-user",
        created_at=now,
        updated_at=now,
        last_error="synthetic-legacy-detail",
    )
    assert DocumentOut.of(record).last_error == "Document processing failed"


def test_failed_job_never_returns_a_legacy_error_string() -> None:
    now = datetime.now(UTC)

    def make(state: str, last_error: str | None) -> IngestionJobRecord:
        return IngestionJobRecord(
            id=1,
            document_id=uuid4(),
            workspace_id=uuid4(),
            title="example.pdf",
            state=state,
            attempts=1,
            max_attempts=5,
            last_error=last_error,
            chunk_count=0,
            created_at=now,
            updated_at=now,
            locked_at=None,
        )

    assert IngestionJobOut.of(make("failed", "synthetic-legacy-detail")).last_error == (
        "Document processing failed"
    )
    assert IngestionJobOut.of(make("failed", None)).last_error == "Document processing failed"
    assert IngestionJobOut.of(make("failed", "upstream_unavailable")).last_error == (
        "The model gateway was unavailable"
    )
    assert IngestionJobOut.of(make("queued", "synthetic-legacy-detail")).last_error == (
        "Document processing failed"
    )
    assert IngestionJobOut.of(make("queued", "timeout")).last_error == (
        "Document processing timed out"
    )
    assert IngestionJobOut.of(make("queued", None)).last_error is None
    assert IngestionJobOut.of(make("succeeded", "synthetic-legacy-detail")).last_error is None


@asynccontextmanager
async def store_for(db_url):
    async with AsyncConnectionPool(db_url, min_size=1, max_size=8) as pool:
        yield PostgresStore(pool)


async def work(db_url, embedder=None, *, worker_id="w1", batch_size=32, loader=None):
    async with store_for(role_url(db_url, INGEST_WORKER)) as store:
        return await process_next(
            queue=store,
            store=store,
            loader=loader or PdfLoader(),
            chunker=FixedWindowChunker(),
            embedder=embedder or FakeEmbedder(),
            worker_id=worker_id,
            batch_size=batch_size,
            rand=lambda: 0.0,
        )


def upload(client, issuer, ws, data, sub="alice"):
    return client.post(
        "/api/v1/documents",
        files={"file": ("memo.pdf", data, "application/pdf")},
        headers={**as_user(issuer, sub), "X-Workspace-Id": ws},
    )


def sql(db_url, query, *params):
    with psycopg.connect(db_url, autocommit=True) as conn:
        cur = conn.execute(query, params)
        return cur.fetchall() if cur.description else None


# ------------------------------------------------------------ happy path


def test_an_upload_is_queued_and_the_worker_indexes_it(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    res = upload(client, issuer, ws, make_pdf([LONG_TEXT]))
    assert res.status_code == 202, res.text
    doc = res.json()["data"]
    assert doc["status"] == "pending"

    assert asyncio.run(work(db_url)) == "succeeded"
    assert asyncio.run(work(db_url)) is None  # nothing left to do

    listed = client.get(
        "/api/v1/documents", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    (row,) = listed.json()["data"]
    assert row["status"] == "ready"
    assert row["chunk_count"] > 1
    ((workspaces,),) = sql(
        db_url,
        "SELECT array_agg(DISTINCT workspace_id::text) FROM core.chunks WHERE document_id = %s",
        doc["id"],
    )
    assert workspaces == [ws]


def test_upload_traceparent_is_available_to_worker_on_real_db(
    client, issuer, db_url, monkeypatch
) -> None:
    ws = new_workspace(client, issuer)
    tracer_provider = TracerProvider()
    spans = InMemorySpanExporter()
    tracer_provider.add_span_processor(SimpleSpanProcessor(spans))
    monkeypatch.setattr(telemetry, "_initialized", True)
    monkeypatch.setattr(telemetry, "_tracer", tracer_provider.get_tracer("test"))

    response = upload(client, issuer, ws, make_pdf([LONG_TEXT]))
    assert response.status_code == 202
    (row,) = sql(db_url, "SELECT traceparent FROM core.ingestion_jobs")
    (upload_span,) = [
        span for span in spans.get_finished_spans() if span.name == "ingestion.upload"
    ]
    context = upload_span.context
    assert context is not None
    assert row == (f"00-{context.trace_id:032x}-{context.span_id:016x}-{context.trace_flags:02x}",)

    async def queue_depth():
        async with store_for(role_url(db_url, INGEST_WORKER)) as store:
            return await store.queue_depth()

    assert asyncio.run(queue_depth()) == (1, 0)
    assert asyncio.run(work(db_url)) == "succeeded"
    assert asyncio.run(queue_depth()) == (0, 0)
    process = next(span for span in spans.get_finished_spans() if span.name == "ingestion.process")
    (link,) = process.links
    assert link.context.trace_id == context.trace_id
    assert link.context.span_id == context.span_id
    assert process.parent is None


# -------------------------------------------------------------- mandatory


def test_reingesting_the_same_file_creates_no_duplicate_chunks(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    pdf = make_pdf([LONG_TEXT])
    first = upload(client, issuer, ws, pdf)
    assert asyncio.run(work(db_url)) == "succeeded"
    ((before,),) = sql(db_url, "SELECT count(*) FROM core.chunks")

    # 1. Uploading the same bytes again is a no-op: same document, no new job.
    again = upload(client, issuer, ws, pdf)
    assert again.status_code == 200
    assert again.json()["duplicate"] is True
    assert again.json()["data"]["id"] == first.json()["data"]["id"]
    assert sql(db_url, "SELECT count(*) FROM core.ingestion_jobs") == [(1,)]

    # 2. Re-indexing the document replaces its chunks rather than adding to them.
    sql(
        db_url,
        "INSERT INTO core.ingestion_jobs (document_id, workspace_id) VALUES (%s, %s)",
        first.json()["data"]["id"],
        ws,
    )
    assert asyncio.run(work(db_url)) == "succeeded"
    assert sql(db_url, "SELECT count(*) FROM core.chunks") == [(before,)]
    assert sql(db_url, "SELECT count(*), count(DISTINCT ord) FROM core.chunks") == [
        (before, before)
    ]


def test_a_failing_job_retries_with_backoff_then_lands_in_failed(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    doc = upload(client, issuer, ws, make_pdf([LONG_TEXT])).json()["data"]
    embedder = FakeEmbedder(fail=UNAVAILABLE)

    delays = []
    for attempt in range(1, 5):
        assert asyncio.run(work(db_url, embedder)) == "retrying"
        ((state, attempts, wait, error),) = sql(
            db_url,
            """SELECT state, attempts, extract(epoch FROM run_after - now()), last_error
               FROM core.ingestion_jobs""",
        )
        assert (state, attempts) == ("queued", attempt)
        assert error == "upstream_unavailable"
        delays.append(float(wait))
        # Not due yet, so nothing is claimed...
        assert asyncio.run(work(db_url, embedder)) is None
        # ...until the backoff has passed.
        sql(db_url, "UPDATE core.ingestion_jobs SET run_after = now()")

    # Each wait at least doubles (10 s * 2^n, scaled by jitter; jitter is 0.5 here).
    assert all(b >= a * 1.9 for a, b in itertools.pairwise(delays))

    assert asyncio.run(work(db_url, embedder)) == "failed"
    ((state, attempts, error),) = sql(
        db_url, "SELECT state, attempts, last_error FROM core.ingestion_jobs"
    )
    assert (state, attempts) == ("failed", 5)
    assert error == "upstream_unavailable"
    assert sql(db_url, "SELECT status FROM core.documents WHERE id = %s", doc["id"]) == [
        ("failed",)
    ]
    listed = client.get(
        "/api/v1/documents", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    assert listed.json()["data"][0]["last_error"] == "The model gateway was unavailable"


# ------------------------------------------------------------ robustness


def test_an_unreadable_file_fails_at_once_without_retries(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    assert upload(client, issuer, ws, b"%PDF-1.4 this is not really a pdf").status_code == 202
    assert asyncio.run(work(db_url)) == "failed"
    assert sql(db_url, "SELECT state, attempts FROM core.ingestion_jobs") == [("failed", 1)]


def test_a_failed_reindex_leaves_the_old_chunks_untouched(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    doc = upload(client, issuer, ws, make_pdf([LONG_TEXT])).json()["data"]
    assert asyncio.run(work(db_url)) == "succeeded"
    before = sql(db_url, "SELECT id, text FROM core.chunks ORDER BY ord")

    sql(
        db_url,
        "INSERT INTO core.ingestion_jobs (document_id, workspace_id) VALUES (%s, %s)",
        doc["id"],
        ws,
    )
    # Fail halfway: the first batch embeds, the second does not.
    assert (
        asyncio.run(work(db_url, FakeEmbedder(fail=UNAVAILABLE, ok_calls=1), batch_size=1))
        == "retrying"
    )
    assert sql(db_url, "SELECT id, text FROM core.chunks ORDER BY ord") == before


def test_skip_locked_gives_every_job_to_exactly_one_worker(db_url) -> None:
    async def scenario():
        async with (
            store_for(role_url(db_url, CORE_API)) as api,
            store_for(role_url(db_url, INGEST_WORKER)) as store,
        ):
            ws = (await api.create_workspace(slug="busy", name="Busy", owner_id="alice")).id
            for i in range(20):
                data = f"%PDF-{i}".encode()
                await api.create_upload(
                    workspace_id=ws,
                    user_id="alice",
                    filename=f"{i}.pdf",
                    media_type="application/pdf",
                    data=data,
                    content_hash=hashlib.sha256(data).digest(),
                )

            async def worker(name):
                claimed = []
                while (job := await store.claim(name)) is not None:
                    claimed.append(job.id)
                    await asyncio.sleep(0)  # let the other workers interleave
                return claimed

            return await asyncio.gather(*(worker(f"w{i}") for i in range(5)))

    results = asyncio.run(scenario())
    every = [job for claimed in results for job in claimed]
    assert len(every) == 20
    assert len(set(every)) == 20  # nobody got a job twice
    assert sum(1 for claimed in results if claimed) > 1  # the work was shared


def test_an_expired_lease_returns_the_job_and_fences_the_old_worker(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    upload(client, issuer, ws, make_pdf([LONG_TEXT]))

    async def scenario():
        async with store_for(role_url(db_url, INGEST_WORKER)) as store:
            stalled = await store.claim("worker-a")
            await asyncio.to_thread(
                sql, db_url, "UPDATE core.ingestion_jobs SET locked_at = now() - interval '1 hour'"
            )
            assert await store.reclaim_expired(lease_seconds=60) == 1
            assert await store.claim("worker-b") is not None
            # worker-a comes back from its stall: its write must be refused.
            assert await store.replace_chunks(stalled, [], "fake-embed") is False

    asyncio.run(scenario())
    assert sql(db_url, "SELECT state, locked_by, attempts FROM core.ingestion_jobs") == [
        ("running", "worker-b", 2)
    ]
    assert sql(db_url, "SELECT count(*) FROM core.chunks") == [(0,)]


# ------------------------------------------------------------- the API


def test_only_editors_and_owners_can_upload(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    add_member(db_url, ws, "rita-reader", "reader")
    add_member(db_url, ws, "ed-editor", "editor")
    pdf = make_pdf(["hello"])
    assert upload(client, issuer, ws, pdf, sub="rita-reader").status_code == 403
    assert upload(client, issuer, ws, pdf, sub="ed-editor").status_code == 202
    assert upload(client, issuer, ws, make_pdf(["x"]), sub="mallory").status_code == 403


def test_only_pdfs_are_accepted(client, issuer) -> None:
    ws = new_workspace(client, issuer)
    res = upload(client, issuer, ws, b"just text pretending", sub="alice")
    assert res.status_code == 400


def test_the_workspace_must_be_chosen_when_there_are_several(client, issuer) -> None:
    a = new_workspace(client, issuer, slug="a")
    new_workspace(client, issuer, slug="b")
    res = client.post(
        "/api/v1/documents",
        files={"file": ("m.pdf", make_pdf(["x"]), "application/pdf")},
        headers=as_user(issuer, "alice"),
    )
    assert res.status_code == 400
    assert "X-Workspace-Id" in res.json()["error"]["message"]
    # An API key carries its workspace, so it needs no header.
    key = new_key(client, issuer, a, scopes=("chat", "ingest"))["key"]
    res = client.post(
        "/api/v1/documents",
        files={"file": ("m.pdf", make_pdf(["x"]), "application/pdf")},
        headers=bearer(key),
    )
    assert res.status_code == 202
    assert res.json()["data"]["workspace_id"] == a


def test_listing_never_shows_another_workspaces_documents(client, issuer) -> None:
    mine = new_workspace(client, issuer, sub="alice", slug="mine")
    theirs = new_workspace(client, issuer, sub="bob", slug="theirs")
    upload(client, issuer, mine, make_pdf(["alice's notes"]), sub="alice")
    upload(client, issuer, theirs, make_pdf(["bob's notes"]), sub="bob")
    listed = client.get(
        "/api/v1/documents", headers={**as_user(issuer, "bob"), "X-Workspace-Id": theirs}
    )
    assert [d["workspace_id"] for d in listed.json()["data"]] == [theirs]
    peek = client.get(
        "/api/v1/documents", headers={**as_user(issuer, "bob"), "X-Workspace-Id": mine}
    )
    assert peek.status_code == 403


def test_a_pdf_over_a_parsing_limit_fails_at_once_without_retries(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    bomb = make_shared_stream_pdf(pages=400)
    assert upload(client, issuer, ws, bomb).status_code == 202
    assert asyncio.run(work(db_url, loader=PdfLoader(max_chars=50_000))) == "failed"
    ((state, attempts, error),) = sql(
        db_url, "SELECT state, attempts, last_error FROM core.ingestion_jobs"
    )
    assert (state, attempts) == ("failed", 1)
    assert error == "invalid_request"


def test_a_document_over_the_chunk_cap_fails_at_once(
    client, issuer, db_url, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pipeline, "MAX_CHUNKS_PER_DOCUMENT", 1)
    ws = new_workspace(client, issuer)
    assert upload(client, issuer, ws, make_pdf([LONG_TEXT])).status_code == 202
    assert asyncio.run(work(db_url)) == "failed"
    assert sql(db_url, "SELECT state, attempts FROM core.ingestion_jobs") == [("failed", 1)]


def test_listing_jobs_requires_manage_role(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    add_member(db_url, ws, "rita-reader", "reader")
    add_member(db_url, ws, "ed-editor", "editor")

    for sub in ("rita-reader", "ed-editor", "mallory"):
        res = client.get(
            "/api/v1/documents/jobs", headers={**as_user(issuer, sub), "X-Workspace-Id": ws}
        )
        assert res.status_code == 403, sub

    ingest_key = new_key(client, issuer, ws, scopes=("ingest",))["key"]
    assert client.get("/api/v1/documents/jobs", headers=bearer(ingest_key)).status_code == 403

    owner_res = client.get(
        "/api/v1/documents/jobs", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    assert owner_res.status_code == 200
    assert owner_res.json()["data"] == []


def test_direct_api_upload_appears_in_jobs_and_tracks_completion(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    key = new_key(client, issuer, ws, scopes=("ingest",))["key"]
    uploaded = client.post(
        "/api/v1/documents",
        files={"file": ("api-upload.pdf", make_pdf([LONG_TEXT]), "application/pdf")},
        headers=bearer(key),
    )
    assert uploaded.status_code == 202
    doc_id = uploaded.json()["data"]["id"]

    queued = client.get(
        "/api/v1/documents/jobs", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    assert queued.status_code == 200
    (job,) = queued.json()["data"]
    assert job["document_id"] == doc_id
    assert job["workspace_id"] == ws
    assert job["title"] == "api-upload.pdf"
    assert job["state"] == "queued"
    assert job["attempts"] == 0
    assert job["max_attempts"] == 5
    assert job["chunk_count"] == 0
    assert job["last_error"] is None
    assert job["locked_at"] is None

    assert asyncio.run(work(db_url)) == "succeeded"

    done = client.get(
        "/api/v1/documents/jobs", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    (job,) = done.json()["data"]
    assert job["state"] == "succeeded"
    assert job["attempts"] == 1
    assert job["chunk_count"] > 1
    assert job["last_error"] is None


def test_listing_jobs_never_shows_another_workspaces_jobs(client, issuer) -> None:
    mine = new_workspace(client, issuer, sub="alice", slug="mine")
    theirs = new_workspace(client, issuer, sub="bob", slug="theirs")
    upload(client, issuer, mine, make_pdf(["alice's notes"]), sub="alice")
    upload(client, issuer, theirs, make_pdf(["bob's notes"]), sub="bob")

    listed = client.get(
        "/api/v1/documents/jobs", headers={**as_user(issuer, "bob"), "X-Workspace-Id": theirs}
    )
    assert listed.status_code == 200
    assert [j["workspace_id"] for j in listed.json()["data"]] == [theirs]

    peek = client.get(
        "/api/v1/documents/jobs", headers={**as_user(issuer, "bob"), "X-Workspace-Id": mine}
    )
    assert peek.status_code == 403


def test_listing_jobs_maps_errors_and_respects_limit(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    upload(client, issuer, ws, make_pdf(["first"]))
    upload(client, issuer, ws, make_pdf(["second"]))
    sql(
        db_url,
        """UPDATE core.ingestion_jobs
           SET state = 'failed', attempts = 5, last_error = 'synthetic-secret-worker-exception'
           WHERE id = (SELECT min(id) FROM core.ingestion_jobs)""",
    )
    sql(
        db_url,
        """UPDATE core.ingestion_jobs
           SET state = 'failed', attempts = 5, last_error = 'upstream_unavailable'
           WHERE id = (SELECT max(id) FROM core.ingestion_jobs)""",
    )

    all_jobs = client.get(
        "/api/v1/documents/jobs", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    assert all_jobs.status_code == 200
    jobs = all_jobs.json()["data"]
    assert len(jobs) == 2
    assert jobs[0]["id"] > jobs[1]["id"]
    assert jobs[0]["last_error"] == "The model gateway was unavailable"
    assert jobs[1]["last_error"] == "Document processing failed"

    limited = client.get(
        "/api/v1/documents/jobs?limit=1",
        headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws},
    )
    assert limited.status_code == 200
    assert [j["id"] for j in limited.json()["data"]] == [jobs[0]["id"]]

    assert (
        client.get(
            "/api/v1/documents/jobs?limit=0",
            headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws},
        ).status_code
        == 400
    )
    assert (
        client.get(
            "/api/v1/documents/jobs?limit=201",
            headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws},
        ).status_code
        == 400
    )
