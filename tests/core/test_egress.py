"""Unit tests for shared egress detection, router normalization, and v3 api_key rejection."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from core_api.api.openai import ChatCompletionIn, MessageIn, chat_completions
from ldk_core.egress import is_ollama_cloud
from ldk_core.errors import ErrorCode, ServiceError
from llm_service.providers.router import split_model


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("gpt-oss:120b-cloud", True),
        ("glm-4.6:cloud", True),
        ("kimi-k2-cloud", True),
        ("GPT-OSS:120B-CLOUD", True),
        ("  foo:bar:cloud  ", True),
        ("foo:bar:120b-cloud", True),
        ("foo-cloud:latest", True),
        (":cloud", True),
        ("cloud", False),
        ("", False),
        ("   ", False),
        ("cloudy-llama", False),
        ("llama:cloudless", False),
        ("llama3.1:8b-instruct-q4_K_M", False),
        ("hf.co/org/model:Q4_K_M", False),
    ],
)
def test_is_ollama_cloud(model: str, expected: bool) -> None:
    assert is_ollama_cloud(model) is expected


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("OpenAI/gpt-4o", ("openai", "gpt-4o")),
        (" openai/gpt-4o", ("openai", "gpt-4o")),
        ("\tAnthropic/claude-sonnet-5", ("anthropic", "claude-sonnet-5")),
        ("GEMINI/gemini-2.5-flash", ("gemini", "gemini-2.5-flash")),
        ("openai/", ("ollama", "openai/")),
        ("library/llama3.1", ("ollama", "library/llama3.1")),
    ],
)
def test_split_model_normalizes_prefix(model: str, expected: tuple[str, str]) -> None:
    assert split_model(model) == expected


def test_core_api_openai_keeps_extra_fields_and_rejects_api_key() -> None:
    # OpenAI SDK sends extra fields like temperature/top_p that must still be accepted.
    allowed = ChatCompletionIn(
        model="llama3.1",
        messages=[MessageIn(role="user", content="hi")],
        temperature=0.2,  # type: ignore[call-arg]
    )
    assert allowed.api_key is None

    # A non-null per-request api_key must be rejected with 403 Forbidden.
    body = ChatCompletionIn(
        model="openai/gpt-4o",
        messages=[MessageIn(role="user", content="hi")],
        api_key="sk-caller",
    )
    chat_service = SimpleNamespace(prepare=AsyncMock())
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(chat=chat_service)))
    access = SimpleNamespace(user_id="alice")
    with pytest.raises(ServiceError) as exc_info:
        asyncio.run(chat_completions(body, access, request, "req-1"))  # type: ignore[arg-type]
    assert exc_info.value.code is ErrorCode.FORBIDDEN
    chat_service.prepare.assert_not_called()

    # Empty string is also non-null and rejected.
    empty_key = ChatCompletionIn(
        model="llama3.1",
        messages=[MessageIn(role="user", content="hi")],
        api_key="",
    )
    with pytest.raises(ServiceError) as exc_info:
        asyncio.run(chat_completions(empty_key, access, request, "req-2"))  # type: ignore[arg-type]
    assert exc_info.value.code is ErrorCode.FORBIDDEN
