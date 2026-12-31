"""Tests for the three standalone example marketplace plugins and catalog."""

from __future__ import annotations

import io
import json
import sys
import tomllib
import zipfile
from importlib.metadata import EntryPoint
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import (
    CHUNKER,
    ENTRY_POINT_GROUP,
    LOADER,
    TOOL,
    ManifestError,
    Permission,
    Plugin,
    PluginKind,
    PluginRegistry,
    load_manifest,
    parse_manifest,
)
from ldk_core.plugins.discovery import entry_point_name
from ldk_core.ports import LoadedDocument, Page, Principal
from ldk_core.testing.contracts import (
    ChunkerContract,
    DocumentLoaderContract,
    ToolContract,
)

REPO_ROOT = Path(__file__).parents[2]
EXAMPLES_DIR = REPO_ROOT / "plugins" / "examples"
CATALOG_PATH = REPO_ROOT / "plugins" / "marketplace" / "index.json"

EXAMPLE_PLUGINS = (
    ("example_docx_loader", "example_docx_loader", PluginKind.LOADER, "example_docx"),
    ("example_tool", "example_tool", PluginKind.TOOL, "example_echo"),
    ("example_chunker", "example_chunker", PluginKind.CHUNKER, "example_paragraph"),
)

for _dir_name, _pkg, _kind, _name in EXAMPLE_PLUGINS:
    _src = str(EXAMPLES_DIR / _dir_name / "src")
    if _src not in sys.path:
        sys.path.insert(0, _src)

from example_chunker import ExampleParagraphChunker  # noqa: E402
from example_chunker import plugin as chunker_plugin  # noqa: E402
from example_docx_loader import ExampleDocxLoader  # noqa: E402
from example_docx_loader import plugin as docx_plugin  # noqa: E402
from example_tool import ExampleEchoTool  # noqa: E402
from example_tool import plugin as tool_plugin  # noqa: E402


def _make_docx_bytes(
    document_xml: bytes | str,
    *,
    extra_entries: dict[str, bytes] | None = None,
    include_document: bool = True,
) -> bytes:
    """Build a minimal in-memory ``.docx`` ZIP archive."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        if include_document:
            payload = (
                document_xml.encode("utf-8") if isinstance(document_xml, str) else document_xml
            )
            zf.writestr("word/document.xml", payload)
        for name, data in (extra_entries or {}).items():
            zf.writestr(name, data)
    return buf.getvalue()


def _word_xml(*paragraphs: str) -> str:
    """Wrap plain text lines in minimal WordprocessingML XML."""
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = "".join(f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" for text in paragraphs)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:document xmlns:w="{ns}"><w:body>{body}</w:body></w:document>'
    )


def _entry_points_for(dir_name: str) -> list[EntryPoint]:
    pyproject = EXAMPLES_DIR / dir_name / "pyproject.toml"
    declared = tomllib.loads(pyproject.read_text(encoding="utf-8"))["project"]["entry-points"][
        ENTRY_POINT_GROUP
    ]
    return [EntryPoint(name, value, ENTRY_POINT_GROUP) for name, value in declared.items()]


# ---------------------------------------------------------------------------
# Manifest & entry-point conventions
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("dir_name", "pkg_name", "expected_kind", "expected_name"),
    EXAMPLE_PLUGINS,
)
def test_manifest_and_entry_point_conventions(
    dir_name: str, pkg_name: str, expected_kind: PluginKind, expected_name: str
) -> None:
    manifest_path = EXAMPLES_DIR / dir_name / "src" / pkg_name / "llm-dev-kit-plugin.json"
    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    parsed = parse_manifest(raw, source=str(manifest_path))
    loaded = load_manifest(pkg_name)

    assert parsed == loaded
    assert loaded.schema_version == 1
    assert loaded.kind is expected_kind
    assert loaded.name == expected_name
    assert loaded.version == "0.1.0"

    pyproject = tomllib.loads((EXAMPLES_DIR / dir_name / "pyproject.toml").read_text("utf-8"))
    assert pyproject["project"]["dependencies"] == ["ldk-core"]

    eps = _entry_points_for(dir_name)
    assert len(eps) == 1
    ep = eps[0]
    assert ep.name == f"{expected_kind.value}.{expected_name}"
    obj = ep.load()
    assert isinstance(obj, Plugin)
    assert entry_point_name(obj) == ep.name


def test_all_example_plugins_register_in_registry() -> None:
    eps: list[EntryPoint] = []
    for dir_name, _pkg, _kind, _name in EXAMPLE_PLUGINS:
        eps.extend(_entry_points_for(dir_name))

    registry = PluginRegistry()
    result = registry.load_entry_points(eps=eps)

    assert result.failures == []
    assert registry.names(LOADER) == ["example_docx"]
    assert registry.names(TOOL) == ["example_echo"]
    assert registry.names(CHUNKER) == ["example_paragraph"]
    assert registry.get(LOADER, "example_docx").name == "example_docx"
    assert registry.get(TOOL, "example_echo").name == "example_echo"
    assert registry.get(CHUNKER, "example_paragraph").name == "example_paragraph"


def test_example_manifest_permissions() -> None:
    assert docx_plugin.manifest.permissions == frozenset({Permission.FILESYSTEM})
    assert tool_plugin.manifest.permissions == frozenset()
    assert chunker_plugin.manifest.permissions == frozenset()


# ---------------------------------------------------------------------------
# example_docx_loader
# ---------------------------------------------------------------------------


class TestExampleDocxLoaderContract(DocumentLoaderContract):
    @pytest.fixture
    def loader(self) -> ExampleDocxLoader:
        return ExampleDocxLoader()

    @pytest.fixture
    def sample(self) -> bytes:
        return _make_docx_bytes(_word_xml("Hello from DOCX.", "Second paragraph."))

    @pytest.fixture
    def expected_text(self) -> str:
        return "Hello from DOCX."

    @pytest.fixture
    def malformed(self) -> bytes:
        return b"not a zip file"


def test_example_docx_extracts_paragraphs_tabs_breaks_and_metadata() -> None:
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xml = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<w:document xmlns:w="{ns}"><w:body>'
        f"<w:p><w:r><w:t>Alpha</w:t><w:tab/><w:t>Beta</w:t></w:r></w:p>"
        f"<w:p><w:r><w:t>   </w:t></w:r></w:p>"
        f"<w:p><w:r><w:t>Line1</w:t><w:br/><w:t>Line2</w:t></w:r></w:p>"
        f"</w:body></w:document>"
    )
    doc = ExampleDocxLoader().load(_make_docx_bytes(xml), filename="demo.docx")

    assert len(doc.pages) == 1
    assert doc.pages[0].number == 1
    assert doc.pages[0].text == "Alpha\tBeta\nLine1\nLine2"
    assert doc.metadata == {"filename": "demo.docx"}


def test_example_docx_supports_utf16_payload() -> None:
    xml_utf16 = _word_xml("Unicode paragraph").replace('encoding="UTF-8"', 'encoding="UTF-16"')
    data = _make_docx_bytes(xml_utf16.encode("utf-16"))
    doc = ExampleDocxLoader().load(data)
    assert doc.text == "Unicode paragraph"


def test_example_docx_rejects_missing_document_xml() -> None:
    data = _make_docx_bytes("", include_document=False, extra_entries={"other.xml": b"<a/>"})
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader().load(data)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST
    assert "word/document.xml" in exc_info.value.message


@pytest.mark.parametrize(
    "payload",
    [
        (
            b'<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
            b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            b"<w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>"
        ),
        b'<?xml version="1.0"?><!doctype html><w:document/>',
        b'<?xml version="1.0"?><!ENTITY lol "lol"><w:document/>',
        (
            '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE x [<!ENTITY y "z">]><w:document/>'
        ).encode("utf-16"),
    ],
)
def test_example_docx_rejects_dtd_and_entity_declarations(payload: bytes) -> None:
    data = _make_docx_bytes(payload)
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader().load(data)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST
    assert "DTD" in exc_info.value.message or "ENTITY" in exc_info.value.message


def test_example_docx_rejects_too_many_entries() -> None:
    extra = {f"word/part-{i}.xml": b"<x/>" for i in range(5)}
    data = _make_docx_bytes(_word_xml("hi"), extra_entries=extra)
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader(max_entries=3).load(data)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST
    assert "entry limit" in exc_info.value.message


def test_example_docx_rejects_oversized_document_xml() -> None:
    huge = _word_xml("A" * 5_000)
    data = _make_docx_bytes(huge)
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader(max_uncompressed_bytes=1_024).load(data)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST
    assert "size limit" in exc_info.value.message


def test_example_docx_rejects_malformed_xml_and_empty_text() -> None:
    bad_xml = _make_docx_bytes(b"<w:document><unclosed>")
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader().load(bad_xml)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST

    empty_doc = _make_docx_bytes(_word_xml("   "))
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader().load(empty_doc)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST


def test_example_docx_rejects_text_over_max_chars() -> None:
    data = _make_docx_bytes(_word_xml("1234567890"))
    with pytest.raises(ServiceError) as exc_info:
        ExampleDocxLoader(max_chars=5).load(data)
    assert exc_info.value.code is ErrorCode.INVALID_REQUEST


# ---------------------------------------------------------------------------
# example_tool
# ---------------------------------------------------------------------------


class TestExampleEchoToolContract(ToolContract):
    @pytest.fixture
    def tool(self) -> ExampleEchoTool:
        return ExampleEchoTool()

    @pytest.fixture
    def valid_arguments(self) -> dict[str, Any]:
        return {"text": "hello world", "include_stats": True}


@pytest.mark.anyio
async def test_example_tool_invoke_with_stats_and_prefix() -> None:
    tool = ExampleEchoTool(prefix="[echo] ")
    principal = Principal(subject="alice", kind="user", roles=frozenset({"user"}))
    result = await tool.invoke({"text": "one two\nthree"}, principal=principal)

    assert result == {
        "echo": "[echo] one two\nthree",
        "caller": "alice",
        "stats": {"chars": 13, "words": 3, "lines": 2},
    }


@pytest.mark.anyio
async def test_example_tool_invoke_without_stats_or_principal() -> None:
    tool = ExampleEchoTool()
    result = await tool.invoke({"text": "ping", "include_stats": False}, principal=None)
    assert result == {"echo": "ping", "caller": None}


def test_example_tool_schema_is_strict() -> None:
    tool = ExampleEchoTool(max_length=20)
    schema = dict(tool.input_schema)
    jsonschema.Draft202012Validator.check_schema(schema)
    assert schema["additionalProperties"] is False
    assert schema["required"] == ["text"]
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"text": "hi", "extra": True}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"text": "x" * 21}, schema)


@pytest.mark.anyio
async def test_example_tool_rejects_bad_arguments() -> None:
    tool = ExampleEchoTool(max_length=5)
    for bad_args in (
        {},
        {"text": ""},
        {"text": 123},
        {"text": "too long"},
        {"text": "ok", "include_stats": "yes"},
    ):
        with pytest.raises(ServiceError) as exc_info:
            await tool.invoke(bad_args, principal=None)
        assert exc_info.value.code is ErrorCode.INVALID_REQUEST


# ---------------------------------------------------------------------------
# example_chunker
# ---------------------------------------------------------------------------


class TestExampleChunkerContract(ChunkerContract):
    @pytest.fixture
    def chunker(self) -> ExampleParagraphChunker:
        return ExampleParagraphChunker()


def test_example_chunker_splits_on_blank_lines_and_keeps_pages() -> None:
    doc = LoadedDocument(
        pages=[
            Page(1, "First paragraph.\n\nSecond paragraph."),
            Page(2, "   "),
            Page(3, "Third paragraph."),
        ]
    )
    chunks = ExampleParagraphChunker(max_chars=100).chunk(doc)

    assert [(c.index, c.text, c.page) for c in chunks] == [
        (0, "First paragraph.", 1),
        (1, "Second paragraph.", 1),
        (2, "Third paragraph.", 3),
    ]


def test_example_chunker_splits_long_paragraphs_within_max_chars() -> None:
    doc = LoadedDocument(pages=[Page(1, "alpha beta gamma delta epsilon")])
    chunks = ExampleParagraphChunker(max_chars=12).chunk(doc)

    assert [c.text for c in chunks] == ["alpha beta", "gamma delta", "epsilon"]
    assert all(len(c.text) <= 12 for c in chunks)


def test_example_chunker_config_validation() -> None:
    chunker_plugin.manifest.validate_config({})
    chunker_plugin.manifest.validate_config({"max_chars": 250})
    assert chunker_plugin.factory({"max_chars": 250}).max_chars == 250

    for bad_config in (
        {"max_chars": 0},
        {"max_chars": -10},
        {"max_chars": "100"},
        {"max_chars": 100, "unknown": True},
    ):
        with pytest.raises(ManifestError):
            chunker_plugin.manifest.validate_config(bad_config)


# ---------------------------------------------------------------------------
# plugins/marketplace/index.json
# ---------------------------------------------------------------------------


def test_marketplace_catalog_matches_example_plugins_and_is_unsigned() -> None:
    from ldk_core.plugins import load_registry_index

    index = load_registry_index(CATALOG_PATH)

    assert index.schema_version == 1
    assert index.generated_at
    assert index.signer_key_id is None
    assert len(index.entries) == len(EXAMPLE_PLUGINS)

    by_id = {f"{entry.kind.value}.{entry.name}": entry for entry in index.entries}
    for dir_name, pkg_name, expected_kind, expected_name in EXAMPLE_PLUGINS:
        manifest = load_manifest(pkg_name)
        entry_id = f"{expected_kind.value}.{expected_name}"
        assert entry_id in by_id
        entry = by_id[entry_id]

        assert entry.kind == manifest.kind
        assert entry.name == manifest.name
        assert entry.version == manifest.version
        assert entry.description == manifest.description
        assert sorted(p.value for p in entry.permissions) == sorted(
            p.value for p in manifest.permissions
        )

        pyproject = tomllib.loads((EXAMPLES_DIR / dir_name / "pyproject.toml").read_text("utf-8"))
        dist_norm = pyproject["project"]["name"].replace("-", "_")
        assert entry.wheel == f"{dist_norm}-{manifest.version}-py3-none-any.whl"

        # Honestly marked unsigned until built and signed by an operator key.
        assert entry.sha256 is None
        assert entry.signature is None
        assert entry.signature_scheme is None
