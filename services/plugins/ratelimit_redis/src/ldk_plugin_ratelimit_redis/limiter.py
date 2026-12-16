"""Token-bucket rate limiters: shared Redis (Lua) and in-memory fallback."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError

from ldk_core.observability import get_logger
from ldk_core.ports.rate_limit import RateLimitDecision

_log = get_logger(__name__)

# Atomic token-bucket script using Redis server TIME so replicas never drift.
# Returns {allowed (0|1), remaining_floor, retry_after_str}.
TOKEN_BUCKET_LUA = """
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000.0
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if tokens == nil or ts == nil then
    tokens = capacity
    ts = now
else
    local elapsed = math.max(0, now - ts)
    tokens = math.min(capacity, tokens + elapsed * rate)
    ts = now
end
local allowed = 0
local retry_after = 0
if tokens >= cost then
    tokens = tokens - cost
    allowed = 1
else
    retry_after = (cost - tokens) / rate
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(ts))
local ttl = math.max(1, math.ceil(capacity / rate) + 60)
redis.call('EXPIRE', KEYS[1], ttl)
return {allowed, math.floor(tokens), tostring(retry_after)}
"""  # noqa: S105 - Redis Lua script, not a credential


@dataclass(frozen=True, slots=True)
class BucketPolicy:
    """Token-bucket capacity and refill speed for one limit scope."""

    capacity: int
    window_seconds: float
    refill_per_second: float | None = None

    def __post_init__(self) -> None:
        if self.capacity < 1:
            raise ValueError("capacity must be at least 1")
        if self.window_seconds <= 0:
            raise ValueError("window_seconds must be positive")
        if self.refill_per_second is not None and self.refill_per_second <= 0:
            raise ValueError("refill_per_second must be positive")

    @property
    def rate(self) -> float:
        """Tokens added per second."""
        if self.refill_per_second is not None:
            return self.refill_per_second
        return self.capacity / self.window_seconds


@dataclass(slots=True)
class _BucketState:
    tokens: float
    updated_at: float


def parse_buckets(raw: Mapping[str, Any] | None) -> dict[str, BucketPolicy]:
    """Convert manifest-validated bucket mappings into :class:`BucketPolicy` objects."""
    if not raw:
        return {}
    return {
        name: BucketPolicy(
            capacity=int(spec["capacity"]),
            window_seconds=float(spec["window_seconds"]),
            refill_per_second=(
                float(spec["refill_per_second"])
                if spec.get("refill_per_second") is not None
                else None
            ),
        )
        for name, spec in raw.items()
    }


def _normalize_buckets(
    buckets: Mapping[str, BucketPolicy | Mapping[str, Any]],
) -> dict[str, BucketPolicy]:
    return {
        name: (
            spec
            if isinstance(spec, BucketPolicy)
            else BucketPolicy(
                capacity=int(spec["capacity"]),
                window_seconds=float(spec["window_seconds"]),
                refill_per_second=(
                    float(spec["refill_per_second"])
                    if spec.get("refill_per_second") is not None
                    else None
                ),
            )
        )
        for name, spec in buckets.items()
    }


class MemoryRateLimiter:
    """In-process token-bucket limiter implementing :class:`~ldk_core.ports.RateLimiter`."""

    name = "memory"

    def __init__(
        self,
        buckets: Mapping[str, BucketPolicy] | None = None,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._buckets: dict[str, BucketPolicy] = dict(buckets or {})
        self._clock = clock
        self._states: dict[tuple[str, str], _BucketState] = {}
        self._lock = threading.Lock()

    def configure_buckets(self, buckets: Mapping[str, BucketPolicy | Mapping[str, Any]]) -> None:
        """Replace the active bucket policies at runtime."""
        parsed = _normalize_buckets(buckets)
        with self._lock:
            self._buckets = parsed

    async def hit(self, bucket: str, key: str, *, cost: int = 1) -> RateLimitDecision:
        """Consume ``cost`` tokens from ``bucket`` for ``key`` if available."""
        if cost < 1:
            raise ValueError("cost must be at least 1")
        now = self._clock()
        with self._lock:
            policy = self._buckets.get(bucket)
            if policy is None:
                _log.warning("rate limit bucket not configured; allowing", bucket=bucket)
                return RateLimitDecision(allowed=True, limit=0, remaining=0)
            state_key = (bucket, key)
            state = self._states.get(state_key)
            if state is None:
                tokens = float(policy.capacity)
            else:
                elapsed = max(0.0, now - state.updated_at)
                tokens = min(float(policy.capacity), state.tokens + elapsed * policy.rate)

            if tokens >= cost:
                tokens -= cost
                self._states[state_key] = _BucketState(tokens=tokens, updated_at=now)
                return RateLimitDecision(
                    allowed=True,
                    limit=policy.capacity,
                    remaining=int(tokens),
                )

            self._states[state_key] = _BucketState(tokens=tokens, updated_at=now)
            retry_after = (cost - tokens) / policy.rate
            return RateLimitDecision(
                allowed=False,
                limit=policy.capacity,
                remaining=0,
                retry_after=retry_after,
            )

    async def clear(self, bucket: str, key: str) -> None:
        """Reset ``key`` in ``bucket`` back to full capacity."""
        with self._lock:
            self._states.pop((bucket, key), None)


class RedisRateLimiter:
    """Shared Redis token-bucket limiter implementing :class:`~ldk_core.ports.RateLimiter`."""

    name = "redis"

    def __init__(
        self,
        redis_url: str,
        *,
        buckets: Mapping[str, BucketPolicy] | None = None,
        key_prefix: str = "ldk:rl:",
        timeout_seconds: float = 0.5,
        client: Any = None,
    ) -> None:
        self._buckets: dict[str, BucketPolicy] = dict(buckets or {})
        self._key_prefix = key_prefix
        self._owns_client = client is None
        self._client: Any = (
            client
            if client is not None
            else Redis.from_url(
                redis_url,
                decode_responses=False,
                socket_connect_timeout=timeout_seconds,
                socket_timeout=timeout_seconds,
            )
        )
        self._script = self._client.register_script(TOKEN_BUCKET_LUA)
        self._lock = threading.Lock()

    def configure_buckets(self, buckets: Mapping[str, BucketPolicy | Mapping[str, Any]]) -> None:
        """Replace the active bucket policies at runtime."""
        parsed = _normalize_buckets(buckets)
        with self._lock:
            self._buckets = parsed

    async def hit(self, bucket: str, key: str, *, cost: int = 1) -> RateLimitDecision:
        """Atomically spend ``cost`` tokens in Redis, failing open if Redis is down."""
        if cost < 1:
            raise ValueError("cost must be at least 1")
        with self._lock:
            policy = self._buckets.get(bucket)
        if policy is None:
            _log.warning("rate limit bucket not configured; allowing", bucket=bucket)
            return RateLimitDecision(allowed=True, limit=0, remaining=0)

        redis_key = f"{self._key_prefix}{bucket}:{key}"
        try:
            raw = await self._script(
                keys=[redis_key],
                args=[policy.capacity, policy.rate, cost],
            )
            allowed = int(raw[0]) == 1
            remaining = max(0, int(raw[1])) if allowed else 0
            retry_after_raw = raw[2].decode() if isinstance(raw[2], bytes) else str(raw[2])
            retry_after = None if allowed else float(retry_after_raw)
            return RateLimitDecision(
                allowed=allowed,
                limit=policy.capacity,
                remaining=remaining,
                retry_after=retry_after,
            )
        except (RedisError, OSError, TimeoutError, ValueError, IndexError) as exc:
            _log.warning(
                "redis rate limiter unavailable; failing open",
                bucket=bucket,
                exception_type=type(exc).__name__,
            )
            return RateLimitDecision(
                allowed=True,
                limit=policy.capacity,
                remaining=policy.capacity,
            )

    async def clear(self, bucket: str, key: str) -> None:
        """Remove ``key`` from Redis so it refills immediately."""
        redis_key = f"{self._key_prefix}{bucket}:{key}"
        try:
            await self._client.delete(redis_key)
        except (RedisError, OSError, TimeoutError) as exc:
            _log.warning(
                "redis rate limiter clear failed",
                bucket=bucket,
                exception_type=type(exc).__name__,
            )

    async def aclose(self) -> None:
        """Close the Redis connection pool when owned by this limiter."""
        if self._owns_client:
            await self._client.aclose()
