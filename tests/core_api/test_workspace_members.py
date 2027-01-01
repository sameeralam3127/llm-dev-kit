"""Workspace membership management API, end to end against a real Postgres."""

import asyncio
import uuid

import psycopg
from core_api_helpers import as_user, bearer, new_key, new_workspace
from psycopg_pool import AsyncConnectionPool

from core_api.adapters.postgres import PostgresStore
from core_api.domain.access import Access
from core_api.services.workspaces import WorkspaceService
from ldk_core.errors import ErrorCode, ServiceError


def _members(client, issuer, ws, sub="alice"):
    return client.get(f"/api/v1/workspaces/{ws}/members", headers=as_user(issuer, sub))


def _put_member(client, issuer, ws, user, role, sub="alice"):
    return client.put(
        f"/api/v1/workspaces/{ws}/members/{user}",
        json={"role": role},
        headers=as_user(issuer, sub),
    )


def _delete_member(client, issuer, ws, user, sub="alice"):
    return client.delete(
        f"/api/v1/workspaces/{ws}/members/{user}",
        headers=as_user(issuer, sub),
    )


def test_owner_can_add_list_update_and_remove_members(client, issuer) -> None:
    ws = new_workspace(client, issuer)
    assert [(m["user_id"], m["role"]) for m in _members(client, issuer, ws).json()["data"]] == [
        ("alice", "owner")
    ]

    for user, role in (("bob", "reader"), ("carol", "editor"), ("dave", "owner")):
        res = _put_member(client, issuer, ws, user, role)
        assert res.status_code == 200, res.text
        data = res.json()["data"]
        assert data["user_id"] == user
        assert data["role"] == role
        assert "created_at" in data

    listed = [(m["user_id"], m["role"]) for m in _members(client, issuer, ws).json()["data"]]
    assert listed == [
        ("alice", "owner"),
        ("bob", "reader"),
        ("carol", "editor"),
        ("dave", "owner"),
    ]

    updated = _put_member(client, issuer, ws, "bob", "editor")
    assert updated.status_code == 200
    assert updated.json()["data"]["role"] == "editor"

    removed = _delete_member(client, issuer, ws, "carol")
    assert removed.status_code == 204
    listed_after = [(m["user_id"], m["role"]) for m in _members(client, issuer, ws).json()["data"]]
    assert listed_after == [("alice", "owner"), ("bob", "editor"), ("dave", "owner")]


def test_non_members_readers_and_editors_are_forbidden(client, issuer) -> None:
    ws = new_workspace(client, issuer)
    assert _put_member(client, issuer, ws, "reader-u", "reader").status_code == 200
    assert _put_member(client, issuer, ws, "editor-u", "editor").status_code == 200

    for sub in ("mallory", "reader-u", "editor-u"):
        assert _members(client, issuer, ws, sub=sub).status_code == 403
        assert _put_member(client, issuer, ws, "eve", "reader", sub=sub).status_code == 403
        assert _delete_member(client, issuer, ws, "alice", sub=sub).status_code == 403


def test_api_key_requires_manage_scope_and_workspace_match(client, issuer) -> None:
    ws_a = new_workspace(client, issuer, sub="alice", slug="ws-a")
    ws_b = new_workspace(client, issuer, sub="bob", slug="ws-b")

    chat_key = new_key(client, issuer, ws_a, sub="alice", scopes=("chat",))["key"]
    manage_key = new_key(client, issuer, ws_a, sub="alice", scopes=("chat", "manage"))["key"]

    assert (
        client.get(f"/api/v1/workspaces/{ws_a}/members", headers=bearer(chat_key)).status_code
        == 403
    )
    assert (
        client.put(
            f"/api/v1/workspaces/{ws_a}/members/carol",
            json={"role": "reader"},
            headers=bearer(chat_key),
        ).status_code
        == 403
    )
    assert (
        client.delete(
            f"/api/v1/workspaces/{ws_a}/members/carol",
            headers=bearer(chat_key),
        ).status_code
        == 403
    )

    assert (
        client.get(f"/api/v1/workspaces/{ws_a}/members", headers=bearer(manage_key)).status_code
        == 200
    )
    assert (
        client.put(
            f"/api/v1/workspaces/{ws_a}/members/carol",
            json={"role": "reader"},
            headers=bearer(manage_key),
        ).status_code
        == 200
    )
    assert (
        client.delete(
            f"/api/v1/workspaces/{ws_a}/members/carol",
            headers=bearer(manage_key),
        ).status_code
        == 204
    )

    # Cross-workspace isolation even with manage scope.
    assert (
        client.get(f"/api/v1/workspaces/{ws_b}/members", headers=bearer(manage_key)).status_code
        == 403
    )
    assert _members(client, issuer, ws_b, sub="alice").status_code == 403
    assert _put_member(client, issuer, ws_b, "alice", "owner", sub="alice").status_code == 403
    assert _delete_member(client, issuer, ws_b, "bob", sub="alice").status_code == 403


def test_invalid_role_and_missing_member(client, issuer) -> None:
    ws = new_workspace(client, issuer)
    assert _put_member(client, issuer, ws, "bob", "admin").status_code == 400
    assert _put_member(client, issuer, ws, "bob", None).status_code == 400
    assert _put_member(client, issuer, ws, "   ", "reader").status_code == 400
    assert _delete_member(client, issuer, ws, "nobody").status_code == 404


def test_removed_member_immediately_loses_document_chat_and_key_access(client, issuer) -> None:
    ws = new_workspace(client, issuer)
    assert _put_member(client, issuer, ws, "bob", "reader").status_code == 200
    bob_headers = {**as_user(issuer, "bob"), "X-Workspace-Id": ws}
    alice_key = new_key(client, issuer, ws, sub="alice", scopes=("chat",))["key"]
    assert _put_member(client, issuer, ws, "carol", "owner").status_code == 200
    carol_key = new_key(client, issuer, ws, sub="carol", scopes=("chat", "manage"))["key"]

    assert client.get("/api/v1/documents", headers=bob_headers).status_code == 200
    chat_res = client.post(
        "/v1/chat/completions",
        json={"model": "llama3.1", "messages": [{"role": "user", "content": "hi"}]},
        headers=bob_headers,
    )
    assert chat_res.status_code == 200
    assert (
        client.get(f"/api/v1/workspaces/{ws}/members", headers=bearer(carol_key)).status_code == 200
    )

    assert _delete_member(client, issuer, ws, "bob").status_code == 204
    assert _delete_member(client, issuer, ws, "carol").status_code == 204

    assert client.get("/api/v1/documents", headers=bob_headers).status_code == 403
    denied_chat = client.post(
        "/v1/chat/completions",
        json={"model": "llama3.1", "messages": [{"role": "user", "content": "hi"}]},
        headers=bob_headers,
    )
    assert denied_chat.status_code == 403
    # Carol's API key is intersected with her current membership, so it stops working immediately.
    assert (
        client.get(f"/api/v1/workspaces/{ws}/members", headers=bearer(carol_key)).status_code == 403
    )
    # Alice's key still works.
    assert client.get("/api/v1/documents", headers=bearer(alice_key)).status_code == 200


def test_last_owner_cannot_be_removed_or_demoted(client, issuer) -> None:
    ws = new_workspace(client, issuer)

    assert _delete_member(client, issuer, ws, "alice").status_code == 409
    assert _put_member(client, issuer, ws, "alice", "editor").status_code == 409
    assert _put_member(client, issuer, ws, "alice", "reader").status_code == 409
    # Setting the sole owner to owner again is a no-op, not a demotion.
    assert _put_member(client, issuer, ws, "alice", "owner").status_code == 200

    # Adding a second owner lets the first be demoted or removed, leaving one protected owner.
    assert _put_member(client, issuer, ws, "bob", "owner").status_code == 200
    assert _put_member(client, issuer, ws, "alice", "editor").status_code == 200
    assert _delete_member(client, issuer, ws, "bob", sub="bob").status_code == 409
    assert _put_member(client, issuer, ws, "bob", "reader", sub="bob").status_code == 409


def test_membership_mutations_are_audited(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    assert _put_member(client, issuer, ws, "bob", "reader").status_code == 200
    # Idempotent no-op should not emit a duplicate audit record.
    assert _put_member(client, issuer, ws, "bob", "reader").status_code == 200
    assert _put_member(client, issuer, ws, "bob", "editor").status_code == 200
    # Rejected mutations should not emit audit records.
    assert _put_member(client, issuer, ws, "alice", "reader").status_code == 409
    assert _delete_member(client, issuer, ws, "nobody").status_code == 404
    assert _put_member(client, issuer, ws, "carol", "owner", sub="bob").status_code == 403
    assert _delete_member(client, issuer, ws, "bob").status_code == 204

    with psycopg.connect(db_url) as conn:
        rows = conn.execute(
            "SELECT actor, action, resource, detail->>'from', detail->>'to', detail->>'via'"
            " FROM core.audit_events"
            " WHERE workspace_id = %s AND action LIKE 'membership.%%'"
            " ORDER BY id",
            (ws,),
        ).fetchall()
    assert rows == [
        ("alice", "membership.set", "user:bob", None, "reader", "session"),
        ("alice", "membership.set", "user:bob", "reader", "editor", "session"),
        ("alice", "membership.remove", "user:bob", "editor", None, "session"),
    ]


def test_concurrent_owner_removals_and_demotions_keep_one_owner(db_url, core_api_url) -> None:
    with psycopg.connect(db_url, autocommit=True) as conn:
        row = conn.execute(
            "INSERT INTO core.workspaces (slug, name) VALUES ('team-lock', 'Team Lock')"
            " RETURNING id"
        ).fetchone()
        assert row is not None
        ws: uuid.UUID = row[0]
        conn.execute(
            "INSERT INTO core.memberships (workspace_id, user_id, role)"
            " VALUES (%s, 'alice', 'owner'), (%s, 'bob', 'owner')",
            (ws, ws),
        )

    async def race() -> list[object]:
        pool = AsyncConnectionPool(core_api_url, open=False, min_size=4, max_size=4)
        await pool.open(wait=True)
        try:
            store = PostgresStore(pool)
            service = WorkspaceService(workspaces=store, audit=store)
            alice = Access("alice", ws, "owner", frozenset({"chat", "ingest", "manage"}), "session")
            bob = Access("bob", ws, "owner", frozenset({"chat", "ingest", "manage"}), "session")
            return await asyncio.gather(
                service.remove_member(alice, "bob", request_id=None),
                service.remove_member(bob, "alice", request_id=None),
                service.set_member(alice, "bob", "reader", request_id=None),
                service.set_member(bob, "alice", "editor", request_id=None),
                return_exceptions=True,
            )
        finally:
            await pool.close()

    results = asyncio.run(race())
    conflicts = sum(isinstance(r, ServiceError) and r.code == ErrorCode.CONFLICT for r in results)
    assert conflicts >= 1, results
    with psycopg.connect(db_url) as conn:
        owners = conn.execute(
            "SELECT user_id FROM core.memberships WHERE workspace_id = %s AND role = 'owner'",
            (ws,),
        ).fetchall()
    assert len(owners) == 1, owners
