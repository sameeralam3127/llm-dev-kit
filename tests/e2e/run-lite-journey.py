#!/usr/bin/env python3
"""End-to-end Milestone 1 journey against a running v3 ``lite`` Compose stack.

Verifies the full flow through ``edge``:

1. Issue the first-admin setup code inside the ``web`` container.
2. Register the first admin account and sign in through Auth.js.
3. Upload a PDF through ``/api/admin/documents`` and wait for ``ingest-worker``
   to mark it ``ready`` in ``core-api``.
4. Create a chat and ask a question through ``/api/chat``, verifying SSE
   deltas and that the cited sources include the uploaded PDF passage.
5. Verify ``model-gateway`` audited the calls with ``egress = false`` and
   refuses cloud models while ``SOVEREIGN_MODE=true``.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import shlex
import subprocess
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests" / "support"))
from pdfs import make_pdf  # noqa: E402


def _compose_cmd() -> list[str]:
    return shlex.split(os.environ.get("COMPOSE", "docker compose -f compose.lite.yml"))


def _container_id(service: str) -> str:
    result = subprocess.run(
        [*_compose_cmd(), "ps", "-q", service],
        capture_output=True,
        text=True,
        check=True,
    )
    cid = result.stdout.strip()
    if not cid:
        raise RuntimeError(f"{service} container is not running")
    return cid


def _sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _psql(sql: str) -> str:
    pg_cid = _container_id("postgres")
    result = subprocess.run(
        [
            "docker",
            "exec",
            pg_cid,
            "psql",
            "-U",
            "postgres",
            "-d",
            "llm_dev_kit",
            "-v",
            "ON_ERROR_STOP=1",
            "-At",
            "-c",
            sql,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or result.stdout.strip()
        raise RuntimeError(f"psql failed (exit {result.returncode}): {detail}")
    return result.stdout.strip()


def _assert_gateway_refuses(model: str, *, user_id: str, workspace_id: str) -> None:
    core_cid = _container_id("core-api")
    probe = (
        "import json, pathlib, sys, urllib.error, urllib.request\n"
        "token = pathlib.Path('/run/secrets/MODEL_GATEWAY_TOKEN').read_text().strip()\n"
        "model, user_id, workspace_id = sys.argv[1:4]\n"
        "payload = json.dumps({\n"
        "    'model': model,\n"
        "    'messages': [{'role': 'user', 'content': 'ping'}],\n"
        "    'stream': True,\n"
        "}).encode()\n"
        "req = urllib.request.Request(\n"
        "    'http://model-gateway:8010/chat',\n"
        "    data=payload,\n"
        "    headers={\n"
        "        'Authorization': f'Bearer {token}',\n"
        "        'Content-Type': 'application/json',\n"
        "        'X-On-Behalf-Of': user_id,\n"
        "        'X-Workspace-Id': workspace_id,\n"
        "    },\n"
        "    method='POST',\n"
        ")\n"
        "try:\n"
        "    with urllib.request.urlopen(req, timeout=5) as resp:\n"
        "        print(resp.status)\n"
        "except urllib.error.HTTPError as exc:\n"
        "    print(exc.code)\n"
    )
    result = subprocess.run(
        ["docker", "exec", core_cid, "python", "-c", probe, model, user_id, workspace_id],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"model-gateway probe for {model!r} failed (exit {result.returncode}): "
            f"{result.stderr.strip() or result.stdout.strip()}"
        )
    status = result.stdout.strip()
    if status != "403":
        raise RuntimeError(
            f"Expected model-gateway to refuse {model!r} with HTTP 403, got {status!r}"
        )


def _issue_setup_code(email: str) -> str:
    cid = _container_id("web")
    result = subprocess.run(
        ["docker", "exec", "-t", cid, "node", "prisma/issue-admin-setup.mjs", email],
        capture_output=True,
        text=True,
        check=False,
    )
    output = result.stdout.replace("\r", "")
    match = re.search(r"Setup code \(expires in \d+ minutes\): (\S+)", output)
    if not match:
        raise RuntimeError(
            f"Could not issue setup code (exit {result.returncode}): {output.strip()} "
            f"{result.stderr.strip()}"
        )
    return match.group(1)


def main() -> int:
    """Run the full lite end-to-end journey."""
    base_url = os.environ.get("E2E_BASE_URL", "http://127.0.0.1:8080")
    suffix = f"{int(time.time())}-{secrets.token_hex(4)}"
    email = f"lite-admin-{suffix}@example.test"
    password = f"Lite-{secrets.token_hex(12)}-Pw1!"
    phrase = f"The lite journey phrase is cerulean beacon {suffix}."

    start_audit_id = int(_psql("SELECT COALESCE(MAX(id), 0) FROM core.audit_events;"))
    setup_code = _issue_setup_code(email)

    with httpx.Client(base_url=base_url, timeout=30.0, trust_env=False) as client:
        reg = client.post(
            "/api/auth/register",
            json={
                "name": "Lite Admin",
                "email": email,
                "password": password,
                "setupCode": setup_code,
            },
        )
        if reg.status_code != 201:
            raise RuntimeError(f"Register failed ({reg.status_code}): {reg.text}")

        csrf = client.get("/api/auth/csrf").raise_for_status().json()["csrfToken"]
        signin = client.post(
            "/api/auth/callback/credentials",
            data={
                "csrfToken": csrf,
                "email": email,
                "password": password,
                "callbackUrl": f"{base_url}/",
            },
        )
        if signin.status_code not in {200, 302, 303}:
            raise RuntimeError(f"Sign-in failed ({signin.status_code}): {signin.text}")

        session = client.get("/api/auth/session").raise_for_status().json()
        user_id = session.get("user", {}).get("id")
        if not user_id:
            raise RuntimeError(f"Expected signed-in session, got: {session}")
        overview = client.get("/api/admin/overview")
        if overview.status_code != 200:
            raise RuntimeError(
                f"Expected admin access to /api/admin/overview, got {overview.status_code}: "
                f"{overview.text}"
            )

        pdf_bytes = make_pdf([phrase])
        upload = client.post(
            "/api/admin/documents",
            files={"file": ("lite-journey.pdf", pdf_bytes, "application/pdf")},
        )
        if upload.status_code != 200:
            raise RuntimeError(f"Upload failed ({upload.status_code}): {upload.text}")
        upload_status = upload.json()["data"]["status"]
        if upload_status != "queued":
            raise RuntimeError(f"Expected queued upload status, got {upload_status!r}")

        deadline = time.monotonic() + 90
        ready_doc = None
        while time.monotonic() < deadline:
            docs_body = client.get("/api/admin/documents").raise_for_status().json()["data"]
            for doc in docs_body.get("documents") or []:
                if doc.get("title") == "lite-journey.pdf" and doc.get("status") == "ready":
                    ready_doc = doc
                    break
            if ready_doc:
                break
            time.sleep(1.5)
        if not ready_doc or ready_doc.get("chunks", 0) < 1:
            raise RuntimeError("Document did not reach ready state in ingest-worker within 90s")

        chat = client.post("/api/chats", json={}).raise_for_status().json()["data"]
        chat_id = chat["id"]
        reply = client.post(
            "/api/chat",
            json={
                "chatId": chat_id,
                "intent": "send",
                "content": "What is the test phrase in the uploaded document?",
            },
            timeout=120.0,
        )
        reply.raise_for_status()
        frames = [
            json.loads(line[6:]) for line in reply.text.splitlines() if line.startswith("data: ")
        ]
        deltas = [f for f in frames if f.get("type") == "delta"]
        done_frames = [f for f in frames if f.get("type") == "done"]
        if not deltas or not done_frames or done_frames[-1].get("truncated"):
            raise RuntimeError(f"Chat stream did not complete cleanly: {frames}")
        sources = [
            src
            for frame in frames
            if frame.get("type") == "sources"
            for src in (frame.get("sources") or [])
        ]
        if not any(phrase in (src.get("snippet") or "") for src in sources):
            raise RuntimeError(
                f"Expected cited phrase in sources, got: {sources} (frames={frames})"
            )

    workspace_id = _psql(
        f"SELECT workspace_id FROM core.memberships WHERE user_id = {_sql_quote(user_id)} LIMIT 1;"
    )
    if not workspace_id:
        raise RuntimeError(f"No workspace membership found for user {user_id!r}")

    blocked_models = ("openai/gpt-4o", "llama3.1-cloud")
    for model in blocked_models:
        _assert_gateway_refuses(model, user_id=user_id, workspace_id=workspace_id)

    egress_count = int(
        _psql(f"SELECT COUNT(*) FROM core.audit_events WHERE id > {start_audit_id} AND egress;")
    )
    if egress_count != 0:
        raise RuntimeError(f"Expected 0 egress audit events in sovereign mode, got {egress_count}")

    permitted_rows = _psql(
        "SELECT action, COUNT(*) FROM core.audit_events "
        f"WHERE id > {start_audit_id} AND action IN ('model.chat', 'model.embed') AND NOT egress "
        "GROUP BY action;"
    )
    permitted = {}
    for line in permitted_rows.splitlines():
        if "|" in line:
            action, count = line.split("|", 1)
            permitted[action] = int(count)
    if permitted.get("model.chat", 0) < 1 or permitted.get("model.embed", 0) < 1:
        raise RuntimeError(
            f"Expected local model.chat and model.embed audit rows, got {permitted!r}"
        )

    denied_rows = _psql(
        "SELECT model FROM core.audit_events "
        f"WHERE id > {start_audit_id} AND action = 'model.denied' "
        f"AND actor = {_sql_quote(user_id)} AND NOT egress;"
    )
    denied_models = set(denied_rows.splitlines())
    missing = set(blocked_models) - denied_models
    if missing:
        raise RuntimeError(
            f"Expected model.denied audit events for {sorted(blocked_models)}, "
            f"missing {sorted(missing)}"
        )

    creds_out = os.environ.get("E2E_CREDENTIALS_OUT")
    if creds_out:
        creds_path = Path(creds_out)
        creds_path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(
            {
                "email": email,
                "password": password,
                "phrase": phrase,
                "documentTitle": "lite-journey.pdf",
            }
        )
        fd = os.open(creds_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        os.chmod(creds_path, 0o600)

    print(
        f"Lite journey passed: registered admin {email}, indexed {ready_doc['chunks']} chunk(s), "
        "received a cited SSE answer, verified cloud model refusals (403), "
        "and confirmed zero-egress audit records."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
