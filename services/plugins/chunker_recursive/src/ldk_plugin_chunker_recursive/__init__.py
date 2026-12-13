"""llm-dev-kit plugin: recursive, sentence-aware chunker (``chunker.recursive``).

Splits text on blank lines first, then sentence ends, then spaces,
recursing until every piece fits the size limit, then packs the pieces
into chunks. A chunk never stops mid-sentence when a sentence boundary
lets it fit whole.
"""

from __future__ import annotations

import re
from bisect import bisect_right
from collections.abc import Mapping
from typing import Any

from ldk_core.plugins import Plugin, load_manifest
from ldk_core.ports import LoadedDocument, TextChunk

_SEPARATORS = (
    re.compile(r"\n\s*\n"),  # blank lines: paragraph breaks
    re.compile(r"(?<=[.!?])\s+"),  # sentence ends
    re.compile(r" "),  # spaces: word boundaries
)


def split_text(text: str, chunk_size: int = 500, overlap: int = 50) -> list[str]:
    """Split ``text`` into chunks of at most ``chunk_size`` characters.

    Paragraphs are kept whole where they fit, then sentences, then words;
    only a single word longer than ``chunk_size`` is cut mid-word.
    Consecutive chunks share up to ``overlap`` characters of trailing
    pieces, where whole pieces fit in the overlap.

    Raises:
        ValueError: ``chunk_size`` is not positive, or ``overlap`` is outside
            ``[0, chunk_size)``.
    """
    return [chunk for _, chunk in _chunks(text, chunk_size, overlap)]


class RecursiveChunker:
    """Structure-aware chunks: paragraphs, then sentences, then words.

    Each chunk is attributed to the page its first non-space character
    is on, like the fixed-window chunker.

    Args:
        size: Maximum chunk length in characters.
        overlap: Characters of trailing pieces shared by consecutive chunks.
    """

    name = "recursive"

    def __init__(self, size: int = 500, overlap: int = 50) -> None:
        _validate(size, overlap)
        self.size = size
        self.overlap = overlap

    def chunk(self, document: LoadedDocument) -> list[TextChunk]:
        """Split ``document`` exactly as :func:`split_text` splits its text."""
        starts: list[int] = []
        numbers: list[int] = []
        offset = 0
        for page in document.pages:
            if not page.text:
                continue
            starts.append(offset)
            numbers.append(page.number)
            offset += len(page.text) + 1  # LoadedDocument.text joins with "\n"

        def page_at(position: int) -> int | None:
            index = bisect_right(starts, position) - 1
            return numbers[index] if index >= 0 else None

        return [
            TextChunk(index=i, text=text, page=page_at(position))
            for i, (position, text) in enumerate(_chunks(document.text, self.size, self.overlap))
        ]


def _validate(chunk_size: int, overlap: int) -> None:
    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive")
    if overlap < 0 or overlap >= chunk_size:
        raise ValueError("overlap must be between 0 and chunk_size")


def _chunks(text: str, chunk_size: int, overlap: int) -> list[tuple[int, str]]:
    """``(position of first non-space character, stripped text)`` per chunk."""
    _validate(chunk_size, overlap)
    spans = _leaf_spans(text, 0, len(text), chunk_size)
    chunks: list[tuple[int, str]] = []
    first = 0  # first span of the chunk being built
    index = 0  # first span not yet placed in a chunk
    while index < len(spans):
        last = index
        while last + 1 < len(spans) and spans[last + 1][1] - spans[first][0] <= chunk_size:
            last += 1
        while first < index and spans[last][1] - spans[first][0] > chunk_size:
            first += 1  # the carried overlap leaves no room for the new span
        raw = text[spans[first][0] : spans[last][1]]
        chunks.append((spans[first][0] + len(raw) - len(raw.lstrip()), raw.strip()))
        emitted_first = first
        index = last + 1
        if index >= len(spans):
            break
        # The next chunk re-opens with the longest trailing run of whole
        # spans from this chunk that fits in the overlap, if any does.
        first = index
        for start in range(emitted_first + 1, last + 1):
            if spans[last][1] - spans[start][0] <= overlap:
                first = start
                break
    return chunks


def _leaf_spans(text: str, start: int, end: int, chunk_size: int) -> list[tuple[int, int]]:
    """Partition ``text[start:end]`` into spans of at most ``chunk_size``.

    Splits at the first separator level that occurs in the range, and
    recurses on each part; a range with no separator is cut at the limit.
    """
    if not text[start:end].strip():
        return []
    if end - start <= chunk_size:
        return [(start, end)]
    for separator in _SEPARATORS:
        points = [
            match.end()
            for match in separator.finditer(text, start, end)
            if start < match.end() < end
        ]
        if points:
            spans: list[tuple[int, int]] = []
            previous = start
            for point in [*points, end]:
                spans.extend(_leaf_spans(text, previous, point, chunk_size))
                previous = point
            return spans
    middle = start + chunk_size
    return [
        *_leaf_spans(text, start, middle, chunk_size),
        *_leaf_spans(text, middle, end, chunk_size),
    ]


def _factory(config: Mapping[str, Any]) -> RecursiveChunker:
    return RecursiveChunker(config.get("size", 500), config.get("overlap", 50))


plugin = Plugin(load_manifest(__name__, "manifests/chunker.recursive.json"), _factory)

__all__ = ["RecursiveChunker", "plugin", "split_text"]
