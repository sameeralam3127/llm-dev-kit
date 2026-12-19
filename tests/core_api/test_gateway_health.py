"""Unit tests for core-api forwarding model-gateway health flags (#13)."""

from __future__ import annotations

import asyncio

import httpx

from core_api.adapters.gateway import GatewayModelClient


def test_gateway_health_parses_boolean_sovereignty_flags() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/health"
        return httpx.Response(
            200,
            json={
                "status": "ok",
                "service": "model-gateway",
                "sovereign_mode": True,
                "offline_ready": True,
            },
        )

    async def run() -> dict[str, object]:
        client = GatewayModelClient(
            "http://model-gateway:8010", "tok", transport=httpx.MockTransport(handler)
        )
        try:
            return await client.health()
        finally:
            await client.aclose()

    data = asyncio.run(run())
    assert data["sovereign_mode"] is True
    assert data["offline_ready"] is True


def test_gateway_health_degrades_gracefully_on_failure() -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    async def run() -> dict[str, object]:
        client = GatewayModelClient(
            "http://model-gateway:8010", "tok", transport=httpx.MockTransport(fail)
        )
        try:
            return await client.health()
        finally:
            await client.aclose()

    assert asyncio.run(run()) == {}


def test_gateway_health_returns_empty_on_http_error_or_bad_json() -> None:
    for resp in (
        httpx.Response(503, json={"error": "down"}),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json=["unexpected"]),
    ):

        async def run(r: httpx.Response = resp) -> dict[str, object]:
            client = GatewayModelClient(
                "http://model-gateway:8010",
                "tok",
                transport=httpx.MockTransport(lambda _req: r),
            )
            try:
                return await client.health()
            finally:
                await client.aclose()

        assert asyncio.run(run()) == {}
