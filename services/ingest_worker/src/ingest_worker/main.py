"""The worker process: wire the ports, then loop over due jobs.

Run several replicas for more throughput: ``SKIP LOCKED`` makes them share the
queue without ever taking the same job.
"""

from __future__ import annotations

import asyncio
import contextlib
import signal
import tempfile
from pathlib import Path
from time import monotonic

from psycopg_pool import AsyncConnectionPool

from core_api.adapters.gateway import GatewayEmbedder
from core_api.adapters.postgres import PostgresStore
from core_api.adapters.privileges import refuse_owner_role
from ingest_worker.config import Settings
from ingest_worker.pipeline import process_next
from ingest_worker.telemetry import record_queue_depth
from ldk_core.config import load_settings
from ldk_core.observability import configure_logging, get_logger
from ldk_core.observability.telemetry import initialize_telemetry, telemetry_enabled
from ldk_core.plugins import CHUNKER, LOADER, PluginKind, PluginRegistry

#: Which plugins fill the Parser and Chunker ports.
LOADER_PLUGIN = "pdf"
CHUNKER_PLUGIN = "fixed"
LOADER_PLUGINS = ("pdf", "docx")
CHUNKER_PLUGINS = ("fixed", "recursive")

_log = get_logger(__name__)


async def run(settings: Settings, stop: asyncio.Event) -> None:
    """Process jobs until ``stop`` is set."""
    registry = PluginRegistry()
    registry.load_entry_points()
    for name in LOADER_PLUGINS:
        registry.configure(PluginKind.LOADER, name, {})
    for name in CHUNKER_PLUGINS:
        registry.configure(PluginKind.CHUNKER, name, {"size": 500, "overlap": 50})
    loaders = {name: registry.get(LOADER, name) for name in LOADER_PLUGINS}
    chunkers = {name: registry.get(CHUNKER, name) for name in CHUNKER_PLUGINS}
    loader = loaders[LOADER_PLUGIN]
    chunker = chunkers[CHUNKER_PLUGIN]
    embedder = GatewayEmbedder(
        settings.model_gateway_url,
        settings.model_gateway_token.get_secret_value(),
        model=settings.embed_model,
        dimension=settings.embed_dimension,
    )

    async with AsyncConnectionPool(settings.database_url, min_size=1, max_size=4) as pool:
        await refuse_owner_role(pool, service="ingest-worker")
        store = PostgresStore(pool)
        _log.info("worker started", worker=settings.worker_id)
        next_snapshot = 0.0
        heartbeat = Path(tempfile.gettempdir()) / "ingest-worker-alive"
        try:
            while not stop.is_set():
                heartbeat.touch()
                if telemetry_enabled() and monotonic() >= next_snapshot:
                    next_snapshot = monotonic() + 30
                    await _sample_queue_depth(store)
                if reclaimed := await store.reclaim_expired(settings.lease_seconds):
                    _log.warning("requeued abandoned jobs", count=reclaimed)
                outcome = await process_next(
                    queue=store,
                    store=store,
                    loader=loader,
                    chunker=chunker,
                    loaders=loaders,
                    chunkers=chunkers,
                    embedder=embedder,
                    worker_id=settings.worker_id,
                    batch_size=settings.embed_batch_size,
                )
                if outcome is None:
                    # Nothing due: wait, but wake at once on shutdown.
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(stop.wait(), timeout=settings.poll_seconds)
        finally:
            await embedder.aclose()
            await registry.aclose()
            _log.info("worker stopped", worker=settings.worker_id)


async def _sample_queue_depth(store: PostgresStore) -> None:
    try:
        async with asyncio.timeout(1):
            queued, running = await store.queue_depth()
    except Exception:  # noqa: BLE001 - optional telemetry must not stop the queue
        _log.warning("unable to sample ingestion queue depth")
    else:
        record_queue_depth(queued=queued, running=running)


def main() -> None:
    """Entry point: ``python -m ingest_worker.main``. Stops cleanly on SIGTERM."""
    settings = load_settings(Settings)
    configure_logging(service="ingest-worker", level=settings.log_level, fmt=settings.log_format)
    initialize_telemetry("ingest-worker")

    async def _main() -> None:
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, stop.set)
        await run(settings, stop)

    asyncio.run(_main())


if __name__ == "__main__":
    main()
