import hashlib
import json
from typing import cast

from redis.asyncio import Redis

from ldk_core.observability import get_logger

logger = get_logger(__name__)

CHAT_PREFIX = "chat:"
REVISION_KEY = CHAT_PREFIX + "rev"
COLLECTION_REVISION_PREFIX = CHAT_PREFIX + "rev:"
"""Counters of document-set revisions. They live under the chat prefix but are
not answers: clear() and stats() skip them, so a clear never resets them."""
DEFAULT_USER_SCOPE = "global"


def _normalize_scope(user_scope: str | None) -> str:
    if user_scope is None:
        return DEFAULT_USER_SCOPE
    cleaned = user_scope.strip()
    return cleaned or DEFAULT_USER_SCOPE


def _hash_token(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


def _scope_token(user_scope: str | None) -> str:
    """Hash arbitrary user scopes so colons or special characters cannot collide."""
    return _hash_token(_normalize_scope(user_scope))


def _version_token(collection_version: str | int | None) -> str:
    if collection_version is None:
        return "0"
    if isinstance(collection_version, int) and not isinstance(collection_version, bool):
        return str(collection_version)
    cleaned = str(collection_version).strip()
    if not cleaned:
        return "0"
    return f"v{_hash_token(cleaned)}"


def _is_revision_key(key: str) -> bool:
    return key == REVISION_KEY or key.startswith(COLLECTION_REVISION_PREFIX)


def make_key(
    prompt: str,
    model: str | None = None,
    revision: int = 0,
    *,
    user_scope: str = DEFAULT_USER_SCOPE,
    collection_version: str | int | None = None,
) -> str:
    """Build a collision-free, user- and version-scoped cache key.

    Format: ``chat:{rev}:{collection_version}:{user_scope_hash}:{sha256}``.
    """
    normalized_scope = _normalize_scope(user_scope)
    normalized_version: str | int | None = collection_version
    if isinstance(collection_version, str):
        normalized_version = collection_version.strip() or None
    elif isinstance(collection_version, bool):
        normalized_version = str(collection_version)

    version_tok = _version_token(normalized_version)
    scope_tok = _scope_token(normalized_scope)
    payload = json.dumps(
        [normalized_scope, normalized_version, model, prompt.strip()],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return f"{CHAT_PREFIX}{revision}:{version_tok}:{scope_tok}:{digest}"


class ChatCache:
    """Redis-backed response cache.

    Best-effort by design: every Redis failure degrades to a cache miss or a
    no-op instead of failing the chat, and is logged as a warning.

    Keys are namespaced under "chat:" so clearing the chat cache never touches
    other tenants of the Redis instance (e.g. the GitHub sync worker's keys).

    Every key also carries the document-set revision, optional collection
    version, and hashed user scope
    (``"chat:{rev}:{collection_version}:{user_scope_hash}:{sha256}"``).
    Ingesting or clearing documents bumps the revision, which orphans every
    older answer at once (they expire by TTL), whoever made the change.

    In-flight answers: a caller reads revision() once when the question
    starts and passes it to get() and set(). An answer generated across an
    ingest is therefore stored under the old revision, which nobody reads
    again, and can never be served as an answer about the new documents.
    Called without a revision, get() and set() read it themselves.
    """

    def __init__(self, redis_url: str, ttl: int) -> None:
        self.client = Redis.from_url(redis_url, decode_responses=True)
        self.ttl = ttl

    def _revision_key(self, collection: str | None = None) -> str:
        if collection is None:
            return REVISION_KEY
        return f"{COLLECTION_REVISION_PREFIX}{_hash_token(collection.strip())}"

    async def revision(self, collection: str | None = None) -> int | None:
        """The current document-set revision, or None if Redis is unavailable."""
        try:
            value = await self.client.get(self._revision_key(collection))
            return int(value) if value else 0
        except Exception as exc:  # noqa: BLE001 - never fail a chat over the cache
            _warn("revision", exc)
            return None

    async def bump_revision(self, collection: str | None = None) -> None:
        try:
            await self.client.incr(self._revision_key(collection))
        except Exception as exc:  # noqa: BLE001 - never fail an upload over the cache
            _warn("bump_revision", exc)

    async def get(
        self,
        prompt: str,
        model: str | None = None,
        *,
        revision: int | None = None,
        user_scope: str = DEFAULT_USER_SCOPE,
        collection_version: str | int | None = None,
    ) -> str | None:
        if revision is None:
            revision = await self.revision()
        if revision is None:
            return None
        key = make_key(
            prompt,
            model,
            revision,
            user_scope=user_scope,
            collection_version=collection_version,
        )
        try:
            # decode_responses=True, so redis returns str, not bytes
            return cast(str | None, await self.client.get(key))
        except Exception as exc:  # noqa: BLE001 - never fail a chat over the cache
            _warn("get", exc)
            return None

    async def set(
        self,
        prompt: str,
        model: str | None,
        value: str,
        *,
        revision: int | None = None,
        user_scope: str = DEFAULT_USER_SCOPE,
        collection_version: str | int | None = None,
    ) -> None:
        if revision is None:
            revision = await self.revision()
        if revision is None:
            return
        key = make_key(
            prompt,
            model,
            revision,
            user_scope=user_scope,
            collection_version=collection_version,
        )
        try:
            await self.client.setex(key, self.ttl, value)
        except Exception as exc:  # noqa: BLE001 - never fail a chat over the cache
            _warn("set", exc)

    async def clear(self) -> int:
        cleared = 0
        try:
            async for key in self.client.scan_iter(match=CHAT_PREFIX + "*"):
                if _is_revision_key(key):
                    continue
                await self.client.delete(key)
                cleared += 1
        except Exception as exc:  # noqa: BLE001 - report what was cleared so far
            _warn("clear", exc)
        return cleared

    async def stats(self) -> dict:
        try:
            keys = 0
            async for key in self.client.scan_iter(match=CHAT_PREFIX + "*"):
                if not _is_revision_key(key):
                    keys += 1
            return {"status": "connected", "keys": keys}
        except Exception as exc:  # noqa: BLE001 - stats report "offline" rather than fail
            _warn("stats", exc)
            return {"status": "offline", "keys": 0}

    async def close(self) -> None:
        await self.client.aclose()


def _warn(operation: str, exc: Exception) -> None:
    logger.warning("cache unavailable", operation=operation, exception_type=type(exc).__name__)
