# Backup and restore

A single disk failure, or one `docker compose down -v`, loses every account,
chat, API key and indexed document. This guide covers what to back up, how,
and how to prove a backup restores.

## What holds state

| Volume | Holds | If it is lost |
| --- | --- | --- |
| `web_data` | `web.db`, the web app's SQLite database: users and roles, linked GitHub and Google accounts, folders, chats and messages with their earlier versions, share links, API key hashes, the encrypted token-signing keys | Gone for good. **Back it up.** |
| `chroma_data` | The document index (Chroma's `chroma.sqlite3` and its vector segments) | Rebuilt only by uploading every document again. **Back it up.** |
| `keycloak_data` | Keycloak's realm and its users, only with the `sso` profile | Gone for good when you use the bundled Keycloak. Backed up when the volume exists |
| `ollama_data` | Downloaded models, only with the `ollama` profile | Pulled again. Large, so leave it out |
| Redis (no volume) | The answer cache | Nothing: it refills as people ask |

Uploaded PDFs are not kept: rag-service reads each one in memory, chunks and
indexes it, then drops it. The index holds the text.

Two things live outside the volumes:

- **`.env`**, above all `AUTH_SECRET`. It decrypts the signing keys stored in
  `web.db`. Keep `.env` in a password manager or secrets store, **never in the
  same place as the backups**. A backup and its key together are one stolen
  laptop away from every account. Restored with a different `AUTH_SECRET`,
  people can still sign in with their passwords, but API keys and issued
  tokens stop verifying until they are reissued.
- **Your compose overrides**, if you have any. They're in version control or
  should be.

## Back up

```bash
make backup                       # scripts/backup.sh
```

This writes `backups/llm-dev-kit-<UTC time>.tar.gz` from a running stack,
without stopping it:

- **`web.db`** is copied with SQLite's `VACUUM INTO`, inside the web container:
  a consistent snapshot of the live database, checked with `PRAGMA
  integrity_check`. Never copy the file of a live SQLite database: a copy taken
  mid-write can be corrupt.
- **The document index** is copied with Chroma stopped, for the few seconds the
  copy takes. Chroma keeps part of its index in memory and writes it out on
  shutdown, so a copy of the running volume can miss the newest chunks.
  Questions asked in that window can't retrieve documents; chat history,
  sign-in and everything else keep working.
- **`keycloak_data`** is copied the same way, when it exists.
- **`MANIFEST`** records the time, the project, the release, a SHA-256 sum of
  every file, and the user, chat and chunk counts at backup time.

`.env` is never included. The archive is written with mode `600`.

`BACKUP_DIR` changes where archives go. `COMPOSE` points the script at
another stack, for example
`COMPOSE="docker compose -p other" make backup`.

## Restore

```bash
make restore ARCHIVE=backups/llm-dev-kit-20261203T101500Z.tar.gz
```

Restore is for a **fresh** stack: a new machine, or one whose volumes are gone.
Put `.env` back first, with the original `AUTH_SECRET`. Then the script:

1. checks every file in the archive against its recorded checksum;
2. refuses to continue if the target stack is running or already has a web
   database, so a mistyped command can't replace live data
   (`RESTORE_OVERWRITE=1` stops the stack and replaces it deliberately);
3. creates the stack's containers and volumes without starting them;
4. writes the database and the index into the volumes;
5. starts the stack and waits until every service is healthy.

An archive with Keycloak data needs the `sso` profile:
`COMPOSE="docker compose --profile sso" make restore ARCHIVE=...`.

## Prove a backup restores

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

## Protect the archives

Backups hold personal data: names, email addresses, every chat, and the text of
every indexed document.

- **Encrypt before an archive leaves the machine.** For example, with a
  passphrase: `age -p -o backup.tar.gz.age backup.tar.gz`, or
  `gpg --symmetric backup.tar.gz`.
- **Keep it private.** The script writes archives with mode `600`; keep them in
  a directory only the operator can read, and off any shared drive.
- **Store copies apart.** At least one copy off the machine, encrypted, and
  away from `.env`.
- **Keep them for a limited time.** For example, 7 daily and 4 weekly archives,
  then delete the oldest. Deleting an account doesn't remove it from older
  backups, so a short retention period is also how a deletion request
  eventually reaches them.

## Chroma's volume, in 1.1.1 and earlier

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

## In v3

v3 moves accounts and documents to Postgres with pgvector. Its backups will be
a `pg_dump` procedure, documented with it. The commands above cover the v1
stack: SQLite and Chroma.
