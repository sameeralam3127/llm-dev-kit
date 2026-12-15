"""FastAPI dependencies: every route but /health starts here."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request

from core_api.domain.access import Access, Caller
from core_api.services.auth import AccessResolver
from core_api.services.rag_telemetry import rag_stage
from core_api.services.rate_limits import RateLimitService
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.observability import get_correlation_id


def client_ip(request: Request) -> str | None:
    """Best-effort client address: trusted ``X-Real-IP`` first, then last ``X-Forwarded-For``."""
    real = (request.headers.get("x-real-ip") or "").strip()
    if real:
        return real
    forwarded = request.headers.get("x-forwarded-for") or ""
    entries = [part.strip() for part in forwarded.split(",") if part.strip()]
    if entries:
        return entries[-1]
    return request.client.host if request.client else None


async def authenticated(request: Request) -> Caller:
    """Authenticate the caller, or answer 401 before any other work."""
    resolver: AccessResolver = request.app.state.resolver
    with rag_stage("authentication"):
        try:
            caller = await resolver.caller(request.headers.get("authorization"))
        except ServiceError as exc:
            if exc.code is ErrorCode.UNAUTHORIZED:
                limiter: RateLimitService | None = getattr(request.app.state, "rate_limits", None)
                if limiter is not None:
                    await limiter.check("auth", client_ip=client_ip(request))
            raise
    request.state.caller = caller
    return caller


async def workspace_access(
    workspace_id: UUID, caller: Annotated[Caller, Depends(authenticated)], request: Request
) -> Access:
    """Resolve the caller against the workspace in the path, or answer 403."""
    resolver: AccessResolver = request.app.state.resolver
    return await resolver.access(caller, workspace_id)


async def current_workspace(
    caller: Annotated[Caller, Depends(authenticated)], request: Request
) -> Access:
    """Resolve the caller against the request's workspace (see ``access_for_request``)."""
    resolver: AccessResolver = request.app.state.resolver
    with rag_stage("authorization"):
        return await resolver.access_for_request(caller, request.headers.get("x-workspace-id"))


def request_id() -> str | None:
    """The current request id, recorded on audit events."""
    return get_correlation_id()


CallerDep = Annotated[Caller, Depends(authenticated)]
AccessDep = Annotated[Access, Depends(workspace_access)]
CurrentWorkspaceDep = Annotated[Access, Depends(current_workspace)]
RequestIdDep = Annotated[str | None, Depends(request_id)]
