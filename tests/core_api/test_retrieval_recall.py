"""Multi-workspace pgvector recall regression and pure RRF ranking tests."""

from __future__ import annotations

import asyncio
import hashlib
import math
import random
import uuid
from contextlib import asynccontextmanager

import psycopg
from core_api_helpers import new_workspace
from postgres import CORE_API, role_url
from psycopg_pool import AsyncConnectionPool

from core_api.adapters.postgres import PostgresStore
from core_api.domain.retrieval import Hit, citations_for, fuse

DIM = 768
NUM_TOPICS = 5
DISTRACTORS_PER_TOPIC = 50  # 250 total, well above pgvector's default ef_search=40


def _vec(values: list[float]) -> str:
    return "[" + ",".join(repr(float(v)) for v in values) + "]"


def _normalize(values: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in values))
    return [v / norm for v in values]


def _topic_vector(topic_idx: int) -> list[float]:
    v = [0.0] * DIM
    v[topic_idx] = 1.0
    return v


def _perturbed(
    base: list[float], rng: random.Random, *, scale: float, noise_dims: int = 8
) -> list[float]:
    """Perturb ``base`` deterministically and re-normalize to unit length."""
    v = list(base)
    offset = NUM_TOPICS
    for i in range(noise_dims):
        v[offset + i] += rng.uniform(-scale, scale)
    return _normalize(v)


def _insert_document_with_chunks(
    db_url: str,
    ws: str,
    chunks: list[tuple[str, list[float], int]],
    *,
    title: str,
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    with psycopg.connect(db_url, autocommit=True) as conn:
        row = conn.execute(
            """INSERT INTO core.documents
                   (workspace_id, source_type, source_uri, title, content_hash, status, created_by)
               VALUES (%s, 'upload', %s, %s, %s, 'ready', 'alice') RETURNING id""",
            (ws, f"upload:{title}", title, hashlib.sha256(uuid.uuid4().bytes).digest()),
        ).fetchone()
        assert row is not None
        doc_id: uuid.UUID = row[0]
        chunk_ids: list[uuid.UUID] = []
        with conn.cursor() as cur:
            for ord_, (text, vector, page) in enumerate(chunks):
                crow = cur.execute(
                    """INSERT INTO core.chunks
                           (document_id, workspace_id, ord, text, page, embedding, embed_model)
                       VALUES (%s, %s, %s, %s, %s, %s::vector, 'fake-embed') RETURNING id""",
                    (doc_id, ws, ord_, text, page, _vec(vector)),
                ).fetchone()
                assert crow is not None
                chunk_ids.append(crow[0])
        return doc_id, chunk_ids


# ------------------------------------------------ pure unit tests (no Docker)


def test_rrf_fusion_and_citations_preserve_golden_recall_and_order() -> None:
    """Golden dataset regression test for RRF fusion and citation numbering."""
    doc_a = uuid.uuid4()
    doc_b = uuid.uuid4()

    shared_top = Hit(uuid.uuid4(), doc_a, "runbook.pdf", 2, "Rotate signing keys every 90 days.")
    semantic_only_1 = Hit(
        uuid.uuid4(), doc_a, "security.pdf", 4, "Credential lifecycle policy summary."
    )
    semantic_only_2 = Hit(
        uuid.uuid4(), doc_b, "faq.pdf", 1, "General onboarding instructions for new hires."
    )
    lexical_only_1 = Hit(
        uuid.uuid4(), doc_a, "changelog.pdf", 7, "KEY-ROT-90 enforcement shipped in v3.2."
    )
    lexical_only_2 = Hit(
        uuid.uuid4(), doc_b, "notes.pdf", 3, "Mentioned KEY-ROT-90 during planning."
    )

    semantic = [semantic_only_1, shared_top, semantic_only_2]
    lexical = [lexical_only_1, lexical_only_2, shared_top]
    golden_ids = {shared_top.chunk_id, semantic_only_1.chunk_id, lexical_only_1.chunk_id}

    fused = fuse(semantic, lexical, limit=3)
    assert [h.chunk_id for h in fused] == [
        shared_top.chunk_id,
        semantic_only_1.chunk_id,
        lexical_only_1.chunk_id,
    ]
    recall_at_3 = len(golden_ids & {h.chunk_id for h in fused}) / len(golden_ids)
    assert recall_at_3 == 1.0

    citations = citations_for(fused, snippet_chars=120)
    assert [c.index for c in citations] == [1, 2, 3]
    assert [c.chunk_id for c in citations] == [h.chunk_id for h in fused]
    assert [c.document_id for c in citations] == [doc_a, doc_a, doc_a]
    assert citations[0].title == "runbook.pdf"
    assert citations[0].page == 2


def test_postgres_store_search_sets_hnsw_iterative_scan_locally() -> None:
    """Verify PostgresStore.search issues SET LOCAL hnsw.iterative_scan before querying."""
    executed: list[str] = []

    class FakeCursor:
        async def fetchall(self):
            return []

    class FakeConn:
        @asynccontextmanager
        async def transaction(self):
            yield

        async def execute(self, sql, params=None):
            executed.append(" ".join(sql.split()))
            return FakeCursor()

    class FakePool:
        @asynccontextmanager
        async def connection(self):
            yield FakeConn()

    async def run():
        store = PostgresStore(FakePool())  # type: ignore[arg-type]
        return await store.search(uuid.uuid4(), text="alpha", vector=_topic_vector(0), k=5)

    assert asyncio.run(run()) == ([], [])
    assert executed[0] == "SET LOCAL hnsw.iterative_scan = relaxed_order"
    assert "c.workspace_id = %s" in executed[1]
    assert "c.embedding <=> %s::vector" in executed[1]
    assert "c.workspace_id = %s" in executed[2]


# ------------------------------------ real pgvector integration (needs Docker)


def test_multi_workspace_hnsw_iterative_scan_preserves_recall_without_leakage(
    client, issuer, db_url
) -> None:
    """Workspace B floods every topic neighborhood with 250 closer distractor chunks.

    Without ``SET LOCAL hnsw.iterative_scan = relaxed_order``, a filtered HNSW
    scan limited to default ``ef_search`` candidates would starve workspace A.
    """
    ws_a = new_workspace(client, issuer, sub="alice", slug="recall-a")
    ws_b = new_workspace(client, issuer, sub="bob", slug="recall-b")
    rng = random.Random(42)

    topics = [
        ("quantum-ledger", "QUANTUM-101 ledger reconciliation runbook"),
        ("edge-router", "EDGE-202 regional failover checklist"),
        ("billing-sync", "BILLING-303 invoice reconciliation schedule"),
        ("audit-vault", "AUDIT-404 retention purge verification"),
        ("vector-index", "VECTOR-505 HNSW recall calibration notes"),
    ]

    # Seed workspace B with 250 distracting chunks clustered tightly around each query vector.
    distractor_chunks: list[tuple[str, list[float], int]] = []
    for topic_idx, (slug, phrase) in enumerate(topics):
        base = _topic_vector(topic_idx)
        for i in range(DISTRACTORS_PER_TOPIC):
            close_vec = _perturbed(base, rng, scale=0.005)
            distractor_chunks.append((f"DISTRACTOR-B {slug} {phrase} #{i}", close_vec, i + 1))

    doc_b, _ = _insert_document_with_chunks(
        db_url, ws_b, distractor_chunks, title="distractor-corpus.pdf"
    )

    # Seed workspace A with one golden target document/chunk per topic, slightly
    # farther from the query vector than all 50 distractors in workspace B.
    golden_by_topic: list[tuple[str, list[float], uuid.UUID, uuid.UUID]] = []
    doc_ids_a: set[uuid.UUID] = set()
    for topic_idx, (slug, phrase) in enumerate(topics):
        base = _topic_vector(topic_idx)
        target_vec = _perturbed(base, rng, scale=0.08)
        doc_a, (chunk_a,) = _insert_document_with_chunks(
            db_url,
            ws_a,
            [(f"GOLDEN-A {slug}: {phrase} canonical source.", target_vec, topic_idx + 1)],
            title=f"{slug}.pdf",
        )
        doc_ids_a.add(doc_a)
        golden_by_topic.append((phrase, base, doc_a, chunk_a))

    # Confirm the HNSW plan is engaged with workspace filtering when the planner
    # cannot fall back to a seqscan, bitmap scan, or sort on ``chunks_workspace_id``,
    # and verify iterative scanning finds every golden chunk despite the 250 closer
    # distractors in workspace B.
    with psycopg.connect(db_url) as conn, conn.transaction():
        conn.execute("SET LOCAL enable_seqscan = off")
        conn.execute("SET LOCAL enable_bitmapscan = off")
        conn.execute("SET LOCAL enable_sort = off")
        conn.execute("SET LOCAL hnsw.iterative_scan = relaxed_order")
        plan = "\n".join(
            row[0]
            for row in conn.execute(
                """EXPLAIN SELECT id FROM core.chunks
                   WHERE workspace_id = %s
                   ORDER BY embedding <=> %s::vector
                   LIMIT 5""",
                (ws_a, _vec(_topic_vector(0))),
            )
        )
        assert "chunks_embedding" in plan
        for _phrase, query_vec, _doc_a, chunk_a in golden_by_topic:
            rows = conn.execute(
                """SELECT id FROM core.chunks
                   WHERE workspace_id = %s
                   ORDER BY embedding <=> %s::vector
                   LIMIT 5""",
                (ws_a, _vec(query_vec)),
            ).fetchall()
            assert chunk_a in {row[0] for row in rows}

    async def run_queries():
        async with AsyncConnectionPool(role_url(db_url, CORE_API), min_size=1, max_size=2) as pool:
            store = PostgresStore(pool)
            results = []
            for phrase, query_vec, _doc_a, chunk_a in golden_by_topic:
                semantic, lexical = await store.search(
                    uuid.UUID(ws_a), text=phrase, vector=query_vec, k=5
                )
                results.append((chunk_a, semantic, lexical))
            return results

    hits_found = 0
    for expected_chunk_id, semantic, lexical in asyncio.run(run_queries()):
        all_hits = [*semantic, *lexical]
        # Zero cross-workspace leakage.
        assert all(hit.document_id in doc_ids_a for hit in all_hits)
        assert all(hit.document_id != doc_b for hit in all_hits)
        # Golden target for workspace A must be in semantic top-5.
        if expected_chunk_id in {hit.chunk_id for hit in semantic}:
            hits_found += 1

    recall_at_5 = hits_found / len(golden_by_topic)
    assert recall_at_5 == 1.0
