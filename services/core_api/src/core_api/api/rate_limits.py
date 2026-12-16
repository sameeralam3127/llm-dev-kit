"""/api/v1/rate-limits: runtime rate-limit configuration for workspace owners."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from core_api.api.deps import CurrentWorkspaceDep, RequestIdDep, authenticated
from core_api.services.rate_limits import BucketName, RateLimitService
from ldk_core.auth import forbidden

router = APIRouter(
    prefix="/api/v1/rate-limits",
    tags=["rate-limits"],
    dependencies=[Depends(authenticated)],
)


class RateLimitBucketIn(BaseModel):
    """One bucket's capacity and refill window."""

    limit: int = Field(ge=1)
    window_seconds: int = Field(ge=1)


class RateLimitsUpdateIn(BaseModel):
    """Runtime overrides for ``chat``, ``ingest``, and/or ``auth``."""

    buckets: dict[BucketName, RateLimitBucketIn]


def _service(request: Request) -> RateLimitService:
    service: RateLimitService = request.app.state.rate_limits
    return service


@router.get("")
async def get_rate_limits(
    access: CurrentWorkspaceDep, request: Request
) -> dict[str, list[dict[str, object]]]:
    """Current effective rate-limit rules (requires ``manage`` scope in the workspace)."""
    if not access.allows("manage"):
        raise forbidden("manage")
    rules = await _service(request).list_rules()
    return {
        "data": [
            {"bucket": r.bucket, "limit": r.capacity, "window_seconds": r.window_seconds}
            for r in rules
        ]
    }


@router.put("")
async def update_rate_limits(
    body: RateLimitsUpdateIn,
    access: CurrentWorkspaceDep,
    request: Request,
    rid: RequestIdDep,
) -> dict[str, list[dict[str, object]]]:
    """Update rate-limit rules at runtime (requires ``manage`` scope)."""
    if not access.allows("manage"):
        raise forbidden("manage")
    rules = await _service(request).update_rules(
        {name: (spec.limit, spec.window_seconds) for name, spec in body.buckets.items()},
        actor=access.user_id,
        request_id=rid,
    )
    return {
        "data": [
            {"bucket": r.bucket, "limit": r.capacity, "window_seconds": r.window_seconds}
            for r in rules
        ]
    }
