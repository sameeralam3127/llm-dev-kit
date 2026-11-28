"""A caller-supplied conversation id belongs to the caller, not the workspace.

``X-Conversation-Id`` is chosen by the client, so two members of one workspace
(every web user shares the ``team`` workspace) can send the same value. Each
must get a conversation of their own: one member must never be able to add
messages to another member's provenance trail.
"""

from __future__ import annotations

import psycopg
from core_api_helpers import add_member, as_user, bearer, new_key, new_workspace


def ask(client, headers, question="When does BLUEFIN-42 ship?"):
    return client.post(
        "/v1/chat/completions",
        json={"model": "llama3.1", "messages": [{"role": "user", "content": question}]},
        headers=headers,
    )


def user_in(issuer, ws, sub, conversation=None):
    headers = {**as_user(issuer, sub), "X-Workspace-Id": ws}
    if conversation is not None:
        headers["X-Conversation-Id"] = conversation
    return headers


def conversations(db_url):
    """[(user_id, external_id, [message contents in order])] for every conversation."""
    with psycopg.connect(db_url) as conn:
        rows = conn.execute(
            """SELECT c.user_id, c.external_id,
                      array_agg(m.content ORDER BY m.created_at, m.role DESC)
               FROM core.conversations c JOIN core.messages m ON m.conversation_id = c.id
               GROUP BY c.id ORDER BY c.user_id, c.external_id NULLS LAST"""
        ).fetchall()
    return [(user, ext, list(contents)) for user, ext, contents in rows]


def test_two_members_with_the_same_id_get_separate_conversations(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer, sub="alice")
    add_member(db_url, ws, "bob", "editor")

    assert ask(client, user_in(issuer, ws, "alice", "chat-1"), "alice asks").status_code == 200
    assert ask(client, user_in(issuer, ws, "bob", "chat-1"), "bob asks").status_code == 200

    rows = conversations(db_url)
    assert [(user, ext, len(msgs)) for user, ext, msgs in rows] == [
        ("alice", "chat-1", 2),
        ("bob", "chat-1", 2),
    ]
    # Bob's exchange never landed in Alice's trail.
    alice_msgs = rows[0][2]
    assert "bob asks" not in alice_msgs
    assert "alice asks" in alice_msgs


def test_an_api_key_is_scoped_to_its_owner(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer, sub="alice")
    add_member(db_url, ws, "bob", "owner")  # only owners may issue keys
    ask(client, user_in(issuer, ws, "alice", "chat-1"), "alice asks")

    key = new_key(client, issuer, ws, sub="bob")["key"]
    res = ask(client, {**bearer(key), "X-Conversation-Id": "chat-1"}, "bob's key asks")
    assert res.status_code == 200

    rows = conversations(db_url)
    assert [(user, ext, len(msgs)) for user, ext, msgs in rows] == [
        ("alice", "chat-1", 2),
        ("bob", "chat-1", 2),
    ]
    assert "bob's key asks" not in rows[0][2]


def test_one_users_session_and_key_share_their_conversation(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer, sub="alice")
    ask(client, user_in(issuer, ws, "alice", "chat-1"), "first")
    key = new_key(client, issuer, ws, sub="alice")["key"]
    ask(client, {**bearer(key), "X-Conversation-Id": "chat-1"}, "second")
    ask(client, user_in(issuer, ws, "alice", "chat-1"), "third")

    rows = conversations(db_url)
    assert [(user, ext, len(msgs)) for user, ext, msgs in rows] == [("alice", "chat-1", 6)]


def test_a_malformed_conversation_id_is_refused(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer, sub="alice")
    for bad in ("x" * 129, "has space", "", "semi;colon"):
        res = ask(client, user_in(issuer, ws, "alice", bad))
        assert res.status_code == 400, (bad, res.text)
        assert res.json()["error"]["code"] == "invalid_request"
    assert conversations(db_url) == []
    # Up to 128 of [A-Za-z0-9._:-] is allowed.
    assert ask(client, user_in(issuer, ws, "alice", "A-z_0.9:" + "a" * 120)).status_code == 200
