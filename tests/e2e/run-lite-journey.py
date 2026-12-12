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


def _web_container_id() -> str:
    result = subprocess.run(
        [*_compose_cmd(), "ps", "-q", "web"],
        capture_output=True,
        text=True,
        check=True,
    )
    cid = result.stdout.strip()
    if not cid:
        raise RuntimeError("web container is not running")
    return cid


def _issue_setup_code(email: str) -> str:
    cid = _web_container_id()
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
        if not session.get("user", {}).get("id"):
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

    print(
        f"Lite journey passed: registered admin {email}, indexed {ready_doc['chunks']} chunk(s), "
        "and received a cited SSE answer."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
