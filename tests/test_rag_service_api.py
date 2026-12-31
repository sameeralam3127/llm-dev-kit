"""rag-service endpoints through the registry: the real PDF loader and
chunker plugins, an in-memory vector store, and fakes for llm-service and Redis.
"""

import json

import pytest
from fastapi.testclient import TestClient
from identity import Issuer
from memory_store import MemoryVectorStore
from pdfs import make_pdf

import rag_service.main as main
from devkit_common.config import Settings
from ldk_core.auth import auth_headers
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.plugins import CHUNKER, LOADER, VECTOR_STORE, Plugin, PluginRegistry, parse_manifest
from ldk_plugin_chroma import ChromaVectorStore
from ldk_plugin_chunker_fixed import FixedWindowChunker
from ldk_plugin_chunker_fixed import plugin as chunker_plugin
from ldk_plugin_loader_pdf import PdfLoader
from ldk_plugin_loader_pdf import plugin as loader_plugin


class FakeLLMClient:
    """Stands in for llm-service: every text embeds to the same vector."""

    def __init__(self, *_: object) -> None:
        self.prompts: list[str] = []
        self.api_keys: list[str | None] = []
        # The Authorization this client would send to llm-service, per call.
        self.forwarded: list[str | None] = []
        self.embed_error: ServiceError | None = None
        # Raised by generate_stream after this many deltas.
        self.stream_error: ServiceError | None = None
        self.stream_error_after = 0

    async def models(self) -> list[str]:
        return ["llama3.1"]

    async def embed_one(self, text: str) -> list[float] | None:
        return [1.0, 0.0]

    async def embed_many(self, texts: list[str]) -> list[list[float]]:
        if self.embed_error:
            raise self.embed_error
        return [[1.0, 0.0] for _ in texts]

    async def generate(self, prompt: str, model=None, api_key=None, options=None) -> dict:
        self.prompts.append(prompt)
        self.api_keys.append(api_key)
        self.forwarded.append(auth_headers().get("Authorization"))
        return {"response": "grounded answer", "model": model, "provider": "ollama"}

    async def generate_stream(self, prompt: str, model=None, api_key=None, options=None):
        self.prompts.append(prompt)
        self.api_keys.append(api_key)
        self.forwarded.append(auth_headers().get("Authorization"))
        for index, piece in enumerate(["grounded ", "answer"]):
            if self.stream_error and index == self.stream_error_after:
                raise self.stream_error
            yield piece

    async def close(self) -> None:
        pass


class NoCache:
    def __init__(self, *_: object) -> None:
        self.bumps = 0
        self.bump_error: Exception | None = None

    async def revision(self):
        return 0

    async def bump_revision(self):
        if self.bump_error:
            raise self.bump_error
        self.bumps += 1

    async def get(self, prompt, model=None, *, revision=None):
        return None

    async def set(self, prompt, model, value, *, revision=None):
        pass

    async def stats(self):
        return {"status": "connected", "keys": 0}

    async def clear(self):
        return 0

    async def close(self):
        pass


class OfflineStore(MemoryVectorStore):
    async def count(self, collection_id=None) -> int:
        raise ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "Chroma unavailable")

    async def clear(self, collection_id: str) -> None:
        raise ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "Chroma unavailable")


def _registry(store: MemoryVectorStore) -> PluginRegistry:
    registry = PluginRegistry()
    manifest = parse_manifest(
        {"name": "chroma", "version": "0.0.0", "kind": "vector_store", "description": "memory"}
    )
    registry.register(Plugin(manifest, lambda _: store))
    registry.register(loader_plugin)
    registry.register(chunker_plugin)
    return registry


@pytest.fixture
def store() -> MemoryVectorStore:
    # Registered under the name rag-service asks for.
    return MemoryVectorStore(name="chroma")


@pytest.fixture
def issuer() -> Issuer:
    return Issuer()


def _patch(monkeypatch: pytest.MonkeyPatch, store: MemoryVectorStore, issuer: Issuer):
    monkeypatch.setattr(main, "build_registry", lambda settings: _registry(store))
    monkeypatch.setattr(main, "LLMServiceClient", FakeLLMClient)
    monkeypatch.setattr(main, "ChatCache", NoCache)
    monkeypatch.setattr(
        main, "build_authenticator", lambda registry, settings: issuer.authenticator()
    )


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch, store: MemoryVectorStore, issuer: Issuer):
    """Every request carries an admin token unless the test says otherwise."""
    _patch(monkeypatch, store, issuer)
    with TestClient(main.app, headers=issuer.bearer("admin")) as client:
        yield client


def _upload(client: TestClient, data: bytes, content_type: str = "application/pdf"):
    return client.post("/ingest/pdf", files={"file": ("notes.pdf", data, content_type)})


def test_ingest_then_chat_uses_the_document(client, store: MemoryVectorStore) -> None:
    res = _upload(client, make_pdf(["Sovereign mode keeps every byte local.", "Page two."]))
    assert res.status_code == 200
    assert res.json() == {"chunks": 1}

    stored = list(store._collections["documents"].values())
    assert len(stored) == 1
    assert stored[0].page == 1
    assert stored[0].metadata == {"filename": "notes.pdf"}
    assert stored[0].id.endswith(":0")

    chat = client.post("/chat", json={"message": "What does sovereign mode do?"}).json()
    assert chat["response"] == "grounded answer"
    assert chat["sources"] == ["Sovereign mode keeps every byte local.\nPage two."]
    assert "every byte local" in client.app.state.llm.prompts[-1]


def test_document_stats_and_clear(client) -> None:
    assert client.get("/documents/stats").json() == {"status": "connected", "document_count": 0}
    _upload(client, make_pdf(["x " * 400]))
    assert client.get("/documents/stats").json()["document_count"] == 2
    assert client.post("/documents/clear").json() == {"cleared": True}
    assert client.get("/documents/stats").json()["document_count"] == 0


def test_store_outage_degrades_like_before(monkeypatch: pytest.MonkeyPatch, issuer: Issuer) -> None:
    _patch(monkeypatch, OfflineStore(name="chroma"), issuer)
    with TestClient(main.app, headers=issuer.bearer("admin")) as client:
        assert client.get("/documents/stats").json() == {
            "status": "offline",
            "document_count": 0,
        }
        assert client.post("/documents/clear").json() == {"cleared": False}


def test_ingest_bumps_the_cache_revision(client) -> None:
    assert _upload(client, make_pdf(["some text"])).status_code == 200
    assert client.app.state.cache.bumps == 1


def test_a_failed_ingest_does_not_bump_the_revision(client) -> None:
    assert _upload(client, b"hello", content_type="text/plain").status_code == 400
    assert client.app.state.cache.bumps == 0


def test_clearing_documents_bumps_the_cache_revision(client) -> None:
    assert client.post("/documents/clear").json() == {"cleared": True}
    assert client.app.state.cache.bumps == 1


def test_a_failed_clear_does_not_bump_the_revision(monkeypatch, issuer) -> None:
    _patch(monkeypatch, OfflineStore(name="chroma"), issuer)
    with TestClient(main.app, headers=issuer.bearer("admin")) as client:
        assert client.post("/documents/clear").json() == {"cleared": False}
        assert client.app.state.cache.bumps == 0


def test_a_bump_failure_does_not_fail_the_upload_or_the_clear(client) -> None:
    client.app.state.cache.bump_error = ConnectionError("redis down")
    assert _upload(client, make_pdf(["some text"])).status_code == 200
    assert client.post("/documents/clear").json() == {"cleared": True}


class SearchDownStore(MemoryVectorStore):
    async def search(self, embedding, *, scope, top_k):
        raise ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "Chroma unavailable")


@pytest.fixture
def search_down_client(monkeypatch: pytest.MonkeyPatch, issuer: Issuer):
    _patch(monkeypatch, SearchDownStore(name="chroma"), issuer)
    with TestClient(main.app, headers=issuer.bearer("admin")) as client:
        yield client


def test_a_store_outage_fails_chat_instead_of_answering_ungrounded(search_down_client) -> None:
    res = search_down_client.post("/chat", json={"message": "anything"})
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "upstream_unavailable"
    assert search_down_client.app.state.llm.prompts == []


def test_a_store_outage_fails_v1_chat_before_any_generation(search_down_client) -> None:
    body = {"messages": [{"role": "user", "content": "hi"}]}
    for stream in (False, True):
        res = search_down_client.post("/v1/chat/completions", json={**body, "stream": stream})
        assert res.status_code == 503
    assert search_down_client.app.state.llm.prompts == []


def test_a_store_outage_streams_an_error_and_no_delta(search_down_client) -> None:
    res = search_down_client.post("/chat/stream", json={"message": "anything"})
    lines = [json.loads(line) for line in res.text.splitlines()]
    assert lines == [{"error": "Chroma unavailable"}]
    assert search_down_client.app.state.llm.prompts == []


def test_an_empty_healthy_index_still_answers_ungrounded(client) -> None:
    res = client.post("/chat", json={"message": "anything"})
    assert res.status_code == 200
    assert res.json()["sources"] == []
    assert len(client.app.state.llm.prompts) == 1


def test_bad_uploads_are_400_envelopes(client) -> None:
    wrong_type = _upload(client, b"hello", content_type="text/plain")
    assert wrong_type.status_code == 400
    assert wrong_type.json()["error"]["message"] == "Only PDF uploads are supported"

    not_a_pdf = _upload(client, b"%PDF-1.4 garbage")
    assert not_a_pdf.status_code == 400
    assert not_a_pdf.json()["error"]["code"] == "invalid_request"

    no_text = _upload(client, make_pdf([""]))
    assert no_text.json()["error"]["message"] == "No readable text in PDF"


def test_embedding_failure_surfaces_as_the_upstream_error(client) -> None:
    client.app.state.llm.embed_error = ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "down")
    res = _upload(client, make_pdf(["text"]))
    assert res.status_code == 503
    assert res.json()["error"] == {"code": "upstream_unavailable", "message": "down"}


def test_openai_endpoint_without_a_user_message(client) -> None:
    res = client.post(
        "/v1/chat/completions", json={"messages": [{"role": "system", "content": "x"}]}
    )
    assert res.status_code == 400
    assert res.json()["error"]["message"] == "No user message provided"


@pytest.mark.parametrize(
    "payload",
    [
        {"messages": "not-a-list"},
        {"messages": [{"role": "tool", "content": "x"}]},
        {"messages": [{"role": "user", "content": 123}]},
        {"messages": [{"role": "user", "content": "hi"}], "stream": "yes"},
    ],
)
def test_openai_endpoint_validates_request_schema(client, payload: dict) -> None:
    res = client.post("/v1/chat/completions", json=payload)
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "invalid_request"


def test_openai_streaming_still_works(client) -> None:
    res = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hi"}], "stream": True},
    )
    assert res.text.endswith("data: [DONE]\n\n")
    assert '"content": "grounded "' in res.text


def test_real_build_registry_configures_the_rag_plugins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CHROMA_HOST", "chroma.test")
    monkeypatch.setenv("CHROMA_PORT", "9000")
    registry = main.build_registry(Settings())
    store = registry.get(VECTOR_STORE, "chroma")
    assert isinstance(store, ChromaVectorStore)
    assert (store.host, store.port, store.prefix) == ("chroma.test", 9000, "")
    assert isinstance(registry.get(LOADER, "pdf"), PdfLoader)
    chunker = registry.get(CHUNKER, "fixed")
    assert isinstance(chunker, FixedWindowChunker)
    assert (chunker.size, chunker.overlap) == (500, 50)


# ------------------------------------------------------------ authentication

NO_CREDENTIAL = {"Authorization": ""}
PROTECTED = [
    ("GET", "/models"),
    ("POST", "/chat"),
    ("POST", "/chat/stream"),
    ("POST", "/ingest/pdf"),
    ("GET", "/cache/stats"),
    ("POST", "/cache/clear"),
    ("GET", "/documents/stats"),
    ("POST", "/documents/clear"),
    ("GET", "/v1/models"),
    ("POST", "/v1/chat/completions"),
]


def test_every_route_but_health_needs_a_credential(client) -> None:
    assert client.get("/health", headers=NO_CREDENTIAL).status_code == 200
    for method, path in PROTECTED:
        res = client.request(method, path, headers=NO_CREDENTIAL)
        assert res.status_code == 401, path
        assert res.json()["error"]["code"] == "unauthorized", path
        assert res.headers["www-authenticate"].startswith("Bearer"), path


def test_a_viewer_can_chat_but_not_ingest(client, issuer: Issuer) -> None:
    viewer = issuer.bearer("viewer")
    assert client.post("/chat", json={"message": "hi"}, headers=viewer).status_code == 200

    res = client.post(
        "/ingest/pdf", files={"file": ("a.pdf", make_pdf(["x"]), "application/pdf")}, headers=viewer
    )
    assert res.status_code == 403
    assert res.json()["error"]["code"] == "forbidden"


def test_plugin_inventory_is_admin_only_and_lists_no_configuration(client, issuer: Issuer) -> None:
    assert client.get("/plugins", headers=issuer.bearer("user")).status_code == 403

    res = client.get("/plugins")  # the fixture's default token is an admin's
    assert res.status_code == 200
    rows = {(p["kind"], p["name"]): p for p in res.json()}
    assert {("loader", "pdf"), ("chunker", "fixed"), ("vector_store", "chroma")} & set(rows)
    assert all(
        set(row) == {"kind", "name", "version", "enabled", "description", "permissions"}
        for row in rows.values()
    )


def test_a_user_can_ingest_but_only_an_admin_can_clear(client, issuer: Issuer) -> None:
    user = issuer.bearer("user")
    res = client.post(
        "/ingest/pdf", files={"file": ("a.pdf", make_pdf(["x"]), "application/pdf")}, headers=user
    )
    assert res.status_code == 200
    assert client.post("/documents/clear", headers=user).status_code == 403
    assert client.post("/cache/clear", headers=user).status_code == 403
    assert client.post("/documents/clear").status_code == 200  # the fixture's admin


def test_v1_accepts_a_personal_api_key(client, issuer: Issuer) -> None:
    issuer.api_keys["sk-ldk-sdk-key-0001"] = "viewer"
    res = client.post(
        "/v1/chat/completions",
        json={"model": "llama3.1", "messages": [{"role": "user", "content": "hi"}]},
        headers={"Authorization": "Bearer sk-ldk-sdk-key-0001"},
    )
    assert res.status_code == 200
    # llm-service gets the exchanged token, never the key itself, and the
    # Bearer is an identity, not a cloud key.
    llm = client.app.state.llm
    assert llm.forwarded[-1].startswith("Bearer ey")
    assert llm.api_keys[-1] is None


def test_the_callers_token_reaches_llm_service_while_streaming(client, issuer: Issuer) -> None:
    token = issuer.token("user")
    res = client.post(
        "/chat/stream", json={"message": "hi"}, headers={"Authorization": f"Bearer {token}"}
    )
    assert res.status_code == 200
    assert client.app.state.llm.forwarded == [f"Bearer {token}"]


def test_a_cloud_key_as_the_bearer_is_refused_not_forwarded(client) -> None:
    """Before v2 a Bearer that was not an identity was a cloud key passed on to
    llm-service. Now it is just an unknown credential."""
    body = {"model": "openai/gpt-4o", "messages": [{"role": "user", "content": "hi"}]}
    for bearer in ("sk-openai-real", "sk-local-x"):
        res = client.post(
            "/v1/chat/completions", json=body, headers={"Authorization": f"Bearer {bearer}"}
        )
        assert res.status_code == 401, bearer
    assert client.app.state.llm.api_keys == []


def test_one_requests_identity_does_not_leak_into_the_next(client, issuer: Issuer) -> None:
    assert (
        client.post("/chat", json={"message": "a"}, headers=issuer.bearer("user")).status_code
        == 200
    )
    res = client.post("/chat", json={"message": "b"}, headers=NO_CREDENTIAL)
    assert res.status_code == 401
    forwarded = client.app.state.llm.forwarded
    assert len(forwarded) == 1 and forwarded[0].startswith("Bearer ")


def test_a_document_over_the_chunk_cap_is_refused_before_embedding(
    client, store: MemoryVectorStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "MAX_CHUNKS_PER_DOCUMENT", 1)
    res = _upload(client, make_pdf(["x " * 400]))
    assert res.status_code == 400
    assert "chunks" in res.json()["error"]["message"]
    assert not store._collections.get("documents")
    assert client.app.state.cache.bumps == 0


# ------------------------------------------------------------ failed /v1 streams
# A failed generation must never look like a finished answer to an OpenAI
# client: before the first token it is an HTTP error; after it, an error event
# and no finish_reason "stop" or [DONE].

STREAM_BODY = {"messages": [{"role": "user", "content": "hi"}], "stream": True}


def _frames(text: str) -> list:
    data = [line[len("data: ") :] for line in text.split("\n\n") if line.startswith("data: ")]
    return [item if item == "[DONE]" else json.loads(item) for item in data]


def test_a_failure_before_the_first_token_is_an_http_error_not_a_stream(client) -> None:
    client.app.state.llm.stream_error = ServiceError(ErrorCode.UPSTREAM_ERROR, "model not found")
    res = client.post("/v1/chat/completions", json=STREAM_BODY)
    assert res.status_code == 502
    assert res.headers["content-type"].startswith("application/json")
    assert res.json()["error"] == {"code": "upstream_error", "message": "model not found"}


def test_a_failure_mid_stream_ends_with_an_error_event_and_no_done(client) -> None:
    client.app.state.llm.stream_error = ServiceError(ErrorCode.UPSTREAM_ERROR, "model crashed")
    client.app.state.llm.stream_error_after = 1
    res = client.post("/v1/chat/completions", json=STREAM_BODY)
    frames = _frames(res.text)

    assert [f["choices"][0]["delta"] for f in frames[:2]] == [
        {"role": "assistant", "content": ""},
        {"content": "grounded "},
    ]
    assert frames[2] == {
        "error": {"message": "model crashed", "type": "upstream_error", "code": "upstream_error"}
    }
    assert len(frames) == 3
    assert "[DONE]" not in res.text
    assert '"finish_reason": "stop"' not in res.text
    assert "[error]" not in res.text


def test_a_successful_stream_is_unchanged(client) -> None:
    frames = _frames(client.post("/v1/chat/completions", json=STREAM_BODY).text)
    assert [f["choices"][0] for f in frames[:-1]] == [
        {"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": None},
        {"index": 0, "delta": {"content": "grounded "}, "finish_reason": None},
        {"index": 0, "delta": {"content": "answer"}, "finish_reason": None},
        {"index": 0, "delta": {}, "finish_reason": "stop"},
    ]
    assert frames[-1] == "[DONE]"


def test_the_final_stream_chunk_lists_the_retrieved_passages(client) -> None:
    assert _upload(client, make_pdf(["Sovereign mode keeps every byte local."])).status_code == 200
    frames = _frames(client.post("/v1/chat/completions", json=STREAM_BODY).text)
    final = frames[-2]
    assert final["choices"][0]["finish_reason"] == "stop"
    citations = final["citations"]
    assert citations, "a grounded answer names its passages"
    assert [c["index"] for c in citations] == list(range(1, len(citations) + 1))
    assert any("Sovereign mode" in c["snippet"] for c in citations)
    # Only the last chunk carries them; token chunks stay plain OpenAI.
    assert all("citations" not in f for f in frames[:-2])


def test_the_official_openai_sdk_raises_on_both_kinds_of_failure(client, issuer) -> None:
    openai = pytest.importorskip("openai")
    token = issuer.bearer("admin")["Authorization"].removeprefix("Bearer ")
    sdk = openai.OpenAI(
        base_url="http://testserver/v1", api_key=token, http_client=client, max_retries=0
    )
    ask = {"model": "llama3.1", "messages": [{"role": "user", "content": "hi"}], "stream": True}
    llm = client.app.state.llm

    parts = [c.choices[0].delta.content or "" for c in sdk.chat.completions.create(**ask)]
    assert "".join(parts) == "grounded answer"

    llm.stream_error = ServiceError(ErrorCode.UPSTREAM_ERROR, "model not found")
    with pytest.raises(openai.APIStatusError) as before:
        sdk.chat.completions.create(**ask)
    assert before.value.status_code == 502

    llm.stream_error_after = 1
    with pytest.raises(openai.APIError, match="model not found"):
        for _ in sdk.chat.completions.create(**ask):
            pass


# ------------------------------------------------------- /v1 shares the pipeline
# /v1, /chat and /chat/stream run one pipeline (rag_service.chat.RagPipeline):
# one prompt builder and one answer cache, keyed by the question as the model
# sees it (history included), the model and the document-set revision.


class MemoryCache(NoCache):
    """An answer cache with real keys and revisions, held in a dict."""

    def __init__(self, *_: object) -> None:
        super().__init__()
        self.rev = 0
        self.answers: dict[tuple[str, str | None, int], str] = {}

    async def revision(self):
        return self.rev

    async def bump_revision(self):
        await super().bump_revision()
        self.rev += 1

    async def get(self, prompt, model=None, *, revision=None):
        rev = self.rev if revision is None else revision
        return self.answers.get((prompt.strip(), model, rev))

    async def set(self, prompt, model, value, *, revision=None):
        rev = self.rev if revision is None else revision
        self.answers[(prompt.strip(), model, rev)] = value


@pytest.fixture
def cached_client(monkeypatch: pytest.MonkeyPatch, store: MemoryVectorStore, issuer: Issuer):
    _patch(monkeypatch, store, issuer)
    monkeypatch.setattr(main, "ChatCache", MemoryCache)
    with TestClient(main.app, headers=issuer.bearer("admin")) as client:
        yield client


def _ask(client, question: str = "What does sovereign mode do?", **body):
    payload = {"messages": [{"role": "user", "content": question}], **body}
    return client.post("/v1/chat/completions", json=payload)


def _generations(client) -> int:
    return len(client.app.state.llm.prompts)


def test_v1_answers_a_repeated_question_from_the_cache(cached_client) -> None:
    _upload(cached_client, make_pdf(["Sovereign mode keeps every byte local."]))
    first = _ask(cached_client).json()
    second = _ask(cached_client).json()
    assert _generations(cached_client) == 1
    assert first["choices"][0]["message"] == second["choices"][0]["message"]
    assert second["choices"][0]["message"]["content"] == "grounded answer"
    assert second["choices"][0]["finish_reason"] == "stop"


def test_v1_and_api_chat_share_one_prompt_and_one_cache(cached_client) -> None:
    _upload(cached_client, make_pdf(["Sovereign mode keeps every byte local."]))
    chat = cached_client.post(
        "/chat", json={"message": "What does sovereign mode do?", "model": "llama3.1"}
    ).json()
    assert chat["cached"] is False
    v1 = _ask(cached_client, model="llama3.1").json()
    assert _generations(cached_client) == 1
    assert v1["choices"][0]["message"]["content"] == chat["response"]


def test_a_streamed_v1_answer_is_cached_once_it_completes_and_replays_as_a_stream(
    cached_client,
) -> None:
    first = _frames(_ask(cached_client, stream=True).text)
    replay = _frames(_ask(cached_client, stream=True).text)
    assert _generations(cached_client) == 1
    assert first[-1] == replay[-1] == "[DONE]"
    assert [f["choices"][0] for f in replay[:-1]] == [
        {"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": None},
        {"index": 0, "delta": {"content": "grounded answer"}, "finish_reason": None},
        {"index": 0, "delta": {}, "finish_reason": "stop"},
    ]


def test_ingesting_a_document_drops_cached_v1_answers(cached_client) -> None:
    _ask(cached_client)
    _upload(cached_client, make_pdf(["A new fact arrives."]))
    _ask(cached_client)
    assert _generations(cached_client) == 2


def test_a_failed_v1_answer_is_never_cached(cached_client) -> None:
    llm = cached_client.app.state.llm
    llm.stream_error = ServiceError(ErrorCode.UPSTREAM_ERROR, "model crashed")
    llm.stream_error_after = 1
    assert "[DONE]" not in _ask(cached_client, stream=True).text
    llm.stream_error = None
    _ask(cached_client, stream=True)
    assert _generations(cached_client) == 2
    _ask(cached_client)
    assert _generations(cached_client) == 2


def test_the_cache_key_separates_models_and_conversations(cached_client) -> None:
    _ask(cached_client, model="llama3.1")
    _ask(cached_client, model="openai/gpt-4o")
    history = [
        {"role": "user", "content": "Earlier question"},
        {"role": "assistant", "content": "Earlier answer"},
        {"role": "user", "content": "What does sovereign mode do?"},
    ]
    cached_client.post("/v1/chat/completions", json={"messages": history, "model": "llama3.1"})
    assert _generations(cached_client) == 3
    prompt = cached_client.app.state.llm.prompts[-1]
    assert "<history>" in prompt
    assert "Earlier question" in prompt
    assert "<question>\nWhat does sovereign mode do?\n</question>" in prompt


def test_a_cache_hit_still_needs_a_credential(cached_client) -> None:
    _ask(cached_client)
    res = cached_client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "What does sovereign mode do?"}]},
        headers={"Authorization": ""},
    )
    assert res.status_code == 401


def test_a_failed_embedding_stores_nothing_and_keeps_cached_answers(
    client, store: MemoryVectorStore
) -> None:
    client.app.state.llm.embed_error = ServiceError(ErrorCode.UPSTREAM_ERROR, "batch 3 failed")
    res = _upload(client, make_pdf(["word " * 2000]))
    assert res.status_code == 502
    assert not store._collections.get("documents")
    assert client.app.state.cache.bumps == 0
