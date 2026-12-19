"""llm-service endpoints, end to end through the registry and the real plugins.

Only the network is faked: Ollama by an in-process HTTP double, the cloud by
replacing litellm.acompletion.
"""

import contextlib
import json

import httpx
import pytest
from fake_litellm import FakeLiteLLM
from fake_ollama import FakeOllama
from fastapi.testclient import TestClient
from identity import Issuer

import ldk_plugin_litellm.provider as litellm_module
import llm_service.main as main
from devkit_common.config import Settings
from ldk_core.plugins import EMBEDDER, LLM, Plugin, PluginKind, PluginRegistry
from ldk_plugin_litellm import anthropic_plugin, gemini_plugin, openai_plugin
from ldk_plugin_ollama import (
    OllamaEmbedder,
    OllamaProvider,
    embedder_plugin,
    llm_plugin,
)


@pytest.fixture
def ollama() -> FakeOllama:
    return FakeOllama(models=("llama3.1",))


@pytest.fixture
def cloud(monkeypatch: pytest.MonkeyPatch) -> FakeLiteLLM:
    fake = FakeLiteLLM()
    monkeypatch.setattr(litellm_module.litellm, "acompletion", fake.acompletion)
    return fake


@pytest.fixture
def issuer() -> Issuer:
    return Issuer()


@pytest.fixture
def make_client(
    monkeypatch: pytest.MonkeyPatch, ollama: FakeOllama, cloud: FakeLiteLLM, issuer: Issuer
):
    """Start the app with these settings. The fake registry always has the
    cloud plugins loaded, so the tests also show that sovereign mode refuses
    them when something did load them."""
    stack = contextlib.ExitStack()

    def build_registry(settings: Settings):
        registry = PluginRegistry()
        transport = ollama.transport()
        registry.register(
            Plugin(llm_plugin.manifest, lambda c: OllamaProvider(c["host"], transport=transport))
        )
        registry.register(
            Plugin(
                embedder_plugin.manifest,
                lambda c: OllamaEmbedder(c["host"], model=c["model"], transport=transport),
            )
        )
        for plugin in (openai_plugin, gemini_plugin, anthropic_plugin):
            registry.register(plugin)
        registry.configure(PluginKind.LLM, "ollama", {"host": "http://ollama.test"})
        registry.configure(
            PluginKind.EMBEDDER,
            "ollama",
            {"host": "http://ollama.test", "model": "nomic-embed-text"},
        )
        registry.configure(PluginKind.LLM, "openai", {"api_key": "sk-server"})
        return registry, {"openai": True, "gemini": False, "anthropic": False}

    monkeypatch.setattr(main, "build_registry", build_registry)
    monkeypatch.setattr(
        main, "build_authenticator", lambda registry, settings: issuer.authenticator()
    )

    def start(**env: object) -> TestClient:
        monkeypatch.setattr(main, "settings", Settings(**env))
        # rag-service forwards the caller's token; a viewer's is enough for everything here.
        return stack.enter_context(TestClient(main.app, headers=issuer.bearer("viewer")))

    with stack:
        yield start


@pytest.fixture
def client(make_client):
    """Sovereign mode off and callers' keys allowed: every route open, as before."""
    return make_client(SOVEREIGN_MODE=False, ALLOW_REQUEST_API_KEYS=True)


def _ndjson(res: httpx.Response) -> list[dict]:
    return [json.loads(line) for line in res.text.splitlines() if line]


def test_models_lists_local_then_curated_cloud(client) -> None:
    models = client.get("/models").json()["models"]
    assert models[0] == "llama3.1"
    providers = list(dict.fromkeys(m.split("/")[0] for m in models[1:]))
    assert providers == ["openai", "gemini", "anthropic"]  # same order as before
    assert "openai/gpt-4o" in models
    assert "anthropic/claude-sonnet-5" in models


def test_generate_local(client, ollama: FakeOllama) -> None:
    res = client.post("/generate", json={"prompt": "hi", "model": "llama3.1", "api_key": "x"})
    assert res.json() == {"response": "answer to: hi", "model": "llama3.1", "provider": "ollama"}
    assert ollama.requests[-1][1]["prompt"] == "hi"


def test_generate_cloud_uses_server_key(client, cloud: FakeLiteLLM) -> None:
    res = client.post("/generate", json={"prompt": "hi", "model": "openai/gpt-4o"})
    assert res.json()["provider"] == "openai"
    assert res.json()["response"] == "gpt-4o says: hi"
    assert cloud.calls[-1]["api_key"] == "sk-server"


def test_generate_cloud_without_any_key_is_a_401_envelope(client) -> None:
    res = client.post("/generate", json={"prompt": "hi", "model": "gemini/gemini-2.5-flash"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "unauthorized"
    assert "GEMINI_API_KEY" in res.json()["error"]["message"]


def test_unknown_local_model_is_a_502_envelope(client) -> None:
    res = client.post("/generate", json={"prompt": "hi", "model": "mistral"})
    assert res.status_code == 502
    assert res.json()["error"]["message"] == "Ollama request failed (HTTP 404)"


def test_stream_ndjson_protocol_is_unchanged(client) -> None:
    res = client.post("/generate/stream", json={"prompt": "hi", "model": "llama3.1"})
    events = _ndjson(res)
    assert "".join(e.get("delta", "") for e in events) == "answer to: hi"
    assert events[-1] == {"done": True, "model": "llama3.1", "provider": "ollama"}


def test_stream_errors_are_reported_inline(client) -> None:
    events = _ndjson(client.post("/generate/stream", json={"prompt": "hi", "model": "nope"}))
    assert len(events) == 1
    assert events[0]["error"] == "Ollama request failed (HTTP 404)"


def test_embed(client) -> None:
    body = client.post("/embed", json={"texts": ["a", "b"]}).json()
    assert body["model"] == "nomic-embed-text"
    assert body["dimension"] == 768
    assert len(body["embeddings"]) == 2


def test_embed_refuses_a_different_model(client) -> None:
    res = client.post("/embed", json={"texts": ["a"], "model": "all-minilm"})
    assert res.status_code == 400
    assert "embeds with 'nomic-embed-text'" in res.json()["error"]["message"]


def test_embed_rejects_unexpected_fields(client) -> None:
    res = client.post("/embed", json={"texts": ["a"], "api_key": "sk-caller"})
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "invalid_request"


def test_validation_uses_the_envelope(client) -> None:
    res = client.post("/embed", json={"texts": []})
    assert res.status_code == 400
    assert res.json()["error"]["details"][0]["path"] == "body.texts"


def test_health_and_providers(client) -> None:
    health = client.get("/health").json()
    assert health == {
        "status": "ok",
        "offline_ready": True,
        "sovereign_mode": False,
        "cloud_providers": {"anthropic": False, "gemini": False, "openai": True},
    }
    providers = client.get("/providers").json()
    assert providers[0] == {"name": "ollama", "type": "offline", "configured": True, "prefix": ""}
    assert {p["name"]: p["configured"] for p in providers[1:]} == health["cloud_providers"]


def test_health_degrades_when_ollama_is_down(client, ollama: FakeOllama) -> None:
    ollama.down = True
    assert client.get("/health").json()["status"] == "degraded"
    assert client.get("/models").json()["models"][0] == "openai/gpt-4o"


def test_responses_carry_a_request_id(client) -> None:
    assert client.get("/models", headers={"X-Request-ID": "r-1"}).headers["x-request-id"] == "r-1"


def test_real_build_registry_configures_every_first_party_plugin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SOVEREIGN_MODE", "false")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setenv("OLLAMA_HOST", "http://ollama.test:11434")
    registry, configured = main.build_registry(Settings())

    assert registry.names(LLM) == ["anthropic", "gemini", "ollama", "openai"]
    assert registry.names(EMBEDDER) == ["ollama"]
    assert configured == {"openai": True, "gemini": False, "anthropic": False}
    ollama = registry.get(LLM, "ollama")
    assert isinstance(ollama, OllamaProvider)
    assert ollama.host == "http://ollama.test:11434"
    assert registry.get(EMBEDDER, "ollama").dimension == 768


def test_only_health_is_public(client) -> None:
    anonymous = {"Authorization": ""}
    assert client.get("/health", headers=anonymous).status_code == 200
    for method, path in [
        ("GET", "/plugins"),
        ("GET", "/providers"),
        ("GET", "/models"),
        ("POST", "/generate"),
        ("POST", "/generate/stream"),
        ("POST", "/embed"),
    ]:
        res = client.request(method, path, headers=anonymous)
        assert res.status_code == 401, path
        assert res.json()["error"]["code"] == "unauthorized", path


def test_plugin_inventory_is_admin_only_and_lists_no_configuration(client, issuer) -> None:
    assert client.get("/plugins").status_code == 403  # the fixture's token is a viewer's

    res = client.get("/plugins", headers=issuer.bearer("admin"))
    assert res.status_code == 200
    rows = {(p["kind"], p["name"]): p for p in res.json()}
    assert {("llm", "ollama"), ("embedder", "ollama"), ("llm", "openai")} <= set(rows)
    ollama = rows[("llm", "ollama")]
    assert ollama["enabled"] is True
    assert set(ollama) == {"kind", "name", "version", "enabled", "description", "permissions"}

    # The server-side OpenAI key and the Ollama host are configuration, never inventory.
    assert "sk-server" not in res.text
    assert "ollama.test" not in res.text


# ---------------------------------------------------------------- bounded generation
# Callers choose only a bounded temperature and output length; runner options
# such as num_ctx come from configuration, never from a request.


@pytest.mark.parametrize("route", ["/generate", "/generate/stream"])
def test_raw_ollama_options_are_refused(client, ollama: FakeOllama, route: str) -> None:
    res = client.post(route, json={"prompt": "hi", "options": {"num_ctx": 131072}})
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "invalid_request"
    assert not [path for path, _ in ollama.requests if path in ("/api/generate", "/api/chat")]


def test_only_bounded_temperature_and_length_reach_ollama(client, ollama: FakeOllama) -> None:
    res = client.post("/generate", json={"prompt": "hi", "temperature": 0.2, "max_tokens": 200})
    assert res.status_code == 200
    assert ollama.requests[-1][1]["options"] == {"temperature": 0.2, "num_predict": 200}


def test_default_output_length_stays_within_the_maximum(client, ollama: FakeOllama) -> None:
    client.post("/generate", json={"prompt": "hi"})
    assert 0 < ollama.requests[-1][1]["options"]["num_predict"] <= main.MAX_OUTPUT_TOKENS


@pytest.mark.parametrize(
    "field",
    [
        {"max_tokens": main.MAX_OUTPUT_TOKENS + 1},
        {"max_tokens": 0},
        {"max_tokens": -1},
        {"temperature": 2.5},
        {"temperature": -0.1},
    ],
    ids=["max_tokens-over", "max_tokens-zero", "max_tokens-unbounded", "temp-high", "temp-low"],
)
def test_out_of_range_values_are_refused(client, field: dict) -> None:
    res = client.post("/generate", json={"prompt": "hi", "model": "openai/gpt-4o", **field})
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "invalid_request"


def test_cloud_output_length_is_capped_too(client, cloud: FakeLiteLLM) -> None:
    client.post("/generate", json={"prompt": "hi", "model": "openai/gpt-4o", "max_tokens": 300})
    assert cloud.calls[-1]["max_tokens"] == 300
    res = client.post(
        "/generate",
        json={"prompt": "hi", "model": "openai/gpt-4o", "max_tokens": main.MAX_OUTPUT_TOKENS + 1},
    )
    assert res.status_code == 400


def test_prompt_length_is_bounded(client) -> None:
    res = client.post("/generate", json={"prompt": "x" * (main.MAX_PROMPT_CHARS + 1)})
    assert res.status_code == 400


def test_embed_refuses_a_batch_above_the_maximum(client) -> None:
    res = client.post("/embed", json={"texts": ["x"] * (main.MAX_EMBED_TEXTS + 1)})
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "invalid_request"
    assert client.post("/embed", json={"texts": ["x"] * main.MAX_EMBED_TEXTS}).status_code == 200


# ---------------------------------------------------------------- sovereign mode
# On by default: no model call leaves the machine. Ollama's cloud models are
# listed next to the local ones, but Ollama runs them on ollama.com.

CLOUD_OLLAMA = "gpt-oss:120b-cloud"


@pytest.fixture
def sovereign(make_client, ollama: FakeOllama):
    ollama.models = ("llama3.1", CLOUD_OLLAMA)
    return make_client()  # the defaults


def _generated(ollama: FakeOllama) -> list[dict]:
    return [body for path, body in ollama.requests if path in ("/api/generate", "/api/chat")]


def test_sovereign_mode_is_on_by_default() -> None:
    assert Settings().sovereign_mode is True
    assert Settings().allow_request_api_keys is False


def test_sovereign_models_are_local_only(sovereign) -> None:
    # Ollama's cloud model and every cloud provider are hidden, even loaded ones.
    assert sovereign.get("/models").json()["models"] == ["llama3.1"]


@pytest.mark.parametrize(
    "model",
    [
        CLOUD_OLLAMA,
        "foo:bar:cloud",
        "openai/gpt-4o",
        "OpenAI/gpt-4o",
        " openai/gpt-4o",
        "anthropic/claude-sonnet-5",
    ],
)
@pytest.mark.parametrize("route", ["/generate", "/generate/stream"])
def test_sovereign_refuses_models_that_leave_the_machine(
    sovereign, ollama: FakeOllama, cloud: FakeLiteLLM, route: str, model: str
) -> None:
    res = sovereign.post(route, json={"prompt": "secret", "model": model})
    assert res.status_code == 403
    assert res.json()["error"]["code"] == "forbidden"
    assert "SOVEREIGN_MODE=false" in res.json()["error"]["message"]
    # Refused before anything was sent anywhere.
    assert not _generated(ollama)
    assert not cloud.calls


def test_sovereign_still_answers_with_local_models(sovereign) -> None:
    res = sovereign.post("/generate", json={"prompt": "hi", "model": "llama3.1"})
    assert res.json()["response"] == "answer to: hi"


def test_sovereign_health(sovereign) -> None:
    health = sovereign.get("/health").json()
    assert health["sovereign_mode"] is True
    assert health["offline_ready"] is True


@pytest.mark.parametrize(
    "env",
    [
        {"DEFAULT_CHAT_MODEL": CLOUD_OLLAMA},
        {"DEFAULT_CHAT_MODEL": "openai/gpt-4o"},
        {"DEFAULT_EMBEDDING_MODEL": "embeddinggemma:cloud"},
    ],
)
def test_sovereign_refuses_to_start_with_a_default_model_that_leaves(env: dict) -> None:
    with pytest.raises(ValueError, match="sovereign mode cannot use it"):
        main.build_registry(Settings(**env))


def test_sovereign_never_loads_a_cloud_plugin() -> None:
    names = {ep.name for ep in main.plugin_entry_points(Settings())}
    assert {"llm.ollama", "embedder.ollama", "auth.local"} <= names
    assert not {"llm.openai", "llm.gemini", "llm.anthropic"} & names

    registry, configured = main.build_registry(Settings(OPENAI_API_KEY="sk-test"))
    assert registry.names(LLM) == ["ollama"]
    assert configured == {}


def test_without_sovereign_mode_every_plugin_loads() -> None:
    names = {ep.name for ep in main.plugin_entry_points(Settings(SOVEREIGN_MODE=False))}
    assert {"llm.ollama", "llm.openai", "llm.gemini", "llm.anthropic"} <= names


# ---------------------------------------------------------- per-request API keys
# With sovereign mode off, only keys an admin configured reach a cloud provider
# unless ALLOW_REQUEST_API_KEYS lets callers bring their own.


@pytest.fixture
def cloud_on(make_client, ollama: FakeOllama):
    ollama.models = ("llama3.1", CLOUD_OLLAMA)
    return make_client(SOVEREIGN_MODE=False)


def test_models_list_only_providers_with_a_server_key(cloud_on) -> None:
    models = cloud_on.get("/models").json()["models"]
    assert models[:2] == ["llama3.1", CLOUD_OLLAMA]
    assert {m.split("/")[0] for m in models[2:]} == {"openai"}  # the only one with a key


def test_a_callers_key_is_refused_unless_allowed(cloud_on, cloud: FakeLiteLLM) -> None:
    res = cloud_on.post(
        "/generate", json={"prompt": "hi", "model": "openai/gpt-4o", "api_key": "sk-caller"}
    )
    assert res.status_code == 403
    assert "ALLOW_REQUEST_API_KEYS=true" in res.json()["error"]["message"]
    assert not cloud.calls

    res = cloud_on.post("/generate", json={"prompt": "hi", "model": "openai/gpt-4o"})
    assert res.status_code == 200
    assert cloud.calls[-1]["api_key"] == "sk-server"


def test_a_callers_key_is_used_when_allowed(client, cloud: FakeLiteLLM) -> None:
    res = client.post(
        "/generate", json={"prompt": "hi", "model": "openai/gpt-4o", "api_key": "sk-caller"}
    )
    assert res.status_code == 200
    assert cloud.calls[-1]["api_key"] == "sk-caller"


def test_ollama_cloud_models_work_without_sovereign_mode(cloud_on, ollama: FakeOllama) -> None:
    res = cloud_on.post("/generate", json={"prompt": "hi", "model": CLOUD_OLLAMA})
    assert res.status_code == 200
    assert _generated(ollama)[-1]["model"] == CLOUD_OLLAMA


def test_offline_ready_is_false_when_the_default_model_leaves(make_client, ollama) -> None:
    ollama.models = ("llama3.1", CLOUD_OLLAMA)
    health = make_client(SOVEREIGN_MODE=False, DEFAULT_CHAT_MODEL=CLOUD_OLLAMA).get("/health")
    assert health.json()["status"] == "ok"
    assert health.json()["offline_ready"] is False
