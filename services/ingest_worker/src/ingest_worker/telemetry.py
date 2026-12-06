"""Ingestion counters, timings, and a replica-independent queue snapshot."""

from __future__ import annotations

from asyncio import CancelledError
from collections.abc import Iterator
from contextlib import contextmanager
from time import perf_counter
from typing import Literal

from opentelemetry import metrics, trace
from opentelemetry.trace import Link

from ldk_core.observability.telemetry import extract_trace_context, operation, telemetry_enabled

Stage = Literal["download", "parse", "chunk", "embed", "index"]
Outcome = Literal["succeeded", "retrying", "failed", "lease_lost"]

_meter = metrics.get_meter("ingest_worker")
_buckets = (0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600)
_jobs = _meter.create_counter("ldk.ingestion.jobs", unit="{job}")
_job_duration = _meter.create_histogram(
    "ldk.ingestion.job.duration", unit="s", explicit_bucket_boundaries_advisory=_buckets
)
_job_age = _meter.create_histogram(
    "ldk.ingestion.job.age", unit="s", explicit_bucket_boundaries_advisory=_buckets
)
_retries = _meter.create_counter("ldk.ingestion.retries", unit="{job}")
_queue_depth = _meter.create_gauge("ldk.ingestion.queue.depth", unit="{job}")
_stage_duration = _meter.create_histogram(
    "ldk.ingestion.stage.duration", unit="s", explicit_bucket_boundaries_advisory=_buckets
)


def job_link(traceparent: str | None) -> tuple[Link, ...]:
    """Link to the upload without propagating baggage or parenting retries on it."""
    context = trace.get_current_span(extract_trace_context(traceparent)).get_span_context()
    return (Link(context),) if context.is_valid else ()


def record_claim(*, age_seconds: float | None, attempts: int) -> None:
    """Record time since enqueue and whether this is a retry attempt."""
    if not telemetry_enabled():
        return
    if age_seconds is not None:
        _job_age.record(max(0, age_seconds))
    if attempts > 1:
        _retries.add(1)


def record_job(seconds: float, outcome: Outcome) -> None:
    """Count and time one job attempt after its outcome is known."""
    if not telemetry_enabled():
        return
    attributes = {"ldk.outcome": outcome}
    _jobs.add(1, attributes)
    _job_duration.record(seconds, attributes)


def record_queue_depth(*, queued: int, running: int) -> None:
    """Observe shared PostgreSQL queue totals, including zero."""
    if not telemetry_enabled():
        return
    _queue_depth.set(queued, {"ldk.ingestion.state": "queued"})
    _queue_depth.set(running, {"ldk.ingestion.state": "running"})


@contextmanager
def ingestion_stage(stage: Stage) -> Iterator[None]:
    """Time one stage without recording inputs, outputs or exception messages."""
    started = perf_counter()
    outcome = "success"
    with operation(f"ingestion.{stage}", attributes={"ldk.ingestion.stage": stage}) as span:
        try:
            yield
        except CancelledError:
            outcome = "cancelled"
            raise
        except BaseException:
            outcome = "error"
            raise
        finally:
            span.set_attribute("ldk.outcome", outcome)
            if telemetry_enabled():
                _stage_duration.record(
                    perf_counter() - started, {"ldk.ingestion.stage": stage, "ldk.outcome": outcome}
                )
