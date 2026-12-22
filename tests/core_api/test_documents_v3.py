"""Unit and HTTP tests for chunker selection, DOCX uploads, chunk previews, SSE, and progress."""

from __future__ import annotations

import asyncio
import json
import zipfile
from datetime import UTC, datetime
from io import BytesIO
from uuid import UUID, uuid4

import pytest
from core_api_helpers import FakeEmbedder
from docx import Document as DocxDocument
from fastapi import FastAPI
from fastapi.testclient import TestClient

from core_api.api import documents as documents_api
from core_api.config import Settings
from core_api.domain.access import Access, Caller
from core_api.ports.jobs import Blob, Job
from core_api.ports.stores import AuditEvent, ChunkPreview, DocumentRecord
from core_api.services.documents import DOCX_MEDIA_TYPE, DocumentService
from devkit_common.http import install_service
from ingest_worker import pipeline
from ldk_core.auth import unauthorized
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.ports import LoadedDocument, Page, TextChunk
from ldk_plugin_chunker_recursive import RecursiveChunker
from ldk_plugin_loader_docx import DocxLoader


def _make_docx(paragraphs: list[str]) -> bytes:
    doc = DocxDocument()
    for text in paragraphs:
        doc.add_paragraph(text)
    buf = BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_zip(entries: dict[str, bytes]) -> bytes:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    return buf.getvalue()


class _InMemoryDocuments:
    def __init__(self) -> None:
        self.uploads: list[dict[str, object]] = []
        self.docs: dict[UUID, DocumentRecord] = {}
        self.chunks_by_doc: dict[UUID, list[ChunkPreview]] = {}
        self.events: list[AuditEvent] = []

    async def create_upload(
        self,
        *,
        workspace_id: UUID,
        user_id: str,
        filename: str,
        media_type: str,
        data: bytes,
        content_hash: bytes,
        chunker: str = "fixed",
    ) -> tuple[DocumentRecord, bool]:
        self.uploads.append(
            {
                "workspace_id": workspace_id,
                "filename": filename,
                "media_type": media_type,
                "chunker": chunker,
                "size": len(data),
                "content_hash": content_hash,
            }
        )
        now = datetime.now(UTC)
        rec = DocumentRecord(
            id=uuid4(),
            workspace_id=workspace_id,
            source_type="upload",
            source_uri=f"upload:{filename}",
            title=filename,
            status="pending",
            chunk_count=0,
            created_by=user_id,
            created_at=now,
            updated_at=now,
            chunker=chunker,
            stage="queued",
            progress_current=0,
            progress_total=0,
        )
        self.docs[rec.id] = rec
        return rec, True

    async def documents_of(self, workspace_id: UUID) -> list[DocumentRecord]:
        return [d for d in self.docs.values() if d.workspace_id == workspace_id]

    async def delete_document(self, workspace_id: UUID, document_id: UUID) -> str | None:
        doc = self.docs.get(document_id)
        if doc is None or doc.workspace_id != workspace_id:
            return None
        del self.docs[document_id]
        return doc.title or ""

    async def chunks_of(
        self, workspace_id: UUID, document_id: UUID, *, limit: int, offset: int
    ) -> tuple[str | None, int, list[ChunkPreview]] | None:
        doc = self.docs.get(document_id)
        if doc is None or doc.workspace_id != workspace_id:
            return None
        ordered = sorted(self.chunks_by_doc.get(document_id, []), key=lambda c: c.ord)
        return doc.title, len(ordered), ordered[offset : offset + limit]

    async def record(self, event: AuditEvent) -> None:
        self.events.append(event)


def _access(
    workspace_id: UUID,
    *,
    user_id: str = "alice",
    scopes: frozenset[str] = frozenset({"chat", "ingest", "manage"}),
) -> Access:
    return Access(
        user_id=user_id,
        workspace_id=workspace_id,
        role="owner",
        scopes=scopes,
        via="session",
    )


def _build_app(store: _InMemoryDocuments, ws_a: UUID, ws_b: UUID) -> FastAPI:
    app = FastAPI()
    settings = Settings(
        DATABASE_URL="postgresql://runtime@localhost/test",
        API_KEY_PEPPER="a" * 32,
        MODEL_GATEWAY_TOKEN="svc-token",
        WEB_SERVICE_TOKEN="w" * 32,
        LOG_FORMAT="console",
    )
    install_service(app, service="core-api", settings=settings)

    class _Resolver:
        async def caller(self, authorization: str | None) -> Caller:
            if authorization == "Bearer alice":
                return Caller(user_id="alice", via="session")
            if authorization == "Bearer bob":
                return Caller(user_id="bob", via="session")
            if authorization == "Bearer no-chat":
                return Caller(user_id="no-chat", via="api_key")
            raise unauthorized()

        async def access_for_request(self, caller: Caller, _ws: str | None) -> Access:
            if caller.user_id == "bob":
                return _access(ws_b, user_id="bob")
            if caller.user_id == "no-chat":
                return _access(ws_a, user_id="no-chat", scopes=frozenset({"ingest"}))
            return _access(ws_a, user_id="alice")

    app.state.resolver = _Resolver()
    app.state.documents = DocumentService(documents=store, audit=store)
    app.include_router(documents_api.router)
    return app


def _seed_doc(
    store: _InMemoryDocuments, ws: UUID, *, title: str = "memo.pdf", chunker: str = "fixed"
) -> DocumentRecord:
    now = datetime.now(UTC)
    rec = DocumentRecord(
        id=uuid4(),
        workspace_id=ws,
        source_type="upload",
        source_uri=f"upload:{title}",
        title=title,
        status="ready",
        chunk_count=3,
        created_by="alice",
        created_at=now,
        updated_at=now,
        chunker=chunker,
        stage="ready",
        progress_current=3,
        progress_total=3,
    )
    store.docs[rec.id] = rec
    store.chunks_by_doc[rec.id] = [
        ChunkPreview(id=uuid4(), ord=2, page=2, text="third", embed_model="fake-embed"),
        ChunkPreview(id=uuid4(), ord=0, page=1, text="first", embed_model="fake-embed"),
        ChunkPreview(id=uuid4(), ord=1, page=1, text="second", embed_model="fake-embed"),
    ]
    return rec


# ------------------------------------------------------------ DocumentService


def test_upload_accepts_fixed_and_recursive_and_rejects_invalid_chunker() -> None:
    store = _InMemoryDocuments()
    svc = DocumentService(documents=store, audit=store)
    ws = uuid4()

    rec_fixed, created = asyncio.run(
        svc.upload(_access(ws), filename="a.pdf", data=b"%PDF-1.4 ok", request_id="r1")
    )
    assert created is True
    assert rec_fixed.chunker == "fixed"

    rec_rec, _ = asyncio.run(
        svc.upload(
            _access(ws),
            filename="b.pdf",
            data=b"%PDF-1.4 ok2",
            request_id="r2",
            chunker="recursive",
        )
    )
    assert rec_rec.chunker == "recursive"

    with pytest.raises(ServiceError) as exc_info:
        asyncio.run(
            svc.upload(
                _access(ws),
                filename="c.pdf",
                data=b"%PDF-1.4 ok3",
                request_id="r3",
                chunker="invalid",
            )
        )
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST


def test_upload_accepts_valid_docx_and_rejects_spoofed_zip() -> None:
    store = _InMemoryDocuments()
    svc = DocumentService(documents=store, audit=store)
    ws = uuid4()

    docx_bytes = _make_docx(["Hello world from DOCX."])
    rec, created = asyncio.run(
        svc.upload(
            _access(ws),
            filename="report.docx",
            data=docx_bytes,
            request_id="r1",
            chunker="recursive",
        )
    )
    assert created is True
    assert rec.title == "report.docx"
    assert store.uploads[-1]["media_type"] == DOCX_MEDIA_TYPE
    assert store.uploads[-1]["chunker"] == "recursive"

    fake_zip = _make_zip({"hello.txt": b"not a docx"})
    with pytest.raises(ServiceError) as exc_info:
        asyncio.run(svc.upload(_access(ws), filename="fake.docx", data=fake_zip, request_id="r2"))
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST

    with pytest.raises(ServiceError) as exc_info:
        asyncio.run(
            svc.upload(
                _access(ws),
                filename="broken.docx",
                data=b"PK\x03\x04not-a-valid-zip",
                request_id="r3",
            )
        )
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST


# ------------------------------------------------------------ HTTP endpoints


def test_upload_endpoint_passes_chunker_form_field() -> None:
    store = _InMemoryDocuments()
    ws_a, ws_b = uuid4(), uuid4()
    client = TestClient(_build_app(store, ws_a, ws_b))

    res = client.post(
        "/api/v1/documents",
        files={"file": ("notes.docx", _make_docx(["Alpha beta."]), DOCX_MEDIA_TYPE)},
        data={"chunker": "recursive"},
        headers={"Authorization": "Bearer alice"},
    )
    assert res.status_code == 202, res.text
    body = res.json()["data"]
    assert set(body) == {
        "id",
        "workspace_id",
        "title",
        "status",
        "chunk_count",
        "chunker",
        "stage",
        "progress_current",
        "progress_total",
        "last_error",
        "created_at",
        "updated_at",
    }
    assert body["chunker"] == "recursive"
    assert body["stage"] == "queued"

    bad = client.post(
        "/api/v1/documents",
        files={"file": ("notes.pdf", b"%PDF-1.4 x", "application/pdf")},
        data={"chunker": "bogus"},
        headers={"Authorization": "Bearer alice"},
    )
    assert bad.status_code == 400


def test_chunks_endpoint_orders_paginates_and_enforces_workspace_boundary() -> None:
    store = _InMemoryDocuments()
    ws_a, ws_b = uuid4(), uuid4()
    doc_a = _seed_doc(store, ws_a, title="alpha.pdf", chunker="recursive")
    client = TestClient(_build_app(store, ws_a, ws_b))

    res = client.get(
        f"/api/v1/documents/{doc_a.id}/chunks?limit=2&offset=0",
        headers={"Authorization": "Bearer alice"},
    )
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["document_id"] == str(doc_a.id)
    assert data["title"] == "alpha.pdf"
    assert data["total"] == 3
    assert data["limit"] == 2
    assert data["offset"] == 0
    assert [c["ord"] for c in data["chunks"]] == [0, 1]
    assert [c["text"] for c in data["chunks"]] == ["first", "second"]
    assert set(data["chunks"][0]) == {"id", "ord", "page", "text", "embed_model"}

    page2 = client.get(
        f"/api/v1/documents/{doc_a.id}/chunks?limit=2&offset=2",
        headers={"Authorization": "Bearer alice"},
    )
    assert page2.status_code == 200
    assert [c["ord"] for c in page2.json()["data"]["chunks"]] == [2]

    # Another workspace gets 404 (not 403) so existence is never leaked.
    other = client.get(
        f"/api/v1/documents/{doc_a.id}/chunks",
        headers={"Authorization": "Bearer bob"},
    )
    assert other.status_code == 404

    # Invalid pagination bounds are rejected.
    assert (
        client.get(
            f"/api/v1/documents/{doc_a.id}/chunks?limit=0",
            headers={"Authorization": "Bearer alice"},
        ).status_code
        == 400
    )
    assert (
        client.get(
            f"/api/v1/documents/{doc_a.id}/chunks?limit=201",
            headers={"Authorization": "Bearer alice"},
        ).status_code
        == 400
    )
    assert (
        client.get(
            f"/api/v1/documents/{doc_a.id}/chunks?offset=-1",
            headers={"Authorization": "Bearer alice"},
        ).status_code
        == 400
    )


def test_events_endpoint_streams_workspace_documents_and_requires_auth() -> None:
    store = _InMemoryDocuments()
    ws_a, ws_b = uuid4(), uuid4()
    doc_a = _seed_doc(store, ws_a, title="alice.pdf")
    _seed_doc(store, ws_b, title="bob.pdf")
    client = TestClient(_build_app(store, ws_a, ws_b))

    unauth = client.get("/api/v1/documents/events?once=true")
    assert unauth.status_code == 401

    forbidden = client.get(
        "/api/v1/documents/events?once=true", headers={"Authorization": "Bearer no-chat"}
    )
    assert forbidden.status_code == 403

    res = client.get(
        "/api/v1/documents/events?once=true", headers={"Authorization": "Bearer alice"}
    )
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/event-stream")
    assert res.headers["cache-control"] == "no-cache"
    assert res.headers["x-accel-buffering"] == "no"

    lines = [line for line in res.text.splitlines() if line]
    assert lines[0] == "event: documents"
    assert lines[1].startswith("data: ")
    payload = json.loads(lines[1][len("data: ") :])
    assert [d["id"] for d in payload["data"]] == [str(doc_a.id)]
    assert payload["data"][0]["stage"] == "ready"
    assert payload["data"][0]["progress_current"] == 3
    assert payload["data"][0]["progress_total"] == 3


# ------------------------------------------------------------ ingest_worker


class _FakeQueueAndStore:
    def __init__(self, job: Job, blob: Blob) -> None:
        self._job: Job | None = job
        self._blob = blob
        self.progress: list[tuple[str, int, int]] = []
        self.indexed_chunks: list[object] = []

    async def claim(self, _worker_id: str) -> Job | None:
        job = self._job
        self._job = None
        return job

    async def reclaim_expired(self, _lease_seconds: float) -> int:
        return 0

    async def retry_later(self, _job: Job, _error: str, _run_after: datetime) -> bool:
        return True

    async def fail(self, _job: Job, _error: str) -> bool:
        return True

    async def report_progress(
        self, _job: Job, stage: str, *, current: int = 0, total: int = 0
    ) -> bool:
        self.progress.append((stage, current, total))
        return True

    async def blob_of(self, _document_id: UUID) -> Blob | None:
        return self._blob

    async def replace_chunks(self, _job: Job, chunks: list[object], _embed_model: str) -> bool:
        self.indexed_chunks = list(chunks)
        return True


def test_worker_selects_docx_loader_recursive_chunker_and_reports_progress() -> None:
    paragraphs = [
        f"Paragraph {i}. This is a sentence about sovereign retrieval systems." for i in range(15)
    ]
    blob = Blob(data=_make_docx(paragraphs), media_type=DOCX_MEDIA_TYPE, filename="guide.docx")
    job = Job(
        id=42,
        document_id=uuid4(),
        workspace_id=uuid4(),
        attempts=1,
        max_attempts=5,
        locked_by="w1",
        chunker="recursive",
    )
    fake = _FakeQueueAndStore(job, blob)

    class _UnusedLoader:
        name = "pdf"
        media_types = frozenset({"application/pdf"})

        def load(self, _data: bytes, *, filename: str | None = None) -> LoadedDocument:
            raise AssertionError("pdf loader should not be used for docx")

    class _UnusedChunker:
        name = "fixed"

        def chunk(self, _document: LoadedDocument) -> list[TextChunk]:
            raise AssertionError("fixed chunker should not be used when job.chunker='recursive'")

    outcome = asyncio.run(
        pipeline.process_next(
            queue=fake,
            store=fake,  # type: ignore[arg-type]
            loader=_UnusedLoader(),
            chunker=_UnusedChunker(),
            loaders={"pdf": _UnusedLoader(), "docx": DocxLoader()},
            chunkers={
                "fixed": _UnusedChunker(),
                "recursive": RecursiveChunker(size=200, overlap=20),
            },
            embedder=FakeEmbedder(),
            worker_id="w1",
            batch_size=2,
        )
    )
    assert outcome == "succeeded"
    total = len(fake.indexed_chunks)
    assert total > 2
    assert fake.progress[0] == ("download", 0, 0)
    assert fake.progress[1] == ("parse", 0, 0)
    assert fake.progress[2] == ("chunk", 0, 0)
    assert fake.progress[3] == ("embed", 0, total)
    assert fake.progress[-2] == ("embed", total, total)
    assert fake.progress[-1] == ("index", total, total)
    embed_counts = [cur for stage, cur, tot in fake.progress if stage == "embed" and tot == total]
    assert embed_counts == sorted(embed_counts)


def test_worker_defaults_to_pdf_loader_and_fixed_chunker() -> None:
    blob = Blob(data=b"%PDF-1.4", media_type="application/pdf", filename="memo.pdf")
    job = Job(
        id=43,
        document_id=uuid4(),
        workspace_id=uuid4(),
        attempts=1,
        max_attempts=5,
        locked_by="w1",
        chunker="fixed",
    )
    fake = _FakeQueueAndStore(job, blob)
    used: list[str] = []

    class _StubLoader:
        media_types = frozenset()

        def __init__(self, name: str) -> None:
            self.name = name

        def load(self, _data: bytes, *, filename: str | None = None) -> LoadedDocument:
            used.append(f"loader:{self.name}")
            return LoadedDocument(pages=[Page(number=1, text="hello world")], metadata={})

    class _StubChunker:
        def __init__(self, name: str) -> None:
            self.name = name

        def chunk(self, _document: LoadedDocument) -> list[TextChunk]:
            used.append(f"chunker:{self.name}")
            return [TextChunk(index=0, text="hello world", page=1)]

    outcome = asyncio.run(
        pipeline.process_next(
            queue=fake,
            store=fake,  # type: ignore[arg-type]
            loader=_StubLoader("pdf"),
            chunker=_StubChunker("fixed"),
            loaders={"pdf": _StubLoader("pdf"), "docx": _StubLoader("docx")},
            chunkers={"fixed": _StubChunker("fixed"), "recursive": _StubChunker("recursive")},
            embedder=FakeEmbedder(),
            worker_id="w1",
        )
    )
    assert outcome == "succeeded"
    assert used == ["loader:pdf", "chunker:fixed"]
