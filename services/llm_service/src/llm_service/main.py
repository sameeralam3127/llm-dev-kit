"""llm-service: chat and embeddings, on the local Ollama and optional cloud providers.

Sovereign mode (SOVEREIGN_MODE, on by default) is enforced twice, as in
model-gateway. The cloud plugins are never imported, because importing LiteLLM
is enough to make it fetch a file from GitHub. And every request is checked
against the shared egress rule, whatever happens to be loaded.
"""

import contextlib
import json
from collections.abc import AsyncIterator, Collection
from contextlib import asynccontextmanager
from importlib.metadata import EntryPoint, entry_points
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from devkit_common.auth import build_authenticator, require
from devkit_common.config import Settings, get_settings
from devkit_common.http import install_service
from devkit_common.plugins import plugin_inventory
from ldk_core.auth import ADMIN, CHAT
from ldk_core.egress import CLOUD_PROVIDERS as ALWAYS_CLOUD
from ldk_core.egress import is_ollama_cloud
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.observability import get_logger, log_prompt_debug
from ldk_core.plugins import EMBEDDER, LLM, PluginKind, PluginNotFoundError, PluginRegistry
from ldk_core.plugins.discovery import ENTRY_POINT_GROUP
from ldk_core.ports import ChatMessage, CompletionRequest, Embedder, LLMProvider
from llm_service.providers.router import CLOUD_PROVIDERS, LOCAL_PROVIDER, split_model

settings = get_settings()
_log = get_logger(__name__)

LOCAL_MODEL_PLUGINS = frozenset({f"llm.{LOCAL_PROVIDER}", f"embedder.{LOCAL_PROVIDER}"})


def is_egress(model: str, cloud: Collection[str] = ()) -> bool:
    """Whether a call to ``model`` would send data off the machine.

    ``cloud`` is the loaded cloud providers, on top of the prefixes that
    always mean one (:data:`ldk_core.egress.CLOUD_PROVIDERS`).
    """
    provider, _ = split_model(model, ALWAYS_CLOUD | set(cloud))
    return provider != LOCAL_PROVIDER or is_ollama_cloud(model)


def plugin_entry_points(settings: Settings) -> list[EntryPoint]:
    """The installed plugins this deployment may load.

    In sovereign mode that leaves out every model plugin except the local
    Ollama ones, so no cloud client library is imported at all. Other kinds
    (auth, for one) load as before.
    """
    eps = list(entry_points(group=ENTRY_POINT_GROUP))
    if not settings.sovereign_mode:
        return eps

    def allowed(ep: EntryPoint) -> bool:
        kind = ep.name.partition(".")[0]
        return kind not in {"llm", "embedder"} or ep.name in LOCAL_MODEL_PLUGINS

    return [ep for ep in eps if allowed(ep)]


def check_default_models(settings: Settings) -> None:
    """Refuse to start in sovereign mode with a default model that leaves the machine."""
    if not settings.sovereign_mode:
        return
    for name, model in (
        ("DEFAULT_CHAT_MODEL", settings.default_chat_model),
        ("DEFAULT_EMBEDDING_MODEL", settings.default_embedding_model),
    ):
        if is_egress(model):
            raise ValueError(
                f"{name} '{model}' does not run on this machine; sovereign mode "
                "cannot use it. Choose a local model, or set SOVEREIGN_MODE=false."
            )


def build_registry(settings: Settings) -> tuple[PluginRegistry, dict[str, bool]]:
    """Discover installed plugins and configure them from the environment.

    Returns the registry and, per cloud provider, whether a server-side key
    is configured (shown by /health and /providers). A first-party plugin
    that is missing fails startup here, not on the first request. In
    sovereign mode no cloud provider is loaded, so both are local only.
    """
    check_default_models(settings)
    registry = PluginRegistry()
    registry.load_entry_points(eps=plugin_entry_points(settings))
    timeout = settings.request_timeout_seconds

    registry.configure(
        PluginKind.LLM, LOCAL_PROVIDER, {"host": settings.ollama_host, "timeout_seconds": timeout}
    )
    embedder_config: dict[str, Any] = {
        "host": settings.ollama_host,
        "model": settings.default_embedding_model,
        "timeout_seconds": timeout,
    }
    if settings.embedding_dimension is not None:
        embedder_config["dimension"] = settings.embedding_dimension
    registry.configure(PluginKind.EMBEDDER, LOCAL_PROVIDER, embedder_config)
    if settings.sovereign_mode:
        return registry, {}

    cloud = {
        "openai": (settings.openai_api_key, settings.openai_base_url),
        "gemini": (settings.gemini_api_key, None),
        "anthropic": (settings.anthropic_api_key, None),
    }
    for name, (api_key, base_url) in cloud.items():
        config = {"api_key": api_key, "base_url": base_url, "timeout_seconds": timeout}
        registry.configure(PluginKind.LLM, name, config)
    configured = {name: bool(api_key) for name, (api_key, _) in cloud.items()}
    return registry, configured


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    registry, configured = build_registry(settings)
    app.state.registry = registry
    app.state.cloud_configured = configured
    app.state.authenticator = build_authenticator(registry, settings)
    # Fail at startup if the embedder cannot be built (unknown dimension).
    registry.get(EMBEDDER, LOCAL_PROVIDER)
    if settings.sovereign_mode:
        _log.info("sovereign mode on: cloud and Ollama cloud models are refused")
    else:
        _log.warning("sovereign mode off: cloud models are allowed")
    yield
    await registry.aclose()


app = FastAPI(
    title=f"{settings.app_name} — LLM Service",
    version="0.3.0",
    lifespan=lifespan,
    telemetry={"tracing": False, "metrics": False, "logs": False},
)
install_service(
    app,
    service="llm-service",
    settings=settings,
    telemetry=True,
    sovereign=settings.sovereign_mode,
)


MAX_OUTPUT_TOKENS = 4096
"""The most tokens one request may ask a model to generate."""

MAX_PROMPT_CHARS = 200_000
"""Room for a question plus retrieved context, with a wide margin."""


class GenerateRequest(BaseModel):
    """A generation request. Callers choose only bounded sampling settings:
    runner options such as Ollama's ``num_ctx`` reload the shared model, so
    they come from configuration, never from a request."""

    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(min_length=1, max_length=MAX_PROMPT_CHARS)
    model: str | None = None
    api_key: str | None = None
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1, le=MAX_OUTPUT_TOKENS)


MAX_EMBED_TEXTS = 256
"""The most texts one /embed request may carry; callers send larger sets in batches."""


class EmbedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    texts: list[str] = Field(min_length=1, max_length=MAX_EMBED_TEXTS)
    model: str | None = None


def _registry(request: Request) -> PluginRegistry:
    registry: PluginRegistry = request.app.state.registry
    return registry


def _cloud_providers(request: Request) -> list[str]:
    """Enabled cloud providers: the original three in their usual order, then
    any other LLM plugin alphabetically."""
    names = [name for name in _registry(request).names(LLM) if name != LOCAL_PROVIDER]
    known = [name for name in CLOUD_PROVIDERS if name in names]
    return known + [name for name in names if name not in CLOUD_PROVIDERS]


def _usable_cloud_providers(request: Request) -> list[str]:
    """Cloud providers a request can use: those with a server-side key, or
    every loaded one when callers may bring their own key. None in sovereign
    mode."""
    if settings.sovereign_mode:
        return []
    configured: dict[str, bool] = request.app.state.cloud_configured
    return [
        name
        for name in _cloud_providers(request)
        if settings.allow_request_api_keys or configured.get(name, False)
    ]


def _route(request: Request, req: GenerateRequest, model: str) -> tuple[str, str, LLMProvider]:
    cloud = _cloud_providers(request)
    if settings.sovereign_mode and is_egress(model, cloud):
        raise ServiceError(
            ErrorCode.FORBIDDEN,
            f"Sovereign mode is on, and '{model}' does not run on this machine. "
            "An admin can allow cloud models with SOVEREIGN_MODE=false.",
        )
    provider_name, model_name = split_model(model, cloud)
    if req.api_key and provider_name != LOCAL_PROVIDER and not settings.allow_request_api_keys:
        raise ServiceError(
            ErrorCode.FORBIDDEN,
            "Per-request API keys are off. An admin can configure a server-side "
            "key, or allow callers' keys with ALLOW_REQUEST_API_KEYS=true.",
        )
    try:
        provider = _registry(request).get(LLM, provider_name)
    except PluginNotFoundError as exc:
        raise ServiceError(
            ErrorCode.INVALID_REQUEST, f"Unknown provider '{provider_name}'"
        ) from exc
    return provider_name, model_name, provider


def _completion(req: GenerateRequest, provider_name: str, model_name: str) -> CompletionRequest:
    return CompletionRequest(
        model=model_name,
        messages=[ChatMessage("user", req.prompt)],
        # The local provider never needs a key; don't hand it one.
        api_key=None if provider_name == LOCAL_PROVIDER else req.api_key,
        temperature=req.temperature,
        max_tokens=req.max_tokens,
    )


@app.get("/health")
async def health(request: Request) -> dict[str, Any]:
    reachable = True
    try:
        await _registry(request).get(LLM, LOCAL_PROVIDER).list_models()
    except ServiceError:
        reachable = False
    # Ready to work offline: Ollama answers, and neither default model would
    # leave the machine (an Ollama cloud model would, through Ollama).
    offline_ready = reachable and not any(
        is_egress(model, _cloud_providers(request))
        for model in (settings.default_chat_model, settings.default_embedding_model)
    )
    configured: dict[str, bool] = request.app.state.cloud_configured
    return {
        "status": "ok" if reachable else "degraded",
        "offline_ready": offline_ready,
        "sovereign_mode": settings.sovereign_mode,
        "cloud_providers": {
            name: configured.get(name, False) for name in _cloud_providers(request)
        },
    }


@app.get("/plugins", dependencies=[Depends(require(ADMIN))])
async def plugins(request: Request) -> list[dict[str, Any]]:
    """The plugins this service has installed (no configuration, so no secrets)."""
    return plugin_inventory(_registry(request))


@app.get("/providers", dependencies=[Depends(require(CHAT))])
async def providers(request: Request) -> list[dict[str, Any]]:
    configured: dict[str, bool] = request.app.state.cloud_configured
    entries: list[dict[str, Any]] = [
        {"name": LOCAL_PROVIDER, "type": "offline", "configured": True, "prefix": ""}
    ]
    entries.extend(
        {
            "name": name,
            "type": "cloud",
            "configured": configured.get(name, False),
            "prefix": f"{name}/",
        }
        for name in _cloud_providers(request)
    )
    return entries


@app.get("/models", dependencies=[Depends(require(CHAT))])
async def models(request: Request) -> dict[str, list[str]]:
    """Models a request can use. Local models come from Ollama live, minus
    its cloud models in sovereign mode. Cloud models are curated LiteLLM lists,
    for each provider with a server-side key, or every loaded one when callers
    may bring their own (ALLOW_REQUEST_API_KEYS)."""
    registry = _registry(request)
    available: list[str] = []
    with contextlib.suppress(ServiceError):
        local = await registry.get(LLM, LOCAL_PROVIDER).list_models()
        if settings.sovereign_mode:
            local = [m for m in local if not is_ollama_cloud(m)]
        available.extend(local)
    for name in _usable_cloud_providers(request):
        available.extend(f"{name}/{m}" for m in await registry.get(LLM, name).list_models())
    return {"models": available}


@app.post("/generate", dependencies=[Depends(require(CHAT))])
async def generate(req: GenerateRequest, request: Request) -> dict[str, Any]:
    model = req.model or settings.default_chat_model
    provider_name, model_name, provider = _route(request, req, model)
    log_prompt_debug(_log, model=model, prompt=req.prompt)
    text = await provider.complete(_completion(req, provider_name, model_name))
    return {"response": text, "model": model, "provider": provider_name}


@app.post("/generate/stream", dependencies=[Depends(require(CHAT))])
async def generate_stream(req: GenerateRequest, request: Request) -> StreamingResponse:
    model = req.model or settings.default_chat_model
    provider_name, model_name, provider = _route(request, req, model)
    log_prompt_debug(_log, model=model, prompt=req.prompt)

    async def event_gen() -> AsyncIterator[str]:
        try:
            async for chunk in provider.stream(_completion(req, provider_name, model_name)):
                yield json.dumps({"delta": chunk}) + "\n"
            yield json.dumps({"done": True, "model": model, "provider": provider_name}) + "\n"
        except ServiceError as exc:
            yield json.dumps({"error": exc.message}) + "\n"

    return StreamingResponse(event_gen(), media_type="application/x-ndjson")


@app.post("/embed", dependencies=[Depends(require(CHAT))])
async def embed(req: EmbedRequest, request: Request) -> dict[str, Any]:
    embedder: Embedder = _registry(request).get(EMBEDDER, LOCAL_PROVIDER)
    if req.model and req.model != embedder.model:
        # Vectors from another model would not be comparable with the index.
        raise ServiceError(
            ErrorCode.INVALID_REQUEST,
            f"This deployment embeds with '{embedder.model}'; "
            "set DEFAULT_EMBEDDING_MODEL to change it",
        )
    embeddings = await embedder.embed(req.texts)
    return {"embeddings": embeddings, "model": embedder.model, "dimension": len(embeddings[0])}
