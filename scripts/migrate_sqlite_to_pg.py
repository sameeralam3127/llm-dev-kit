#!/usr/bin/env python3
"""Copy web app state from SQLite to Postgres (v3 Milestone 1, step f5).

Copies users, OAuth accounts, sessions, verification tokens, SSO provider
overrides, personal API keys, signing keys, setup state, folders, chats,
messages, message versions, message feedback, audit events and upload jobs from
a v1/v2 SQLite database into the web app's Postgres schema (``app`` by
default).

Design properties:

* **Read-only on SQLite.** Opens the source file with ``?mode=ro`` and enables
  ``PRAGMA query_only = ON``.
* **Idempotent.** Every insert uses ``ON CONFLICT DO NOTHING`` inside a single
  Postgres transaction, so re-running after a partial or completed migration
  skips rows that are already present without modifying existing Postgres rows.
* **Schema-tolerant.** Inspects the SQLite tables and columns actually present,
  so older v1 backups missing newer tables or nullable/defaulted columns still
  migrate cleanly. Pre-1.1.0 chats with duplicate message positions are
  renumbered in memory (matching ``web/prisma/before-push.mjs``) without
  touching the SQLite file.
* **Documents stay separate.** Chroma vectors are not migrated; re-upload
  documents in the v3 stack so ``ingest-worker`` indexes them into pgvector.

Usage::

    python scripts/migrate_sqlite_to_pg.py \
        --sqlite /path/to/web.db \
        --pg-url postgresql://user:pass@localhost:5432/ldk?schema=app
"""

from __future__ import annotations

import argparse
import math
import os
import sqlite3
import sys
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

import psycopg
from psycopg import sql

#: Query parameters Prisma accepts on Postgres URLs that libpq rejects.
_PRISMA_ONLY_PARAMS = frozenset(
    {"schema", "connection_limit", "pool_timeout", "pgbouncer", "statement_cache_size"}
)

DEFAULT_SCHEMA = "app"
DEFAULT_BATCH_SIZE = 500


class MigrationError(RuntimeError):
    """Raised when migration preconditions fail or source data is invalid."""


class _DryRunRollback(Exception):
    """Internal sentinel used to abort the transaction cleanly on --dry-run."""


type Converter = Callable[[Any], Any]


def _to_str(value: Any) -> str | None:
    if value is None:
        return None
    return str(value)


def _to_int(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return int(value)
    return int(value)


def _to_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float):
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"1", "true", "t", "yes", "y"}:
            return True
        if normalized in {"0", "false", "f", "no", "n"}:
            return False
    raise MigrationError(f"Cannot convert SQLite value {value!r} to boolean")


def _to_datetime(value: Any) -> datetime | None:
    """Convert Prisma SQLite timestamps (epoch ms or ISO text) to UTC naive datetimes."""
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            return value.astimezone(UTC).replace(tzinfo=None)
        return value
    if isinstance(value, int | float) and not isinstance(value, bool):
        if not math.isfinite(value):
            raise MigrationError(f"Non-finite timestamp in SQLite: {value!r}")
        return datetime.fromtimestamp(value / 1000.0, tz=UTC).replace(tzinfo=None)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.endswith("Z"):
            text = f"{text[:-1]}+00:00"
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is not None:
            return parsed.astimezone(UTC).replace(tzinfo=None)
        return parsed
    raise MigrationError(f"Cannot convert SQLite value {value!r} to datetime")


@dataclass(frozen=True)
class ColumnSpec:
    """One column in a Prisma-managed table."""

    name: str
    converter: Converter = _to_str


@dataclass(frozen=True)
class TableSpec:
    """Copy order and column specification for one Prisma table."""

    name: str
    columns: tuple[ColumnSpec, ...]
    has_id: bool = True


#: Ordered so every foreign key target is populated before its dependents.
TABLE_SPECS: tuple[TableSpec, ...] = (
    TableSpec(
        "User",
        (
            ColumnSpec("id"),
            ColumnSpec("name"),
            ColumnSpec("email"),
            ColumnSpec("emailVerified", _to_datetime),
            ColumnSpec("image"),
            ColumnSpec("passwordHash"),
            ColumnSpec("role"),
            ColumnSpec("createdAt", _to_datetime),
            ColumnSpec("updatedAt", _to_datetime),
        ),
    ),
    TableSpec(
        "Account",
        (
            ColumnSpec("id"),
            ColumnSpec("userId"),
            ColumnSpec("type"),
            ColumnSpec("provider"),
            ColumnSpec("providerAccountId"),
            ColumnSpec("refresh_token"),
            ColumnSpec("access_token"),
            ColumnSpec("expires_at", _to_int),
            ColumnSpec("token_type"),
            ColumnSpec("scope"),
            ColumnSpec("id_token"),
            ColumnSpec("session_state"),
        ),
    ),
    TableSpec(
        "Session",
        (
            ColumnSpec("id"),
            ColumnSpec("sessionToken"),
            ColumnSpec("userId"),
            ColumnSpec("expires", _to_datetime),
        ),
    ),
    TableSpec(
        "VerificationToken",
        (
            ColumnSpec("identifier"),
            ColumnSpec("token"),
            ColumnSpec("expires", _to_datetime),
        ),
        has_id=False,
    ),
    TableSpec(
        "SsoProvider",
        (
            ColumnSpec("id"),
            ColumnSpec("name"),
            ColumnSpec("enabled", _to_bool),
            ColumnSpec("clientId"),
            ColumnSpec("clientSecretCiphertext"),
            ColumnSpec("issuer"),
            ColumnSpec("internalIssuer"),
            ColumnSpec("legacyKeycloak", _to_bool),
        ),
    ),
    TableSpec(
        "ApiKey",
        (
            ColumnSpec("id"),
            ColumnSpec("userId"),
            ColumnSpec("name"),
            ColumnSpec("prefix"),
            ColumnSpec("hash"),
            ColumnSpec("createdAt", _to_datetime),
            ColumnSpec("lastUsedAt", _to_datetime),
            ColumnSpec("revokedAt", _to_datetime),
        ),
    ),
    TableSpec(
        "SigningKey",
        (
            ColumnSpec("id"),
            ColumnSpec("publicJwk"),
            ColumnSpec("privateJwk"),
            ColumnSpec("createdAt", _to_datetime),
        ),
    ),
    TableSpec(
        "SetupCode",
        (
            ColumnSpec("id"),
            ColumnSpec("hash"),
            ColumnSpec("expiresAt", _to_datetime),
            ColumnSpec("createdAt", _to_datetime),
        ),
    ),
    TableSpec(
        "Folder",
        (
            ColumnSpec("id"),
            ColumnSpec("name"),
            ColumnSpec("color"),
            ColumnSpec("position", _to_int),
            ColumnSpec("userId"),
            ColumnSpec("createdAt", _to_datetime),
            ColumnSpec("updatedAt", _to_datetime),
        ),
    ),
    TableSpec(
        "Chat",
        (
            ColumnSpec("id"),
            ColumnSpec("title"),
            ColumnSpec("model"),
            ColumnSpec("systemPrompt"),
            ColumnSpec("pinned", _to_bool),
            ColumnSpec("archived", _to_bool),
            ColumnSpec("shareId"),
            ColumnSpec("sharedAt", _to_datetime),
            ColumnSpec("userId"),
            ColumnSpec("folderId"),
            ColumnSpec("createdAt", _to_datetime),
            ColumnSpec("updatedAt", _to_datetime),
        ),
    ),
    TableSpec(
        "Message",
        (
            ColumnSpec("id"),
            ColumnSpec("chatId"),
            ColumnSpec("role"),
            ColumnSpec("content"),
            ColumnSpec("position", _to_int),
            ColumnSpec("model"),
            ColumnSpec("error"),
            ColumnSpec("truncated", _to_bool),
            ColumnSpec("sources"),
            ColumnSpec("editedAt", _to_datetime),
            ColumnSpec("promptTokens", _to_int),
            ColumnSpec("completionTokens", _to_int),
            ColumnSpec("latencyMs", _to_int),
            ColumnSpec("firstTokenMs", _to_int),
            ColumnSpec("createdAt", _to_datetime),
            ColumnSpec("updatedAt", _to_datetime),
        ),
    ),
    TableSpec(
        "MessageVersion",
        (
            ColumnSpec("id"),
            ColumnSpec("messageId"),
            ColumnSpec("content"),
            ColumnSpec("model"),
            ColumnSpec("position", _to_int),
            ColumnSpec("createdAt", _to_datetime),
        ),
    ),
    TableSpec(
        "MessageFeedback",
        (
            ColumnSpec("id"),
            ColumnSpec("messageId"),
            ColumnSpec("userId"),
            ColumnSpec("rating"),
            ColumnSpec("comment"),
            ColumnSpec("createdAt", _to_datetime),
            ColumnSpec("updatedAt", _to_datetime),
        ),
    ),
    TableSpec(
        "AuditEvent",
        (
            ColumnSpec("id"),
            ColumnSpec("at", _to_datetime),
            ColumnSpec("actorId"),
            ColumnSpec("actorEmail"),
            ColumnSpec("action"),
            ColumnSpec("target"),
            ColumnSpec("detail"),
        ),
    ),
    TableSpec(
        "IngestionJob",
        (
            ColumnSpec("id"),
            ColumnSpec("uploadedBy"),
            ColumnSpec("filename"),
            ColumnSpec("sizeBytes", _to_int),
            ColumnSpec("status"),
            ColumnSpec("chunks", _to_int),
            ColumnSpec("error"),
            ColumnSpec("startedAt", _to_datetime),
            ColumnSpec("finishedAt", _to_datetime),
        ),
    ),
)

_TABLE_SPEC_BY_NAME: dict[str, TableSpec] = {spec.name: spec for spec in TABLE_SPECS}


@dataclass(frozen=True)
class TableStats:
    """Per-table migration outcome."""

    table: str
    read: int = 0
    inserted: int = 0
    skipped: int = 0
    present_in_sqlite: bool = True


@dataclass
class MigrationReport:
    """Summary of a full SQLite-to-Postgres migration run."""

    schema: str
    dry_run: bool
    tables: list[TableStats] = field(default_factory=list)

    @property
    def total_read(self) -> int:
        """Total rows read across all SQLite tables."""
        return sum(t.read for t in self.tables)

    @property
    def total_inserted(self) -> int:
        """Total rows inserted into Postgres."""
        return sum(t.inserted for t in self.tables)

    @property
    def total_skipped(self) -> int:
        """Total rows skipped because they collided or lacked a parent."""
        return sum(t.skipped for t in self.tables)


def parse_pg_url(url: str, schema_override: str | None = None) -> tuple[str, str]:
    """Strip Prisma-only query parameters for libpq and resolve the target schema.

    Args:
        url: Postgres connection URL, optionally containing ``?schema=app``.
        schema_override: Explicit schema name from ``--schema``.

    Returns:
        ``(libpq_url, schema_name)``.
    """
    parts = urlsplit(url)
    if parts.scheme not in {"postgresql", "postgres"}:
        raise MigrationError(f"Expected a postgresql:// URL, got scheme {parts.scheme!r}")
    query_pairs = parse_qsl(parts.query, keep_blank_values=True)
    url_schema: str | None = None
    kept: list[tuple[str, str]] = []
    for key, val in query_pairs:
        if key == "schema" and val:
            url_schema = val
        if key not in _PRISMA_ONLY_PARAMS:
            kept.append((key, val))
    schema = (schema_override or url_schema or DEFAULT_SCHEMA).strip()
    if not schema:
        raise MigrationError("Target Postgres schema must not be empty")
    clean_url = urlunsplit(parts._replace(query=urlencode(kept)))
    return clean_url, schema


def open_sqlite_readonly(path: Path) -> sqlite3.Connection:
    """Open a SQLite database strictly read-only, refusing missing files."""
    if not path.is_file():
        raise MigrationError(f"SQLite database not found: {path}")
    uri = f"file:{quote(str(path.resolve()))}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only = ON;")
    return conn


def _sqlite_tables(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    return {str(row["name"]) for row in rows}


def _sqlite_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    # table comes from SQLite's own sqlite_master / static TABLE_SPECS.
    escaped = table.replace('"', '""')
    rows = conn.execute(f'PRAGMA table_info("{escaped}")').fetchall()
    return {str(row["name"]) for row in rows}


def _pg_tables(cur: psycopg.Cursor[Any], schema: str) -> set[str]:
    cur.execute(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = %s",
        (schema,),
    )
    return {str(row[0]) for row in cur.fetchall()}


def _verify_target_schema(cur: psycopg.Cursor[Any], schema: str) -> None:
    present = _pg_tables(cur, schema)
    expected = {spec.name for spec in TABLE_SPECS}
    missing = sorted(expected - present)
    if missing:
        joined = ", ".join(missing)
        raise MigrationError(
            f'Postgres schema "{schema}" is missing Prisma table(s): {joined}. '
            "Push the web Postgres schema first (prisma db push with "
            "DATABASE_PROVIDER=postgresql)."
        )


def _fetch_sqlite_rows(
    sqlite_conn: sqlite3.Connection,
    spec: TableSpec,
    sqlite_tables: set[str],
) -> tuple[list[str], list[dict[str, Any]], bool]:
    if spec.name not in sqlite_tables:
        return [], [], False
    available = _sqlite_columns(sqlite_conn, spec.name)
    cols = [col for col in spec.columns if col.name in available]
    if not cols:
        return [], [], True
    select_list = ", ".join(f'"{c.name}"' for c in cols)
    table_ident = spec.name.replace('"', '""')
    # Identifiers come strictly from static TABLE_SPECS and PRAGMA table_info.
    raw_rows = sqlite_conn.execute(
        f'SELECT {select_list} FROM "{table_ident}"'  # noqa: S608
    ).fetchall()
    converted: list[dict[str, Any]] = []
    for raw in raw_rows:
        converted.append({c.name: c.converter(raw[c.name]) for c in cols})
    return [c.name for c in cols], converted, True


def normalize_message_positions(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Renumber chats that have duplicate message positions without altering SQLite.

    Matches ``web/prisma/before-push.mjs``: chats without duplicates keep their
    original positions; chats with duplicates are renumbered ``0, 1, 2, ...``
    ordered by ``(position, createdAt, id)``.
    """
    by_chat: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_chat[str(row["chatId"])].append(row)

    epoch = datetime.min
    for chat_rows in by_chat.values():
        positions = [r["position"] for r in chat_rows]
        if len(positions) == len(set(positions)):
            continue
        chat_rows.sort(
            key=lambda r: (
                int(r["position"]),
                r["createdAt"] if isinstance(r["createdAt"], datetime) else epoch,
                str(r["id"]),
            )
        )
        for index, item in enumerate(chat_rows):
            item["position"] = index
    return rows


def _batched_insert(
    cur: psycopg.Cursor[Any],
    schema: str,
    table: str,
    columns: Sequence[str],
    rows: Sequence[dict[str, Any]],
    *,
    returning_id: bool,
    batch_size: int,
) -> tuple[int, list[str]]:
    if not rows or not columns:
        return 0, []

    col_idents = sql.SQL(", ").join(sql.Identifier(c) for c in columns)
    placeholders = sql.SQL(", ").join(sql.Placeholder(c) for c in columns)
    returning_clause = sql.SQL(" RETURNING {}").format(
        sql.Identifier("id") if returning_id else sql.SQL("1")
    )
    query = sql.SQL("INSERT INTO {} ({}) VALUES ({}) ON CONFLICT DO NOTHING{}").format(
        sql.Identifier(schema, table),
        col_idents,
        placeholders,
        returning_clause,
    )

    inserted = 0
    inserted_ids: list[str] = []
    for start in range(0, len(rows), batch_size):
        batch = rows[start : start + batch_size]
        cur.executemany(query, batch, returning=True)
        while True:
            row = cur.fetchone()
            if row is not None:
                inserted += 1
                if returning_id:
                    inserted_ids.append(str(row[0]))
            if not cur.nextset():
                break
    return inserted, inserted_ids


def _load_existing_ids(cur: psycopg.Cursor[Any], schema: str, table: str) -> set[str]:
    cur.execute(sql.SQL("SELECT id FROM {}").format(sql.Identifier(schema, table)))
    return {str(row[0]) for row in cur.fetchall()}


def _migrate_users(
    sqlite_conn: sqlite3.Connection,
    cur: psycopg.Cursor[Any],
    schema: str,
    sqlite_tables: set[str],
    batch_size: int,
) -> tuple[TableStats, dict[str, str]]:
    spec = _TABLE_SPEC_BY_NAME["User"]
    cols, rows, present = _fetch_sqlite_rows(sqlite_conn, spec, sqlite_tables)
    if not present:
        return TableStats("User", present_in_sqlite=False), {}

    cur.execute(sql.SQL("SELECT id, email FROM {}").format(sql.Identifier(schema, "User")))
    existing_by_id: dict[str, str] = {}
    existing_by_email: dict[str, str] = {}
    for pg_id, email in cur.fetchall():
        pg_id_s = str(pg_id)
        existing_by_id[pg_id_s] = pg_id_s
        existing_by_email[str(email)] = pg_id_s

    user_id_map: dict[str, str] = {}
    to_insert: list[dict[str, Any]] = []
    skipped = 0
    for row in rows:
        uid = str(row["id"])
        email = str(row["email"])
        if uid in existing_by_id:
            user_id_map[uid] = uid
            skipped += 1
        elif email in existing_by_email:
            user_id_map[uid] = existing_by_email[email]
            skipped += 1
        else:
            user_id_map[uid] = uid
            existing_by_id[uid] = uid
            existing_by_email[email] = uid
            to_insert.append(row)

    inserted, _ = _batched_insert(
        cur, schema, "User", cols, to_insert, returning_id=True, batch_size=batch_size
    )
    skipped += len(to_insert) - inserted
    return TableStats("User", read=len(rows), inserted=inserted, skipped=skipped), user_id_map


def _migrate_simple_table(
    sqlite_conn: sqlite3.Connection,
    cur: psycopg.Cursor[Any],
    schema: str,
    spec: TableSpec,
    sqlite_tables: set[str],
    batch_size: int,
    *,
    user_id_map: dict[str, str],
    valid_folder_ids: set[str],
    valid_chat_ids: set[str],
    valid_message_ids: set[str],
) -> tuple[TableStats, list[str]]:
    cols, rows, present = _fetch_sqlite_rows(sqlite_conn, spec, sqlite_tables)
    if not present:
        return TableStats(spec.name, present_in_sqlite=False), []

    if spec.name == "Message" and rows:
        rows = normalize_message_positions(rows)

    prepared: list[dict[str, Any]] = []
    pre_skipped = 0
    for row in rows:
        if "userId" in row:
            mapped_user = user_id_map.get(str(row["userId"]))
            if mapped_user is None:
                pre_skipped += 1
                continue
            row["userId"] = mapped_user

        if spec.name == "AuditEvent" and row.get("actorId") is not None:
            actor_id = str(row["actorId"])
            row["actorId"] = user_id_map.get(actor_id, actor_id)

        if (
            spec.name == "Chat"
            and row.get("folderId") is not None
            and str(row["folderId"]) not in valid_folder_ids
        ):
            row["folderId"] = None

        if spec.name == "Message" and str(row["chatId"]) not in valid_chat_ids:
            pre_skipped += 1
            continue

        if (
            spec.name in {"MessageVersion", "MessageFeedback"}
            and str(row["messageId"]) not in valid_message_ids
        ):
            pre_skipped += 1
            continue

        prepared.append(row)

    track_ids = spec.name in {"Folder", "Chat", "Message"}
    inserted, inserted_ids = _batched_insert(
        cur,
        schema,
        spec.name,
        cols,
        prepared,
        returning_id=track_ids,
        batch_size=batch_size,
    )
    skipped = pre_skipped + (len(prepared) - inserted)
    stats = TableStats(spec.name, read=len(rows), inserted=inserted, skipped=skipped)
    return stats, inserted_ids


def migrate(
    sqlite_path: Path,
    pg_url: str,
    *,
    schema: str | None = None,
    dry_run: bool = False,
    batch_size: int = DEFAULT_BATCH_SIZE,
) -> MigrationReport:
    """Copy all web app tables from ``sqlite_path`` into Postgres.

    Args:
        sqlite_path: Path to the v1/v2 SQLite database file (opened read-only).
        pg_url: Target Postgres connection URL. May include ``?schema=app``.
        schema: Target Postgres schema override. Defaults to the URL's
            ``schema`` parameter or ``app``.
        dry_run: When true, runs inside a transaction that is rolled back at the
            end so Postgres is left untouched while still reporting exact
            insert/skip counts.
        batch_size: Maximum rows per pipelined insert batch.

    Returns:
        A :class:`MigrationReport` summarizing rows read, inserted, and skipped.
    """
    if batch_size < 1:
        raise MigrationError("batch_size must be at least 1")

    libpq_url, target_schema = parse_pg_url(pg_url, schema)
    report = MigrationReport(schema=target_schema, dry_run=dry_run)

    with (
        open_sqlite_readonly(sqlite_path) as sqlite_conn,
        psycopg.connect(libpq_url) as pg_conn,
    ):
        sqlite_tables = _sqlite_tables(sqlite_conn)
        try:
            with pg_conn.transaction():
                with pg_conn.cursor() as cur:
                    _verify_target_schema(cur, target_schema)

                    valid_folder_ids = _load_existing_ids(cur, target_schema, "Folder")
                    valid_chat_ids = _load_existing_ids(cur, target_schema, "Chat")
                    valid_message_ids = _load_existing_ids(cur, target_schema, "Message")

                    user_stats, user_id_map = _migrate_users(
                        sqlite_conn, cur, target_schema, sqlite_tables, batch_size
                    )
                    report.tables.append(user_stats)

                    for spec in TABLE_SPECS[1:]:
                        stats, new_ids = _migrate_simple_table(
                            sqlite_conn,
                            cur,
                            target_schema,
                            spec,
                            sqlite_tables,
                            batch_size,
                            user_id_map=user_id_map,
                            valid_folder_ids=valid_folder_ids,
                            valid_chat_ids=valid_chat_ids,
                            valid_message_ids=valid_message_ids,
                        )
                        report.tables.append(stats)
                        if spec.name == "Folder":
                            valid_folder_ids.update(new_ids)
                        elif spec.name == "Chat":
                            valid_chat_ids.update(new_ids)
                        elif spec.name == "Message":
                            valid_message_ids.update(new_ids)

                if dry_run:
                    raise _DryRunRollback()
        except _DryRunRollback:
            # Raised deliberately to roll back the dry-run transaction cleanly.
            pass

    return report


def _format_report(report: MigrationReport) -> str:
    mode = "DRY RUN (rolled back)" if report.dry_run else "APPLIED"
    lines = [
        f"SQLite -> Postgres migration [{mode}] (schema: {report.schema})",
        f"{'Table':<20} {'Read':>8} {'Inserted':>10} {'Skipped':>10}",
        "-" * 52,
    ]
    for item in report.tables:
        note = "" if item.present_in_sqlite else " (absent in SQLite)"
        lines.append(
            f"{item.table:<20} {item.read:>8} {item.inserted:>10} {item.skipped:>10}{note}"
        )
    lines.append("-" * 52)
    lines.append(
        f"{'Total':<20} {report.total_read:>8}"
        f" {report.total_inserted:>10} {report.total_skipped:>10}"
    )
    lines.append("")
    lines.append(
        "Note: v1 Chroma document vectors are not migrated. "
        "Re-upload your PDFs in the v3 admin console so ingest-worker indexes them."
    )
    return "\n".join(lines)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Idempotently copy web app accounts, chats, messages, API keys, "
            "SSO settings and audit logs from SQLite to Postgres."
        )
    )
    parser.add_argument(
        "--sqlite",
        type=Path,
        default=os.environ.get("SQLITE_PATH"),
        required="SQLITE_PATH" not in os.environ,
        help="Path to the v1/v2 SQLite database (e.g. web.db). Defaults to $SQLITE_PATH.",
    )
    parser.add_argument(
        "--pg-url",
        default=os.environ.get("DATABASE_URL"),
        help="Target Postgres URL (defaults to $DATABASE_URL).",
    )
    parser.add_argument(
        "--schema",
        default=None,
        help="Target Postgres schema (defaults to ?schema=... in --pg-url, or 'app').",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and report counts inside a rolled-back transaction without modifying Postgres.",  # noqa: E501
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Rows per insert batch (default: {DEFAULT_BATCH_SIZE}).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point."""
    parser = _build_parser()
    args = parser.parse_args(argv)
    if not args.pg_url:
        parser.error("Provide --pg-url or set DATABASE_URL")
    try:
        report = migrate(
            Path(args.sqlite),
            args.pg_url,
            schema=args.schema,
            dry_run=args.dry_run,
            batch_size=args.batch_size,
        )
    except (MigrationError, psycopg.Error, sqlite3.Error) as exc:
        print(f"migration failed: {exc}", file=sys.stderr)
        return 1
    print(_format_report(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
