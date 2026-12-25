"""Example marketplace plugin: offline echo/summary tool (``tool.example_echo``).

Demonstrates a zero-extra-dependency :class:`~ldk_core.ports.Tool` plugin
that makes no network calls and returns a structured, JSON-serialisable result.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import Plugin, load_manifest
from ldk_core.ports import Principal

DEFAULT_MAX_LENGTH = 10_000


class ExampleEchoTool:
    """Echo input text with optional basic summary statistics.

    Args:
        prefix: Optional string prepended to the echoed text.
        max_length: Maximum allowed input length in characters.
    """

    name = "example_echo"
    description = (
        "Echo the provided text back with optional character, word, and line "
        "counts. Performs no network calls."
    )

    def __init__(self, *, prefix: str = "", max_length: int = DEFAULT_MAX_LENGTH) -> None:
        if max_length < 1:
            raise ValueError("max_length must be positive")
        self.prefix = prefix
        self.max_length = max_length

    @property
    def input_schema(self) -> Mapping[str, Any]:
        """JSON Schema (draft 2020-12) describing the accepted arguments."""
        return {
            "type": "object",
            "additionalProperties": False,
            "required": ["text"],
            "properties": {
                "text": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": self.max_length,
                    "description": "Text to echo and summarize.",
                },
                "include_stats": {
                    "type": "boolean",
                    "default": True,
                    "description": "Include character, word, and line counts.",
                },
            },
        }

    async def invoke(
        self, arguments: Mapping[str, Any], *, principal: Principal | None
    ) -> dict[str, Any]:
        """Echo ``arguments['text']`` and return optional text statistics."""
        text = arguments.get("text")
        if not isinstance(text, str) or not text:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                "'text' must be a non-empty string",
            )
        if len(text) > self.max_length:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                f"'text' exceeds the {self.max_length}-character limit",
            )

        include_stats = arguments.get("include_stats", True)
        if not isinstance(include_stats, bool):
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                "'include_stats' must be a boolean",
            )

        result: dict[str, Any] = {
            "echo": f"{self.prefix}{text}",
            "caller": principal.subject if principal is not None else None,
        }
        if include_stats:
            result["stats"] = {
                "chars": len(text),
                "words": len(text.split()),
                "lines": len(text.splitlines()),
            }
        return result


def _factory(config: Mapping[str, Any]) -> ExampleEchoTool:
    return ExampleEchoTool(
        prefix=config.get("prefix", ""),
        max_length=config.get("max_length", DEFAULT_MAX_LENGTH),
    )


plugin = Plugin(load_manifest(__name__), _factory)

__all__ = ["ExampleEchoTool", "plugin"]
