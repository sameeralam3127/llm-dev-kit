"""/api/v1/documents: upload a PDF, list a workspace's documents, remove one."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile
from pydantic import BaseModel

from core_api.api.deps import CurrentWorkspaceDep, RequestIdDep, authenticated
from core_api.ports.stores import DocumentRecord, IngestionJobRecord
from core_api.services.documents import MAX_UPLOAD_BYTES, DocumentService
from ldk_core.errors import ErrorCode

router = APIRouter(
    prefix="/api/v1/documents", tags=["documents"], dependencies=[Depends(authenticated)]
)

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
            last_error=error,
            created_at=d.created_at,
            updated_at=d.updated_at,
        )


class IngestionJobOut(BaseModel):
    """An ingestion job from the Postgres queue."""

    id: int
    document_id: UUID
    workspace_id: UUID
    title: str | None
    state: str
    attempts: int
    max_attempts: int
    last_error: str | None
    chunk_count: int
    created_at: datetime
    updated_at: datetime
    locked_at: datetime | None

    @classmethod
    def of(cls, j: IngestionJobRecord) -> IngestionJobOut:
        """Serialise a job without exposing raw worker errors."""
        # Only recognized categories map to specific public text.
        error = (
            _INGESTION_ERRORS.get(j.last_error or "", "Document processing failed")
            if j.state == "failed" or (j.last_error is not None and j.state != "succeeded")
            else None
        )
        return cls(
            id=j.id,
            document_id=j.document_id,
            workspace_id=j.workspace_id,
            title=j.title,
            state=j.state,
            attempts=j.attempts,
            max_attempts=j.max_attempts,
            last_error=error,
            chunk_count=j.chunk_count,
            created_at=j.created_at,
            updated_at=j.updated_at,
            locked_at=j.locked_at,
        )


def _service(request: Request) -> DocumentService:
    service: DocumentService = request.app.state.documents
    return service


@router.post("", status_code=202)
async def upload(
    access: CurrentWorkspaceDep,
    request: Request,
    response: Response,
    rid: RequestIdDep,
    file: UploadFile = File(...),
) -> dict[str, object]:
    """Upload a PDF. 202: queued for ingestion; 200: already in this workspace."""
    # Read one byte past the limit, so an oversized file is refused without
    # holding more than the limit in memory.
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    document, created = await _service(request).upload(
        access, filename=file.filename or "document.pdf", data=data, request_id=rid
    )
    if not created:
        response.status_code = 200
    return {"data": DocumentOut.of(document), "duplicate": not created}


@router.get("/jobs")
async def list_jobs(
    access: CurrentWorkspaceDep,
    request: Request,
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, list[IngestionJobOut]]:
    """The workspace's ingestion jobs, newest first. Owners only."""
    return {
        "data": [
            IngestionJobOut.of(j) for j in await _service(request).list_jobs(access, limit=limit)
        ]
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
