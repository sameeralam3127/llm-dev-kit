"""OpenAI-compatible endpoints so any OpenAI client (SDKs, LangChain, curl)
can use the RAG pipeline as a model backend.

This module only translates: OpenAI's request in, OpenAI's response or SSE
stream out. Retrieval, the prompt, the answer cache and the model call are
``rag_service.chat.RagPipeline``, shared with /chat and /chat/stream, so a
repeated question is answered from the cache here too, and a streamed answer
is cached once it completes. A cached answer streams as one content chunk.

Every model exposed here answers with retrieval-augmented context. The Bearer
token says who is calling: a personal API key (``sk-ldk-...``) or an access
token from the web app. Calls without one get 401. Cloud models use the keys
llm-service is configured with; a caller's Bearer is never forwarded.
"""

import json
import time
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StrictBool

from devkit_common.auth import require
from ldk_core.auth import CHAT
from ldk_core.errors import ErrorCode, ServiceError, bad_request
from ldk_core.observability import get_logger
from rag_service.chat import RagPipeline

_log = get_logger(__name__)

router = APIRouter(prefix="/v1", tags=["openai-compat"], dependencies=[Depends(require(CHAT))])


class ChatMessageIn(BaseModel):
    """An OpenAI chat message whose content is a string or list of text parts."""

    role: Literal["system", "user", "assistant"]
    content: str | list[dict[str, Any]] = ""

    def text(self) -> str:
        if isinstance(self.content, str):
            return self.content
        return " ".join(
            part["text"]
            for part in self.content
            if isinstance(part, dict)
            and part.get("type") == "text"
            and isinstance(part.get("text"), str)
        )


class ChatCompletionRequest(BaseModel):
    """Validated subset of OpenAI's ``/v1/chat/completions`` payload."""

    model: str | None = Field(default=None, max_length=200)
    messages: list[ChatMessageIn] = Field(default_factory=list, max_length=200)
    stream: StrictBool = False


def _extract_query(messages: list[ChatMessageIn]) -> tuple[str, str | None]:
    """Return (latest user message, conversation transcript before it)."""
    query = ""
    last_user_index = -1
    for index in range(len(messages) - 1, -1, -1):
        if messages[index].role == "user":
            query = messages[index].text()
            last_user_index = index
            break

    history_lines = [
        f"{message.role.capitalize()}: {message.text()}"
        for message in messages[:last_user_index]
        if message.role in {"user", "assistant"} and message.text().strip()
    ]
    return query, "\n".join(history_lines) or None


def _completion_body(model: str, text: str) -> dict:
    return {
        "id": f"chatcmpl-{uuid4().hex}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": text},
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
    }


@router.get("/models")
async def list_models(request: Request) -> dict:
    models = await request.app.state.llm.models()
    return {
        "object": "list",
        "data": [{"id": model, "object": "model", "owned_by": "llm-dev-kit"} for model in models],
    }


def _user_scope(request: Request) -> str:
    """Scope cached answers to the authenticated caller's verified subject."""
    principal = getattr(request.state, "principal", None)
    subject = getattr(principal, "subject", None)
    if isinstance(subject, str) and subject.strip():
        return subject.strip()
    return "anonymous"


@router.post("/chat/completions")
async def chat_completions(body: ChatCompletionRequest, request: Request):
    settings = request.app.state.settings
    model = body.model or settings.default_chat_model
    stream = body.stream
    user_scope = _user_scope(request)

    query, history = _extract_query(body.messages)
    if not query.strip():
        raise bad_request("No user message provided")

    pipeline = RagPipeline(
        llm=request.app.state.llm,
        cache=request.app.state.cache,
        retriever=request.app.state.retriever,
    )

    if not stream:
        answer = await pipeline.answer(query, model, history=history, user_scope=user_scope)
        return _completion_body(answer.model or model, answer.text)

    # Retrieval happens here, before any response: an outage is an HTTP error.
    prepared = await pipeline.prepare(query, model, history=history, user_scope=user_scope)

    # Not part of OpenAI's format: the passages retrieved for this answer, in
    # the shape core-api sends, so the web app can show where it came from.
    citations = [
        {"index": i, "title": None, "page": None, "snippet": text[:600]}
        for i, text in enumerate(prepared.sources, start=1)
    ]
    completion_id = f"chatcmpl-{uuid4().hex}"
    created = int(time.time())

    def chunk(delta: dict, finish_reason: str | None = None, **extra: object) -> str:
        payload = {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}],
            **extra,
        }
        return f"data: {json.dumps(payload)}\n\n"

    def error_event(code: ErrorCode, message: str) -> str:
        # The shape OpenAI sends; its SDKs raise on it instead of returning text.
        payload = {"error": {"message": message, "type": code.value, "code": code.value}}
        return f"data: {json.dumps(payload)}\n\n"

    # Wait for the first piece before answering: a failure that early (an
    # unknown model, llm-service down) becomes an ordinary error response,
    # not a 200 stream an SDK would read as a finished answer.
    pieces = pipeline.stream(prepared, model)
    try:
        first: str | None = await anext(pieces)
    except StopAsyncIteration:
        first = None

    async def sse():
        try:
            yield chunk({"role": "assistant", "content": ""})
            if first is None:
                yield chunk({}, "stop", citations=citations)
                yield "data: [DONE]\n\n"
                return
            yield chunk({"content": first})
            async for piece in pieces:
                yield chunk({"content": piece})
        except ServiceError as exc:
            # Headers are sent: report the failure in the stream, and never
            # follow it with finish_reason "stop" or [DONE].
            yield error_event(exc.code, exc.message)
            return
        except Exception:  # noqa: BLE001 - any failure must end the stream as failed
            _log.exception("stream failed after it started")
            yield error_event(ErrorCode.INTERNAL, "The answer stopped unexpectedly")
            return
        finally:
            await pieces.aclose()
        yield chunk({}, "stop", citations=citations)
        yield "data: [DONE]\n\n"

    return StreamingResponse(sse(), media_type="text/event-stream")
