"""loader.pdf and chunker.fixed: contracts, plus proof nothing changed."""

import io
import random
import string
import tomllib
from importlib.metadata import EntryPoint
from pathlib import Path

import pytest
from docx import Document
from pdfs import make_pdf
from pypdf import PdfReader

from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import ENTRY_POINT_GROUP, PluginKind, PluginRegistry
from ldk_core.ports import LoadedDocument, Page
from ldk_core.testing.contracts import ChunkerContract, DocumentLoaderContract
from ldk_plugin_chunker_fixed import FixedWindowChunker, split_text
from ldk_plugin_chunker_recursive import RecursiveChunker
from ldk_plugin_chunker_recursive import split_text as recursive_split_text
from ldk_plugin_loader_docx import DocxLoader
from ldk_plugin_loader_docx import plugin as docx_plugin
from ldk_plugin_loader_pdf import PdfLoader
from ldk_plugin_loader_text import TextLoader
from ldk_plugin_loader_text import plugin as text_plugin
from rag_service.pdf import chunk_text, load_pdf


def _old_load_pdf(data: bytes) -> str:
    """rag_service.pdf.load_pdf as it was before v2."""
    reader = PdfReader(io.BytesIO(data), strict=False)
    return "\n".join(filter(None, (page.extract_text() for page in reader.pages)))


def _old_chunk_text(text: str, chunk_size: int = 500, overlap: int = 50) -> list[str]:
    """rag_service.pdf.chunk_text as it was before v2."""
    chunks: list[str] = []
    start = 0
    while start < len(text):
        chunk = text[start : start + chunk_size].strip()
        if chunk:
            chunks.append(chunk)
        start += chunk_size - overlap
    return chunks


class TestPdfLoaderContract(DocumentLoaderContract):
    @pytest.fixture
    def loader(self) -> PdfLoader:
        return PdfLoader()

    @pytest.fixture
    def sample(self) -> bytes:
        return make_pdf(["Local-first means the data stays here.", "", "Page three text."])

    @pytest.fixture
    def expected_text(self) -> str:
        return "data stays here"

    @pytest.fixture
    def malformed(self) -> bytes:
        return b"%PDF-1.4\nthis is not really a pdf"


class TestDocxLoaderContract(DocumentLoaderContract):
    @pytest.fixture
    def loader(self) -> DocxLoader:
        return DocxLoader()

    @pytest.fixture
    def sample(self) -> bytes:
        document = Document()
        document.add_paragraph("First paragraph about AI.")
        document.add_paragraph("Second paragraph about retrieval.")
        stream = io.BytesIO()
        document.save(stream)
        return stream.getvalue()

    @pytest.fixture
    def expected_text(self) -> str:
        return "First paragraph about AI."

    @pytest.fixture
    def malformed(self) -> bytes:
        return b"not a valid DOCX file"

    def test_preserves_paragraph_order(self, loader: DocxLoader, sample: bytes) -> None:
        result = loader.load(sample)

        assert result.pages[0].text == (
            "First paragraph about AI.\nSecond paragraph about retrieval."
        )

    def test_returns_exactly_one_page(self, loader: DocxLoader, sample: bytes) -> None:
        result = loader.load(sample)

        assert len(result.pages) == 1
        assert result.pages[0].number == 1

    def test_rejects_text_over_character_limit(self, sample: bytes) -> None:
        loader = DocxLoader(max_chars=10)

        with pytest.raises(ServiceError) as exc_info:
            loader.load(sample)

        assert exc_info.value.code == ErrorCode.INVALID_REQUEST


def _docx_entry_points() -> list[EntryPoint]:
    """The entry points loader_docx declares, as an install would register them."""
    pyproject = Path(__file__).parents[2] / "services/plugins/loader_docx/pyproject.toml"
    declared = tomllib.loads(pyproject.read_text())["project"]["entry-points"][ENTRY_POINT_GROUP]
    return [EntryPoint(name, value, ENTRY_POINT_GROUP) for name, value in declared.items()]


def test_docx_entry_point_registers_a_loader() -> None:
    registry = PluginRegistry()
    result = registry.load_entry_points(eps=_docx_entry_points())

    assert result.failures == []
    assert [(p.manifest.kind, p.manifest.name) for p in result.plugins] == [
        (PluginKind.LOADER, "docx")
    ]


def test_docx_plugin_applies_its_config() -> None:
    assert docx_plugin.factory({"max_chars": 10}).max_chars == 10
    assert docx_plugin.factory({}).max_chars == DocxLoader().max_chars


class TestTextLoaderContract(DocumentLoaderContract):
    @pytest.fixture
    def loader(self) -> TextLoader:
        return TextLoader()

    @pytest.fixture
    def sample(self) -> bytes:
        return b"# Title\n\nLocal-first Markdown notes."

    @pytest.fixture
    def expected_text(self) -> str:
        return "Local-first Markdown notes."

    @pytest.fixture
    def malformed(self) -> bytes:
        return b"\xff\xfe\x00invalid-utf8"

    def test_strips_utf8_bom_and_keeps_filename(self, loader: TextLoader) -> None:
        result = loader.load(b"\xef\xbb\xbfHello notes.", filename="notes.md")

        assert len(result.pages) == 1
        assert result.pages[0].text == "Hello notes."
        assert result.metadata == {"filename": "notes.md"}

    def test_rejects_empty_or_whitespace_text(self, loader: TextLoader) -> None:
        with pytest.raises(ServiceError) as exc_info:
            loader.load(b"   \n\t  ")

        assert exc_info.value.code == ErrorCode.INVALID_REQUEST

    def test_rejects_text_over_character_limit(self, sample: bytes) -> None:
        loader = TextLoader(max_chars=5)

        with pytest.raises(ServiceError) as exc_info:
            loader.load(sample)

        assert exc_info.value.code == ErrorCode.INVALID_REQUEST


def _text_entry_points() -> list[EntryPoint]:
    """The entry points loader_text declares, as an install would register them."""
    pyproject = Path(__file__).parents[2] / "services/plugins/loader_text/pyproject.toml"
    declared = tomllib.loads(pyproject.read_text())["project"]["entry-points"][ENTRY_POINT_GROUP]
    return [EntryPoint(name, value, ENTRY_POINT_GROUP) for name, value in declared.items()]


def test_text_entry_point_registers_a_loader() -> None:
    registry = PluginRegistry()
    result = registry.load_entry_points(eps=_text_entry_points())

    assert result.failures == []
    assert [(p.manifest.kind, p.manifest.name) for p in result.plugins] == [
        (PluginKind.LOADER, "text")
    ]


def test_text_plugin_applies_its_config() -> None:
    assert text_plugin.factory({"max_chars": 10}).max_chars == 10
    assert text_plugin.factory({}).max_chars == TextLoader().max_chars


class TestFixedWindowChunkerContract(ChunkerContract):
    @pytest.fixture
    def chunker(self) -> FixedWindowChunker:
        return FixedWindowChunker()


class TestRecursiveChunkerContract(ChunkerContract):
    @pytest.fixture
    def chunker(self) -> RecursiveChunker:
        return RecursiveChunker()


def test_recursive_prefers_paragraph_breaks() -> None:
    text = "Para one is here.\n\nPara two is here."
    assert recursive_split_text(text, chunk_size=20, overlap=0) == [
        "Para one is here.",
        "Para two is here.",
    ]


def test_recursive_keeps_sentences_whole() -> None:
    text = "One two three. Four five six. Seven eight nine."
    assert recursive_split_text(text, chunk_size=32, overlap=0) == [
        "One two three. Four five six.",
        "Seven eight nine.",
    ]


def test_recursive_splits_a_long_sentence_on_spaces() -> None:
    assert recursive_split_text("aaaa bbbb cccc dddd", chunk_size=10, overlap=0) == [
        "aaaa bbbb",
        "cccc dddd",
    ]


def test_recursive_cuts_only_a_word_longer_than_the_limit() -> None:
    chunks = recursive_split_text("x" * 25, chunk_size=10, overlap=0)
    assert [len(chunk) for chunk in chunks] == [10, 10, 5]


def test_recursive_overlap_repeats_trailing_sentences() -> None:
    text = "One two three. Four five six. Seven eight nine. Ten eleven twelve."
    chunks = recursive_split_text(text, chunk_size=35, overlap=20)
    assert chunks[0] == "One two three. Four five six."
    assert chunks[1].startswith("Four five six.")
    assert all(len(chunk) <= 35 for chunk in chunks)


def test_recursive_chunks_are_attributed_to_the_page_they_start_on() -> None:
    document = LoadedDocument(
        pages=[Page(1, "Para one is here."), Page(2, ""), Page(3, "Para two is here.")]
    )
    chunks = RecursiveChunker(size=20, overlap=0).chunk(document)
    assert [(c.text, c.page) for c in chunks] == [
        ("Para one is here.", 1),
        ("Para two is here.", 3),
    ]


def test_recursive_invalid_settings_are_rejected() -> None:
    with pytest.raises(ValueError, match="overlap"):
        RecursiveChunker(size=10, overlap=10)
    with pytest.raises(ValueError, match="positive"):
        recursive_split_text("abc", 0, 0)


def test_loader_text_matches_the_old_function() -> None:
    data = make_pdf(["First page.", "", "Third (bracketed) page."])
    assert PdfLoader().load(data).text == _old_load_pdf(data)


def test_loader_keeps_pages_and_filename() -> None:
    document = PdfLoader().load(make_pdf(["one", "", "three"]), filename="r.pdf")
    assert [(p.number, p.text) for p in document.pages] == [(1, "one"), (2, ""), (3, "three")]
    assert document.metadata == {"filename": "r.pdf"}


def test_loader_refuses_a_pdf_without_text() -> None:
    with pytest.raises(ServiceError) as info:
        PdfLoader().load(make_pdf(["", ""]))
    assert (info.value.code, info.value.message) == (
        ErrorCode.INVALID_REQUEST,
        "No readable text in PDF",
    )


@pytest.mark.parametrize("seed", range(20))
def test_chunks_are_identical_to_the_old_function(seed: int) -> None:
    rng = random.Random(seed)
    text = "".join(
        rng.choice(string.ascii_letters + "  \n\t.,") for _ in range(rng.randint(0, 3000))
    )
    size = rng.randint(1, 600)
    overlap = rng.randint(0, size - 1)
    expected = _old_chunk_text(text, size, overlap)
    assert split_text(text, size, overlap) == expected
    document = LoadedDocument(pages=[Page(1, text)])
    assert [c.text for c in FixedWindowChunker(size, overlap).chunk(document)] == expected


def test_chunks_are_attributed_to_the_page_they_start_on() -> None:
    document = LoadedDocument(pages=[Page(1, "a" * 30), Page(2, ""), Page(3, "b" * 30)])
    chunks = FixedWindowChunker(size=20, overlap=0).chunk(document)
    # text = 30 a's + "\n" + 30 b's: windows start at 0, 20, 40, 60
    assert [(c.text[:3], c.page) for c in chunks] == [
        ("aaa", 1),
        ("aaa", 1),
        ("bbb", 3),
        ("b", 3),
    ]


def test_invalid_window_settings_are_rejected() -> None:
    with pytest.raises(ValueError, match="overlap"):
        FixedWindowChunker(size=10, overlap=10)
    with pytest.raises(ValueError, match="positive"):
        split_text("abc", 0, 0)


def test_deprecated_shims_still_work() -> None:
    assert chunk_text("abcdefghij", chunk_size=4, overlap=1) == ["abcd", "defg", "ghij", "j"]
    assert load_pdf(io.BytesIO(make_pdf(["hello there"]))) == "hello there"
    with pytest.raises(ValueError, match="No readable text"):
        load_pdf(io.BytesIO(make_pdf([""])))
