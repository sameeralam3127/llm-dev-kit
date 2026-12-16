"""/api/v1/internal: calls only the web app may make, with its service token."""

from __future__ import annotations

import hmac

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from core_api.api.deps import RequestIdDep
from core_api.domain.access import Role
from core_api.services.memberships import TeamMembershipService
from core_api.services.rate_limits import BucketName, RateLimitService
from ldk_core.auth import bearer_token, unauthorized


async def web_service(request: Request) -> None:
    """Accept only the web app's service token; 401 otherwise, or when none is set."""
    expected = request.app.state.web_service_token
    token = bearer_token(request.headers.get("authorization"))
    if expected is None or token is None or not hmac.compare_digest(token, expected):
        raise unauthorized()


router = APIRouter(
    prefix="/api/v1/internal", tags=["internal"], dependencies=[Depends(web_service)]
)


class RoleIn(BaseModel):
    """The role to give; ``null`` removes the member."""

    role: Role | None


def _service(request: Request) -> TeamMembershipService:
    service: TeamMembershipService = request.app.state.team_members
    return service


@router.put("/team-members/{user_id}")
async def set_team_member(
    user_id: str, body: RoleIn, request: Request, rid: RequestIdDep
) -> dict[str, object]:
    """Set the web user's role in the shared team workspace."""
    workspace_id = await _service(request).set_role(user_id, body.role, request_id=rid)
    return {"data": {"workspace_id": str(workspace_id), "role": body.role}}


class InternalRateLimitBucketIn(BaseModel):
    """One bucket's capacity and refill window."""

    limit: int
    window_seconds: int


class InternalRateLimitsIn(BaseModel):
    """Runtime rate-limit overrides pushed by the web admin console."""

    buckets: dict[BucketName, InternalRateLimitBucketIn]
    actor: str = "service:web"


def _rate_limits(request: Request) -> RateLimitService:
    service: RateLimitService = request.app.state.rate_limits
    return service


@router.get("/rate-limits")
async def get_internal_rate_limits(request: Request) -> dict[str, list[dict[str, object]]]:
    """Return effective rate-limit policies for the web admin console."""
    rules = await _rate_limits(request).list_rules()
    return {
        "data": [
            {"bucket": r.bucket, "limit": r.capacity, "window_seconds": r.window_seconds}
            for r in rules
        ]
    }


@router.put("/rate-limits")
async def put_internal_rate_limits(
    body: InternalRateLimitsIn, request: Request, rid: RequestIdDep
) -> dict[str, list[dict[str, object]]]:
    """Update runtime rate-limit policies from the web admin console."""
    rules = await _rate_limits(request).update_rules(
        {name: (spec.limit, spec.window_seconds) for name, spec in body.buckets.items()},
        actor=body.actor,
        request_id=rid,
    )
    return {
        "data": [
            {"bucket": r.bucket, "limit": r.capacity, "window_seconds": r.window_seconds}
            for r in rules
        ]
    }
