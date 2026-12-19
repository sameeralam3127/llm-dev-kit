"""Which model ids send data off the machine: the rule sovereign mode enforces.

Shared by model-gateway and llm-service, so both refuse the same models. Two
kinds of model id leave the network:

* a cloud provider's, named with its prefix (``openai/gpt-4o``);
* an Ollama *cloud* model (``gpt-oss:120b-cloud``, ``glm-4.6:cloud``), which
  Ollama forwards to ollama.com instead of running it, although it is listed
  next to the local models.
"""

from __future__ import annotations

CLOUD_PROVIDERS = frozenset({"openai", "gemini", "anthropic"})
"""Prefixes that always mean a cloud provider, loaded or not.

Sovereign mode loads none of them, so without this list ``openai/gpt-4o``
would be looked up as a local model instead of being refused as egress.
"""


def is_ollama_cloud(model: str) -> bool:
    """Whether an Ollama model runs on ollama.com rather than locally.

    Ollama names them with a ``cloud`` tag or a ``-cloud`` suffix:
    ``gpt-oss:120b-cloud``, ``glm-4.6:cloud``, ``kimi-k2-cloud``.
    """
    normalized = model.strip().lower()
    base, sep, tag = normalized.rpartition(":")
    if not sep:
        return normalized.endswith("-cloud")
    return tag == "cloud" or tag.endswith("-cloud") or base.endswith("-cloud")
