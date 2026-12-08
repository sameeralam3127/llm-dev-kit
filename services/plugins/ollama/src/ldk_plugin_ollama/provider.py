"""Ollama as an :class:`~ldk_core.ports.LLMProvider`."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
from typing import Any

import httpx

from ldk_core.egress import is_ollama_cloud
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.observability.genai import InferenceObservation
from ldk_core.ports import CompletionRequest

DEFAULT_OPTIONS: dict[str, Any] = {"temperature": 0.7, "num_predict": 1024}
"""Ollama options applied unless the request overrides them."""

# Fixed public identifiers are safe both in spans and as bounded metric labels.
_TELEMETRY_MODELS = frozenset(
    {"llama3.1", "llama3.2", "gemma3", "gemma4", "qwen3", "qwen3.5", "mistral", "deepseek-r1"}
)


class OllamaProvider:
    """Chat completions from a local Ollama server.

    A request holding exactly one user message goes to ``/api/generate`` with
    that message as the prompt, which is what the rag-service sends and how
    this provider has always behaved. Anything else (a system message, a
    conversation) goes to ``/api/chat``, where Ollama applies the model's
    chat template.

    Args:
        host: Ollama base URL.
        timeout_seconds: Per-request timeout.
        transport: Replaces the network transport; for tests.
    """

    name = "ollama"

    def __init__(
        self,
        host: str,
        *,
        timeout_seconds: float = 120,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.host = host.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self.host, timeout=timeout_seconds, transport=transport
        )

    async def list_models(self) -> list[str]:
        """Return the models installed in Ollama (``/api/tags``)."""
        try:
            res = await self._client.get("/api/tags")
            res.raise_for_status()
        except httpx.HTTPError as exc:
            raise _unreachable() from exc
        return [m["name"] for m in res.json().get("models", [])]

    async def complete(self, request: CompletionRequest) -> str:
        """Generate the whole answer in one call."""
        path, payload = _payload(request, stream=False)
        with _observe(request, path, streaming=False) as observation, observation.active():
            try:
                res = await self._client.post(path, json=payload)
            except httpx.HTTPError as exc:
                if isinstance(exc, httpx.TimeoutException):
                    observation.failure("timeout")
                raise _unreachable() from exc
            if res.is_error:
                raise _upstream(res.status_code)
            data = res.json()
            text = _text(data)
            if text is None:
                raise ServiceError(ErrorCode.UPSTREAM_ERROR, "Ollama returned no response")
            _record_response(observation, data)
            return text

    async def stream(self, request: CompletionRequest) -> AsyncIterator[str]:
        """Yield text as Ollama generates it (newline-delimited JSON)."""
        path, payload = _payload(request, stream=True)
        with _observe(request, path, streaming=True) as observation:
            try:
                async with AsyncExitStack() as stack:
                    with observation.active():
                        res = await stack.enter_async_context(
                            self._client.stream("POST", path, json=payload)
                        )
                    if res.status_code >= 400:
                        raise _upstream(res.status_code)
                    lines = res.aiter_lines()
                    while True:
                        with observation.active():
                            line = await anext(lines, None)
                        if line is None:
                            observation.failure("incomplete")
                            return
                        if not line:
                            continue
                        data = json.loads(line)
                        if data.get("error"):
                            raise ServiceError(ErrorCode.UPSTREAM_ERROR, "Ollama stream failed")
                        done = data.get("done")
                        if done:
                            _record_response(observation, data)
                        if text := _text(data):
                            observation.first_token()
                            yield text
                        if done:
                            return
            except httpx.HTTPError as exc:
                if isinstance(exc, httpx.TimeoutException):
                    observation.failure("timeout")
                raise _unreachable() from exc

    async def aclose(self) -> None:
        """Close the HTTP connection pool."""
        await self._client.aclose()


def _observe(request: CompletionRequest, path: str, *, streaming: bool) -> InferenceObservation:
    return InferenceObservation(
        "ollama",
        "chat" if path == "/api/chat" else "text_completion",
        request.model,
        _TELEMETRY_MODELS,
        cloud=is_ollama_cloud(request.model),
        streaming=streaming,
    )


def _record_response(observation: InferenceObservation, data: dict[str, Any]) -> None:
    observation.response(data.get("model"))
    observation.usage(
        input_tokens=data.get("prompt_eval_count"),
        output_tokens=data.get("eval_count"),
        generation_ns=data.get("eval_duration"),
    )


def _payload(request: CompletionRequest, *, stream: bool) -> tuple[str, dict[str, Any]]:
    """Choose the endpoint and build its body."""
    options = dict(DEFAULT_OPTIONS)
    if request.temperature is not None:
        options["temperature"] = request.temperature
    if request.max_tokens is not None:
        options["num_predict"] = request.max_tokens
    options.update(request.extra)

    messages = list(request.messages)
    if len(messages) == 1 and messages[0].role == "user":
        return "/api/generate", {
            "model": request.model,
            "prompt": messages[0].content,
            "stream": stream,
            "options": options,
        }
    return "/api/chat", {
        "model": request.model,
        "messages": [{"role": m.role, "content": m.content} for m in messages],
        "stream": stream,
        "options": options,
    }


def _text(data: dict[str, Any]) -> str | None:
    """Text from a ``/api/generate`` or ``/api/chat`` response object."""
    if "response" in data:
        return str(data["response"])
    message = data.get("message")
    if isinstance(message, dict) and "content" in message:
        return str(message["content"])
    return None


def _unreachable() -> ServiceError:
    return ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "Ollama unreachable")


def _upstream(status: int) -> ServiceError:
    # Always 502: Ollama answering with an error (unknown model included) is
    # an upstream failure from the caller's point of view.
    return ServiceError(ErrorCode.UPSTREAM_ERROR, f"Ollama request failed (HTTP {status})")
