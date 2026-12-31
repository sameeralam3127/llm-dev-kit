"""/api/v1/documents: upload PDF/DOCX files, list/stream status, inspect chunks, remove."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime
from time import monotonic
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from core_api.api.deps import CurrentWorkspaceDep, RequestIdDep, authenticated, client_ip
from core_api.domain.retrieval import sanitize_source_title
from core_api.ports.stores import DocumentRecord
from core_api.services.documents import MAX_UPLOAD_BYTES, DocumentService
from ldk_core.errors import ErrorCode

router = APIRouter(
    prefix="/api/v1/documents", tags=["documents"], dependencies=[Depends(authenticated)]
)

_EVENTS_POLL_SECONDS = 1.0
_EVENTS_KEEPALIVE_SECONDS = 15.0

_INGESTION_ERRORS = {
    ErrorCode.INVALID_REQUEST.value: "The document is invalid or exceeds ingestion limits",
    ErrorCode.UPSTREAM_UNAVAILABLE.value: "The model gateway was unavailable",
    ErrorCode.UPSTREAM_ERROR.value: "The model gateway could not process the document",
    ErrorCode.TIMEOUT.value: "Document processing timed out",
}


class DocumentOut(BaseModel):
    """A document and where its ingestion stands."""

    id: UUID
    workspace_id: UUID
    title: str | None
    status: str
    chunk_count: int
    chunker: str
    stage: str
    progress_current: int
    progress_total: int
    last_error: str | None
    created_at: datetime
    updated_at: datetime

    @classmethod
    def of(cls, d: DocumentRecord) -> DocumentOut:
        """Serialise a document."""
        # Older workers persisted raw exception messages. Only recognized
        # categories map to specific public text.
        error = (
            _INGESTION_ERRORS.get(d.last_error or "", "Document processing failed")
            if d.status == "failed"
            else None
        )
        return cls(
            id=d.id,
            workspace_id=d.workspace_id,
            title=d.title,
            status=d.status,
            chunk_count=d.chunk_count,
            chunker=d.chunker,
            stage=d.stage,
            progress_current=d.progress_current,
            progress_total=d.progress_total,
            last_error=error,
            created_at=d.created_at,
            updated_at=d.updated_at,
        )


def _service(request: Request) -> DocumentService:
    service: DocumentService = request.app.state.documents
    return service


def _documents_event_payload(docs: list[DocumentRecord]) -> str:
    return json.dumps({"data": [DocumentOut.of(d).model_dump(mode="json") for d in docs]})


@router.post("", status_code=202)
async def upload(
    access: CurrentWorkspaceDep,
    request: Request,
    response: Response,
    rid: RequestIdDep,
    file: UploadFile = File(...),
    chunker: str = Form("fixed"),
) -> dict[str, object]:
    """Upload a PDF or DOCX. 202: queued for ingestion; 200: already in this workspace."""
    limiter = getattr(request.app.state, "rate_limits", None)
    if limiter is not None:
        await limiter.check("ingest", user_id=access.user_id, client_ip=client_ip(request))
    # Read one byte past the limit, so an oversized file is refused without
    # holding more than the limit in memory.
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    document, created = await _service(request).upload(
        access,
        filename=sanitize_source_title(file.filename) if file.filename else "document.pdf",
        data=data,
        request_id=rid,
        chunker=chunker,
    )
    if not created:
        response.status_code = 200
    return {"data": DocumentOut.of(document), "duplicate": not created}


@router.get("/events")
async def events(
    access: CurrentWorkspaceDep,
    request: Request,
    once: bool = False,
) -> StreamingResponse:
    """Stream workspace document status updates as Server-Sent Events."""
    service = _service(request)
    initial = await service.list(access)

    async def _stream() -> AsyncIterator[str]:
        payload = _documents_event_payload(initial)
        last_payload = payload
        yield f"event: documents\ndata: {payload}\n\n"
        if once:
            return
        last_emit = monotonic()
        while True:
            if await request.is_disconnected():
                return
            await asyncio.sleep(_EVENTS_POLL_SECONDS)
            if await request.is_disconnected():
                return
            current = await service.list(access)
            payload = _documents_event_payload(current)
            if payload != last_payload:
                last_payload = payload
                last_emit = monotonic()
                yield f"event: documents\ndata: {payload}\n\n"
            elif monotonic() - last_emit >= _EVENTS_KEEPALIVE_SECONDS:
                last_emit = monotonic()
                yield ": keepalive\n\n"

    return StreamingResponse(
        _stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/{document_id}/chunks")
async def list_chunks(
    document_id: UUID,
    access: CurrentWorkspaceDep,
    request: Request,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> dict[str, object]:
    """Preview a document's indexed chunks in order. 404 outside this workspace."""
    title, total, chunks = await _service(request).chunks(
        access, document_id, limit=limit, offset=offset
    )
    return {
        "data": {
            "document_id": document_id,
            "title": title,
            "total": total,
            "limit": limit,
            "offset": offset,
            "chunks": [
                {
                    "id": c.id,
                    "ord": c.ord,
                    "page": c.page,
                    "text": c.text,
                    "embed_model": c.embed_model,
                }
                for c in chunks
            ],
        }
    }


@router.delete("/{document_id}")
async def remove(
    document_id: UUID, access: CurrentWorkspaceDep, request: Request, rid: RequestIdDep
) -> dict[str, dict[str, object]]:
    """Remove a document with its chunks, upload and job. 404 outside this workspace."""
    title = await _service(request).remove(access, document_id, request_id=rid)
    return {"data": {"id": document_id, "title": title or None}}


@router.get("")
async def list_documents(
    access: CurrentWorkspaceDep, request: Request
) -> dict[str, list[DocumentOut]]:
    """The workspace's documents, newest first."""
    return {"data": [DocumentOut.of(d) for d in await _service(request).list(access)]}
