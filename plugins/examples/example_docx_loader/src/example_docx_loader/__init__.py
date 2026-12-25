"""Example marketplace plugin: stdlib-only DOCX loader (``loader.example_docx``).

Demonstrates a zero-extra-dependency :class:`~ldk_core.ports.DocumentLoader`
plugin using only Python's standard library (``zipfile`` and
``xml.etree.ElementTree``) with defensive limits against zip bombs and XXE.
"""

from __future__ import annotations

import re
import zipfile
from collections.abc import Mapping
from io import BytesIO
from typing import Any
from xml.etree import ElementTree as ET

from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import Plugin, load_manifest
from ldk_core.ports import LoadedDocument, Page

DEFAULT_MAX_CHARS = 2_000_000
DEFAULT_MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024  # 20 MiB
DEFAULT_MAX_ENTRIES = 1_000

_DOCX_DOCUMENT_PATH = "word/document.xml"
_WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_TAG_P = f"{{{_WORD_NS}}}p"
_TAG_T = f"{{{_WORD_NS}}}t"
_TAG_TAB = f"{{{_WORD_NS}}}tab"
_TAG_BR = f"{{{_WORD_NS}}}br"
_FORBIDDEN_XML_DECL = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_XML_ENCODING_ATTR = re.compile(
    r"(<\?xml[^>]*?)\sencoding\s*=\s*(['\"])[^'\"]*\2",
    re.IGNORECASE,
)


def _decode_xml(raw: bytes) -> str:
    """Decode XML bytes to ``str``, handling UTF-8 and UTF-16 encodings."""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    elif raw.startswith(b"\x00<\x00?"):
        encoding = "utf-16-be"
    elif raw.startswith(b"<\x00?\x00"):
        encoding = "utf-16-le"
    else:
        encoding = "utf-8-sig"
    try:
        return raw.decode(encoding)
    except UnicodeDecodeError as exc:
        raise ServiceError(
            ErrorCode.INVALID_REQUEST,
            "DOCX XML payload is not valid UTF-8 or UTF-16 text",
        ) from exc


def _extract_paragraphs(root: ET.Element) -> list[str]:
    """Extract non-empty paragraph strings from a WordprocessingML root element."""
    paragraphs: list[str] = []
    for paragraph in root.iter(_TAG_P):
        parts: list[str] = []
        for elem in paragraph.iter():
            if elem.tag == _TAG_T and elem.text:
                parts.append(elem.text)
            elif elem.tag == _TAG_TAB:
                parts.append("\t")
            elif elem.tag == _TAG_BR:
                parts.append("\n")
        line = "".join(parts).strip()
        if line:
            paragraphs.append(line)
    return paragraphs


class ExampleDocxLoader:
    """Extract paragraphs from ``word/document.xml`` using only the stdlib.

    Args:
        max_chars: Maximum number of extracted characters allowed.
        max_uncompressed_bytes: Maximum decompressed byte size allowed for the
            archive and for ``word/document.xml`` (guards against zip bombs).
        max_entries: Maximum number of entries permitted in the ZIP archive.
    """

    name = "example_docx"
    media_types = frozenset(
        {"application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
    )

    def __init__(
        self,
        *,
        max_chars: int = DEFAULT_MAX_CHARS,
        max_uncompressed_bytes: int = DEFAULT_MAX_UNCOMPRESSED_BYTES,
        max_entries: int = DEFAULT_MAX_ENTRIES,
    ) -> None:
        if max_chars < 1:
            raise ValueError("max_chars must be positive")
        if max_uncompressed_bytes < 1:
            raise ValueError("max_uncompressed_bytes must be positive")
        if max_entries < 1:
            raise ValueError("max_entries must be positive")
        self.max_chars = max_chars
        self.max_uncompressed_bytes = max_uncompressed_bytes
        self.max_entries = max_entries

    def _read_document_xml(self, data: bytes) -> bytes:
        """Open ``data`` as a ZIP and read ``word/document.xml`` with safety bounds."""
        try:
            with zipfile.ZipFile(BytesIO(data), mode="r") as archive:
                infos = archive.infolist()
                if len(infos) > self.max_entries:
                    raise ServiceError(
                        ErrorCode.INVALID_REQUEST,
                        f"DOCX archive exceeds the {self.max_entries}-entry limit",
                    )

                total_declared = sum(info.file_size for info in infos)
                if total_declared > self.max_uncompressed_bytes:
                    raise ServiceError(
                        ErrorCode.INVALID_REQUEST,
                        "DOCX archive exceeds the decompressed size limit",
                    )

                try:
                    info = archive.getinfo(_DOCX_DOCUMENT_PATH)
                except KeyError as exc:
                    raise ServiceError(
                        ErrorCode.INVALID_REQUEST,
                        "DOCX archive is missing word/document.xml",
                    ) from exc

                if info.is_dir():
                    raise ServiceError(
                        ErrorCode.INVALID_REQUEST,
                        "DOCX word/document.xml entry is a directory",
                    )
                if info.file_size > self.max_uncompressed_bytes:
                    raise ServiceError(
                        ErrorCode.INVALID_REQUEST,
                        "DOCX document.xml exceeds the decompressed size limit",
                    )

                # Read one byte past the limit so spoofed ZIP headers cannot bypass it.
                with archive.open(info, mode="r") as stream:
                    payload = stream.read(self.max_uncompressed_bytes + 1)
                if len(payload) > self.max_uncompressed_bytes:
                    raise ServiceError(
                        ErrorCode.INVALID_REQUEST,
                        "DOCX document.xml exceeds the decompressed size limit",
                    )
                return payload
        except ServiceError:
            raise
        except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, RuntimeError) as exc:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                "File is not a readable DOCX archive",
            ) from exc

    def load(self, data: bytes, *, filename: str | None = None) -> LoadedDocument:
        """Parse DOCX bytes into a single-page :class:`LoadedDocument`.

        Rejects malformed archives, excessive entry counts, zip bombs, and XML
        payloads containing ``<!DOCTYPE`` or ``<!ENTITY`` declarations (XXE).
        """
        raw_xml = self._read_document_xml(data)
        xml_text = _decode_xml(raw_xml)

        if _FORBIDDEN_XML_DECL.search(xml_text):
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                "DOCX XML must not contain DTD or ENTITY declarations",
            )

        # Strip any original encoding attribute before passing the decoded str.
        sanitized_xml = _XML_ENCODING_ATTR.sub(r"\1", xml_text, count=1)
        try:
            # DTD/ENTITY declarations are rejected above and payload size is bounded.
            root = ET.fromstring(sanitized_xml)  # noqa: S314
        except ET.ParseError as exc:
            raise ServiceError(
                ErrorCode.INVALID_REQUEST,
                "DOCX word/document.xml is not well-formed XML",
            ) from exc

        paragraphs = _extract_paragraphs(root)
        text = "\n".join(paragraphs)
        if not text:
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


def _factory(config: Mapping[str, Any]) -> ExampleDocxLoader:
    return ExampleDocxLoader(
        max_chars=config.get("max_chars", DEFAULT_MAX_CHARS),
        max_uncompressed_bytes=config.get(
            "max_uncompressed_bytes", DEFAULT_MAX_UNCOMPRESSED_BYTES
        ),
        max_entries=config.get("max_entries", DEFAULT_MAX_ENTRIES),
    )


plugin = Plugin(load_manifest(__name__), _factory)

__all__ = ["ExampleDocxLoader", "plugin"]
