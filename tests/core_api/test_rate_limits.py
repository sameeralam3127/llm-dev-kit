"""Tests for core-api's per-user/per-IP token-bucket rate limits and runtime config."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from core_api.api import documents, internal, openai, rate_limits
from core_api.config import Settings
from core_api.domain.access import Access, Caller
from core_api.ports.models import Delta, Done
from core_api.ports.stores import AuditEvent, DocumentRecord, RateLimitRule
from core_api.services.rate_limits import BucketPolicy, RateLimitService
from devkit_common.http import install_service
from ldk_core.auth import unauthorized
from ldk_core.errors import ErrorCode, ServiceError
from ldk_plugin_ratelimit_redis import MemoryRateLimiter


class _MemoryRateLimitStore:
    def __init__(self) -> None:
        self.rules: dict[str, RateLimitRule] = {}
        self.audit: list[AuditEvent] = []

    async def rate_limits(self) -> list[RateLimitRule]:
        return list(self.rules.values())

    async def upsert_rate_limit(
        self, bucket: str, *, capacity: int, window_seconds: int
    ) -> RateLimitRule:
        rule = RateLimitRule(bucket=bucket, capacity=capacity, window_seconds=window_seconds)
        self.rules[bucket] = rule
        return rule

    async def record(self, event: AuditEvent) -> None:
        self.audit.append(event)


def _service(
    *,
    chat_limit: int = 2,
    ingest_limit: int = 2,
    auth_limit: int = 2,
) -> tuple[RateLimitService, _MemoryRateLimitStore]:
    store = _MemoryRateLimitStore()
    defaults = {
        "chat": BucketPolicy(capacity=chat_limit, window_seconds=60),
        "ingest": BucketPolicy(capacity=ingest_limit, window_seconds=3600),
        "auth": BucketPolicy(capacity=auth_limit, window_seconds=60),
    }
    limiter = MemoryRateLimiter(buckets=defaults)
    service = RateLimitService(limiter=limiter, defaults=defaults, store=store, audit=store)
    return service, store


def test_rate_limit_service_enforces_per_user_and_per_ip_with_retry_after() -> None:
    service, _ = _service(chat_limit=2)

    async def run() -> None:
        await service.check("chat", user_id="u1", client_ip="10.0.0.1")
        await service.check("chat", user_id="u1", client_ip="10.0.0.2")
        # User u1 exhausted across IPs.
        with pytest.raises(ServiceError) as exc:
            await service.check("chat", user_id="u1", client_ip="10.0.0.3")
        assert exc.value.code is ErrorCode.RATE_LIMITED
        assert int(exc.value.headers["Retry-After"]) >= 1

        # Different user u2 on fresh IP still succeeds.
        await service.check("chat", user_id="u2", client_ip="10.0.0.4")

        # IP 10.0.0.1 has 1 token left (u1 spent 1); u3 takes it, then u4 hits IP limit.
        await service.check("chat", user_id="u3", client_ip="10.0.0.1")
        with pytest.raises(ServiceError) as ip_exc:
            await service.check("chat", user_id="u4", client_ip="10.0.0.1")
        assert ip_exc.value.code is ErrorCode.RATE_LIMITED

    asyncio.run(run())


def test_rate_limit_service_updates_limits_at_runtime_and_audits() -> None:
    service, store = _service(chat_limit=1)

    async def run() -> None:
        await service.check("chat", user_id="u1", client_ip="10.0.0.1")
        with pytest.raises(ServiceError):
            await service.check("chat", user_id="u1", client_ip="10.0.0.1")

        updated = await service.update_rules(
            {"chat": (5, 120), "ingest": (3, 600)},
            actor="admin-1",
            request_id="req-1",
        )
        assert {r.bucket: r.capacity for r in updated}["chat"] == 5
        assert store.rules["chat"].capacity == 5
        assert store.rules["ingest"].capacity == 3
        assert store.audit[-1].action == "rate_limit.updated"
        assert store.audit[-1].actor == "admin-1"

    asyncio.run(run())


def _test_app(limiter: RateLimitService) -> TestClient:
    app = FastAPI()
    settings = Settings(
        DATABASE_URL="postgresql://runtime@localhost/test",
        API_KEY_PEPPER="a" * 32,
        MODEL_GATEWAY_TOKEN="svc-token",
        WEB_SERVICE_TOKEN="w" * 32,
        LOG_FORMAT="console",
    )
    install_service(app, service="core-api", settings=settings)
    ws_id = uuid4()

    class _Resolver:
        async def caller(self, authorization: str | None) -> Caller:
            if authorization == "Bearer valid-user":
                return Caller(user_id="u1", via="session")
            raise unauthorized()

        async def access_for_request(self, caller: Caller, _ws: str | None) -> Access:
            return Access(
                user_id=caller.user_id,
                workspace_id=ws_id,
                role="owner",
                scopes=frozenset({"chat", "ingest", "manage"}),
                via=caller.via,
            )

    class _Chat:
        async def prepare(self, access, **_kwargs):
            return {"access": access}

        async def stream(self, _prepared):
            yield Delta("ok")
            yield Done(model="llama3.1", citations=[], tokens_in=1, tokens_out=1)

    # Minimal mock matching DocumentService.upload + ChatService.
    doc_service = AsyncMock()
    now = datetime.now(UTC)
    doc_service.upload.return_value = (
        DocumentRecord(
            id=uuid4(),
            workspace_id=ws_id,
            source_type="upload",
            source_uri="upload:a.pdf",
            title="a.pdf",
            status="pending",
            chunk_count=0,
            created_by="u1",
            created_at=now,
            updated_at=now,
        ),
        True,
    )

    class _ChatService:
        async def prepare(self, access, **_kwargs):
            return {"access": access}

        async def stream(self, _prepared):
            from core_api.services.chat import Answered

            yield Delta("hi")
            yield Answered(model="llama3.1", citations=[], tokens_in=1, tokens_out=1, text="hi")

    app.state.resolver = _Resolver()
    app.state.rate_limits = limiter
    app.state.chat = _ChatService()
    app.state.documents = doc_service
    app.state.web_service_token = "w" * 32
    app.include_router(openai.router)
    app.include_router(documents.router)
    app.include_router(rate_limits.router)
    app.include_router(internal.router)
    return TestClient(app)


def test_http_routes_enforce_separate_chat_ingest_and_auth_limits() -> None:
    limiter, _ = _service(chat_limit=2, ingest_limit=1, auth_limit=2)
    client = _test_app(limiter)
    user_headers = {"Authorization": "Bearer valid-user", "X-Real-IP": "10.1.0.5"}

    # Chat limit = 2
    for _ in range(2):
        res = client.post(
            "/v1/chat/completions",
            json={"messages": [{"role": "user", "content": "hello"}]},
            headers=user_headers,
        )
        assert res.status_code == 200
    limited_chat = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hello"}]},
        headers=user_headers,
    )
    assert limited_chat.status_code == 429
    assert int(limited_chat.headers["Retry-After"]) >= 1

    # Ingest limit = 1 (independent of chat)
    up_ok = client.post(
        "/api/v1/documents",
        files={"file": ("a.pdf", b"%PDF-1.4 ok", "application/pdf")},
        headers=user_headers,
    )
    assert up_ok.status_code == 202
    up_limited = client.post(
        "/api/v1/documents",
        files={"file": ("b.pdf", b"%PDF-1.4 two", "application/pdf")},
        headers=user_headers,
    )
    assert up_limited.status_code == 429
    assert int(up_limited.headers["Retry-After"]) >= 1

    # Auth failure limit = 2 (per IP)
    bad_headers = {"Authorization": "Bearer invalid", "X-Real-IP": "10.2.0.9"}
    assert client.get("/v1/models", headers=bad_headers).status_code == 401
    assert client.get("/v1/models", headers=bad_headers).status_code == 401
    limited_auth = client.get("/v1/models", headers=bad_headers)
    assert limited_auth.status_code == 429
    assert int(limited_auth.headers["Retry-After"]) >= 1

    # Runtime update raises chat limit immediately via internal endpoint.
    updated = client.put(
        "/api/v1/internal/rate-limits",
        json={"buckets": {"chat": {"limit": 5, "window_seconds": 60}}, "actor": "admin@test"},
        headers={"Authorization": f"Bearer {'w' * 32}"},
    )
    assert updated.status_code == 200
    listed = client.get(
        "/api/v1/internal/rate-limits",
        headers={"Authorization": f"Bearer {'w' * 32}"},
    )
    assert listed.status_code == 200
    assert {r["bucket"]: r["limit"] for r in listed.json()["data"]}["chat"] == 5
    # Verify the underlying limiter now accepts 5 hits for a new key.
    for _ in range(5):
        asyncio.run(limiter.check("chat", user_id="u-new", client_ip="10.1.0.99"))
    with pytest.raises(ServiceError) as exc_after:
        asyncio.run(limiter.check("chat", user_id="u-new", client_ip="10.1.0.99"))
    assert exc_after.value.code is ErrorCode.RATE_LIMITED
