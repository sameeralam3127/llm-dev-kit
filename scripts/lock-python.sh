#!/usr/bin/env bash
# Hash-locked Python dependencies, one lock per install profile.
#
#   scripts/lock-python.sh            regenerate every lock from its inputs
#   scripts/lock-python.sh --check    fail if a lock no longer matches its inputs
#   scripts/lock-python.sh --upgrade  move every pin to the newest allowed release
#   scripts/lock-python.sh --upgrade-package NAME   move one package
#   scripts/lock-python.sh --audit    check every lock for known vulnerabilities
#
# The inputs stay the human-edited files: requirements-dev.txt and each
# service's requirements.txt, plus the first-party packages each profile
# installs from source. The locks pin every third-party distribution, with
# hashes, for every platform (--universal), so the same file serves macOS
# development, Linux CI and amd64/arm64 images:
#
#   requirements-dev.lock                     tests, lint and typecheck (make install, CI)
#   services/llm_service/requirements.lock    the llm-service image
#   services/rag_service/requirements.lock    the rag-service image
#   services/mcp_service/requirements.lock    the mcp-service image
#
# First-party packages (ldk-core, the plugins, core-api ...) are resolved from
# their paths, so a same-named package on PyPI can never be picked, and are
# left out of the locks: they are installed from source with --no-deps after
# the lock. setuptools is locked too, because those source installs build
# without isolation.
#
# The resolver is a pinned uv, run through uvx, so a lock regenerates
# identically on any machine; the audit is a pinned pip-audit, reading the
# locks without installing them. Needs uv (https://docs.astral.sh/uv/).
#
# A finding with no fixed release yet can be accepted, with its reason in a
# comment, by adding "--ignore-vuln <ID>" to AUDIT_IGNORE below.
set -euo pipefail

UV_VERSION="0.13.9"
PIP_AUDIT_VERSION="2.10.0"
AUDIT_IGNORE=(
  # Transitive via chromadb-client; orjson 3.13.0 is the newest release on PyPI
  # and no fixed version has been published yet (fixed_in: []).
  --ignore-vuln PYSEC-2026-4403
  --ignore-vuln PYSEC-2026-4404
  --ignore-vuln PYSEC-2026-4405
  --ignore-vuln PYSEC-2026-4406
)
cd "$(dirname "$0")/.."

FIRST_PARTY=(
  ldk-core ldk-plugin-auth ldk-plugin-chroma ldk-plugin-chunker-fixed ldk-plugin-chunker-recursive ldk-plugin-litellm
  ldk-plugin-loader-pdf ldk-plugin-loader-docx ldk-plugin-ollama ldk-plugin-ratelimit-redis ldk-plugin-tools core-api ingest-worker model-gateway
)
BUILD="setuptools>=77"

# Each profile: its lock file, then its inputs, one requirement per argument.
# Keep the image profiles in step with the stages in the root Dockerfile.
profiles() {
  profile requirements-dev.lock \
    "-r requirements-dev.txt" "$BUILD"
  profile services/llm_service/requirements.lock \
    "-r services/llm_service/requirements.txt" "$BUILD" \
    ./services/core ./services/plugins/ollama ./services/plugins/litellm ./services/plugins/auth
  profile services/rag_service/requirements.lock \
    "-r services/rag_service/requirements.txt" "$BUILD" \
    ./services/core ./services/plugins/chroma ./services/plugins/loader_pdf \
    ./services/plugins/chunker_fixed ./services/plugins/auth
  profile services/mcp_service/requirements.lock \
    "-r services/mcp_service/requirements.txt" "$BUILD" \
    ./services/core ./services/plugins/tools
}

mode="write"
extra=()
case "${1:-}" in
  "") ;;
  --check) mode="check" ;;
  --upgrade) extra=(--upgrade) ;;
  --upgrade-package) extra=(--upgrade-package "${2:?--upgrade-package needs a name}") ;;
  --audit) mode="audit" ;;
  *) echo "usage: $0 [--check | --upgrade | --upgrade-package NAME | --audit]" >&2; exit 2 ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
stale=0

profile() {
  local lock=$1
  shift
  if [[ $mode == audit ]]; then
    echo "audit: $lock"
    uvx --quiet --from "pip-audit==$PIP_AUDIT_VERSION" pip-audit --progress-spinner off \
      --disable-pip --require-hashes -r "$lock" ${AUDIT_IGNORE[@]+"${AUDIT_IGNORE[@]}"} || stale=1
    return
  fi
  local out="$scratch/${lock//\//_}"
  local no_emit=()
  for name in "${FIRST_PARTY[@]}"; do no_emit+=(--no-emit-package "$name"); done
  # The existing lock is the starting point: pins only move when an input
  # requires it, or with --upgrade.
  [[ -f $lock ]] && cp "$lock" "$out"
  printf '%s\n' "$@" | uvx --quiet --from "uv==$UV_VERSION" uv pip compile - \
    --quiet --universal --python-version 3.12 --generate-hashes --no-header \
    "${no_emit[@]}" ${extra[@]+"${extra[@]}"} -o "$out"
  if [[ $mode == check ]]; then
    if ! diff -q "$lock" "$out" >/dev/null 2>&1; then
      echo "stale: $lock does not match its inputs; run scripts/lock-python.sh"
      diff -u "$lock" "$out" | head -40 || true
      stale=1
    else
      echo "ok:    $lock"
    fi
  else
    cp "$out" "$lock"
    echo "wrote  $lock"
  fi
}

profiles
exit "$stale"
