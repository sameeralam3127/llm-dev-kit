"""RAG lifecycle and asynchronous ingestion handoff, without external services."""

import asyncio
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from core_api_helpers import FakeEmbedder
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from core_api.domain.access import Access
from core_api.ports.jobs import Job
from core_api.ports.models import Delta, Done
from core_api.services import rag_telemetry
from core_api.services.chat import Answered, ChatService
from devkit_common import telemetry_stream
from ingest_worker import pipeline
from ldk_core.observability import telemetry


@pytest.fixture
def in_memory_spans(monkeypatch):
    provider = TracerProvider()
    exporter = InMemorySpanExporter()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    tracer = provider.get_tracer("test")
    monkeypatch.setattr(telemetry, "_initialized", True)
    monkeypatch.setattr(telemetry, "_tracer", tracer)
    monkeypatch.setattr(telemetry_stream, "_tracer", tracer)
    return exporter


@pytest.mark.parametrize("outcome", ["success", "cancelled", "error"])
def test_rag_model_span_finishes_with_stream_and_excludes_content(
    in_memory_spans, monkeypatch, outcome
):
    reader = InMemoryMetricReader()
    provider = MeterProvider(metric_readers=[reader])
    meter = provider.get_meter("test")
    monkeypatch.setattr(
        rag_telemetry, "_duration", meter.create_histogram("ldk.rag.stage.duration", unit="s")
    )
    monkeypatch.setattr(rag_telemetry, "_empty", meter.create_counter("ldk.rag.retrieval.empty"))
    closed = False

    class Model:
        async def stream_chat(self, *_args, **_kwargs):
            nonlocal closed
            try:
                yield Delta("private-answer")
                if outcome == "error":
                    raise ValueError("private-credential-from-upstream")
                yield Done(model="test-model")
            finally:
                closed = True

    store = AsyncMock()
    store.search.return_value = ([], [])
    chat = ChatService(
        index=store,
        embedder=FakeEmbedder(),
        models=Model(),
        provenance=store,
        default_model="test-model",
    )
    access = Access("private-user", uuid4(), "owner", frozenset({"chat"}), "session")

    async def run():
        prepared = await chat.prepare(
            access,
            history=[],
            question="private-prompt",
            model=None,
            external_id=None,
            request_id=None,
        )
        stream = chat.stream(prepared)
        assert await anext(stream) == Delta("private-answer")
        assert not any(s.name == "rag.model" for s in in_memory_spans.get_finished_spans())
        if outcome == "cancelled":
            await stream.aclose()
        elif outcome == "error":
            with pytest.raises(ValueError, match="private-credential"):
                await anext(stream)
        else:
            assert isinstance(await anext(stream), Answered)
            await stream.aclose()

    asyncio.run(run())
    assert closed
    spans = in_memory_spans.get_finished_spans()
    model_spans = [span for span in spans if span.name == "rag.model"]
    assert len(model_spans) == 1
    assert model_spans[0].attributes["ldk.outcome"] == outcome
    assert "private" not in str([(span.attributes, span.events) for span in spans])
    if outcome == "success":
        store.record_exchange.assert_awaited_once()
    else:
        store.record_exchange.assert_not_awaited()
    data = reader.get_metrics_data()
    all_metrics = data.resource_metrics[0].scope_metrics[0].metrics
    duration = next(metric for metric in all_metrics if metric.name == "ldk.rag.stage.duration")
    assert any(
        point.attributes == {"ldk.rag.stage": "model", "ldk.outcome": outcome} and point.count == 1
        for point in duration.data.data_points
    )
    empty = next(metric for metric in all_metrics if metric.name == "ldk.rag.retrieval.empty")
    assert empty.data.data_points[0].value == 1


def test_worker_trace_links_to_upload_without_job_metadata(in_memory_spans, monkeypatch):
    monkeypatch.setattr(pipeline, "_index", AsyncMock(return_value=[]))
    job = Job(
        id=7,
        document_id=uuid4(),
        workspace_id=uuid4(),
        attempts=2,
        max_attempts=3,
        locked_by="private-worker",
        created_at=datetime.now(UTC),
        traceparent="00-abc12300000000000000000000000001-abc1230000000001-01",
    )
    queue = AsyncMock()
    queue.claim.return_value = job
    store = AsyncMock()
    store.replace_chunks.return_value = True
    result = asyncio.run(
        pipeline.process_next(
            queue=queue,
            store=store,
            loader=None,
            chunker=None,
            embedder=FakeEmbedder(),
            worker_id="private-worker",
        )
    )
    assert result == "succeeded"
    spans = in_memory_spans.get_finished_spans()
    root = next(span for span in spans if span.name == "ingestion.process")
    assert root.parent is None
    (link,) = root.links
    assert link.context.trace_id == int("abc12300000000000000000000000001", 16)
    assert link.context.span_id == int("abc1230000000001", 16)
    assert not link.attributes
    assert root.attributes == {"ldk.outcome": "succeeded"}
