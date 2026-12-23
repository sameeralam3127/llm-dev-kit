"""mcp-service: the built-in tools as plugins, served by the low-level server.

The expected listings and results below were captured from the FastMCP
server this replaced, so these tests prove MCP clients see no change.
"""

import asyncio
import json
import secrets
from collections.abc import Mapping
from typing import Any

import httpx
import pytest
from mcp.shared.memory import create_connected_server_and_client_session

import mcp_service.main as main
from devkit_common.config import Settings
from ldk_core.plugins import TOOL
from ldk_core.testing.contracts import ToolContract
from ldk_plugin_tools import AskTool, ListModelsTool

FASTMCP_TOOLS = [
    {
        "name": "list_models",
        "description": (
            "List all models available to the LLM Dev Kit "
            "(local Ollama + configured cloud providers)."
        ),
        "inputSchema": {"properties": {}, "title": "list_modelsArguments", "type": "object"},
        "outputSchema": {
            "properties": {
                "result": {"items": {"type": "string"}, "title": "Result", "type": "array"}
            },
            "required": ["result"],
            "title": "list_modelsOutput",
            "type": "object",
        },
    },
    {
        "name": "ask_llm_dev_kit",
        "description": (
            "Ask the RAG-enabled assistant a question. Model may be a local Ollama model\n"
            '    or a cloud model like "openai/gpt-4o" or "anthropic/claude-sonnet-5".'
        ),
        "inputSchema": {
            "properties": {
                "message": {"title": "Message", "type": "string"},
                "model": {
                    "anyOf": [{"type": "string"}, {"type": "null"}],
                    "default": None,
                    "title": "Model",
                },
            },
            "required": ["message"],
            "title": "ask_llm_dev_kitArguments",
            "type": "object",
        },
        "outputSchema": {
            "properties": {"result": {"title": "Result", "type": "string"}},
            "required": ["result"],
            "title": "ask_llm_dev_kitOutput",
            "type": "object",
        },
    },
]


class Services:
    """llm-service and rag-service as seen by the tools."""

    def __init__(self) -> None:
        self.chats: list[dict[str, Any]] = []
        self.request_ids: list[str | None] = []
        self.authorizations: list[str | None] = []
        self.down = False

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    def handle(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("connection refused", request=request)
        self.request_ids.append(request.headers.get("x-request-id"))
        self.authorizations.append(request.headers.get("authorization"))
        if request.url.path == "/models":
            return httpx.Response(200, json={"models": ["llama3.1", "openai/gpt-4o"]})
        if request.url.path == "/chat":
            self.chats.append(json.loads(request.content))
            return httpx.Response(200, json={"response": "hi there"})
        return httpx.Response(404)


@pytest.fixture
def services() -> Services:
    return Services()


def _tools(services: Services) -> list[Any]:
    transport = services.transport()
    return [
        ListModelsTool("http://llm.test", timeout_seconds=5, transport=transport),
        AskTool("http://rag.test", timeout_seconds=5, transport=transport),
    ]


class TestListModelsContract(ToolContract):
    @pytest.fixture
    def tool(self, services: Services) -> ListModelsTool:
        return _tools(services)[0]

    @pytest.fixture
    def valid_arguments(self) -> Mapping[str, Any]:
        return {}


class TestAskContract(ToolContract):
    @pytest.fixture
    def tool(self, services: Services) -> AskTool:
        return _tools(services)[1]

    @pytest.fixture
    def valid_arguments(self) -> Mapping[str, Any]:
        return {"message": "hello", "model": None}


async def _session_run(services: Services, fn, api_key: str | None = None):
    server = main.create_server("LLM Dev Kit", _tools(services), api_key=api_key)
    async with create_connected_server_and_client_session(server) as session:
        return await fn(session)


def test_tool_listing_is_unchanged(services: Services) -> None:
    async def list_tools(session):
        return (await session.list_tools()).tools

    tools = asyncio.run(_session_run(services, list_tools))
    assert [t.model_dump(exclude_none=True) for t in tools] == FASTMCP_TOOLS


def test_results_are_shaped_like_fastmcp(services: Services) -> None:
    async def call(session):
        models = await session.call_tool("list_models", {})
        answer = await session.call_tool("ask_llm_dev_kit", {"message": "hello"})
        return models, answer

    models, answer = asyncio.run(_session_run(services, call))
    assert [c.text for c in models.content] == ["llama3.1", "openai/gpt-4o"]
    assert models.structuredContent == {"result": ["llama3.1", "openai/gpt-4o"]}
    assert not models.isError
    assert [c.text for c in answer.content] == ["hi there"]
    assert answer.structuredContent == {"result": "hi there"}
    assert services.chats == [{"message": "hello", "model": None}]


def test_invalid_arguments_unknown_tools_and_outages_are_tool_errors(services: Services) -> None:
    async def calls(session):
        missing = await session.call_tool("ask_llm_dev_kit", {})
        unknown = await session.call_tool("nope", {})
        services.down = True
        down = await session.call_tool("list_models", {})
        return missing, unknown, down

    missing, unknown, down = asyncio.run(_session_run(services, calls))
    assert missing.isError and "message" in missing.content[0].text
    assert unknown.isError and "nope" in unknown.content[0].text
    assert down.isError and down.content[0].text == "Tool backend unavailable"


def test_real_build_registry_configures_both_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_SERVICE_URL", "http://llm.test:8010")
    monkeypatch.setenv("RAG_SERVICE_URL", "http://rag.test:8020")
    registry = main.build_registry(Settings())
    tools = {t.name: t for t in registry.get_all(TOOL)}
    assert set(tools) == {"list_models", "ask_llm_dev_kit"}
    assert tools["list_models"].base_url == "http://llm.test:8010"
    assert tools["ask_llm_dev_kit"].base_url == "http://rag.test:8020"


def test_each_tool_call_carries_its_own_request_id(services: Services) -> None:
    async def calls(session):
        await session.call_tool("list_models", {})
        await session.call_tool("list_models", {})
        await session.call_tool("ask_llm_dev_kit", {"message": "hello"})

    asyncio.run(_session_run(services, calls))
    first, second, third = services.request_ids
    assert first and second and third
    assert len({first, second, third}) == 3
    assert len(first) == 32  # minted per call, since stdio carries no headers


def test_tool_calls_present_the_configured_api_key(services: Services) -> None:
    async def calls(session):
        await session.call_tool("list_models", {})
        await session.call_tool("ask_llm_dev_kit", {"message": "hello"})

    key = f"sk-ldk-{secrets.token_urlsafe(16)}"
    asyncio.run(_session_run(services, calls, api_key=key))
    assert services.authorizations == [f"Bearer {key}", f"Bearer {key}"]


def test_without_a_key_tool_calls_carry_no_credential(services: Services) -> None:
    async def call(session):
        await session.call_tool("list_models", {})

    asyncio.run(_session_run(services, call))
    assert services.authorizations == [None]


def test_two_calls_share_one_client_per_tool_and_aclose_releases_it(
    services: Services, monkeypatch: pytest.MonkeyPatch
) -> None:
    created: list[httpx.AsyncClient] = []
    real_async_client = httpx.AsyncClient

    def tracked_client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        client = real_async_client(*args, **kwargs)
        created.append(client)
        return client

    monkeypatch.setattr(httpx, "AsyncClient", tracked_client)

    list_tool, ask_tool = _tools(services)
    assert len(created) == 2
    assert list_tool._client is not ask_tool._client

    async def exercise() -> None:
        await list_tool.invoke({}, principal=None)
        await list_tool.invoke({}, principal=None)
        await ask_tool.invoke({"message": "first"}, principal=None)
        await ask_tool.invoke({"message": "second"}, principal=None)
        assert len(created) == 2
        assert all(not c.is_closed for c in created)

        await list_tool.aclose()
        assert list_tool._client.is_closed
        assert not ask_tool._client.is_closed

        await ask_tool.aclose()
        assert ask_tool._client.is_closed

    asyncio.run(exercise())


def test_registry_aclose_closes_both_tool_clients(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_SERVICE_URL", "http://llm.test:8010")
    monkeypatch.setenv("RAG_SERVICE_URL", "http://rag.test:8020")
    registry = main.build_registry(Settings())
    tools = {t.name: t for t in registry.get_all(TOOL)}
    assert not tools["list_models"]._client.is_closed
    assert not tools["ask_llm_dev_kit"]._client.is_closed

    asyncio.run(registry.aclose())
    assert tools["list_models"]._client.is_closed
    assert tools["ask_llm_dev_kit"]._client.is_closed
