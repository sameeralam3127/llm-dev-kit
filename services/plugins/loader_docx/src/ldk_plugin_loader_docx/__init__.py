"""llm-dev-kit plugin: DOCX loader (``loader.docx``)."""

from __future__ import annotations

from collections.abc import Mapping
from io import BytesIO
from typing import Any

from docx import Document

from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import Plugin, load_manifest
from ldk_core.ports import LoadedDocument, Page

DEFAULT_MAX_CHARS = 4_000_000


class DocxLoader:
    """Extract Word paragraphs in order as one page."""

    name = "docx"
    media_types = frozenset(
        {"application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
    )

    def __init__(self, *, max_chars: int = DEFAULT_MAX_CHARS) -> None:
        if max_chars < 1:
            raise ValueError("max_chars must be positive")
        self.max_chars = max_chars

    def load(self, data: bytes, *, filename: str | None = None) -> LoadedDocument:
        """Extract the non-empty paragraphs, in order, as one page of text."""
        try:
            document = Document(BytesIO(data))
            text = "\n".join(
                paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()
            )
        except Exception as exc:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST, "File is not a readable DOCX document"
            ) from exc

        if not text.strip():
            raise ServiceError(ErrorCode.INVALID_REQUEST, "File has no text")

        if len(text) > self.max_chars:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                f"Extracted text exceeds the {self.max_chars}-character limit",
            )

        metadata: dict[str, Any] = {}
        if filename:
            metadata["filename"] = filename

        return LoadedDocument(pages=[Page(number=1, text=text)], metadata=metadata)


def _factory(config: Mapping[str, Any]) -> DocxLoader:
    return DocxLoader(max_chars=config.get("max_chars", DEFAULT_MAX_CHARS))


plugin = Plugin(load_manifest(__name__, "manifests/loader.docx.json"), _factory)

__all__ = ["DocxLoader", "plugin"]
