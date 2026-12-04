"""A fake Ollama HTTP server for the browser journey. Test-only; never deployed.

The journey needs a model to embed the uploaded PDF and answer a question, and
CI has no GPU and no model weights. This stands in for Ollama at the model
boundary, so llm-service, rag-service and the web app run their real code.
Only ``tests/e2e/compose.e2e.yml`` starts it.

It answers the four endpoints the Ollama plugin calls:

- ``GET /api/tags``: the default chat and embedding models are "installed"
- ``POST /api/embed``: deterministic vectors (hashed words), 768 dimensions
- ``POST /api/generate`` and ``POST /api/chat``: a fixed answer that cites
  passage [1], streamed as newline-delimited JSON when ``stream`` is true

Standard library only, so it runs in the plain Python base image.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

MODELS = ("llama3.1:latest", "nomic-embed-text:latest")
DIMENSION = 768
ANSWER = "The uploaded document answers this. The test phrase is in passage [1]."


def embed(text: str) -> list[float]:
    """A unit vector built from the text's words: same text, same vector."""
    vector = [0.0] * DIMENSION
    vector[0] = 1.0  # never all zeros, whatever the text
    for word in re.findall(r"\w+", text.lower()):
        digest = hashlib.sha256(word.encode()).digest()
        vector[int.from_bytes(digest[:4], "big") % DIMENSION] += 1.0
    norm = math.sqrt(sum(x * x for x in vector))
    return [x / norm for x in vector]


class Handler(BaseHTTPRequestHandler):
    """One request at a time per connection; the server runs each in a thread."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        print(f"fake-ollama {self.command} {self.path}", flush=True)

    def do_GET(self) -> None:
        if self.path == "/api/tags":
            self._json({"models": [{"name": name, "model": name} for name in MODELS]})
        elif self.path in ("/", "/api/version"):
            self._json({"version": "0.0.0-fake"})
        else:
            self._json({"error": "not found"}, status=404)

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        body: dict[str, Any] = json.loads(self.rfile.read(length) or b"{}")
        model = str(body.get("model", ""))
        if self.path == "/api/embed":
            texts = body.get("input", [])
            texts = [texts] if isinstance(texts, str) else texts
            self._json({"model": model, "embeddings": [embed(str(t)) for t in texts]})
        elif self.path in ("/api/generate", "/api/chat"):
            self._answer(model, chat=self.path == "/api/chat", stream=bool(body.get("stream")))
        else:
            self._json({"error": "not found"}, status=404)

    def _answer(self, model: str, *, chat: bool, stream: bool) -> None:
        def piece(text: str, *, done: bool) -> dict[str, Any]:
            content: dict[str, Any] = (
                {"message": {"role": "assistant", "content": text}} if chat else {"response": text}
            )
            return {"model": model, **content, "done": done}

        if not stream:
            self._json(piece(ANSWER, done=True))
            return
        words = ANSWER.split(" ")
        lines = [piece(w if i == 0 else f" {w}", done=False) for i, w in enumerate(words)]
        lines.append(piece("", done=True))
        payload = b"".join(json.dumps(line).encode() + b"\n" for line in lines)
        self._send(payload, "application/x-ndjson")

    def _json(self, data: dict[str, Any], status: int = 200) -> None:
        self._send(json.dumps(data).encode(), "application/json", status)

    def _send(self, payload: bytes, content_type: str, status: int = 200) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    print(f"fake-ollama listening on :11434 with {', '.join(MODELS)}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", 11434), Handler).serve_forever()
