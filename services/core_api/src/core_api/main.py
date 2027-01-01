"""core-api's FastAPI app: wiring only. Each layer gets its collaborators here."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from psycopg_pool import AsyncConnectionPool

from core_api.adapters.gateway import GatewayEmbedder, GatewayModelClient
from core_api.adapters.postgres import PostgresStore
from core_api.adapters.privileges import refuse_owner_role
from core_api.api import (
    api_keys,
    documents,
    internal,
    members,
    openai,
    plugins,
    rate_limits,
    workspaces,
)
from core_api.config import Settings
from core_api.ports.models import ModelClient
from core_api.services.api_keys import ApiKeyService
from core_api.services.auth import AccessResolver
from core_api.services.chat import ChatService
from core_api.services.documents import DocumentService
from core_api.services.memberships import TeamMembershipService
from core_api.services.rate_limits import BucketName, BucketPolicy, RateLimitService
from core_api.services.workspaces import WorkspaceService
from devkit_common.http import install_service
from devkit_common.plugins import plugin_inventory
from ldk_core.config import load_settings
from ldk_core.plugins import AUTH, RATE_LIMITER, PluginKind, PluginRegistry
from ldk_core.ports import AuthProvider, Embedder


def session_verifier(settings: Settings) -> tuple[AuthProvider, PluginRegistry]:
    """The v2 ``auth.local`` plugin, from the registry, configured for the web app's tokens."""
    registry = PluginRegistry()
    registry.load_entry_points()
    registry.configure(
        PluginKind.AUTH,
        "local",
        {
            "jwks_url": settings.auth_jwks_url,
            "token_url": settings.auth_token_url,
            "issuer": settings.auth_issuer,
            "audience": settings.auth_audience,
        },
    )
    return registry.get(AUTH, "local"), registry


def create_app(
    settings: Settings,
    *,
    sessions: AuthProvider | None = None,
    embedder: Embedder | None = None,
    models: ModelClient | None = None,
) -> FastAPI:
    """Build the app. Tests pass their own verifier, embedder and model client."""

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        pool = AsyncConnectionPool(settings.database_url, open=False, min_size=1, max_size=10)
        await pool.open()
        try:
            await refuse_owner_role(pool, service="core-api")
        except BaseException:
            await pool.close()
            raise
        registry = PluginRegistry()
        registry.load_entry_points()
        verifier = sessions
        if verifier is None:
            registry.configure(
                PluginKind.AUTH,
                "local",
                {
                    "jwks_url": settings.auth_jwks_url,
                    "token_url": settings.auth_token_url,
                    "issuer": settings.auth_issuer,
                    "audience": settings.auth_audience,
                },
            )
            verifier = registry.get(AUTH, "local")
        bucket_defaults: dict[BucketName, BucketPolicy] = {
            "chat": BucketPolicy(
                capacity=settings.rate_limit_chat_limit,
                window_seconds=settings.rate_limit_chat_window_seconds,
            ),
            "ingest": BucketPolicy(
                capacity=settings.rate_limit_ingest_limit,
                window_seconds=settings.rate_limit_ingest_window_seconds,
            ),
            "auth": BucketPolicy(
                capacity=settings.rate_limit_auth_limit,
                window_seconds=settings.rate_limit_auth_window_seconds,
            ),
        }
        bucket_specs = {
            name: {"capacity": p.capacity, "window_seconds": p.window_seconds}
            for name, p in bucket_defaults.items()
        }
        if settings.redis_url:
            registry.configure(
                PluginKind.RATE_LIMITER,
                "redis",
                {"redis_url": settings.redis_url, "buckets": bucket_specs},
            )
            limiter = registry.get(RATE_LIMITER, "redis")
        else:
            registry.configure(PluginKind.RATE_LIMITER, "memory", {"buckets": bucket_specs})
            limiter = registry.get(RATE_LIMITER, "memory")
        app.state.plugins = plugin_inventory(registry)
        store = PostgresStore(pool)
        app.state.rate_limits = RateLimitService(
            limiter=limiter, defaults=bucket_defaults, store=store, audit=store
        )
        pepper = settings.api_key_pepper.get_secret_value().encode()
        app.state.resolver = AccessResolver(
            sessions=verifier, keys=store, workspaces=store, pepper=pepper
        )
        app.state.workspaces = WorkspaceService(workspaces=store, audit=store)
        app.state.api_keys = ApiKeyService(keys=store, audit=store, pepper=pepper)
        app.state.documents = DocumentService(documents=store, audit=store)
        app.state.team_members = TeamMembershipService(workspaces=store, audit=store)
        web_token = settings.web_service_token
        app.state.web_service_token = web_token.get_secret_value() if web_token else None
        token = settings.model_gateway_token.get_secret_value()
        owned: list[GatewayEmbedder | GatewayModelClient] = []
        if embedder is None:
            gateway_embedder = GatewayEmbedder(
                settings.model_gateway_url,
                token,
                model=settings.embed_model,
                dimension=settings.embed_dimension,
            )
            owned.append(gateway_embedder)
        if models is None:
            gateway_models = GatewayModelClient(settings.model_gateway_url, token)
            owned.append(gateway_models)
            app.state.gateway_health = gateway_models.health
        else:
            app.state.gateway_health = None
        app.state.chat = ChatService(
            index=store,
            embedder=embedder or gateway_embedder,
            models=models or gateway_models,
            provenance=store,
            audit=store,
            default_model=settings.default_chat_model,
            top_k=settings.retrieval_top_k,
            context_chunks=settings.context_chunks,
        )
        try:
            yield
        finally:
            for client in owned:
                await client.aclose()
            if registry is not None:
                await registry.aclose()
            await pool.close()

    app = FastAPI(
        title="LLM Dev Kit — core-api",
        version="0.1.0",
        lifespan=lifespan,
        # Native instrumentation records paths, query strings and exceptions.
        telemetry={"tracing": False, "metrics": False, "logs": False},
    )
    install_service(app, service="core-api", settings=settings, telemetry=True)

    @app.get("/health")
    async def health() -> dict[str, object]:
        payload: dict[str, object] = {"status": "ok", "service": "core-api"}
        probe = getattr(app.state, "gateway_health", None)
        if probe is not None:
            gw = await probe()
            for key in ("sovereign_mode", "offline_ready"):
                if isinstance(gw.get(key), bool):
                    payload[key] = gw[key]
        return payload

    app.include_router(workspaces.router)
    app.include_router(members.router)
    app.include_router(api_keys.router)
    app.include_router(documents.router)
    app.include_router(plugins.router)
    app.include_router(rate_limits.router)
    app.include_router(openai.router)
    app.include_router(internal.router)
    return app


def app_from_env() -> FastAPI:
    """Load runtime settings for Uvicorn's factory entry point."""
    return create_app(load_settings(Settings))
