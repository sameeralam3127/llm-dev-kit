# ADR 0001: Postgres 16 + pgvector over Qdrant, Chroma, and Kafka

- **Status:** Accepted (2026-10-21)
- **Deciders:** LLM Dev Kit maintainers

## Context

In v1, durable state was split across three independent stores:

1. **SQLite** for users, accounts, sessions, chat history, API keys, upload job records, and audit events.
2. **ChromaDB** for document chunk embeddings.
3. **Redis** for disposable answer caching.

This split created three structural problems:
- **No atomic backup or recovery:** backing up SQLite and Chroma independently left cross-store drift (and Chroma keeps un-flushed state in memory unless stopped).
- **No workspace/tenant boundary in retrieval:** Chroma held one flat index, so per-workspace access checks could not be enforced at the storage query level.
- **No durable background ingestion queue:** PDF parsing and embedding ran inline inside HTTP handlers, risking timeouts on large documents and requiring a separate broker (like Kafka) if offloaded.

Earlier prototypes also used Qdrant and Kafka, which added multiple operational runtimes for a local-first kit targeting small teams and laptops.

## Decision

Adopt **PostgreSQL 16 with `pgvector`** as the single durable system of record for v3:

1. **Two schemas in one database:** Prisma owns identity and chat history in schema `app` (role `ldk_web`), while Alembic owns workspaces, memberships, workspace API keys, documents, chunks, ingestion jobs, provenance, and audit events in schema `core` (owner role kept strictly for migrations).
2. **Hybrid retrieval in SQL:** Combine `pgvector` HNSW cosine similarity with a Postgres generated `tsvector` full-text search using Reciprocal Rank Fusion (RRF), always scoped by `WHERE workspace_id = ...` inside SQL.
3. **Postgres-backed job queue:** Use `SELECT ... FOR UPDATE SKIP LOCKED` on `core.ingestion_jobs` behind a `JobQueue` port instead of running Kafka.
4. **Drop Chroma and Qdrant; Redis becomes optional:** Retrieval goes straight to Postgres; `ingest-worker` replaces a document's chunks atomically in one database transaction.

## Consequences

- **Positive:** One volume to back up, transactional consistency between documents/chunks/jobs and audit events, SQL-enforced tenant isolation, and fewer moving parts in `compose.lite.yml`.
- **Negative / Trade-offs:** v1 Chroma vectors are not migrated automatically; upgrading via `scripts/migrate_sqlite_to_pg.py` copies accounts, keys, chats, messages, and audit history into `app`, while original PDFs must be re-uploaded so `ingest-worker` indexes them into `core.chunks`.
- **Future path:** When high-throughput ingestion requires it (Milestone 3), a Kafka adapter can implement the existing `JobQueue` port without changing ingestion domain logic.
