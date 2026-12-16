"""Verify prompts stay absent from logs unless ``DEBUG_LOG_PROMPTS=true``."""

from __future__ import annotations

import io
import json
import sys

from ldk_core.observability import configure_logging, get_logger, log_prompt_debug


def test_prompts_redacted_unless_debug_log_prompts_true(monkeypatch) -> None:
    buf = io.StringIO()
    monkeypatch.setattr(sys, "stderr", buf)

    configure_logging(service="core-api", level="DEBUG", fmt="json", debug_log_prompts=False)
    log = get_logger("test.prompts")
    secret_prompt = "SECRET_PROMPT_CANARY_123"
    log_prompt_debug(log, model="llama3.1", prompt=secret_prompt)
    log.info("chat request", model="llama3.1", prompt=secret_prompt, question=secret_prompt)

    output = buf.getvalue()
    assert secret_prompt not in output
    records = [json.loads(line) for line in output.strip().splitlines()]
    assert len(records) == 1
    assert records[0]["event"] == "chat request"
    assert "prompt" not in records[0]
    assert "question" not in records[0]

    # When DEBUG_LOG_PROMPTS=true, debug logs include the prompt.
    buf2 = io.StringIO()
    monkeypatch.setattr(sys, "stderr", buf2)
    configure_logging(service="core-api", level="DEBUG", fmt="json", debug_log_prompts=True)
    log_prompt_debug(log, model="llama3.1", prompt=secret_prompt)

    output2 = buf2.getvalue()
    assert secret_prompt in output2
    record = json.loads(output2.strip().splitlines()[0])
    assert record["event"] == "prompt payload"
    assert record["prompt"] == secret_prompt

    # Reset back to safe default.
    configure_logging(service="llm-dev-kit", level="INFO", fmt="json", debug_log_prompts=False)
