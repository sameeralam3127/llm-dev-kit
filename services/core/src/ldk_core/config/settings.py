"""Fail-fast service configuration.

The Python counterpart of ``web/src/lib/env.ts``: every service declares its
settings as a subclass of :class:`CoreSettings` and loads them once at startup
with :func:`load_settings`. A bad or missing value stops the process with one
message that names every offending variable, instead of surfacing later as a
500 halfway through a stream.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Literal

from pydantic import Field, ValidationError
from pydantic.fields import FieldInfo
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SecretsSettingsSource,
    SettingsConfigDict,
)

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LogFormat = Literal["json", "console"]

DEFAULT_SECRETS_DIR = Path("/run/secrets")


class _FileEnvSecretsSource(PydanticBaseSettingsSource):
    """Read ``<ENV_NAME>_FILE`` secret paths when present in the environment."""

    def get_field_value(self, field: FieldInfo, field_name: str) -> tuple[Any, str, bool]:
        candidates: list[str] = []
        if isinstance(field.validation_alias, str):
            candidates.append(field.validation_alias)
        if field.alias:
            candidates.append(field.alias)
        candidates.append(field_name)

        for name in candidates:
            env_name = name.upper()
            path_str = os.environ.get(f"{env_name}_FILE")
            if not path_str:
                continue
            path = Path(path_str)
            if not path.is_file():
                raise SettingsError(f"Secret file for {env_name}_FILE not found: {path}")
            return (
                path.read_text(encoding="utf-8").rstrip("\r\n"),
                field.alias or field_name,
                False,
            )
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        values: dict[str, Any] = {}
        for field_name, field in self.settings_cls.model_fields.items():
            value, key, _ = self.get_field_value(field, field_name)
            if value is not None:
                values[key] = value
        return values


class CoreSettings(BaseSettings):
    """Settings every service shares. Subclass to add service-specific ones.

    Values come from the environment, ``<VAR>_FILE`` secret paths, Docker
    secrets in ``/run/secrets`` (when present), and ``.env``. Each field reads
    the upper-case variable of the same name (``LOG_LEVEL`` for ``log_level``).
    """

    model_config = SettingsConfigDict(env_file=".env", extra="ignore", frozen=True)

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """Prioritize init, env, ``*_FILE``, Docker ``/run/secrets``, and ``.env``."""
        del file_secret_settings
        secrets_dir = Path(os.environ.get("LDK_SECRETS_DIR", str(DEFAULT_SECRETS_DIR)))
        sources: list[PydanticBaseSettingsSource] = [
            init_settings,
            env_settings,
            _FileEnvSecretsSource(settings_cls),
        ]
        if secrets_dir.is_dir():
            sources.append(SecretsSettingsSource(settings_cls, secrets_dir=secrets_dir))
        sources.append(dotenv_settings)
        return tuple(sources)

    service_name: str = Field(
        default="llm-dev-kit",
        min_length=1,
        description="Name stamped on every log line and, later, every trace.",
    )
    log_level: LogLevel = Field(default="INFO", description="Minimum level that is emitted.")
    log_format: LogFormat = Field(
        default="json",
        description="'json' for machines (the default in containers), 'console' for humans.",
    )
    debug_log_prompts: bool = Field(
        default=False,
        alias="DEBUG_LOG_PROMPTS",
        description="Log prompts at debug level when true; kept out of logs otherwise.",
    )


class SettingsError(RuntimeError):
    """Raised by :func:`load_settings` when the environment is invalid.

    The message lists every problem at once, one per line, so an operator
    fixes them in a single pass.
    """


def load_settings[S: CoreSettings](cls: type[S]) -> S:
    """Instantiate ``cls`` from the environment or fail with a readable error.

    Args:
        cls: The settings class to load, usually a :class:`CoreSettings`
            subclass owned by the service.

    Returns:
        The validated, frozen settings.

    Raises:
        SettingsError: One or more variables are missing or malformed.
    """
    try:
        return cls()
    except ValidationError as exc:
        lines = [
            f"  - {_env_name(err['loc'])}: {err['msg']}" for err in exc.errors(include_url=False)
        ]
        raise SettingsError("Invalid environment configuration:\n" + "\n".join(lines)) from None


def _env_name(loc: tuple[int | str, ...]) -> str:
    """Render a validation location as the environment variable an operator sets."""
    return "__".join(str(part) for part in loc).upper() or "<settings>"
