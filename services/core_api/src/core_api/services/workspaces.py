"""Create and list workspaces."""

from __future__ import annotations

import re

from core_api.domain.access import ROLES, Access, Caller, Role, Scope
from core_api.ports.stores import (
    AuditEvent,
    AuditSink,
    LastOwnerError,
    Member,
    Workspace,
    WorkspaceStore,
)
from ldk_core.auth import forbidden
from ldk_core.errors import ErrorCode, ServiceError, bad_request, not_found

_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_MAX_USER_ID_LENGTH = 255
_LAST_OWNER_MESSAGE = "Cannot remove or demote the last owner of a workspace"


class WorkspaceService:
    """Use cases for ``/api/v1/workspaces`` and ``/api/v1/workspaces/{id}/members``."""

    def __init__(self, *, workspaces: WorkspaceStore, audit: AuditSink) -> None:
        self._workspaces = workspaces
        self._audit = audit

    async def create(
        self, caller: Caller, *, slug: str, name: str, request_id: str | None
    ) -> Workspace:
        """Create a workspace owned by the caller.

        Only a signed-in user can create one: an API key is bound to an
        existing workspace and cannot spawn others.
        """
        if caller.via != "session":
            raise ServiceError(ErrorCode.FORBIDDEN, "API keys cannot create workspaces")
        if not _SLUG.match(slug):
            raise bad_request("slug must be lower-case letters, digits and hyphens")
        try:
            workspace = await self._workspaces.create_workspace(
                slug=slug, name=name, owner_id=caller.user_id
            )
        except Exception as exc:
            if getattr(exc, "sqlstate", None) == "23505":  # unique_violation
                raise ServiceError(ErrorCode.CONFLICT, "That slug is taken") from exc
            raise
        await self._audit.record(
            AuditEvent(
                actor=caller.user_id,
                workspace_id=workspace.id,
                action="workspace.create",
                resource=f"workspace:{workspace.id}",
                request_id=request_id,
            )
        )
        return workspace

    async def mine(self, caller: Caller) -> list[Workspace]:
        """The caller's workspaces; for an API key, only the one it belongs to."""
        all_ = await self._workspaces.workspaces_of(caller.user_id)
        if caller.key_workspace_id is not None:
            return [w for w in all_ if w.id == caller.key_workspace_id]
        return all_

    async def list_members(self, access: Access) -> list[Member]:
        """Every member of the workspace (requires ``manage`` scope)."""
        _require(access, "manage")
        return await self._workspaces.members_of(access.workspace_id)

    async def set_member(
        self, access: Access, user_id: str, role: Role, *, request_id: str | None
    ) -> Member:
        """Add ``user_id`` or update their role in the workspace (requires ``manage`` scope)."""
        _require(access, "manage")
        _validate_user_id(user_id)
        if role not in ROLES:
            raise bad_request(f"role must be one of: {', '.join(ROLES)}")
        try:
            member, previous = await self._workspaces.set_member(access.workspace_id, user_id, role)
        except LastOwnerError as exc:
            raise ServiceError(ErrorCode.CONFLICT, _LAST_OWNER_MESSAGE) from exc
        if previous != role:
            await self._audit.record(
                AuditEvent(
                    actor=access.user_id,
                    workspace_id=access.workspace_id,
                    action="membership.set",
                    resource=f"user:{user_id}",
                    request_id=request_id,
                    detail={"from": previous, "to": role, "via": access.via},
                )
            )
        return member

    async def remove_member(self, access: Access, user_id: str, *, request_id: str | None) -> None:
        """Remove ``user_id`` from the workspace (requires ``manage`` scope)."""
        _require(access, "manage")
        _validate_user_id(user_id)
        try:
            previous = await self._workspaces.remove_member(access.workspace_id, user_id)
        except LastOwnerError as exc:
            raise ServiceError(ErrorCode.CONFLICT, _LAST_OWNER_MESSAGE) from exc
        if previous is None:
            raise not_found("Member")
        await self._audit.record(
            AuditEvent(
                actor=access.user_id,
                workspace_id=access.workspace_id,
                action="membership.remove",
                resource=f"user:{user_id}",
                request_id=request_id,
                detail={"from": previous, "to": None, "via": access.via},
            )
        )


def _require(access: Access, scope: Scope) -> None:
    if not access.allows(scope):
        raise forbidden(scope)


def _validate_user_id(user_id: str) -> None:
    if (
        not user_id.strip()
        or len(user_id) > _MAX_USER_ID_LENGTH
        or any(ord(ch) < 32 or ord(ch) == 127 for ch in user_id)
    ):
        raise bad_request("user_id must be a non-empty string up to 255 characters")
