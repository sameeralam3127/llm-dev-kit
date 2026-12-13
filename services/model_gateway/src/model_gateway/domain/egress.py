"""Which model calls send data off the network: the sovereignty decision.

A model id names its provider with a prefix (``openai/gpt-4o``); anything
without a cloud prefix is a model on the local Ollama. Two kinds of call leave
the network:

* any provider other than the local Ollama;
* an Ollama *cloud* model (``gpt-oss:120b-cloud``, ``glm-4.6:cloud``), which
  Ollama forwards to ollama.com instead of running it.

Sovereign mode refuses both before anything is sent.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass

from ldk_core.egress import CLOUD_PROVIDERS, is_ollama_cloud

__all__ = ["CLOUD_PROVIDERS", "LOCAL_PROVIDER", "Route", "is_ollama_cloud", "route"]

LOCAL_PROVIDER = "ollama"


@dataclass(frozen=True, slots=True)
class Route:
    """Where a model id goes.

    Attributes:
        provider: Registry name of the provider, e.g. ``"ollama"``.
        model: The provider's own id, with the routing prefix removed.
        egress: Whether the call would send data off the network.
    """

    provider: str
    model: str
    egress: bool


def route(model: str, cloud: Collection[str] = ()) -> Route:
    """Route a model id.

    Args:
        model: The id a caller asked for.
        cloud: Cloud providers this gateway has loaded, in addition to
            :data:`CLOUD_PROVIDERS`.
    """
    prefix, sep, rest = model.partition("/")
    if sep and rest and (prefix in CLOUD_PROVIDERS or prefix in cloud):
        return Route(prefix, rest, egress=True)
    return Route(LOCAL_PROVIDER, model, egress=is_ollama_cloud(model))
