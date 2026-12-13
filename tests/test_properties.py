"""Property-based tests: invariants that example tests only sample.

Each test states one promise a pure function makes for *every* input, and
hypothesis searches for a counterexample. The profile in ``conftest.py`` makes
the search deterministic, so CI and a laptop try the same inputs; run with
``HYPOTHESIS_PROFILE=explore`` to search further with fresh randomness.

Expected values are computed from the input, never by calling the code under
test a second way, so a property fails when the code breaks it.
"""

from __future__ import annotations

import itertools
import string

from hypothesis import assume, given
from hypothesis import strategies as st

from core_api.domain.ingestion import BACKOFF_BASE_SECONDS, BACKOFF_CAP_SECONDS, backoff_seconds
from core_api.domain.retrieval import rrf
from ldk_core.ports import LoadedDocument, Page
from ldk_plugin_chunker_fixed import FixedWindowChunker, split_text
from model_gateway.domain.egress import CLOUD_PROVIDERS, route

# --------------------------------------------------------------- fixed chunker

# Window sizes and overlaps that satisfy 0 <= overlap < size.
windows = st.integers(min_value=1, max_value=40).flatmap(
    lambda size: st.tuples(st.just(size), st.integers(min_value=0, max_value=size - 1))
)
# No whitespace at all: then no window is stripped or dropped, and the chunks
# must be exactly the raw windows.
dense_text = st.text(alphabet=string.ascii_letters + string.digits + ".,;-", max_size=300)
# Whitespace included, the case where stripping and dropping happen.
spaced_text = st.text(alphabet="ab \n\t", max_size=300)


@given(text=dense_text, window=windows)
def test_chunks_reassemble_to_the_input_with_the_stated_overlap(
    text: str, window: tuple[int, int]
) -> None:
    size, overlap = window
    chunks = split_text(text, chunk_size=size, overlap=overlap)
    step = size - overlap

    if not text:
        assert chunks == []
        return
    # Chunk i starts at i * step, so there is one per step until the text ends.
    assert len(chunks) == -(-len(text) // step)
    for i, chunk in enumerate(chunks):
        assert chunk == text[i * step : i * step + size]
    # Dropping each later chunk's overlap rebuilds the text exactly.
    rebuilt = chunks[0] + "".join(chunk[overlap:] for chunk in chunks[1:])
    assert rebuilt[: len(text)] == text
    # Consecutive full windows share exactly `overlap` characters.
    for before, after in itertools.pairwise(chunks):
        if len(before) == size and overlap:
            assert before[-overlap:] == after[:overlap]


@given(text=spaced_text, window=windows)
def test_every_non_space_character_is_in_a_chunk_taken_from_the_input(
    text: str, window: tuple[int, int]
) -> None:
    size, overlap = window
    step = size - overlap
    document = LoadedDocument(pages=(Page(number=1, text=text),))
    chunks = FixedWindowChunker(size, overlap).chunk(document)

    # The windows the docstring promises: one every `step` characters, each
    # `size` long, stripped, the whitespace-only ones dropped.
    starts = [s for s in range(0, len(text), step) if text[s : s + size].strip()]
    assert [c.text for c in chunks] == [text[s : s + size].strip() for s in starts]
    assert [c.index for c in chunks] == list(range(len(chunks)))
    assert all(c.page == 1 for c in chunks)
    # So no non-space character is lost: each lies in some kept window.
    covered = {i for s in starts for i in range(s, min(s + size, len(text)))}
    assert all(i in covered for i, ch in enumerate(text) if not ch.isspace())


# --------------------------------------------------------------------- RRF

# Search results: each list holds distinct ids, as a search returns them.
rankings = st.lists(st.lists(st.integers(0, 30), unique=True, max_size=15), max_size=4)


@given(rankings=rankings)
def test_rrf_returns_each_result_once_best_first(rankings: list[list[int]]) -> None:
    fused = rrf(rankings)
    ids = [item for item, _ in fused]

    # A permutation of the union: every result once, nothing invented.
    assert sorted(ids) == sorted({item for ranking in rankings for item in ranking})
    scores = [score for _, score in fused]
    assert scores == sorted(scores, reverse=True)
    # Each score is the sum of 1/(k + rank) over the lists it appears in.
    for item, score in fused:
        expected = sum(1 / (60 + r.index(item) + 1) for r in rankings if item in r)
        assert abs(score - expected) < 1e-12


@given(ranking=st.lists(st.integers(0, 50), unique=True, min_size=1, max_size=20))
def test_rrf_scores_fall_with_rank(ranking: list[int]) -> None:
    fused = dict(rrf([ranking]))
    scores = [fused[item] for item in ranking]
    assert all(a > b for a, b in itertools.pairwise(scores))
    assert [item for item, _ in rrf([ranking])] == ranking


@given(
    other=st.lists(st.integers(1, 40), unique=True, max_size=10),
    ranking=st.lists(st.integers(1, 40), unique=True, min_size=2, max_size=12),
    data=st.data(),
)
def test_moving_a_result_up_never_lowers_its_score(
    other: list[int], ranking: list[int], data: st.DataObject
) -> None:
    position = data.draw(st.integers(1, len(ranking) - 1), label="position")
    item = ranking[position]
    promoted = [*ranking]
    promoted.insert(position - 1, promoted.pop(position))

    before = dict(rrf([ranking, other]))[item]
    after = dict(rrf([promoted, other]))[item]
    assert after > before


# ------------------------------------------------------------ ingestion backoff

attempts = st.integers(min_value=-3, max_value=60)
jitter = st.floats(min_value=0.0, max_value=1.0, exclude_max=True)


@given(attempt=attempts, r=jitter)
def test_backoff_stays_within_the_cap(attempt: int, r: float) -> None:
    delay = backoff_seconds(attempt, lambda: r)
    assert BACKOFF_BASE_SECONDS / 2 <= delay <= BACKOFF_CAP_SECONDS


@given(attempt=attempts, r=jitter)
def test_backoff_never_shrinks_from_one_attempt_to_the_next(attempt: int, r: float) -> None:
    # With the same jitter draw: jitter spreads jobs out, it is not the trend.
    assert backoff_seconds(attempt, lambda: r) <= backoff_seconds(attempt + 1, lambda: r)


@given(attempt=st.integers(min_value=1, max_value=60))
def test_backoff_is_the_capped_exponential_scaled_by_half_to_one(attempt: int) -> None:
    exponential = min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * 2 ** (attempt - 1))
    assert backoff_seconds(attempt, lambda: 0.0) == exponential / 2
    assert backoff_seconds(attempt, lambda: 0.999999) < exponential


# --------------------------------------------------------- model-gateway egress

names = st.text(alphabet=string.ascii_lowercase + string.digits + ".-_", min_size=1, max_size=12)
local_tags = st.sampled_from(["", "latest", "7b", "8b-instruct-q4_K_M", "120b", "cloudy", "q4"])
cloud_tags = st.sampled_from(["cloud", "120b-cloud", "CLOUD", "671b-Cloud"])
prefixes = st.sampled_from(["", *sorted(CLOUD_PROVIDERS), "library", "ollama", "hf.co/user"])


@given(prefix=prefixes, name=names, tag=st.one_of(local_tags, cloud_tags), suffix=st.booleans())
def test_a_model_leaves_the_network_exactly_when_its_prefix_or_cloud_tag_says_so(
    prefix: str, name: str, tag: str, suffix: bool
) -> None:
    assume(not name.endswith("-cloud"))
    base = f"{name}-cloud" if suffix else name
    model = (f"{prefix}/" if prefix else "") + base + (f":{tag}" if tag else "")

    by_prefix = prefix in CLOUD_PROVIDERS
    tag_lower = tag.lower()
    by_tag = tag_lower == "cloud" or tag_lower.endswith("-cloud") or suffix
    decision = route(model)

    assert decision.egress is (by_prefix or by_tag), model
    if by_prefix:
        assert decision.provider == prefix
        assert decision.model == model.partition("/")[2]
    else:
        assert decision.provider == "ollama"
        assert decision.model == model


@given(name=names, loaded=st.sets(st.sampled_from(["mistral", "groq", "vllm"]), min_size=1))
def test_a_loaded_cloud_provider_counts_as_egress_too(name: str, loaded: set[str]) -> None:
    for provider in loaded:
        decision = route(f"{provider}/{name}", cloud=loaded)
        assert decision.egress and decision.provider == provider
    # The same prefix, not loaded, is a local model id and stays local.
    assume(not name.endswith("-cloud"))
    assert not route(f"vllm/{name}", cloud=()).egress
