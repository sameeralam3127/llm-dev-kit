"""Upload, list and remove documents. Ingestion itself happens in the ingest-worker."""

from __future__ import annotations

import builtins
import hashlib
import zipfile
from io import BytesIO
from uuid import UUID

from core_api.domain.access import Access
from core_api.ports.stores import AuditEvent, AuditSink, ChunkPreview, DocumentRecord, DocumentStore
from ldk_core.auth import forbidden
from ldk_core.errors import bad_request, not_found
from ldk_core.observability.telemetry import operation

#: The gateway already refuses bodies over 64 MB; this keeps core-api honest
#: when it is reached some other way.
MAX_UPLOAD_BYTES = 64 * 1024 * 1024
MAX_DOCX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
MAX_DOCX_ENTRIES = 10_000
PDF_MAGIC = b"%PDF-"
DOCX_MAGIC = b"PK\x03\x04"
DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
VALID_CHUNKERS = frozenset({"fixed", "recursive"})


def _detect_media_type(data: bytes) -> str:
    """Sniff PDF or DOCX from bytes, refusing spoofed zips and zip bombs."""
    if data.startswith(PDF_MAGIC):
        return "application/pdf"
    if data.startswith(DOCX_MAGIC):
        try:
            with zipfile.ZipFile(BytesIO(data)) as archive:
                infos = archive.infolist()
                if len(infos) > MAX_DOCX_ENTRIES:
                    raise bad_request("The DOCX archive contains too many entries")
                total_uncompressed = 0
                has_document_xml = False
                for info in infos:
                    total_uncompressed += info.file_size
                    if total_uncompressed > MAX_DOCX_UNCOMPRESSED_BYTES:
                        raise bad_request("The DOCX file exceeds uncompressed size limits")
                    if info.filename == "word/document.xml":
                        has_document_xml = True
                if not has_document_xml:
                    raise bad_request("Only PDF and DOCX files can be uploaded")
                return DOCX_MEDIA_TYPE
        except (zipfile.BadZipFile, OSError) as exc:
            raise bad_request("Only PDF and DOCX files can be uploaded") from exc
    raise bad_request("Only PDF and DOCX files can be uploaded")


class DocumentService:
    """Use cases for ``/api/v1/documents``."""

    def __init__(self, *, documents: DocumentStore, audit: AuditSink) -> None:
        self._documents = documents
        self._audit = audit

    async def upload(
        self,
        access: Access,
        *,
        filename: str,
        data: bytes,
        request_id: str | None,
        chunker: str = "fixed",
    ) -> tuple[DocumentRecord, bool]:
        """Store an upload and queue it for ingestion.

        Returns the document and whether it is new. The same bytes uploaded
        again to the same workspace return the existing document and queue
        nothing: ``content_hash`` makes ingestion idempotent.
        """
        with operation("ingestion.upload"):
            if not access.allows("ingest"):
                raise forbidden("ingest")
            if chunker not in VALID_CHUNKERS:
                raise bad_request("chunker must be 'fixed' or 'recursive'")
            if not data:
                raise bad_request("The file is empty")
            if len(data) > MAX_UPLOAD_BYTES:
                raise bad_request("The file is larger than 64 MB")
            # Trust the bytes, not the client's Content-Type.
            media_type = _detect_media_type(data)

            document, created = await self._documents.create_upload(
                workspace_id=access.workspace_id,
                user_id=access.user_id,
                filename=filename,
                media_type=media_type,
                data=data,
                content_hash=hashlib.sha256(data).digest(),
                chunker=chunker,
            )
            await self._audit.record(
                AuditEvent(
                    actor=access.user_id,
                    workspace_id=access.workspace_id,
                    action="document.upload" if created else "document.upload_duplicate",
                    resource=f"document:{document.id}",
                    request_id=request_id,
                    detail={"bytes": len(data), "chunker": chunker, "via": access.via},
                )
            )
            return document, created

    async def remove(self, access: Access, document_id: UUID, *, request_id: str | None) -> str:
        """Remove a document and everything indexed from it. Owners only.

        Uploading is an editor's job, but removing affects every answer the
        workspace gets, so it takes ``manage``.
        """
        if not access.allows("manage"):
            raise forbidden("manage")
        title = await self._documents.delete_document(access.workspace_id, document_id)
        if title is None:
            raise not_found("Document")
        await self._audit.record(
            AuditEvent(
                actor=access.user_id,
                workspace_id=access.workspace_id,
                action="document.delete",
                resource=f"document:{document_id}",
                request_id=request_id,
                detail={"title": title, "via": access.via},
            )
        )
        return title

    async def list(self, access: Access) -> list[DocumentRecord]:
        """The workspace's documents."""
        if not access.allows("chat"):
            raise forbidden("chat")
        return await self._documents.documents_of(access.workspace_id)

    async def chunks(
        self, access: Access, document_id: UUID, *, limit: int = 50, offset: int = 0
    ) -> tuple[str | None, int, builtins.list[ChunkPreview]]:
        """Preview a document's indexed chunks in ``ord`` order."""
        if not access.allows("chat"):
            raise forbidden("chat")
        if limit < 1 or limit > 200:
            raise bad_request("limit must be between 1 and 200")
        if offset < 0:
            raise bad_request("offset must be non-negative")
        result = await self._documents.chunks_of(
            access.workspace_id, document_id, limit=limit, offset=offset
        )
        if result is None:
            raise not_found("Document")
        return result
