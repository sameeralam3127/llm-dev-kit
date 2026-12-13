# ADR 0002: Authentication at the edge, web identity issuer, and core-api

- **Status:** Accepted (2026-10-21)
- **Deciders:** LLM Dev Kit maintainers

## Context

Before v2 Phase 4, backend routes (`/v1`, `/api/rag/*`, `/api/llm/*`) accepted unauthenticated requests, and `/v1` reused the `Authorization: Bearer` header to pass upstream cloud keys. In v2, the Next.js `web` app gained user accounts, roles (`admin`, `user`, `viewer`), RS256 signing keys (`/.well-known/jwks.json`), and personal API keys (`sk-ldk-...`).

Moving to v3 introduced workspaces (`owner`, `editor`, `reader`), workspace-scoped API keys, and multiple internal Python services (`core-api`, `ingest-worker`, `model-gateway`), requiring clear boundaries between browser sessions, external SDK credentials, and service-to-service credentials.

## Decision

1. **Mandatory authentication everywhere:** Every route through `edge` except `/health`, `/api/health`, `/login`, `/register`, and `/share/*` requires an authenticated credential. The `ALLOW_LEGACY_ANONYMOUS` escape hatch is removed in v3.
2. **Keep `web` as the user identity issuer:** `web` authenticates browser users (passwords, GitHub, Google, and admin-managed OIDC presets), signs short-lived RS256 access tokens, and publishes its public JWKS. `core-api` verifies those JWTs via `auth.local` (`token_use != "api_key"` so v2 personal keys cannot bypass workspace scoping).
3. **Workspace-scoped API keys in `core-api`:** Scripts and SDKs call `/v1/*` and `/api/v1/*` with workspace-scoped keys stored in `core.api_keys` as a lookup `prefix` plus `HMAC-SHA-256(API_KEY_PEPPER, key)`, never plaintext and without slow `argon2` overhead on high-entropy 256-bit random tokens.
4. **Separate service credentials:** `web` syncs team workspace memberships with `WEB_SERVICE_TOKEN` (`PUT /api/v1/internal/team-members/{user_id}`), and `core-api` / `ingest-worker` authenticate to `model-gateway` with distinct per-service tokens (`CORE_API_TOKEN` and `INGEST_WORKER_TOKEN`).
5. **Least-privilege Postgres runtime roles:** `core-api`, `ingest-worker`, and `model-gateway` connect as dedicated runtime roles that cannot alter schemas or mutate `core.audit_events`, verified at startup by `refuse_owner_role`.

## Consequences

- **Positive:** No single compromised container can forge another service's calls, bypass workspace authorization, or rewrite the audit log.
- **Negative / Trade-offs:** Automated `/v1` clients migrating from v1/v2 personal keys must switch to `core-api` workspace API keys; `docker compose` requires initial secret generation (`scripts/init-secrets.sh`) so each service receives only its own credentials via `/run/secrets`.
