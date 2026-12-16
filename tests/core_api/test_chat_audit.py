"""Verify chat audit events record who, which model, which documents, and locality."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

from core_api_helpers import FakeEmbedder

from core_api.domain.access import Access
from core_api.domain.retrieval import Hit
from core_api.ports.models import Delta, Done
from core_api.ports.stores import AuditEvent
from core_api.services.chat import Answered, ChatService


def test_chat_records_audit_with_documents_model_actor_and_locality() -> None:
    doc_id = uuid4()
    chunk_id = uuid4()
    ws_id = uuid4()
    recorded: list[AuditEvent] = []

    class _Audit:
        async def record(self, event: AuditEvent) -> None:
            recorded.append(event)

    class _Models:
        async def stream_chat(self, *_args, **_kwargs):
            yield Delta("hello")
            yield Done(model="llama3.1", tokens_in=10, tokens_out=4)

    store = AsyncMock()
    store.search.return_value = (
        [Hit(chunk_id=chunk_id, document_id=doc_id, title="handbook.pdf", page=2, text="policy")],
        [],
    )
    chat = ChatService(
        index=store,
        embedder=FakeEmbedder(),
        models=_Models(),
        provenance=store,
        audit=_Audit(),
        default_model="llama3.1",
    )
    access = Access("alice", ws_id, "owner", frozenset({"chat"}), "session")

    async def run() -> None:
        prepared = await chat.prepare(
            access,
            history=[],
            question="what is the policy?",
            model=None,
            external_id=None,
            request_id="req-123",
        )
        events = [event async for event in chat.stream(prepared)]
        assert isinstance(events[-1], Answered)

    asyncio.run(run())
    assert len(recorded) == 1
    evt = recorded[0]
    assert evt.actor == "alice"
    assert evt.workspace_id == ws_id
    assert evt.action == "chat.completion"
    assert evt.model == "llama3.1"
    assert evt.egress is False
    assert evt.request_id == "req-123"
    assert evt.detail["document_ids"] == [str(doc_id)]
    assert evt.detail["document_titles"] == ["handbook.pdf"]
    assert evt.detail["stayed_local"] is True
