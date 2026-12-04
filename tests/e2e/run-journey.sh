#!/usr/bin/env bash
# Run the browser journey (web/e2e/journey.spec.ts) against a running stack
# that has no administrator yet: register the first admin with a setup code,
# sign in, open the admin console, upload a PDF, and get an answer citing it.
#
#   E2E_BASE_URL=http://127.0.0.1:8080 tests/e2e/run-journey.sh
#
# Start the stack with the fake model server first, so answers need no model:
#
#   docker compose -f docker-compose.yml -f tests/e2e/compose.e2e.yml up -d --build --wait
#
# docker compose reads COMPOSE_FILE and COMPOSE_PROJECT_NAME from the
# environment, so this finds the same stack. Needs Docker, Node with web/'s
# dependencies and Playwright's Chromium (cd web && npx playwright install
# chromium), and python3. Registers an account: never point it at a stack you use.
set -euo pipefail

: "${E2E_BASE_URL:?set E2E_BASE_URL to the stack under test}"
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

suffix="$(date +%s)$RANDOM"
export E2E_BASE_URL
export E2E_EMAIL="e2e-admin-${suffix}@example.test"
# Throwaway, for this run only, and never printed.
E2E_PASSWORD="E2e-$(openssl rand -hex 12)-pw1"
export E2E_PASSWORD
export E2E_PHRASE="The journey test phrase is periwinkle lighthouse ${suffix}."
export E2E_PDF="$work/journey.pdf"

# A one-page PDF holding the phrase the cited passage must show.
python3 -c '
import sys
sys.path.insert(0, sys.argv[1])
from pdfs import make_pdf
with open(sys.argv[2], "wb") as f:
    f.write(make_pdf([sys.argv[3]]))
' "$root/tests/support" "$E2E_PDF" "$E2E_PHRASE"

# The setup-code command refuses to run without a terminal (so a code is never
# written to a log by accident). `docker exec -t` gives it one inside the
# container, even when this script has none, as in CI.
web=$(docker compose ps -q web)
[[ -n "$web" ]] || { echo "the web container is not running" >&2; exit 1; }
issued=$(docker exec -t "$web" node prisma/issue-admin-setup.mjs "$E2E_EMAIL" | tr -d '\r') || true
E2E_SETUP_CODE=$(sed -n 's/^Setup code (expires in [0-9]* minutes): //p' <<<"$issued")
if [[ -z "$E2E_SETUP_CODE" ]]; then
  # No code in it, so the command's own message is safe to show.
  echo "could not issue a setup code: ${issued:-no output}" >&2
  echo "The journey needs a fresh stack with no administrator." >&2
  exit 1
fi
export E2E_SETUP_CODE

cd "$root/web"
npx playwright test "$@"
