"""Cloud chat providers through LiteLLM.

One class covers OpenAI, Gemini, Anthropic and anything else LiteLLM knows:
LiteLLM normalises request and response shapes and streams real tokens from
every backend. Local Ollama has its own plugin (it also serves embeddings).
"""

from __future__ import annotations

import logging
import os
from collections.abc import AsyncIterator
from types import MappingProxyType
from typing import Any

# LiteLLM fetches its model cost map during import unless this is set first.
# Keep the bundled map as the default for the local-first deployment; operators
# can still explicitly opt in to the remote map through their environment.
os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import litellm

from ldk_core.errors import ErrorCode, ServiceError, code_for_status
from ldk_core.observability.genai import InferenceObservation
from ldk_core.ports import CompletionRequest

# Don't fail a request because one provider rejects an optional param.
litellm.drop_params = True
litellm.suppress_debug_info = True
# SDK diagnostics can include provider requests and responses. The application
# reports the provider and its failure category at our own boundary.
for _logger_name in ("LiteLLM", "LiteLLM Router", "LiteLLM Proxy", "LiteLLM Proxy.stdout"):
    logging.getLogger(_logger_name).disabled = True
# Sovereignty: LiteLLM must not phone home (D5 telemetry kill list).
litellm.telemetry = False

DEFAULT_CLOUD_MODELS = MappingProxyType(
    {
        "openai": ("gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini", "o4-mini"),
        "gemini": ("gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"),
        "anthropic": ("claude-sonnet-5", "claude-opus-5", "claude-haiku-4-5-20251001"),
    }
)
"""Curated model lists, shown without a network call or a configured key."""

DEFAULT_TEMPERATURE = 0.7
_PUBLIC_MODEL_VERSIONS = {
    "openai": ("gpt-4o-2024-08-06", "gpt-4o-mini-2024-07-18", "gpt-4.1-2025-04-14"),
}


class LiteLLMProvider:
    """One cloud provider (``openai``, ``gemini``, ``anthropic``, ...).

    Args:
        name: LiteLLM provider prefix; also the registry name.
        api_key: Server-side key. A request's own ``api_key`` takes priority.
        base_url: Override the provider's API base.
        timeout_seconds: Per-request timeout.
    """

    def __init__(
        self,
        name: str,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        timeout_seconds: float = 120,
    ) -> None:
        self.name = name
        self._api_key = api_key
        self.base_url = base_url
        self.timeout = timeout_seconds

    async def list_models(self) -> list[str]:
        """Return the curated model list for this provider."""
        return list(DEFAULT_CLOUD_MODELS.get(self.name, ()))

    async def complete(self, request: CompletionRequest) -> str:
        """Return the full answer."""
        kwargs = self._call_kwargs(request)
        with self._observe(request, streaming=False) as observation, observation.active():
            try:
                res = await litellm.acompletion(**kwargs)
            except Exception as exc:  # LiteLLM raises many unrelated types
                _record_timeout(observation, exc)
                raise self._wrap(exc) from exc
            text = (res.choices[0].message.content or "") if res.choices else ""
            if not text:
                raise ServiceError(
                    ErrorCode.UPSTREAM_ERROR, f"{self.name} returned no text content"
                )
            _record_response_model(observation, res, self.name)
            usage = getattr(res, "usage", None)
            observation.usage(
                input_tokens=_reported_count(usage, "prompt_tokens"),
                output_tokens=_reported_count(usage, "completion_tokens"),
            )
            return str(text)

    async def stream(self, request: CompletionRequest) -> AsyncIterator[str]:
        """Yield text deltas as the provider streams them."""
        kwargs = self._call_kwargs(request)
        with self._observe(request, streaming=True) as observation:
            # OpenAI sends its usage separately on request. For other backends, use
            # counts the wrapper receives when available without adding provider options.
            if observation.enabled and self.name == "openai":
                kwargs["stream_options"] = {"include_usage": True}
            try:
                with observation.active():
                    stream = await litellm.acompletion(**kwargs, stream=True)
                terminal_seen = False
                try:
                    while True:
                        with observation.active():
                            chunk = await anext(stream, None)
                        if chunk is None:
                            break
                        _record_response_model(observation, chunk, self.name)
                        choice = chunk.choices[0] if chunk.choices else None
                        terminal_seen = terminal_seen or bool(
                            getattr(choice, "finish_reason", None)
                        )
                        if choice and choice.delta and choice.delta.content:
                            observation.first_token()
                            yield str(choice.delta.content)
                    if observation.enabled:
                        _record_stream_usage(observation, stream)
                        if not terminal_seen:
                            observation.failure("incomplete")
                finally:
                    close = getattr(stream, "aclose", None)
                    if close is not None:
                        await close()
            except ServiceError:
                raise
            except Exception as exc:  # LiteLLM raises many unrelated types
                _record_timeout(observation, exc)
                raise self._wrap(exc) from exc

    def _observe(self, request: CompletionRequest, *, streaming: bool) -> InferenceObservation:
        approved = DEFAULT_CLOUD_MODELS.get(self.name, ()) + _PUBLIC_MODEL_VERSIONS.get(
            self.name, ()
        )
        return InferenceObservation(
            self.name, "chat", request.model, approved, cloud=True, streaming=streaming
        )

    def _call_kwargs(self, request: CompletionRequest) -> dict[str, Any]:
        """LiteLLM arguments; raises ``unauthorized`` when there is no key."""
        key = request.api_key or self._api_key
        if not key:
            raise ServiceError(
                ErrorCode.UNAUTHORIZED,
                f"No API key for provider '{self.name}'. Set {self.name.upper()}_API_KEY "
                "in .env or pass api_key with the request.",
            )
        temperature = request.temperature
        if temperature is None:
            temperature = request.extra.get("temperature", DEFAULT_TEMPERATURE)
        kwargs: dict[str, Any] = {
            "model": f"{self.name}/{request.model}",
            "messages": [{"role": m.role, "content": m.content} for m in request.messages],
            "api_key": key,
            "temperature": temperature,
            "timeout": self.timeout,
        }
        max_tokens = request.max_tokens or request.extra.get("max_tokens")
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        if self.base_url:
            kwargs["api_base"] = self.base_url
        return kwargs

    def _wrap(self, exc: Exception) -> ServiceError:
        """Map a LiteLLM exception to a ServiceError by its HTTP status."""
        status = getattr(exc, "status_code", None)
        code = code_for_status(status) if isinstance(status, int) else ErrorCode.UPSTREAM_ERROR
        return ServiceError(code, f"{self.name} request failed")


def _record_response_model(observation: InferenceObservation, response: Any, provider: str) -> None:
    model = getattr(response, "model", None)
    if isinstance(model, str):
        observation.response(model.removeprefix(f"{provider}/"))


def _usage_field(usage: object, field: str) -> object:
    if isinstance(usage, dict):
        return usage.get(field)
    return getattr(usage, field, None)


def _reported_count(usage: object, field: str) -> int | None:
    # LiteLLM fills absent normalized fields with zero, including input
    # counts in an Anthropic output-only delta. Omit this ambiguous value.
    count = _usage_field(usage, field)
    return count if type(count) is int and 0 < count < 2**63 else None


def _record_stream_usage(observation: InferenceObservation, stream: Any) -> None:
    # LiteLLM's outgoing final usage may be reconstructed with its tokenizer.
    # The upstream chunks retained separately by its stream wrapper preserve
    # usage fields from the provider before this reconstruction. They are
    # cumulative, so record only the last available count for each direction.
    chunks = getattr(stream, "chunks", None)
    if not isinstance(chunks, list):
        return
    input_tokens = output_tokens = None
    for chunk in reversed(chunks):
        usage = _usage_field(chunk, "usage")
        if input_tokens is None:
            input_tokens = _reported_count(usage, "prompt_tokens")
        if output_tokens is None:
            output_tokens = _reported_count(usage, "completion_tokens")
        if input_tokens is not None and output_tokens is not None:
            break
    observation.usage(input_tokens=input_tokens, output_tokens=output_tokens)


def _record_timeout(observation: InferenceObservation, exc: Exception) -> None:
    if isinstance(exc, (TimeoutError, litellm.Timeout)) or getattr(exc, "status_code", None) in (
        408,
        504,
    ):
        observation.failure("timeout")
