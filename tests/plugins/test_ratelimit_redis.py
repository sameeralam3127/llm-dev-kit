"""Contract and unit tests for the ``rate_limiter.redis`` and ``rate_limiter.memory`` plugins."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from redis.exceptions import RedisError

from ldk_core.plugins import RATE_LIMITER, PluginKind, PluginRegistry
from ldk_core.testing.contracts import RateLimiterContract
from ldk_plugin_ratelimit_redis import (
    TOKEN_BUCKET_LUA,
    BucketPolicy,
    MemoryRateLimiter,
    RedisRateLimiter,
    memory_plugin,
    redis_plugin,
)


class _FakeClock:
    def __init__(self, start: float = 100.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now


class _FakeRedis:
    """In-process stand-in for ``redis.asyncio.Redis`` simulating the Lua bucket."""

    def __init__(self, *, clock: _FakeClock | None = None, fail: bool = False) -> None:
        self.clock = clock or _FakeClock()
        self.fail = fail
        self.buckets: dict[str, tuple[float, float]] = {}
        self.deleted: list[str] = []
        self.closed = False
        self.registered_scripts: list[str] = []

    def register_script(self, script: str):
        self.registered_scripts.append(script)

        async def call(*, keys: list[str], args: list[Any]) -> list[Any]:
            if self.fail:
                raise RedisError("connection refused")
            key = keys[0]
            capacity = int(args[0])
            rate = float(args[1])
            cost = int(args[2])
            now = self.clock()
            state = self.buckets.get(key)
            if state is None:
                tokens = float(capacity)
            else:
                tokens = min(float(capacity), state[0] + max(0.0, now - state[1]) * rate)
            if tokens >= cost:
                tokens -= cost
                self.buckets[key] = (tokens, now)
                return [1, int(tokens), b"0"]
            self.buckets[key] = (tokens, now)
            retry_after = (cost - tokens) / rate
            return [0, int(tokens), f"{retry_after:.6f}".encode()]

        return call

    async def delete(self, key: str) -> int:
        if self.fail:
            raise RedisError("connection refused")
        self.deleted.append(key)
        return 1 if self.buckets.pop(key, None) is not None else 0

    async def aclose(self) -> None:
        self.closed = True


_CONTRACT_BUCKET = "chat"
_CONTRACT_CAPACITY = 4


class TestMemoryRateLimiterContract(RateLimiterContract):
    @pytest.fixture
    def capacity(self) -> int:
        return _CONTRACT_CAPACITY

    @pytest.fixture
    def bucket(self) -> str:
        return _CONTRACT_BUCKET

    @pytest.fixture
    def limiter(self) -> MemoryRateLimiter:
        return MemoryRateLimiter(
            buckets={
                _CONTRACT_BUCKET: BucketPolicy(capacity=_CONTRACT_CAPACITY, window_seconds=600.0)
            },
            clock=_FakeClock(),
        )


class TestRedisRateLimiterContract(RateLimiterContract):
    @pytest.fixture
    def capacity(self) -> int:
        return _CONTRACT_CAPACITY

    @pytest.fixture
    def bucket(self) -> str:
        return _CONTRACT_BUCKET

    @pytest.fixture
    def limiter(self) -> RedisRateLimiter:
        return RedisRateLimiter(
            "redis://localhost:6379/0",
            buckets={
                _CONTRACT_BUCKET: BucketPolicy(capacity=_CONTRACT_CAPACITY, window_seconds=600.0)
            },
            client=_FakeRedis(),
        )


def test_memory_limiter_refills_over_time_and_updates_policy_at_runtime() -> None:
    clock = _FakeClock(start=0.0)
    limiter = MemoryRateLimiter(
        buckets={"chat": BucketPolicy(capacity=2, window_seconds=10.0)},
        clock=clock,
    )

    assert asyncio.run(limiter.hit("chat", "user:1")).allowed
    assert asyncio.run(limiter.hit("chat", "user:1")).allowed
    refused = asyncio.run(limiter.hit("chat", "user:1"))
    assert not refused.allowed
    assert refused.retry_after == pytest.approx(5.0)

    # Half a window (5s) refills 1 token at 0.2 tokens/s.
    clock.now = 5.0
    after_wait = asyncio.run(limiter.hit("chat", "user:1"))
    assert after_wait.allowed
    assert after_wait.remaining == 0

    # Runtime policy change raises capacity immediately.
    limiter.configure_buckets({"chat": BucketPolicy(capacity=5, window_seconds=10.0)})
    clock.now = 100.0
    updated = asyncio.run(limiter.hit("chat", "user:1"))
    assert updated.allowed
    assert updated.limit == 5
    assert updated.remaining == 4


def test_redis_limiter_fails_open_when_redis_is_unreachable() -> None:
    fake = _FakeRedis(fail=True)
    limiter = RedisRateLimiter(
        "redis://user:secret@localhost:6379/0",
        buckets={"ingest": BucketPolicy(capacity=3, window_seconds=60.0)},
        client=fake,
    )
    assert "TIME" in TOKEN_BUCKET_LUA
    assert fake.registered_scripts == [TOKEN_BUCKET_LUA]

    decision = asyncio.run(limiter.hit("ingest", "user:1"))
    assert decision.allowed
    assert decision.limit == 3
    assert decision.remaining == 3


def test_redis_limiter_separates_chat_ingest_and_auth_buckets() -> None:
    fake = _FakeRedis()
    limiter = RedisRateLimiter(
        "redis://localhost:6379/0",
        buckets={
            "chat": BucketPolicy(capacity=2, window_seconds=60.0),
            "ingest": BucketPolicy(capacity=1, window_seconds=60.0),
            "auth": BucketPolicy(capacity=3, window_seconds=60.0),
        },
        key_prefix="test:rl:",
        client=fake,
    )

    assert asyncio.run(limiter.hit("ingest", "user:1")).allowed
    assert not asyncio.run(limiter.hit("ingest", "user:1")).allowed
    assert asyncio.run(limiter.hit("chat", "user:1")).allowed
    assert asyncio.run(limiter.hit("auth", "ip:1.2.3.4")).allowed
    assert "test:rl:ingest:user:1" in fake.buckets
    assert "test:rl:chat:user:1" in fake.buckets
    assert "test:rl:auth:ip:1.2.3.4" in fake.buckets


def test_registry_discovers_and_builds_rate_limiter_plugins() -> None:
    registry = PluginRegistry()
    registry.register(redis_plugin)
    registry.register(memory_plugin)

    buckets = {
        "chat": {"capacity": 60, "window_seconds": 60},
        "ingest": {"capacity": 10, "window_seconds": 3600},
        "auth": {"capacity": 10, "window_seconds": 60},
    }
    registry.configure(
        PluginKind.RATE_LIMITER,
        "redis",
        {"redis_url": "redis://localhost:6379/0", "buckets": buckets},
    )
    registry.configure(PluginKind.RATE_LIMITER, "memory", {"buckets": buckets})

    assert registry.names(RATE_LIMITER) == ["memory", "redis"]
    mem = registry.get(RATE_LIMITER, "memory")
    red = registry.get(RATE_LIMITER, "redis")
    assert mem.name == "memory"
    assert red.name == "redis"
    asyncio.run(registry.aclose())
