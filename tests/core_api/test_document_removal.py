"""Removing a document: DELETE /api/v1/documents/{id}, against a real Postgres.

A removed document takes its chunks, its stored upload and its ingestion job
with it, in one statement (ON DELETE CASCADE), so retrieval never sees a
chunk whose document is gone, and a worker still indexing it writes nothing.
"""

import asyncio
from uuid import uuid4

from core_api_helpers import add_member, as_user, new_workspace
from pdfs import make_pdf
from postgres import INGEST_WORKER, role_url
from test_ingestion import LONG_TEXT, sql, store_for, upload, work

from core_api.domain.ingestion import IndexedChunk


def remove(client, issuer, ws, document_id, sub="alice"):
    return client.delete(
        f"/api/v1/documents/{document_id}",
        headers={**as_user(issuer, sub), "X-Workspace-Id": ws},
    )


def counts(db_url, document_id):
    """Rows left for one document in every table that hangs off it."""
    left = {
        table: sql(db_url, f"SELECT count(*) FROM core.{table} WHERE document_id = %s", document_id)
        for table in ("chunks", "document_blobs", "ingestion_jobs")
    }
    left["documents"] = sql(
        db_url, "SELECT count(*) FROM core.documents WHERE id = %s", document_id
    )
    return {table: rows[0][0] for table, rows in left.items()}


GONE = {"documents": 0, "chunks": 0, "document_blobs": 0, "ingestion_jobs": 0}


def test_an_owner_removes_a_document_and_everything_from_it(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    doc = upload(client, issuer, ws, make_pdf([LONG_TEXT])).json()["data"]
    assert asyncio.run(work(db_url)) == "succeeded"
    assert counts(db_url, doc["id"])["chunks"] > 1

    res = remove(client, issuer, ws, doc["id"])

    assert res.status_code == 200, res.text
    assert res.json()["data"] == {"id": doc["id"], "title": "memo.pdf"}
    assert counts(db_url, doc["id"]) == GONE
    listed = client.get(
        "/api/v1/documents", headers={**as_user(issuer, "alice"), "X-Workspace-Id": ws}
    )
    assert listed.json()["data"] == []
    # The removal is on the record, by whom and of what, never the content.
    ((action, resource, actor, detail),) = sql(
        db_url,
        "SELECT action, resource, actor, detail FROM core.audit_events"
        " WHERE action = 'document.delete'",
    )
    assert (action, resource, actor) == ("document.delete", f"document:{doc['id']}", "alice")
    assert detail["title"] == "memo.pdf"
    assert "BLUEFIN" not in str(detail)


def test_the_same_file_can_be_uploaded_again_after_removal(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    pdf = make_pdf([LONG_TEXT])
    first = upload(client, issuer, ws, pdf).json()["data"]
    removed = remove(client, issuer, ws, first["id"])
    assert removed.status_code == 200

    again = upload(client, issuer, ws, pdf)

    assert again.status_code == 202
    assert again.json()["duplicate"] is False
    assert asyncio.run(work(db_url)) == "succeeded"


def test_only_owners_can_remove(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    doc = upload(client, issuer, ws, make_pdf(["keep me"])).json()["data"]
    add_member(db_url, ws, "rita-reader", "reader")
    add_member(db_url, ws, "ed-editor", "editor")

    for sub in ("rita-reader", "ed-editor", "mallory"):
        res = remove(client, issuer, ws, doc["id"], sub=sub)
        assert res.status_code == 403, sub

    assert counts(db_url, doc["id"])["documents"] == 1


def test_another_workspaces_document_cannot_be_removed_by_id(client, issuer, db_url) -> None:
    mine = new_workspace(client, issuer, sub="alice", slug="mine")
    theirs = new_workspace(client, issuer, sub="bob", slug="theirs")
    alices = upload(client, issuer, mine, make_pdf(["alice's notes"]), sub="alice").json()["data"]

    # Bob owns his workspace, and names Alice's document from inside it.
    res = remove(client, issuer, theirs, alices["id"], sub="bob")

    # Not found, not forbidden: the answer must not confirm the id exists.
    assert res.status_code == 404
    assert counts(db_url, alices["id"])["documents"] == 1


def test_an_unknown_document_is_not_found(client, issuer) -> None:
    ws = new_workspace(client, issuer)
    unknown = remove(client, issuer, ws, uuid4())
    assert unknown.status_code == 404
    malformed = remove(client, issuer, ws, "not-a-uuid")
    assert malformed.status_code in (400, 422)


def test_a_worker_still_indexing_a_removed_document_writes_nothing(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    doc = upload(client, issuer, ws, make_pdf([LONG_TEXT])).json()["data"]

    async def claim():
        async with store_for(role_url(db_url, INGEST_WORKER)) as store:
            return await store.claim("worker-a")

    job = asyncio.run(claim())
    assert job is not None

    # Removed while the worker is busy parsing and embedding it.
    removed = remove(client, issuer, ws, doc["id"])
    assert removed.status_code == 200

    async def finish():
        async with store_for(role_url(db_url, INGEST_WORKER)) as store:
            chunk = IndexedChunk(ord=0, text="late", page=1, embedding=[0.0] * 768)
            return await store.replace_chunks(job, [chunk], "fake-embed")

    # Its job went with the document, so the fence finds nothing to finish.
    assert asyncio.run(finish()) is False
    assert counts(db_url, doc["id"]) == GONE
    assert sql(db_url, "SELECT count(*) FROM core.chunks") == [(0,)]
