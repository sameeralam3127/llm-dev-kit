import asyncio
from types import SimpleNamespace

import httpx
import pytest
from opentelemetry import trace
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from devkit_common.streaming import ClosingStreamingResponse
from ldk_core.errors import ServiceError
from ldk_core.observability import genai
from ldk_core.ports import ChatMessage, CompletionRequest
from ldk_plugin_litellm import provider as cloud
from ldk_plugin_ollama import OllamaEmbedder, OllamaProvider

_SENTINEL = "private_fixture_984"
_HOST = "http://ollama.test:11434"


@pytest.fixture
def signals(monkeypatch: pytest.MonkeyPatch):
    span_exporter = InMemorySpanExporter()
    tracer_provider = TracerProvider()
    tracer_provider.add_span_processor(SimpleSpanProcessor(span_exporter))
    tracer = tracer_provider.get_tracer(__name__)
    reader = InMemoryMetricReader()
    meter_provider = MeterProvider(metric_readers=[reader])
    meter = meter_provider.get_meter(__name__)
    monkeypatch.setattr(genai, "telemetry_enabled", lambda: True)
    monkeypatch.setattr(genai, "_TRACER", tracer)
    for attribute, metric_name in (
        ("_DURATION", "gen_ai.client.operation.duration"),
        ("_USAGE", "gen_ai.client.token.usage"),
        ("_FIRST_TOKEN", "ldk.gen_ai.client.time_to_first_token"),
        ("_THROUGHPUT", "ldk.gen_ai.client.output_token_throughput"),
    ):
        monkeypatch.setattr(genai, attribute, meter.create_histogram(metric_name))
    yield tracer, span_exporter, reader
    tracer_provider.shutdown()
    meter_provider.shutdown()


def _points(reader, name):
    data = reader.get_metrics_data()
    if data is None:
        return []
    return [
        point
        for resource in data.resource_metrics
        for scope in resource.scope_metrics
        for metric in scope.metrics
        if metric.name == name
        for point in metric.data.data_points
    ]


def _request(model: str = "llama3.1") -> CompletionRequest:
    return CompletionRequest(
        model, [ChatMessage("user", _SENTINEL)], api_key=_SENTINEL, extra={"private": _SENTINEL}
    )


def _make_ollama(*lines: str) -> OllamaProvider:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="\n".join(lines))

    return OllamaProvider(_HOST, transport=httpx.MockTransport(handler))


def test_stream_span_finishes_once_with_reported_usage_and_parent(signals) -> None:
    tracer, exporter, reader = signals
    provider = _make_ollama(
        '{"response":"private_fixture_984","done":false}',
        '{"response":"b","done":false}',
        '{"model":"llama3.1:latest","done":true,"prompt_eval_count":9,"eval_count":4,'
        '"eval_duration":2000000000}',
    )

    async def run() -> None:
        with tracer.start_as_current_span("upstream") as parent, genai.observe_provider_calls():
            stream = provider.stream(_request())
            assert await anext(stream) == _SENTINEL
            assert trace.get_current_span() is parent
            assert exporter.get_finished_spans() == ()
            assert [item async for item in stream] == ["b"]
        await provider.aclose()

    asyncio.run(run())
    assert len(exporter.get_finished_spans()) == 2
    span, parent = exporter.get_finished_spans()
    assert span.parent.span_id == parent.context.span_id
    assert span.name == "text_completion llama3.1"
    assert span.attributes["gen_ai.response.model"] == "llama3.1:latest"
    assert span.attributes["ldk.inference.outcome"] == "success"
    usage = _points(reader, "gen_ai.client.token.usage")
    assert {p.attributes["gen_ai.token.type"]: (p.count, p.sum) for p in usage} == {
        "input": (1, 9),
        "output": (1, 4),
    }
    assert _points(reader, "ldk.gen_ai.client.time_to_first_token")[0].count == 1
    assert _points(reader, "ldk.gen_ai.client.output_token_throughput")[0].sum == 2.0
    assert _SENTINEL not in span.to_json() + repr(reader.get_metrics_data())


def test_downstream_send_failure_closes_provider_immediately(signals) -> None:
    _, exporter, reader = signals
    provider = _make_ollama('{"response":"partial","done":false}', '{"done":true,"eval_count":1}')

    async def run() -> None:
        stream = provider.stream(_request(_SENTINEL))
        response = ClosingStreamingResponse(stream, media_type="text/event-stream", headers={})

        async def disconnect(message) -> None:
            if message["type"] == "http.response.body":
                raise OSError("client disconnected")

        with genai.observe_provider_calls(), pytest.raises(OSError, match="client disconnected"):
            await response.stream_response(disconnect)
        await provider.aclose()

    asyncio.run(run())
    (span,) = exporter.get_finished_spans()
    assert span.name == "text_completion other"
    assert span.attributes["error.type"] == "cancelled"
    assert span.status.status_code == trace.StatusCode.ERROR
    assert not _points(reader, "gen_ai.client.token.usage")


def test_task_cancellation_before_first_token_finishes_span(signals) -> None:
    _, exporter, reader = signals

    async def run() -> None:
        ready = asyncio.Event()

        class PausedBody(httpx.AsyncByteStream):
            async def __aiter__(self):
                ready.set()
                await asyncio.Future()
                yield b""

        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, stream=PausedBody())

        provider = OllamaProvider(_HOST, transport=httpx.MockTransport(handler))
        with genai.observe_provider_calls():
            task = asyncio.create_task(anext(provider.stream(_request())))
            await ready.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        await provider.aclose()

    asyncio.run(run())
    (span,) = exporter.get_finished_spans()
    assert span.attributes["ldk.inference.outcome"] == "cancelled"
    assert not _points(reader, "ldk.gen_ai.client.time_to_first_token")
    assert not _points(reader, "gen_ai.client.token.usage")


@pytest.mark.parametrize(
    ("lines", "outcome", "raises"),
    [
        (('{"response":"part","done":false}',), "incomplete", False),
        (('{"error":"private_fixture_984"}',), "error", True),
    ],
)
def test_stream_terminal_failure_without_secret(signals, lines, outcome, raises) -> None:
    _, exporter, reader = signals
    provider = _make_ollama(*lines)

    async def run() -> None:
        with genai.observe_provider_calls():
            try:
                _ = [item async for item in provider.stream(_request())]
            except ServiceError:
                assert raises
            else:
                assert not raises
        await provider.aclose()

    asyncio.run(run())
    (span,) = exporter.get_finished_spans()
    assert span.attributes["ldk.inference.outcome"] == outcome
    assert not span.events
    assert _SENTINEL not in repr(span.attributes)
    assert not _points(reader, "gen_ai.client.token.usage")


def test_timeout_and_disabled_gateway_context(signals) -> None:
    _, exporter, reader = signals

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout(_SENTINEL, request=request)

    provider = OllamaProvider(_HOST, transport=httpx.MockTransport(handler))

    async def run() -> None:
        with pytest.raises(ServiceError):
            await provider.complete(_request())
        assert not exporter.get_finished_spans()
        with genai.observe_provider_calls(), pytest.raises(ServiceError):
            await provider.complete(_request())
        await provider.aclose()

    asyncio.run(run())
    (span,) = exporter.get_finished_spans()
    assert span.attributes["ldk.inference.outcome"] == "timeout"
    assert span.attributes["error.type"] == "timeout"
    assert not span.events
    assert not _points(reader, "gen_ai.client.token.usage")


def test_embedder_measures_only_provider_input_tokens(signals) -> None:
    _, exporter, reader = signals

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"model": "nomic-embed-text", "embeddings": [[0.1]], "prompt_eval_count": 12}
        )

    embedder = OllamaEmbedder(_HOST, dimension=1, transport=httpx.MockTransport(handler))

    async def run() -> None:
        with genai.observe_provider_calls():
            assert await embedder.embed([_SENTINEL]) == [[0.1]]
        await embedder.aclose()

    asyncio.run(run())
    (span,) = exporter.get_finished_spans()
    assert span.name == "embeddings nomic-embed-text"
    (point,) = _points(reader, "gen_ai.client.token.usage")
    assert point.attributes["gen_ai.token.type"] == "input"
    assert point.count == 1
    assert point.sum == 12


def test_litellm_stream_declines_synthesized_usage(
    signals, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, exporter, reader = signals
    calls = []

    class FakeStream:
        def __init__(self) -> None:
            self.chunks = [
                SimpleNamespace(usage={"prompt_tokens": 8, "completion_tokens": 1}),
                SimpleNamespace(usage={"prompt_tokens": 0, "completion_tokens": 2}),
            ]
            self.output = iter(
                (
                    SimpleNamespace(
                        model="gpt-4o-2024-08-06",
                        choices=[
                            SimpleNamespace(
                                delta=SimpleNamespace(content="a"), finish_reason="stop"
                            )
                        ],
                    ),
                    SimpleNamespace(
                        choices=[], usage={"prompt_tokens": 999, "completion_tokens": 999}
                    ),
                )
            )

        async def __anext__(self):
            chunk = next(self.output, None)
            if chunk is None:
                raise StopAsyncIteration
            return chunk

    async def completion(**kwargs):
        calls.append(kwargs)
        return FakeStream()

    monkeypatch.setattr(cloud.litellm, "acompletion", completion)
    provider = cloud.LiteLLMProvider("openai", _SENTINEL)

    async def run() -> None:
        with genai.observe_provider_calls():
            assert [item async for item in provider.stream(_request("gpt-4o"))] == ["a"]

    asyncio.run(run())
    assert calls[0]["stream_options"] == {"include_usage": True}
    (span,) = exporter.get_finished_spans()
    assert span.attributes["ldk.inference.route"] == "cloud"
    assert span.attributes["gen_ai.response.model"] == "gpt-4o-2024-08-06"
    usage = _points(reader, "gen_ai.client.token.usage")
    assert {p.attributes["gen_ai.token.type"]: p.sum for p in usage} == {"input": 8, "output": 2}
    assert not _points(reader, "ldk.gen_ai.client.output_token_throughput")
