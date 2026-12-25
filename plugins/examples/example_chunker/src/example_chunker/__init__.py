"""Example marketplace plugin: paragraph chunker (``chunker.example_paragraph``).

Demonstrates a zero-extra-dependency :class:`~ldk_core.ports.Chunker` plugin
that splits documents on blank lines and enforces a configurable ``max_chars``.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from ldk_core.plugins import Plugin, load_manifest
from ldk_core.ports import LoadedDocument, TextChunk
from ldk_core.ports.chunker import check_chunk_count

DEFAULT_MAX_CHARS = 1_000
_PARAGRAPH_BREAK = re.compile(r"\n\s*\n")


def _split_long_paragraph(paragraph: str, max_chars: int) -> list[str]:
    """Split a paragraph longer than ``max_chars`` on whitespace boundaries."""
    pieces: list[str] = []
    current = ""
    for word in paragraph.split():
        if len(word) > max_chars:
            if current:
                pieces.append(current)
                current = ""
            for start in range(0, len(word), max_chars):
                pieces.append(word[start : start + max_chars])
            continue
        candidate = f"{current} {word}" if current else word
        if len(candidate) <= max_chars:
            current = candidate
        else:
            pieces.append(current)
            current = word
    if current:
        pieces.append(current)
    return pieces


class ExampleParagraphChunker:
    """Split documents on blank-line paragraph boundaries.

    Paragraphs that fit within ``max_chars`` are emitted whole; longer
    paragraphs are split on word boundaries (cutting only individual words
    that exceed ``max_chars``).

    Args:
        max_chars: Maximum length of each emitted chunk in characters.
    """

    name = "example_paragraph"

    def __init__(self, *, max_chars: int = DEFAULT_MAX_CHARS) -> None:
        if max_chars < 1:
            raise ValueError("max_chars must be positive")
        self.max_chars = max_chars

    def chunk(self, document: LoadedDocument) -> list[TextChunk]:
        """Split each page of ``document`` into paragraph-based chunks."""
        chunks: list[TextChunk] = []
        for page in document.pages:
            if not page.text.strip():
                continue
            for raw_paragraph in _PARAGRAPH_BREAK.split(page.text):
                paragraph = raw_paragraph.strip()
                if not paragraph:
                    continue
                if len(paragraph) <= self.max_chars:
                    chunks.append(TextChunk(index=len(chunks), text=paragraph, page=page.number))
                else:
                    for piece in _split_long_paragraph(paragraph, self.max_chars):
                        chunks.append(TextChunk(index=len(chunks), text=piece, page=page.number))
        return check_chunk_count(chunks)


def _factory(config: Mapping[str, Any]) -> ExampleParagraphChunker:
    return ExampleParagraphChunker(max_chars=config.get("max_chars", DEFAULT_MAX_CHARS))


plugin = Plugin(load_manifest(__name__), _factory)

__all__ = ["ExampleParagraphChunker", "plugin"]
