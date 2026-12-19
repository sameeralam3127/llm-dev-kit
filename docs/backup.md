# Backup and restore

A single disk failure, or one `docker compose down -v`, loses every account,
chat, API key and indexed document. This guide covers what to back up, how,
how to prove a backup restores, and how to wipe a local stack cleanly.

## What holds state

### v1 default stack (`docker-compose.yml`)

| Volume | Holds | If it is lost |
| --- | --- | --- |
| `web_data` | `web.db`, the web app's SQLite database: users and roles, linked GitHub and Google accounts, folders, chats and messages with their earlier versions, share links, API key hashes, encrypted RS256 token-signing keys, and admin-saved SSO provider client secrets | Gone for good. **Back it up.** |
| `chroma_data` | The document index (Chroma's `chroma.sqlite3` and its vector segments) | Rebuilt only by uploading every document again. **Back it up.** |
| `ollama_data` | Downloaded models, only with the `ollama` profile | Pulled again. Large, so leave it out |
| `prometheus_data`, `tempo_data`, `loki_data`, `grafana_data` | Telemetry and dashboard state, only with the `observability` profile | Historical metrics/traces/logs are lost; dashboards are re-provisioned from `deploy/observability/grafana/` |
| Redis (no volume) | The answer cache | Nothing: it refills as people ask |

Uploaded PDFs are not kept in the v1 stack: rag-service reads each one in
memory, chunks and indexes it, then drops it. The index holds the text.

### v3 lite stack (`compose.lite.yml`)

| Volume | Holds | If it is lost |
| --- | --- | --- |
| `lite_postgres_data` | Postgres 16 + `pgvector` database `llm_dev_kit` with both `app` (users, chats, API key hashes, encrypted RS256 signing keys, admin-saved SSO client secrets) and `core` (workspaces, memberships, documents, **`core.document_blobs`**, `pgvector` embeddings in `core.chunks`, ingestion jobs, append-only audit log) | Gone for good. **Back it up.** |
| `lite_ollama_data` | Downloaded Ollama models | Pulled again. Large, so leave it out |
| Redis (no volume) | The answer cache | Nothing: it refills as people ask |

In v3, uploaded source files **are** persisted inside Postgres in
`core.document_blobs` so `ingest-worker` can process or re-index them. Backing
up Postgres captures both `app` and `core`, including source blobs and
embeddings.

### Secrets and files outside the volumes

- **`.env`**, above all `AUTH_SECRET`. `AUTH_SECRET` encrypts **both** the
  RS256 token-signing keys **and** admin-saved SSO provider client secrets
  stored in the database. Keep `.env` in a password manager or secrets store,
  **never in the same place as the backups**. A backup and its key together
  are one stolen laptop away from every account. Restored with a different
  `AUTH_SECRET`, people can still sign in with their passwords, but API keys,
  issued tokens, and saved SSO client secrets stop working until keys are
  reissued or secrets are re-entered.
  - When rotating `AUTH_SECRET`, set **`AUTH_SECRET_PREVIOUS`** to the old
    value and restart `web`: on startup it decrypts saved SSO provider client
    secrets with `AUTH_SECRET_PREVIOUS` and re-encrypts them under the new
    `AUTH_SECRET`. Once logged as complete, `AUTH_SECRET_PREVIOUS` can be
    removed.
- **`./secrets/*` (v3 lite stack).** Back up `./secrets/` separately in your
  password manager or secrets store — especially `auth_secret` (RS256 signing
  keys + SSO client secrets), `api_key_pepper` (API key hashes), and database
  credentials. Backups **never** include `./secrets/` or `.env`.
- **Your compose overrides**, if you have any. They belong in version control.

## Back up (v1 stack)

```bash
make backup                       # scripts/backup.sh
```

This writes `backups/llm-dev-kit-<UTC time>.tar.gz` (plus a `.sha256` sidecar)
from a running stack, without stopping it:

- **`web.db`** is copied with SQLite's `VACUUM INTO`, inside the web container:
  a consistent snapshot of the live database, checked with `PRAGMA
  integrity_check`. Never copy the file of a live SQLite database: a copy taken
  mid-write can be corrupt.
- **The document index** is copied with Chroma stopped, for the few seconds the
  copy takes. Chroma keeps part of its index in memory and writes it out on
  shutdown, so a copy of the running volume can miss the newest chunks.
  Questions asked in that window can't retrieve documents; chat history,
  sign-in and everything else keep working.
- **`MANIFEST`** records the time, the project, the release, a SHA-256 sum of
  every file, and the user, chat and chunk counts at backup time.

`.env` and observability volumes are never included. Output files are written
with mode `600`.

`BACKUP_DIR` changes where archives go. `COMPOSE` points the script at
another stack, for example `COMPOSE="docker compose -p other" make backup`.

## Restore (v1 stack)

```bash
make restore ARCHIVE=backups/llm-dev-kit-20261203T101500Z.tar.gz
```

For encrypted backups (`.tar.gz.enc`), pass `BACKUP_PASSPHRASE`:

```bash
BACKUP_PASSPHRASE='...' make restore ARCHIVE=backups/llm-dev-kit-20261203T101500Z.tar.gz.enc
```

Restore is for a **fresh** stack: a new machine, or one whose volumes are gone.
Put `.env` back first, with the original `AUTH_SECRET` (or set
`AUTH_SECRET_PREVIOUS` during rotation). Then the script:

1. verifies the `.sha256` sidecar checksum (when present);
2. decrypts `.enc` archives transparently when `BACKUP_PASSPHRASE` is set;
3. checks every file in the archive against its recorded `MANIFEST` checksum;
4. refuses to continue if the target stack is running or already has a web
   database, so a mistyped command can't replace live data
   (`RESTORE_OVERWRITE=1` stops the stack and replaces it deliberately);
5. creates the stack's containers and volumes without starting them;
6. writes the database and the index into the volumes;
7. starts the stack and waits until every service is healthy.

## Back up and restore (v3 lite stack)

### Back up

```bash
make lite-backup                  # scripts/backup-lite.sh
```

This verifies `postgres` is running and ready, runs `pg_dump -Fc` (custom
format) as `postgres` over both the `app` and `core` schemas (including
`core.document_blobs` and `pgvector` embeddings; Redis is excluded as a
disposable cache), validates the archive with `pg_restore --list`, and writes:

- `backups/llm-dev-kit-lite-<UTC time>.dump` (or `.dump.enc` when
  `BACKUP_PASSPHRASE` is set), mode `600`
- `<archive>.sha256` sidecar, mode `600`

Ownership and least-privilege grants are preserved inside the custom-format
dump so `ldk_web` continues to own `app` and runtime roles keep exact
append-only grants on `core.audit_events`. `./secrets/` and `.env` are **never**
included — back up `./secrets/` separately.

### Restore

```bash
make lite-restore ARCHIVE=backups/llm-dev-kit-lite-20261203T101500Z.dump
```

For encrypted backups (`.dump.enc`):

```bash
BACKUP_PASSPHRASE='...' make lite-restore ARCHIVE=backups/llm-dev-kit-lite-20261203T101500Z.dump.enc
```

Restore expects the `.sha256` sidecar alongside the dump and a **fresh**
database (no tables in `app` or `core`). It:

1. verifies the `.sha256` sidecar checksum (and refuses an unverified dump);
2. decrypts `.enc` archives transparently using `BACKUP_PASSPHRASE`;
3. starts `postgres` if needed and validates the dump with `pg_restore --list`;
4. refuses to overwrite a database that already has tables in `app` or `core`
   unless `RESTORE_OVERWRITE=1` is set;
5. stops application services (`web`, `core-api`, `ingest-worker`,
   `model-gateway`);
6. ensures the `vector` extension and all four roles (`ldk_core_api`,
   `ldk_ingest_worker`, `ldk_model_gateway`, `ldk_web`) exist, drops existing
   `core`/`app` schemas, and restores atomically with
   `pg_restore --exit-on-error --single-transaction` (preserving schema owners
   and least-privilege grants);
7. runs `core-migrate` to sync role passwords from `./secrets/*` and apply any
   newer Alembic migrations;
8. brings the full lite stack back up and waits until healthy.

Restore with the same `./secrets/` the backup was taken under (especially
`auth_secret` and `api_key_pepper`).

## Encryption at rest and retention pruning

Both `scripts/backup.sh` and `scripts/backup-lite.sh` support opt-in encryption
and retention pruning via environment variables:

- **Encryption (`BACKUP_PASSPHRASE`)**: When set, archives are encrypted with
  `openssl enc -aes-256-cbc -pbkdf2 -salt` and written with a `.enc` suffix
  (`.tar.gz.enc` or `.dump.enc`) plus a `.sha256` sidecar. The passphrase is
  passed via `env:BACKUP_PASSPHRASE` and is never logged or stored.
  `scripts/restore.sh` and `scripts/restore-lite.sh` detect `.enc` archives
  automatically and fail with a clear message if `BACKUP_PASSPHRASE` is unset.

  ```bash
  BACKUP_PASSPHRASE='use-a-strong-passphrase' make backup
  BACKUP_PASSPHRASE='use-a-strong-passphrase' make lite-backup
  ```

- **Retention pruning (`BACKUP_KEEP_COUNT`)**: When set to a positive integer
  (for example, `7`), after writing the new archive the script deletes the
  oldest matching archives (and their `.sha256` sidecars) beyond that count.
  The newly created archive is never deleted. v1 pruning matches only
  `llm-dev-kit-*.tar.gz[.enc]`; lite pruning matches only
  `llm-dev-kit-lite-*.dump[.enc]`.

  ```bash
  BACKUP_KEEP_COUNT=7 make lite-backup
  ```

## Wipe a stack

To tear down containers, networks, and named volumes cleanly:

```bash
make wipe          # v1 stack (docker-compose.yml)
make lite-wipe     # v3 lite stack (compose.lite.yml)
```

`scripts/wipe.sh` prints what will be deleted and what will be preserved, then
requires typing `WIPE` interactively before deleting anything.

- For CI or non-interactive scripts, pass `--yes` or set `WIPE_CONFIRM=1`:
  `WIPE_CONFIRM=1 make lite-wipe`
- `./secrets/`, `.env`, and `backups/` are **preserved by default**. To also
  remove `./secrets/` and `.env`, invoke `scripts/wipe.sh --include-secrets`
  directly.
- Any remaining Compose-project-labeled volumes (including optional profile
  volumes such as `ollama_data`, `prometheus_data`, `tempo_data`, `loki_data`,
  and `grafana_data`) are also removed.

## Prove a backup restores (v1 stack)

A backup you have never restored is a hope, not a backup.

```bash
CHECK_EMAIL=you@example.com CHECK_PASSWORD_FILE=~/pw make restore-check
```

This backs up your running stack and restores the archive into a second,
throwaway stack (project `llm-dev-kit-restore-check` on
`127.0.0.1:8091`, with its own network and volumes). It then checks that:

- the account signs in to the restored stack with its password;
- the user, chat and indexed chunk counts match the original.

The throwaway stack is removed afterwards, with its volumes and images. Your
stack is only read, apart from Chroma's few-second stop during the copy.
`CHECK_PASSWORD_FILE` is a file holding only the password, so the password
never appears on a command line.

On a stack whose data doesn't matter, `RESTORE_CHECK_SEED=1 make restore-check`
adds its own throwaway account, chat and indexed chunk first, and needs no
credentials. Never use it on an instance people use.

Run it after changing how you back up, and every few months anyway.

## Prove a backup restores (v3 lite stack)

```bash
make lite-restore-check           # scripts/restore-lite-check.sh
```

This exercises a full encrypted recovery drill against the v3 `lite` stack:

1. creates an encrypted `pg_dump` backup (`app` and `core` schemas, including
   `core.document_blobs` and `pgvector` embeddings in `core.chunks`);
2. wipes the stack's database volume (preserving `./secrets/` and the encrypted
   archive);
3. restores the encrypted archive into the wiped stack;
4. signs in and executes a RAG query to confirm accounts, uploaded documents,
   embeddings, and cited retrieval all survive the round trip.

Restore requires the original `./secrets/` and passphrase. CI runs this check
automatically in the `lite-stack` job alongside `scripts/smoke-lite.sh` and
`tests/e2e/run-lite-journey.py`.

## Protect the archives

Backups hold personal data: names, email addresses, every chat, and the text of
every indexed document (plus raw uploaded files in v3 `core.document_blobs`).

- **Encrypt before an archive leaves the machine.** Use `BACKUP_PASSPHRASE`
  when creating the backup, or encrypt afterwards with `age -p -o
  backup.tar.gz.age backup.tar.gz` / `gpg --symmetric backup.tar.gz`.
- **Keep it private.** The scripts write archives and `.sha256` sidecars with
  mode `600`; keep them in a directory only the operator can read, and off any
  shared drive.
- **Store copies apart.** At least one copy off the machine, encrypted, and
  away from `.env` and `./secrets/`.
- **Keep them for a limited time.** Use `BACKUP_KEEP_COUNT` (for example, 7
  daily archives) and prune older off-site copies. Deleting an account doesn't
  remove it from older backups, so a short retention period is also how a
  deletion request eventually reaches them.

## Chroma's volume, in 1.1.1 and earlier (v1 stack)

Up to 1.1.1 the Compose file mounted `chroma_data` at `/chroma/chroma`. Chroma
1.x writes to `/data`, so the index lived inside the container instead. It was
lost whenever the container was recreated, and the volume stayed empty.
`make backup` refuses an empty index rather than write a backup without one.

To keep an existing index while updating, copy it out of the container
**before** pulling the fix:

```bash
docker compose stop chroma
docker cp "$(docker compose ps -aq chroma)":/data ./chroma-rescue

git pull                                   # the release that mounts /data
docker compose up -d --no-start --no-deps chroma
docker run --rm -v llm-dev-kit_chroma_data:/v -v "$PWD/chroma-rescue:/src:ro" \
  --entrypoint sh chromadb/chroma:1.5.9 -c 'cp -a /src/. /v/'
docker compose up -d
rm -rf ./chroma-rescue
```

`llm-dev-kit_chroma_data` is the volume's name in the default project; check
yours with `docker volume ls`. If the container has already been recreated, the
index is gone: upload the documents again.
