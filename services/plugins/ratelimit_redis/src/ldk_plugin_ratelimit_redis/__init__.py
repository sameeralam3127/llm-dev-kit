"""llm-dev-kit plugins: token-bucket rate limiters.

Provides ``rate_limiter.redis`` and ``rate_limiter.memory``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ldk_core.plugins import Plugin, load_manifest
from ldk_plugin_ratelimit_redis.limiter import (
    TOKEN_BUCKET_LUA,
    BucketPolicy,
    MemoryRateLimiter,
    RedisRateLimiter,
    parse_buckets,
)


def _redis(config: Mapping[str, Any]) -> RedisRateLimiter:
    return RedisRateLimiter(
        redis_url=config["redis_url"],
        buckets=parse_buckets(config.get("buckets")),
        key_prefix=config.get("key_prefix", "ldk:rl:"),
        timeout_seconds=float(config.get("timeout_seconds", 0.5)),
    )


def _memory(config: Mapping[str, Any]) -> MemoryRateLimiter:
    return MemoryRateLimiter(buckets=parse_buckets(config.get("buckets")))


redis_plugin = Plugin(load_manifest(__name__, "manifests/rate_limiter.redis.json"), _redis)
memory_plugin = Plugin(load_manifest(__name__, "manifests/rate_limiter.memory.json"), _memory)

__all__ = [
    "TOKEN_BUCKET_LUA",
    "BucketPolicy",
    "MemoryRateLimiter",
    "RedisRateLimiter",
    "memory_plugin",
    "parse_buckets",
    "redis_plugin",
]
