# ADR 0003: Egress isolation and sovereign mode by construction

- **Status:** Accepted (2026-10-21)
- **Deciders:** LLM Dev Kit maintainers

## Context

Users running local models on sensitive documents need verifiable guarantees that prompts, retrieved passages, and telemetry never leave their network unless an administrator explicitly opts in. In v1, `llm-service` defaulted to allowing cloud providers when API keys were present, any container on the default Compose network had outbound internet access, and importing cloud SDKs (such as `litellm`) could trigger startup network calls (e.g., fetching remote model cost maps).

## Decision

Enforce sovereignty in **three independent layers**:

1. **Network isolation (`compose.lite.yml` and `deploy/compose.yml`):**
   - Every backend container—`postgres`, `core-migrate`, `core-api`, `ingest-worker`, `web`, `ollama`, `redis`, and `model-gateway`—attaches only to `lite-internal`, declared `internal: true`, giving them zero route to the internet by default.
   - `edge` attaches to `lite-edge` (inbound `127.0.0.1:8080` only) and `lite-internal`.
   - `lite-egress` is attached solely to `model-gateway` and only when an operator explicitly layers the opt-in `compose.cloud.yml` or `deploy/compose.cloud.yml` overlay.
2. **Code-level enforcement (`SOVEREIGN_MODE=true` default):**
   - `model-gateway` is the only service allowed to load `LLM` and `EMBEDDER` plugins (`tests/test_architecture.py`).
   - When `SOVEREIGN_MODE=true`, `model-gateway` refuses all non-local models and Ollama `-cloud` models (`ldk_core.egress`), never registers cloud providers, and never even imports `ldk_plugin_litellm` / `litellm`.
   - Every permitted call is recorded in `core.audit_events` with whether it involved external egress.
3. **Telemetry suppression and container hardening:**
   - Every image sets `DO_NOT_TRACK=1`, `HF_HUB_DISABLE_TELEMETRY=1`, `OTEL_SDK_DISABLED=true`, `LITELLM_TELEMETRY_DISABLED=True`, and `LITELLM_LOCAL_MODEL_COST_MAP=True`.
   - Every `lite` container runs non-root, on a `read_only: true` root filesystem, with `cap_drop: [ALL]` and `no-new-privileges:true`.

## Consequences

- **Positive:** Compromising any backend container—including `web`, `core-api`, `ingest-worker`, `postgres`, or `model-gateway` under the default stack—gives an attacker no outbound network path to exfiltrate data; sovereign mode is verifiable both statically (Compose config + AST import tests) and dynamically (`scripts/smoke-lite.sh`, which checks `model-gateway` for no egress unless `SMOKE_ALLOW_EGRESS=1` is set for the cloud overlay).
- **Negative / Trade-offs:** On macOS, running `ollama` inside the `lite-internal` Docker network runs CPU-only; operators who want host GPU acceleration via `host.docker.internal` trade network-level isolation for code-level enforcement only.
