"""Runtime-configurable rate limiting for ``chat``, ``ingest``, and ``auth``."""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from opentelemetry import metrics

from core_api.ports.stores import AuditEvent, AuditSink, RateLimitRule, RateLimitStore
from ldk_core.errors import ErrorCode, ServiceError, bad_request
from ldk_core.observability import get_logger
from ldk_core.observability.telemetry import telemetry_enabled
from ldk_core.ports import RateLimiter

BucketName = Literal["chat", "ingest", "auth"]
VALID_BUCKETS: tuple[BucketName, ...] = ("chat", "ingest", "auth")
_BUCKET_MAP: dict[str, BucketName] = {name: name for name in VALID_BUCKETS}

_log = get_logger(__name__)
_rate_rejections = metrics.get_meter("core_api.rate_limit").create_counter(
    "ldk.rate_limit.rejections", unit="{request}"
)


@dataclass(frozen=True, slots=True)
class BucketPolicy:
    """Capacity and refill window for one rate-limit bucket."""

    capacity: int
    window_seconds: int


class RateLimitService:
    """Enforce per-user and per-IP token-bucket limits with runtime overrides."""

    def __init__(
        self,
        *,
        limiter: RateLimiter,
        defaults: Mapping[BucketName, BucketPolicy],
        store: RateLimitStore | None = None,
        audit: AuditSink | None = None,
        refresh_interval_seconds: float = 5.0,
    ) -> None:
        self._limiter = limiter
        self._defaults: dict[BucketName, BucketPolicy] = dict(defaults)
        self._effective: dict[BucketName, BucketPolicy] = dict(defaults)
        self._store = store
        self._audit = audit
        self._refresh_interval = refresh_interval_seconds
        self._last_refresh = 0.0
        self._apply_policies()

    def _apply_policies(self) -> None:
        configure = getattr(self._limiter, "configure_buckets", None)
        if callable(configure):
            configure(
                {
                    name: {"capacity": p.capacity, "window_seconds": p.window_seconds}
                    for name, p in self._effective.items()
                }
            )

    async def _refresh_if_stale(self, *, force: bool = False) -> None:
        if self._store is None:
            return
        now = time.monotonic()
        if not force and (now - self._last_refresh) < self._refresh_interval:
            return
        try:
            overrides = await self._store.rate_limits()
        except Exception as exc:  # noqa: BLE001 - fail open on transient DB errors
            _log.warning(
                "could not refresh runtime rate limits",
                exception_type=type(exc).__name__,
            )
            self._last_refresh = now
            return
        merged: dict[BucketName, BucketPolicy] = dict(self._defaults)
        for row in overrides:
            bucket_name = _BUCKET_MAP.get(row.bucket)
            if bucket_name is not None:
                merged[bucket_name] = BucketPolicy(
                    capacity=row.capacity,
                    window_seconds=row.window_seconds,
                )
        self._effective = merged
        self._last_refresh = now
        self._apply_policies()

    async def list_rules(self) -> list[RateLimitRule]:
        """Return the effective limit policies for ``chat``, ``ingest``, and ``auth``."""
        await self._refresh_if_stale(force=True)
        return [
            RateLimitRule(
                bucket=name,
                capacity=self._effective[name].capacity,
                window_seconds=round(self._effective[name].window_seconds),
            )
            for name in VALID_BUCKETS
        ]

    async def update_rules(
        self,
        updates: Mapping[str, tuple[int, int]],
        *,
        actor: str,
        request_id: str | None = None,
    ) -> list[RateLimitRule]:
        """Persist updated bucket limits and apply them immediately."""
        if not updates:
            raise bad_request("Provide at least one rate-limit bucket to update")
        validated: dict[BucketName, tuple[int, int]] = {}
        for name, (capacity, window_seconds) in updates.items():
            bucket_name = _BUCKET_MAP.get(name)
            if bucket_name is None:
                raise bad_request(f"Unknown rate-limit bucket '{name}'")
            if capacity < 1 or window_seconds < 1:
                raise bad_request("Rate-limit capacity and window_seconds must be positive")
            validated[bucket_name] = (int(capacity), int(window_seconds))

        for bucket_name, (capacity, window_seconds) in validated.items():
            if self._store is not None:
                await self._store.upsert_rate_limit(
                    bucket_name, capacity=capacity, window_seconds=window_seconds
                )
            self._effective[bucket_name] = BucketPolicy(
                capacity=capacity, window_seconds=window_seconds
            )
        self._last_refresh = time.monotonic()
        self._apply_policies()

        if self._audit is not None:
            await self._audit.record(
                AuditEvent(
                    actor=actor,
                    action="rate_limit.updated",
                    resource="rate_limits",
                    request_id=request_id,
                    detail={
                        name: {"limit": cap, "window_seconds": win}
                        for name, (cap, win) in validated.items()
                    },
                )
            )
        return [
            RateLimitRule(
                bucket=name,
                capacity=self._effective[name].capacity,
                window_seconds=round(self._effective[name].window_seconds),
            )
            for name in VALID_BUCKETS
        ]

    async def check(
        self,
        bucket: BucketName,
        *,
        user_id: str | None = None,
        client_ip: str | None = None,
    ) -> None:
        """Consume one token for each applicable identity (IP and user).

        Raises:
            ServiceError: ``rate_limited`` (429) with ``Retry-After`` when any
                bucket is exhausted.
        """
        await self._refresh_if_stale()
        keys: list[str] = []
        if client_ip:
            keys.append(f"ip:{client_ip}")
        if user_id:
            keys.append(f"user:{user_id}")
        if not keys:
            return

        for key in keys:
            decision = await self._limiter.hit(bucket, key)
            if not decision.allowed:
                if telemetry_enabled():
                    _rate_rejections.add(1, {"ldk.rate_limit.scope": bucket})
                retry_after = max(1, math.ceil(decision.retry_after or 1.0))
                raise ServiceError(
                    ErrorCode.RATE_LIMITED,
                    f"Rate limit exceeded for {bucket}. Try again in {retry_after}s.",
                    headers={"Retry-After": str(retry_after)},
                )
