"""/api/v1/workspaces/{workspace_id}/members."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel

from core_api.api.deps import AccessDep, RequestIdDep, authenticated
from core_api.domain.access import Role
from core_api.ports.stores import Member
from core_api.services.workspaces import WorkspaceService

router = APIRouter(
    prefix="/api/v1/workspaces/{workspace_id}/members",
    tags=["members"],
    dependencies=[Depends(authenticated)],
)


class MemberOut(BaseModel):
    """A workspace member and their role."""

    user_id: str
    role: str
    created_at: datetime

    @classmethod
    def of(cls, m: Member) -> MemberOut:
        """Serialise a workspace member."""
        return cls(user_id=m.user_id, role=m.role, created_at=m.created_at)


class MemberIn(BaseModel):
    """Request to add a member or change their role."""

    role: Role


def _service(request: Request) -> WorkspaceService:
    service: WorkspaceService = request.app.state.workspaces
    return service


@router.get("")
async def list_members(access: AccessDep, request: Request) -> dict[str, list[MemberOut]]:
    """List the workspace's members (requires ``manage`` scope)."""
    return {"data": [MemberOut.of(m) for m in await _service(request).list_members(access)]}


@router.put("/{user_id}")
async def set_member(
    user_id: str, body: MemberIn, access: AccessDep, request: Request, rid: RequestIdDep
) -> dict[str, MemberOut]:
    """Add a member or set their role (requires ``manage`` scope)."""
    member = await _service(request).set_member(access, user_id, body.role, request_id=rid)
    return {"data": MemberOut.of(member)}


@router.delete("/{user_id}", status_code=204)
async def remove_member(
    user_id: str, access: AccessDep, request: Request, rid: RequestIdDep
) -> Response:
    """Remove a member; they lose access at once (requires ``manage`` scope)."""
    await _service(request).remove_member(access, user_id, request_id=rid)
    return Response(status_code=204)
