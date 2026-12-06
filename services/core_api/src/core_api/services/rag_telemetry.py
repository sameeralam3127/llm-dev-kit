"""Metadata-only instrumentation for core-api retrieval and response stages."""

from __future__ import annotations

from asyncio import CancelledError
from collections.abc import Iterator
from contextlib import contextmanager
from time import perf_counter
from typing import Literal

from opentelemetry import metrics

from devkit_common.telemetry_stream import Outcome
from ldk_core.observability.telemetry import operation, safe_event, telemetry_enabled

RagStage = Literal[
    "authentication",
    "authorization",
    "validation",
    "embedding",
    "retrieval",
    "fusion",
    "citations",
    "prompt",
    "model",
    "provenance",
]

_meter = metrics.get_meter("core_api.rag")
_duration = _meter.create_histogram(
    "ldk.rag.stage.duration",
    unit="s",
    explicit_bucket_boundaries_advisory=(
        0.001,
        0.005,
        0.01,
        0.025,
        0.05,
        0.1,
        0.25,
        0.5,
        1,
        5,
        30,
        120,
        300,
    ),
)
_chunks = _meter.create_histogram(
    "ldk.rag.retrieved.chunks",
    unit="{chunk}",
    explicit_bucket_boundaries_advisory=(0, 1, 2, 3, 5, 10, 20, 50, 100),
)
_documents = _meter.create_histogram(
    "ldk.rag.retrieved.documents",
    unit="{document}",
    explicit_bucket_boundaries_advisory=(0, 1, 2, 3, 5, 10, 20, 50, 100),
)
_empty = _meter.create_counter("ldk.rag.retrieval.empty", unit="{request}")


@contextmanager
def rag_stage(stage: RagStage) -> Iterator[None]:
    """Trace and time a RAG stage without its input, output or exception details."""
    start = perf_counter()
    outcome: Outcome = "success"
    with operation(f"rag.{stage}", attributes={"ldk.rag.stage": stage}) as span:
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
            record_stage(stage, perf_counter() - start, outcome)


def record_stage(stage: RagStage, duration: float, outcome: Outcome) -> None:
    """Record a stage time, including streaming inference or a failed stage."""
    if not telemetry_enabled():
        return
    _duration.record(duration, {"ldk.rag.stage": stage, "ldk.outcome": outcome})
    if stage in {"embedding", "model", "retrieval", "provenance"} and outcome == "error":
        safe_event(
            "Operation failed",
            {"ldk.operation": f"rag.{stage}", "ldk.outcome": outcome},
            error=True,
        )


def record_retrieval(*, chunks: int, documents: int) -> None:
    """Count fused context chunks and distinct documents without labeling IDs."""
    if not telemetry_enabled():
        return
    _chunks.record(chunks)
    _documents.record(documents)
    if chunks == 0:
        _empty.add(1)
