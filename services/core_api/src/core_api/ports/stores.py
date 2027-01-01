"""Storage ports for workspaces, API keys and the audit log."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol
from uuid import UUID

from core_api.domain.access import Role, Scope


@dataclass(frozen=True, slots=True)
class Workspace:
    """A workspace as seen by one member."""

    id: UUID
    slug: str
    name: str
    role: Role
    created_at: datetime


@dataclass(frozen=True, slots=True)
class Member:
    """One member of a workspace."""

    user_id: str
    role: Role
    created_at: datetime


class LastOwnerError(Exception):
    """Raised when a mutation would leave a workspace without any owner."""


@dataclass(frozen=True, slots=True)
class ApiKeyRecord:
    """A stored key. The digest is here for verification and never leaves the service."""

    id: UUID
    workspace_id: UUID
    user_id: str
    name: str
    prefix: str
    digest: bytes
    scopes: frozenset[Scope]
    created_at: datetime
    last_used_at: datetime | None
    expires_at: datetime | None
    revoked_at: datetime | None


@dataclass(frozen=True, slots=True)
class AuditEvent:
    """One line of the append-only audit log."""

    actor: str
    action: str
    workspace_id: UUID | None = None
    resource: str | None = None
    model: str | None = None
    egress: bool = False
    request_id: str | None = None
    detail: dict[str, Any] = field(default_factory=dict)


class WorkspaceStore(Protocol):
    """Workspaces and memberships."""

    async def create_workspace(self, *, slug: str, name: str, owner_id: str) -> Workspace:
        """Create a workspace with ``owner_id`` as its owner, atomically."""

    async def workspaces_of(self, user_id: str) -> list[Workspace]:
        """Every workspace ``user_id`` belongs to."""

    async def role_of(self, workspace_id: UUID, user_id: str) -> Role | None:
        """``user_id``'s role in the workspace, or ``None`` if not a member."""

    async def ensure_workspace(self, *, slug: str, name: str) -> UUID:
        """The workspace with ``slug``, created (with no members) if missing."""

    async def set_role(self, workspace_id: UUID, user_id: str, role: Role | None) -> Role | None:
        """Set ``user_id``'s role, or remove them for ``None``; returns the previous role."""

    async def members_of(self, workspace_id: UUID) -> list[Member]:
        """Every member of ``workspace_id``, oldest first."""

    async def set_member(
        self, workspace_id: UUID, user_id: str, role: Role
    ) -> tuple[Member, Role | None]:
        """Add ``user_id`` or update their role, returning ``(member, previous_role)``.

        Raises :class:`LastOwnerError` if this would demote the final owner.
        """

    async def remove_member(self, workspace_id: UUID, user_id: str) -> Role | None:
        """Remove ``user_id`` from ``workspace_id``, returning their previous role or ``None``.

        Raises :class:`LastOwnerError` if this would remove the final owner.
        """


class ApiKeyStore(Protocol):
    """Workspace API keys."""

    async def insert_key(
        self,
        *,
        workspace_id: UUID,
        user_id: str,
        name: str,
        prefix: str,
        digest: bytes,
        scopes: frozenset[Scope],
        expires_at: datetime | None,
        max_active: int | None = None,
    ) -> ApiKeyRecord | None:
        """Store a new key; ``None`` if the workspace already has ``max_active`` unrevoked keys.

        The check and the insert must be atomic across every replica.
        """

    async def key_by_prefix(self, prefix: str) -> ApiKeyRecord | None:
        """Find a key by its lookup prefix."""

    async def keys_of_workspace(self, workspace_id: UUID) -> list[ApiKeyRecord]:
        """Unrevoked keys in a workspace, newest first."""

    async def revoke_key(self, workspace_id: UUID, key_id: UUID) -> bool:
        """Revoke a key in this workspace; ``False`` if there was none to revoke."""

    async def touch_key(self, key_id: UUID) -> None:
        """Record that a key was used (throttled by the adapter)."""


class AuditSink(Protocol):
    """Where audit events go."""

    async def record(self, event: AuditEvent) -> None:
        """Append ``event``. Never updates or deletes."""


@dataclass(frozen=True, slots=True)
class DocumentRecord:
    """A document as listed to its workspace."""

    id: UUID
    workspace_id: UUID
    source_type: str
    source_uri: str
    title: str | None
    status: str
    chunk_count: int
    created_by: str
    created_at: datetime
    updated_at: datetime
    last_error: str | None = None
    chunker: str = "fixed"
    stage: str = "queued"
    progress_current: int = 0
    progress_total: int = 0


@dataclass(frozen=True, slots=True)
class ChunkPreview:
    """One indexed chunk preview returned for a document."""

    id: UUID
    ord: int
    page: int | None
    text: str
    embed_model: str


class DocumentStore(Protocol):
    """Uploads and listings, used by core-api's document endpoints."""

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
        """Record an upload, its bytes and its ingestion job, atomically.

        Returns the document and ``True``, or, when the workspace already has a
        document with this exact content, that document and ``False``, with no
        new job: re-uploading is a no-op.
        """

    async def documents_of(self, workspace_id: UUID) -> list[DocumentRecord]:
        """A workspace's documents, newest first, with chunk counts."""

    async def delete_document(self, workspace_id: UUID, document_id: UUID) -> str | None:
        """Remove a document with its chunks, upload and job, in one statement.

        Returns its title (``""`` when it had none), or ``None`` when this
        workspace has no such document: another workspace's id is not found.
        """

    async def chunks_of(
        self, workspace_id: UUID, document_id: UUID, *, limit: int, offset: int
    ) -> tuple[str | None, int, list[ChunkPreview]] | None:
        """Return ``(title, total, chunks)`` ordered by ``ord``, or ``None`` if not found."""


@dataclass(frozen=True, slots=True)
class RateLimitRule:
    """A runtime-configurable token-bucket policy stored in ``core.rate_limits``."""

    bucket: str
    capacity: int
    window_seconds: int


class RateLimitStore(Protocol):
    """Runtime rate-limit policies shared across core-api replicas."""

    async def rate_limits(self) -> list[RateLimitRule]:
        """Return every configured rate-limit override."""

    async def upsert_rate_limit(
        self, bucket: str, *, capacity: int, window_seconds: int
    ) -> RateLimitRule:
        """Persist or update one bucket's limit policy."""
