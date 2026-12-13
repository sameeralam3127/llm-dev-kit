from functools import lru_cache
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic_settings import SettingsConfigDict

from ldk_core.config import CoreSettings, load_settings


class OidcIssuer(BaseModel):
    """One entry of AUTH_OIDC_ISSUERS: an issuer whose access tokens are accepted.

    Example::

        AUTH_OIDC_ISSUERS='[
          {"issuer": "https://login.microsoftonline.com/<tenant-id>/v2.0",
           "audience": "api://llm-dev-kit", "roles_claim": "roles"},
          {"issuer": "https://company.okta.com/oauth2/default",
           "roles_claim": "groups"}
        ]'
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    issuer: str = Field(min_length=1)
    audience: str | None = Field(default=None, min_length=1)
    discovery_url: str | None = Field(default=None, min_length=1)
    roles_claim: str | None = Field(default=None, min_length=1)
    #: Role for a verified token that names none; null means no access.
    default_role: Literal["viewer", "user", "admin"] | None = "viewer"


class Settings(CoreSettings):
    """Settings shared by llm-, rag- and mcp-service.

    Inherits LOG_LEVEL and LOG_FORMAT from CoreSettings. Plugin-specific
    values are read here and handed to each plugin's configure() call, so a
    plugin never reads the environment itself.
    """

    # env_ignore_empty: compose passes unset optional variables as "", which
    # must mean "not set" rather than an invalid value.
    model_config = SettingsConfigDict(
        env_file=".env", extra="ignore", frozen=True, env_ignore_empty=True
    )

    app_name: str = "LLM Dev Kit"

    # Service mesh (internal URLs; overridden for local development)
    llm_service_url: str = Field(default="http://llm-service:8010", alias="LLM_SERVICE_URL")
    rag_service_url: str = Field(default="http://rag-service:8020", alias="RAG_SERVICE_URL")

    # Offline LLM runtime (Ollama)
    ollama_host: str = Field(default="http://localhost:11434", alias="OLLAMA_HOST")
    default_chat_model: str = Field(default="llama3.1", alias="DEFAULT_CHAT_MODEL")
    default_embedding_model: str = Field(
        default="nomic-embed-text", alias="DEFAULT_EMBEDDING_MODEL"
    )
    # Needed only for embedding models the Ollama plugin does not already know.
    embedding_dimension: int | None = Field(default=None, gt=0, alias="EMBEDDING_DIMENSION")
    request_timeout_seconds: int = Field(default=120, gt=0, alias="REQUEST_TIMEOUT_SECONDS")

    #: On by default: no model call leaves the machine. llm-service then loads
    #: no cloud provider and refuses cloud and Ollama cloud models. An admin
    #: turns it off to allow them.
    sovereign_mode: bool = Field(default=True, alias="SOVEREIGN_MODE")
    #: Whether a caller may send its own cloud API key with a request. Off by
    #: default, so only keys an admin configured here can reach a cloud
    #: provider. Has no effect in sovereign mode, where no cloud call is made.
    allow_request_api_keys: bool = Field(default=False, alias="ALLOW_REQUEST_API_KEYS")

    # Cloud providers (optional — the stack is fully functional offline without them).
    # Read only when SOVEREIGN_MODE=false.
    openai_api_key: str | None = Field(default=None, alias="OPENAI_API_KEY", repr=False)
    openai_base_url: str = Field(default="https://api.openai.com/v1", alias="OPENAI_BASE_URL")
    gemini_api_key: str | None = Field(default=None, alias="GEMINI_API_KEY", repr=False)
    anthropic_api_key: str | None = Field(default=None, alias="ANTHROPIC_API_KEY", repr=False)
    anthropic_base_url: str = Field(default="https://api.anthropic.com", alias="ANTHROPIC_BASE_URL")

    # Cache
    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")
    cache_ttl: int = Field(default=3600, alias="CACHE_TTL")

    # Vector store (PDF uploads)
    chroma_host: str = Field(default="localhost", alias="CHROMA_HOST")
    chroma_port: int = Field(default=8000, alias="CHROMA_PORT")

    # Authentication. The web app is the identity service: it signs short-lived
    # access tokens and exchanges personal API keys for them. These services
    # verify every caller themselves and never trust the gateway.
    auth_jwks_url: str = Field(
        default="http://web:3000/.well-known/jwks.json", alias="AUTH_JWKS_URL"
    )
    auth_token_url: str = Field(
        default="http://web:3000/api/identity/token", alias="AUTH_TOKEN_URL"
    )
    auth_issuer: str = Field(default="llm-dev-kit-web", alias="AUTH_ISSUER")
    auth_audience: str = Field(default="llm-dev-kit", alias="AUTH_AUDIENCE")
    # Optional: also accept access tokens straight from OIDC issuers. One with
    # AUTH_OIDC_ISSUER (and AUTH_OIDC_DISCOVERY_URL), more with
    # AUTH_OIDC_ISSUERS, a JSON list; both can be set. The audience and roles
    # claim below apply to every issuer that does not set its own.
    auth_oidc_issuer: str | None = Field(default=None, alias="AUTH_OIDC_ISSUER")
    auth_oidc_discovery_url: str | None = Field(default=None, alias="AUTH_OIDC_DISCOVERY_URL")
    auth_oidc_issuers: list[OidcIssuer] = Field(default_factory=list, alias="AUTH_OIDC_ISSUERS")
    auth_oidc_audience: str = Field(default="llm-dev-kit", alias="AUTH_OIDC_AUDIENCE")
    auth_oidc_roles_claim: str = Field(default="realm_access.roles", alias="AUTH_OIDC_ROLES_CLAIM")
    # mcp-service's own credential, a personal API key (sk-ldk-...).
    ldk_api_key: str | None = Field(default=None, alias="LDK_API_KEY", repr=False)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return load_settings(Settings)
