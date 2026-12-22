"""llm-dev-kit plugin: plain text and Markdown loader (``loader.text``)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import Plugin, load_manifest
from ldk_core.ports import LoadedDocument, Page

DEFAULT_MAX_CHARS = 4_000_000


class TextLoader:
    """Decode UTF-8 plain text or Markdown bytes into one page."""

    name = "text"
    media_types = frozenset({"text/plain", "text/markdown"})

    def __init__(self, *, max_chars: int = DEFAULT_MAX_CHARS) -> None:
        if max_chars < 1:
            raise ValueError("max_chars must be positive")
        self.max_chars = max_chars

    def load(self, data: bytes, *, filename: str | None = None) -> LoadedDocument:
        """Decode UTF-8 bytes (stripping an optional BOM) as one page of text."""
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ServiceError(ErrorCode.INVALID_REQUEST, "File is not valid UTF-8 text") from exc

        if not text.strip():
            raise ServiceError(ErrorCode.INVALID_REQUEST, "File has no text")

        if len(text) > self.max_chars:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                f"Text exceeds the {self.max_chars}-character limit",
            )

        metadata: dict[str, Any] = {}
        if filename:
            metadata["filename"] = filename

        return LoadedDocument(pages=[Page(number=1, text=text)], metadata=metadata)


def _factory(config: Mapping[str, Any]) -> TextLoader:
    return TextLoader(max_chars=config.get("max_chars", DEFAULT_MAX_CHARS))


plugin = Plugin(load_manifest(__name__, "manifests/loader.text.json"), _factory)

__all__ = ["TextLoader", "plugin"]
