"""Unit and Postgres integration tests for ``scripts/migrate_sqlite_to_pg.py``."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import psycopg
import pytest
from scripts.migrate_sqlite_to_pg import (
    MigrationError,
    _to_bool,
    _to_datetime,
    main,
    migrate,
    normalize_message_positions,
    open_sqlite_readonly,
    parse_pg_url,
)

SQLITE_FULL_DDL = """
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "emailVerified" DATETIME,
    "image" TEXT,
    "passwordHash" TEXT,
    "role" TEXT NOT NULL DEFAULT 'user',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "Account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT
);
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "expires" DATETIME NOT NULL
);
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" DATETIME NOT NULL
);
CREATE TABLE "SsoProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "clientId" TEXT,
    "clientSecretCiphertext" TEXT,
    "issuer" TEXT,
    "internalIssuer" TEXT,
    "legacyKeycloak" BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" DATETIME,
    "revokedAt" DATETIME
);
CREATE TABLE "SigningKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "publicJwk" TEXT NOT NULL,
    "privateJwk" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "SetupCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "hash" TEXT,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "Folder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT 'slate',
    "position" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "Chat" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL DEFAULT 'New chat',
    "model" TEXT NOT NULL,
    "systemPrompt" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "shareId" TEXT,
    "sharedAt" DATETIME,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "folderId" TEXT REFERENCES "Folder"("id") ON DELETE SET NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "Message" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "chatId" TEXT NOT NULL REFERENCES "Chat"("id") ON DELETE CASCADE,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "model" TEXT,
    "error" TEXT,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "sources" TEXT,
    "editedAt" DATETIME,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "latencyMs" INTEGER,
    "firstTokenMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "MessageFeedback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL REFERENCES "Message"("id") ON DELETE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "rating" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "MessageVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL REFERENCES "Message"("id") ON DELETE CASCADE,
    "content" TEXT NOT NULL,
    "model" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "actorEmail" TEXT,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "detail" TEXT
);
CREATE TABLE "IngestionJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "uploadedBy" TEXT,
    "filename" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "chunks" INTEGER,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);
"""

POSTGRES_APP_DDL = """
CREATE SCHEMA IF NOT EXISTS "app";
SET search_path TO "app";

CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "email" TEXT NOT NULL UNIQUE,
    "emailVerified" TIMESTAMP(3),
    "image" TEXT,
    "passwordHash" TEXT,
    "role" TEXT NOT NULL DEFAULT 'user',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "Account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,
    UNIQUE ("provider", "providerAccountId")
);
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionToken" TEXT NOT NULL UNIQUE,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "expires" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL UNIQUE,
    "expires" TIMESTAMP(3) NOT NULL,
    UNIQUE ("identifier", "token")
);
CREATE TABLE "SsoProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "clientId" TEXT,
    "clientSecretCiphertext" TEXT,
    "issuer" TEXT,
    "internalIssuer" TEXT,
    "legacyKeycloak" BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL UNIQUE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3)
);
CREATE TABLE "SigningKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "publicJwk" TEXT NOT NULL,
    "privateJwk" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "SetupCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "hash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "Folder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT 'slate',
    "position" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "Chat" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL DEFAULT 'New chat',
    "model" TEXT NOT NULL,
    "systemPrompt" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "shareId" TEXT UNIQUE,
    "sharedAt" TIMESTAMP(3),
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "folderId" TEXT REFERENCES "Folder"("id") ON DELETE SET NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "Message" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "chatId" TEXT NOT NULL REFERENCES "Chat"("id") ON DELETE CASCADE,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "model" TEXT,
    "error" TEXT,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "sources" TEXT,
    "editedAt" TIMESTAMP(3),
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "latencyMs" INTEGER,
    "firstTokenMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    UNIQUE ("chatId", "position")
);
CREATE TABLE "MessageFeedback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL REFERENCES "Message"("id") ON DELETE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "rating" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    UNIQUE ("messageId", "userId")
);
CREATE TABLE "MessageVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL REFERENCES "Message"("id") ON DELETE CASCADE,
    "content" TEXT NOT NULL,
    "model" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "actorEmail" TEXT,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "detail" TEXT
);
CREATE TABLE "IngestionJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "uploadedBy" TEXT,
    "filename" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "chunks" INTEGER,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3)
);

CREATE OR REPLACE FUNCTION audit_event_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'AuditEvent is append-only'; END $$;
CREATE OR REPLACE TRIGGER audit_event_no_update BEFORE UPDATE ON "AuditEvent"
    FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();
CREATE OR REPLACE TRIGGER audit_event_no_delete BEFORE DELETE ON "AuditEvent"
    FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();
"""


def _init_pg_app_schema(pg_url: str) -> None:
    with psycopg.connect(pg_url, autocommit=True) as conn:
        conn.execute(POSTGRES_APP_DDL)


def _seed_sqlite(path: Path) -> None:
    ts1 = 1765000000123  # epoch ms
    ts2 = 1765000005456
    with sqlite3.connect(path) as conn:
        conn.executescript(SQLITE_FULL_DDL)
        conn.execute(
            """
            INSERT INTO "User" (
                "id", "name", "email", "passwordHash", "role", "createdAt", "updatedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "u_admin",
                "Ada Admin",
                "ada@example.com",
                "hashed-pw",
                "admin",
                ts1,
                ts1,
                "u_user",
                "Bob User",
                "bob@example.com",
                None,
                "user",
                ts2,
                ts2,
            ),
        )
        conn.execute(
            """
            INSERT INTO "Account" (
                "id", "userId", "type", "provider", "providerAccountId", "expires_at"
            )
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            ("acc_1", "u_user", "oauth", "github", "gh-42", 1800000000),
        )
        conn.execute(
            """
            INSERT INTO "Session" ("id", "sessionToken", "userId", "expires")
            VALUES (?, ?, ?, ?)
            """,
            ("sess_1", "tok-abc", "u_user", ts2 + 3600_000),
        )
        conn.execute(
            """
            INSERT INTO "VerificationToken" ("identifier", "token", "expires")
            VALUES (?, ?, ?)
            """,
            ("ada@example.com", "verify-1", ts2 + 600_000),
        )
        conn.execute(
            """
            INSERT INTO "SsoProvider" (
                "id", "name", "enabled", "clientId", "clientSecretCiphertext",
                "issuer", "legacyKeycloak"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            ("oidc-okta", "Okta", 1, "cid", "iv.tag.cipher", "https://okta.example.com", 0),
        )
        conn.execute(
            """
            INSERT INTO "ApiKey" (
                "id", "userId", "name", "prefix", "hash", "createdAt", "lastUsedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            ("key_1", "u_admin", "CLI key", "sk-ldk-abcd", "sha256hex", ts1, ts2),
        )
        conn.execute(
            """
            INSERT INTO "SigningKey" ("id", "publicJwk", "privateJwk", "createdAt")
            VALUES (?, ?, ?, ?)
            """,
            ("kid-1", '{"kty":"RSA"}', "sealed-jwk", ts1),
        )
        conn.execute(
            """
            INSERT INTO "SetupCode" ("id", "hash", "expiresAt", "createdAt")
            VALUES (?, ?, ?, ?)
            """,
            ("first-admin-setup", None, None, ts1),
        )
        conn.execute(
            """
            INSERT INTO "Folder" (
                "id", "name", "color", "position", "userId", "createdAt", "updatedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            ("fld_1", "Work", "blue", 0, "u_admin", ts1, ts1),
        )
        conn.execute(
            """
            INSERT INTO "Chat" (
                "id", "title", "model", "pinned", "archived", "shareId",
                "sharedAt", "userId", "folderId", "createdAt", "updatedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "chat_1",
                "First chat",
                "llama3.1",
                1,
                0,
                "share-xyz",
                ts2,
                "u_admin",
                "fld_1",
                ts1,
                ts2,
            ),
        )
        conn.execute(
            """
            INSERT INTO "Message" (
                "id", "chatId", "role", "content", "position", "model", "truncated",
                "sources", "promptTokens", "completionTokens", "latencyMs",
                "firstTokenMs", "createdAt", "updatedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?),
                   (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "msg_1",
                "chat_1",
                "user",
                "What is in the handbook?",
                0,
                None,
                0,
                None,
                None,
                None,
                None,
                None,
                ts1,
                ts1,
                "msg_2",
                "chat_1",
                "assistant",
                "See page 2.",
                1,
                "llama3.1",
                0,
                '[{"source":"handbook.pdf","page":2}]',
                120,
                45,
                890,
                140,
                ts2,
                ts2,
            ),
        )
        conn.execute(
            """
            INSERT INTO "MessageVersion" (
                "id", "messageId", "content", "model", "position", "createdAt"
            )
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            ("ver_1", "msg_2", "Earlier draft", "llama3.1", 0, ts1),
        )
        conn.execute(
            """
            INSERT INTO "MessageFeedback" (
                "id", "messageId", "userId", "rating", "comment", "createdAt", "updatedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            ("fb_1", "msg_2", "u_admin", "up", "Helpful", ts2, ts2),
        )
        conn.execute(
            """
            INSERT INTO "AuditEvent" (
                "id", "at", "actorId", "actorEmail", "action", "target", "detail"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            ("aud_1", ts1, "u_admin", "ada@example.com", "user.role_changed", "user:u_user", "{}"),
        )
        conn.execute(
            """
            INSERT INTO "IngestionJob" (
                "id", "uploadedBy", "filename", "sizeBytes", "status",
                "chunks", "startedAt", "finishedAt"
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            ("job_1", "ada@example.com", "handbook.pdf", 2048, "succeeded", 4, ts1, ts2),
        )


# ----------------------------------------------------------------- unit tests


def test_parse_pg_url_strips_prisma_params_and_resolves_schema() -> None:
    clean, schema = parse_pg_url(
        "postgresql://user:pass@db:5432/ldk?schema=app&connection_limit=5&sslmode=require"
    )
    assert schema == "app"
    assert clean == "postgresql://user:pass@db:5432/ldk?sslmode=require"

    clean2, schema2 = parse_pg_url("postgresql://user:pass@db:5432/ldk", "custom")
    assert schema2 == "custom"
    assert clean2 == "postgresql://user:pass@db:5432/ldk"

    _, default_schema = parse_pg_url("postgresql://user:pass@db:5432/ldk")
    assert default_schema == "app"


def test_parse_pg_url_rejects_bad_scheme() -> None:
    with pytest.raises(MigrationError):
        parse_pg_url("file:/tmp/web.db")


def test_open_sqlite_readonly_enforces_read_only(tmp_path: Path) -> None:
    missing = tmp_path / "missing.db"
    with pytest.raises(MigrationError, match="not found"):
        open_sqlite_readonly(missing)

    db_path = tmp_path / "web.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute('CREATE TABLE "User" ("id" TEXT PRIMARY KEY)')

    ro = open_sqlite_readonly(db_path)
    try:
        with pytest.raises(sqlite3.OperationalError):
            ro.execute('INSERT INTO "User" ("id") VALUES (?)', ("u1",))
    finally:
        ro.close()


def test_datetime_and_bool_conversions() -> None:
    assert _to_datetime(None) is None
    assert _to_datetime(1765000000123) == datetime(2025, 12, 6, 5, 46, 40, 123000)
    assert _to_datetime("2026-01-02T03:04:05.500Z") == datetime(2026, 1, 2, 3, 4, 5, 500000)
    assert _to_datetime("2026-01-02 03:04:05") == datetime(2026, 1, 2, 3, 4, 5)
    assert _to_datetime(datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)) == datetime(2026, 1, 2, 3, 4, 5)
    with pytest.raises(MigrationError):
        _to_datetime(float("nan"))

    assert _to_bool(None) is None
    assert _to_bool(1) is True
    assert _to_bool(0) is False
    assert _to_bool("true") is True
    assert _to_bool("0") is False
    with pytest.raises(MigrationError):
        _to_bool("maybe")


def test_normalize_message_positions_only_renumbers_duplicates() -> None:
    t1 = datetime(2026, 1, 1, 0, 0, 0)
    t2 = datetime(2026, 1, 1, 0, 0, 1)
    rows = [
        {"id": "m_gap1", "chatId": "clean", "position": 0, "createdAt": t1},
        {"id": "m_gap2", "chatId": "clean", "position": 5, "createdAt": t2},
        {"id": "m_b", "chatId": "dup", "position": 0, "createdAt": t2},
        {"id": "m_a", "chatId": "dup", "position": 0, "createdAt": t1},
        {"id": "m_c", "chatId": "dup", "position": 1, "createdAt": t2},
    ]
    out = normalize_message_positions(rows)
    by_id = {r["id"]: r["position"] for r in out}
    # Clean chat preserves gaps; duplicate chat is renumbered 0, 1, 2 by (position, createdAt, id).
    assert by_id == {"m_gap1": 0, "m_gap2": 5, "m_a": 0, "m_b": 1, "m_c": 2}


def test_cli_returns_nonzero_on_missing_sqlite(tmp_path: Path) -> None:
    code = main(
        [
            "--sqlite",
            str(tmp_path / "nope.db"),
            "--pg-url",
            "postgresql://u:p@127.0.0.1:5432/ldk?schema=app",
        ]
    )
    assert code == 1


# ---------------------------------------------------------- integration tests


def test_migrate_full_database_dry_run_and_idempotency(empty_db: str, tmp_path: Path) -> None:
    _init_pg_app_schema(empty_db)
    sqlite_path = tmp_path / "web.db"
    _seed_sqlite(sqlite_path)
    pg_url = f"{empty_db}?schema=app"

    # Dry run validates against Postgres and rolls back completely.
    dry = migrate(sqlite_path, pg_url, dry_run=True)
    assert dry.dry_run is True
    assert dry.total_read == 17
    assert dry.total_inserted == 17
    assert dry.total_skipped == 0

    with psycopg.connect(empty_db) as conn:
        assert conn.execute('SELECT COUNT(*) FROM app."User"').fetchone() == (0,)
        assert conn.execute('SELECT COUNT(*) FROM app."Message"').fetchone() == (0,)

    # Real run copies every table cleanly.
    first = migrate(sqlite_path, pg_url)
    assert first.dry_run is False
    assert first.total_read == 17
    assert first.total_inserted == 17
    assert first.total_skipped == 0

    with psycopg.connect(empty_db) as conn:
        user = conn.execute(
            'SELECT id, email, role, "createdAt" FROM app."User" WHERE id = %s', ("u_admin",)
        ).fetchone()
        assert user is not None
        assert user[1] == "ada@example.com"
        assert user[2] == "admin"
        assert user[3] == datetime(2025, 12, 6, 5, 46, 40, 123000)

        chat = conn.execute(
            'SELECT pinned, archived, "shareId", "folderId" FROM app."Chat" WHERE id = %s',
            ("chat_1",),
        ).fetchone()
        assert chat == (True, False, "share-xyz", "fld_1")

        msg = conn.execute(
            'SELECT truncated, "promptTokens", "latencyMs", sources'
            ' FROM app."Message" WHERE id = %s',
            ("msg_2",),
        ).fetchone()
        assert msg == (False, 120, 890, '[{"source":"handbook.pdf","page":2}]')

        assert conn.execute('SELECT COUNT(*) FROM app."AuditEvent"').fetchone() == (1,)

    # Second run is a pure no-op: everything is skipped, triggers do not trip.
    second = migrate(sqlite_path, pg_url)
    assert second.total_read == 17
    assert second.total_inserted == 0
    assert second.total_skipped == 17

    # Adding a new chat in SQLite and re-running copies only the new rows.
    with sqlite3.connect(sqlite_path) as conn:
        conn.execute(
            """
            INSERT INTO "Chat" ("id", "title", "model", "userId", "createdAt", "updatedAt")
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            ("chat_2", "Second chat", "llama3.1", "u_user", 1765000010000, 1765000010000),
        )
    third = migrate(sqlite_path, pg_url)
    assert third.total_read == 18
    assert third.total_inserted == 1
    assert third.total_skipped == 17


def test_migrate_remaps_existing_user_by_email_and_handles_older_sqlite(
    empty_db: str, tmp_path: Path
) -> None:
    _init_pg_app_schema(empty_db)
    # Simulate a web container that already booted and registered ada@example.com
    # under a different id plus SetupCode before migration ran.
    with psycopg.connect(empty_db, autocommit=True) as conn:
        conn.execute(
            """
            INSERT INTO app."User" ("id", "email", "role", "createdAt", "updatedAt")
            VALUES ('pg_ada', 'ada@example.com', 'admin', now(), now())
            """
        )
        conn.execute('INSERT INTO app."SetupCode" ("id") VALUES (\'first-admin-setup\')')

    # Build an older SQLite database lacking MessageFeedback and newer columns,
    # and with duplicate message positions in one chat.
    sqlite_path = tmp_path / "legacy.db"
    with sqlite3.connect(sqlite_path) as conn:
        conn.executescript(
            """
            CREATE TABLE "User" (
                "id" TEXT NOT NULL PRIMARY KEY,
                "name" TEXT,
                "email" TEXT NOT NULL,
                "role" TEXT NOT NULL DEFAULT 'user',
                "createdAt" DATETIME NOT NULL,
                "updatedAt" DATETIME NOT NULL
            );
            CREATE TABLE "ApiKey" (
                "id" TEXT NOT NULL PRIMARY KEY,
                "userId" TEXT NOT NULL,
                "name" TEXT NOT NULL,
                "prefix" TEXT NOT NULL,
                "hash" TEXT NOT NULL,
                "createdAt" DATETIME NOT NULL
            );
            CREATE TABLE "Chat" (
                "id" TEXT NOT NULL PRIMARY KEY,
                "title" TEXT NOT NULL,
                "model" TEXT NOT NULL,
                "pinned" BOOLEAN NOT NULL DEFAULT 0,
                "archived" BOOLEAN NOT NULL DEFAULT 0,
                "userId" TEXT NOT NULL,
                "createdAt" DATETIME NOT NULL,
                "updatedAt" DATETIME NOT NULL
            );
            CREATE TABLE "Message" (
                "id" TEXT NOT NULL PRIMARY KEY,
                "chatId" TEXT NOT NULL,
                "role" TEXT NOT NULL,
                "content" TEXT NOT NULL,
                "position" INTEGER NOT NULL,
                "createdAt" DATETIME NOT NULL,
                "updatedAt" DATETIME NOT NULL
            );
            """
        )
        conn.execute(
            'INSERT INTO "User" VALUES (?, ?, ?, ?, ?, ?)',
            ("sqlite_ada", "Ada", "ada@example.com", "admin", 1765000000000, 1765000000000),
        )
        conn.execute(
            'INSERT INTO "ApiKey" VALUES (?, ?, ?, ?, ?, ?)',
            ("k1", "sqlite_ada", "Old key", "sk-ldk-1111", "hash1", 1765000000000),
        )
        conn.execute(
            'INSERT INTO "Chat" VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            ("c1", "Legacy chat", "llama3.1", 0, 0, "sqlite_ada", 1765000000000, 1765000000000),
        )
        conn.execute(
            'INSERT INTO "Message" VALUES (?, ?, ?, ?, ?, ?, ?)',
            ("m2", "c1", "assistant", "Second", 0, 1765000002000, 1765000002000),
        )
        conn.execute(
            'INSERT INTO "Message" VALUES (?, ?, ?, ?, ?, ?, ?)',
            ("m1", "c1", "user", "First", 0, 1765000001000, 1765000001000),
        )

    report = migrate(sqlite_path, f"{empty_db}?schema=app")
    stats = {item.table: item for item in report.tables}
    assert stats["User"].skipped == 1
    assert stats["ApiKey"].inserted == 1
    assert stats["Chat"].inserted == 1
    assert stats["Message"].inserted == 2
    assert stats["MessageFeedback"].present_in_sqlite is False

    with psycopg.connect(empty_db) as conn:
        key_owner = conn.execute(
            'SELECT "userId" FROM app."ApiKey" WHERE id = %s', ("k1",)
        ).fetchone()
        assert key_owner == ("pg_ada",)
        chat_owner = conn.execute(
            'SELECT "userId" FROM app."Chat" WHERE id = %s', ("c1",)
        ).fetchone()
        assert chat_owner == ("pg_ada",)
        positions = conn.execute(
            'SELECT id, position FROM app."Message" WHERE "chatId" = %s ORDER BY position',
            ("c1",),
        ).fetchall()
        assert positions == [("m1", 0), ("m2", 1)]


def test_migrate_fails_clearly_when_target_schema_not_pushed(empty_db: str, tmp_path: Path) -> None:
    sqlite_path = tmp_path / "web.db"
    _seed_sqlite(sqlite_path)
    with pytest.raises(MigrationError, match="missing Prisma table"):
        migrate(sqlite_path, f"{empty_db}?schema=app")
