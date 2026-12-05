"""/api/v1/plugins: what core-api has installed, for the admin console."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request

from core_api.api.deps import CurrentWorkspaceDep, authenticated
from ldk_core.auth import forbidden

router = APIRouter(
    prefix="/api/v1/plugins", tags=["plugins"], dependencies=[Depends(authenticated)]
)


@router.get("")
async def list_plugins(access: CurrentWorkspaceDep, request: Request) -> dict[str, Any]:
    """Each plugin's identity, state and declared permissions, never its configuration.

    The inventory is the same for every workspace; owners see it because it is
    instance administration, like the rag-service's ``/plugins`` for admins.
    """
    if not access.allows("manage"):
        raise forbidden("manage")
    inventory: list[dict[str, Any]] = request.app.state.plugins
    return {"data": inventory}
