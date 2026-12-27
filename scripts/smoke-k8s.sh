#!/usr/bin/env bash
# End-to-end smoke test for deploy/helm/llm-dev-kit on a local kind cluster.
#
# Installs the chart with the stub model server (tests/e2e/fake_ollama_server.py),
# verifies:
#   - core-migrate Job succeeds and all Deployments/StatefulSets become Ready
#   - /api/health returns 200; /v1/models and /api/v1/workspaces return 401
#   - First admin registration, sign-in, PDF upload/ingestion, SSE chat with citation
#   - model-gateway enforces SOVEREIGN_MODE=true (refuses openai/gpt-4o with 403)
#     and records egress=false in core.audit_events
#   - No secret values appear in pod container env vars
#   - helm upgrade --wait succeeds cleanly (idempotent migration Job revisioning)
#
# Usage:
#   scripts/smoke-k8s.sh
#
# Environment overrides:
#   KIND_CLUSTER      Cluster name (default: ldk-helm-smoke)
#   CREATE_CLUSTER    1 (default) to create/delete cluster, 0 to reuse existing
#   KEEP_CLUSTER      1 to leave cluster running on exit (default: 0)
#   BUILD_IMAGES      1 (default) to build & load local images into kind
#   IMAGE_REGISTRY    Registry prefix for chart values (default: ldk-ci)
#   IMAGE_TAG         Image tag for chart values (default: k8s-test)
#   NAMESPACE         Kubernetes namespace (default: ldk-smoke)
#   RELEASE           Helm release name (default: ldk)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHART="${ROOT}/deploy/helm/llm-dev-kit"
KIND_CLUSTER="${KIND_CLUSTER:-ldk-helm-smoke}"
CREATE_CLUSTER="${CREATE_CLUSTER:-1}"
KEEP_CLUSTER="${KEEP_CLUSTER:-0}"
BUILD_IMAGES="${BUILD_IMAGES:-1}"
IMAGE_REGISTRY="${IMAGE_REGISTRY:-ldk-ci}"
IMAGE_TAG="${IMAGE_TAG:-k8s-test}"
NAMESPACE="${NAMESPACE:-ldk-smoke}"
RELEASE="${RELEASE:-ldk}"
FULLNAME="${RELEASE}-llm-dev-kit"
LOCAL_PORT="${LOCAL_PORT:-18080}"

PF_PID=""
cleanup() {
  if [[ -n "$PF_PID" ]] && kill -0 "$PF_PID" 2>/dev/null; then
    kill "$PF_PID" 2>/dev/null || true
    wait "$PF_PID" 2>/dev/null || true
  fi
  if [[ "$CREATE_CLUSTER" == "1" && "$KEEP_CLUSTER" != "1" ]]; then
    kind delete cluster --name "$KIND_CLUSTER" >/dev/null 2>&1 || true
  fi
}
dump_diagnostics() {
  echo "=== Diagnostics for namespace $NAMESPACE ===" >&2
  kubectl -n "$NAMESPACE" get pods,jobs,svc,pvc,hpa,netpol 2>&1 || true
  for pod in $(kubectl -n "$NAMESPACE" get pods -o name 2>/dev/null || true); do
    echo "--- logs: $pod ---" >&2
    kubectl -n "$NAMESPACE" logs "$pod" --all-containers --tail=60 2>&1 || true
  done
}
trap 'rc=$?; if ((rc != 0)); then dump_diagnostics; fi; cleanup' EXIT

echo "==> Linting Helm chart"
helm lint "$CHART"

if [[ "$CREATE_CLUSTER" == "1" ]]; then
  echo "==> Creating kind cluster '$KIND_CLUSTER'"
  kind delete cluster --name "$KIND_CLUSTER" >/dev/null 2>&1 || true
  kind create cluster --name "$KIND_CLUSTER" --wait 120s
fi

if [[ "$BUILD_IMAGES" == "1" ]]; then
  echo "==> Building v3 images for kind"
  docker build -t "${IMAGE_REGISTRY}/llm-dev-kit-web-pg:${IMAGE_TAG}" \
    --build-arg DATABASE_PROVIDER=postgresql --target runtime "${ROOT}/web"
  docker build -t "${IMAGE_REGISTRY}/llm-dev-kit-edge:${IMAGE_TAG}" --target edge "${ROOT}"
  docker build -t "${IMAGE_REGISTRY}/llm-dev-kit-core-api:${IMAGE_TAG}" --target core-api "${ROOT}"
  docker build -t "${IMAGE_REGISTRY}/llm-dev-kit-model-gateway:${IMAGE_TAG}" --target model-gateway "${ROOT}"
  docker build -t "${IMAGE_REGISTRY}/llm-dev-kit-ingest-worker:${IMAGE_TAG}" --target ingest-worker "${ROOT}"
  docker build -t "${IMAGE_REGISTRY}/llm-dev-kit-base:${IMAGE_TAG}" --target base "${ROOT}"

  echo "==> Loading images into kind cluster '$KIND_CLUSTER'"
  for svc in web-pg edge core-api model-gateway ingest-worker base; do
    kind load docker-image "${IMAGE_REGISTRY}/llm-dev-kit-${svc}:${IMAGE_TAG}" --name "$KIND_CLUSTER"
  done
fi

echo "==> Creating namespace and Kubernetes Secret"
"${ROOT}/scripts/init-k8s-secrets.sh" "$RELEASE" "$NAMESPACE"

echo "==> Deploying stub fake-ollama server"
kubectl -n "$NAMESPACE" create configmap fake-ollama-script \
  --from-file=fake_ollama_server.py="${ROOT}/tests/e2e/fake_ollama_server.py" \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl -n "$NAMESPACE" apply -f - <<EOF
apiVersion: v1
kind: Service
metadata:
  name: fake-ollama
  labels:
    app.kubernetes.io/name: llm-dev-kit
    app.kubernetes.io/instance: ${RELEASE}
    app.kubernetes.io/component: fake-ollama
spec:
  ports:
    - name: http
      port: 11434
      targetPort: 11434
  selector:
    app.kubernetes.io/component: fake-ollama
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: fake-ollama
  labels:
    app.kubernetes.io/name: llm-dev-kit
    app.kubernetes.io/instance: ${RELEASE}
    app.kubernetes.io/component: fake-ollama
spec:
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/component: fake-ollama
  template:
    metadata:
      labels:
        app.kubernetes.io/name: llm-dev-kit
        app.kubernetes.io/instance: ${RELEASE}
        app.kubernetes.io/component: fake-ollama
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        runAsGroup: 1000
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: fake-ollama
          image: ${IMAGE_REGISTRY}/llm-dev-kit-base:${IMAGE_TAG}
          imagePullPolicy: IfNotPresent
          command: ["python", "/e2e/fake_ollama_server.py"]
          ports:
            - containerPort: 11434
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          volumeMounts:
            - name: script
              mountPath: /e2e
              readOnly: true
            - name: tmp
              mountPath: /tmp
          readinessProbe:
            httpGet:
              path: /api/tags
              port: 11434
            initialDelaySeconds: 2
            periodSeconds: 5
      volumes:
        - name: script
          configMap:
            name: fake-ollama-script
        - name: tmp
          emptyDir: {}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-model-gateway-to-fake-ollama
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/component: model-gateway
  policyTypes: ["Egress"]
  egress:
    - to:
        - podSelector:
            matchLabels:
              app.kubernetes.io/component: fake-ollama
      ports:
        - protocol: TCP
          port: 11434
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-fake-ollama-ingress
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/component: fake-ollama
  policyTypes: ["Ingress"]
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app.kubernetes.io/component: model-gateway
      ports:
        - protocol: TCP
          port: 11434
EOF

kubectl -n "$NAMESPACE" rollout status deploy/fake-ollama --timeout=120s

HELM_ARGS=(
  --namespace "$NAMESPACE"
  --set global.imageRegistry="$IMAGE_REGISTRY"
  --set global.imageTag="$IMAGE_TAG"
  --set global.imagePullPolicy=IfNotPresent
  --set config.publicUrl="http://127.0.0.1:${LOCAL_PORT}"
  --set ollama.enabled=false
  --set ollama.externalUrl="http://fake-ollama:11434"
  --set ingress.enabled=false
  --set edge.enabled=true
  --set coreApi.autoscaling.enabled=false
  --set coreApi.replicaCount=1
  --set coreApi.pdb.enabled=false
  --set ingestWorker.autoscaling.enabled=false
  --set ingestWorker.replicaCount=1
  --set postgres.persistence.enabled=false
  --set networkPolicy.enabled=true
)

echo "==> Installing Helm release '$RELEASE'"
helm upgrade --install "$RELEASE" "$CHART" "${HELM_ARGS[@]}" --wait --timeout 8m

echo "==> Verifying core-migrate Job completed"
kubectl -n "$NAMESPACE" wait --for=condition=complete "job/${FULLNAME}-migrate-r1" --timeout=120s

echo "==> Verifying no secrets appear in pod env vars"
SECRET_ENV_RE='^(AUTH_SECRET|API_KEY_PEPPER|DATABASE_URL|MIGRATION_DATABASE_URL|CORE_API_DB_PASSWORD|INGEST_WORKER_DB_PASSWORD|MODEL_GATEWAY_DB_PASSWORD|WEB_DB_PASSWORD|MODEL_GATEWAY_TOKEN|WEB_SERVICE_TOKEN|CORE_API_TOKEN|INGEST_WORKER_TOKEN|POSTGRES_PASSWORD|REDIS_PASSWORD|REDIS_URL)='
for comp in edge web core-api model-gateway ingest-worker postgres; do
  env_names="$(kubectl -n "$NAMESPACE" get pods -l "app.kubernetes.io/component=${comp}" -o jsonpath='{range .items[*].spec.containers[*].env[*]}{.name}={"\n"}{end}')"
  if grep -qE "$SECRET_ENV_RE" <<<"$env_names"; then
    echo "FAIL: secret variable exposed in pod env for component '$comp'" >&2
    exit 1
  fi
  echo "  ok    ${comp} keeps secrets out of pod env"
done

echo "==> Port-forwarding edge service to 127.0.0.1:${LOCAL_PORT}"
kubectl -n "$NAMESPACE" port-forward "svc/${FULLNAME}-edge" "${LOCAL_PORT}:8080" >/dev/null 2>&1 &
PF_PID=$!

for _ in $(seq 1 30); do
  if [[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${LOCAL_PORT}/api/health")" == "200" ]]; then
    break
  fi
  sleep 1
done

expect_status() {
  local want=$1 label=$2 path=$3
  local got
  got="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${LOCAL_PORT}${path}")"
  if [[ "$got" != "$want" ]]; then
    echo "FAIL: ${label}: expected ${want}, got ${got}" >&2
    exit 1
  fi
  echo "  ok    ${label} (${got})"
}

expect_status 200 "/api/health responds" "/api/health"
expect_status 307 "signed-out redirect to login" "/"
expect_status 401 "/v1/models requires auth" "/v1/models"
expect_status 401 "/api/v1/workspaces requires auth" "/api/v1/workspaces"
expect_status 401 "/api/admin/overview requires session" "/api/admin/overview"

echo "==> Running end-to-end journey (register, sign in, ingest PDF, chat, sovereign check)"
python3 - <<PY
import json, re, secrets, subprocess, sys, time, urllib.parse
from pathlib import Path
import httpx

sys.path.insert(0, "${ROOT}/tests/support")
from pdfs import make_pdf

ns = "${NAMESPACE}"
fullname = "${FULLNAME}"
base_url = "http://127.0.0.1:${LOCAL_PORT}"
suffix = f"{int(time.time())}-{secrets.token_hex(4)}"
email = f"k8s-admin-{suffix}@example.test"
password = f"K8s-{secrets.token_hex(12)}-Pw1!"
phrase = f"The kubernetes journey phrase is cobalt harbor {suffix}."

def kubectl_exec(target: str, cmd: list[str], *, tty: bool = False) -> str:
    args = ["kubectl", "-n", ns, "exec"]
    if tty:
        import os, pty, select
        args.extend(["-it", target, "--", *cmd])
        master, slave = pty.openpty()
        proc = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
        os.close(slave)
        chunks: list[bytes] = []
        try:
            while True:
                ready, _, _ = select.select([master], [], [], 0.2)
                if ready:
                    try:
                        data = os.read(master, 4096)
                    except OSError:
                        break
                    if not data:
                        break
                    chunks.append(data)
                elif proc.poll() is not None:
                    break
        finally:
            os.close(master)
        rc = proc.wait()
        output = b"".join(chunks).decode("utf-8", errors="replace")
        if rc != 0:
            raise RuntimeError(f"exec failed (exit {rc}): {output.strip()}")
        return output
    args.extend([target, "--", *cmd])
    res = subprocess.run(args, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"exec failed: {res.stderr.strip() or res.stdout.strip()}")
    return res.stdout

# 1. First admin setup code
out = kubectl_exec(f"deploy/{fullname}-web", ["node", "prisma/issue-admin-setup.mjs", email], tty=True)
m = re.search(r"Setup code \(expires in \d+ minutes\): (\S+)", out.replace("\r", ""))
if not m:
    raise RuntimeError(f"Could not parse setup code from: {out!r}")
setup_code = m.group(1)

with httpx.Client(base_url=base_url, timeout=30.0, trust_env=False) as client:
    # 2. Register & sign in
    reg = client.post("/api/auth/register", json={"name": "K8s Admin", "email": email, "password": password, "setupCode": setup_code})
    assert reg.status_code == 201, f"register failed: {reg.status_code} {reg.text}"
    csrf = client.get("/api/auth/csrf").raise_for_status().json()["csrfToken"]
    signin = client.post("/api/auth/callback/credentials", data={"csrfToken": csrf, "email": email, "password": password, "callbackUrl": f"{base_url}/"})
    assert signin.status_code in {200, 302, 303}, f"signin failed: {signin.status_code}"
    session = client.get("/api/auth/session").raise_for_status().json()
    assert session.get("user", {}).get("id"), f"no session user: {session}"
    print("  ok    registered and signed in first admin")

    # 3. Upload PDF and wait for ingestion
    pdf_bytes = make_pdf([phrase])
    upload = client.post("/api/admin/documents", files={"file": ("k8s-journey.pdf", pdf_bytes, "application/pdf")})
    assert upload.status_code == 200, f"upload failed: {upload.status_code} {upload.text}"
    assert upload.json()["data"]["status"] == "queued", f"unexpected upload status: {upload.text}"
    deadline = time.time() + 120
    ready_doc = None
    while time.time() < deadline:
        docs_body = client.get("/api/admin/documents").raise_for_status().json()["data"]
        for item in docs_body.get("documents") or []:
            if item.get("title") == "k8s-journey.pdf":
                if item.get("status") == "ready":
                    ready_doc = item
                    break
                if item.get("status") == "failed":
                    raise RuntimeError(f"document ingestion failed: {item}")
        if ready_doc:
            break
        time.sleep(2)
    assert ready_doc and ready_doc.get("chunks", 0) >= 1, "timed out waiting for document status=ready"
    print(f"  ok    PDF ingested ({ready_doc['chunks']} chunk(s)) and marked ready by ingest-worker")

    # 4. Create chat & ask question (SSE streaming + citation)
    chat_id = client.post("/api/chats", json={}).raise_for_status().json()["data"]["id"]
    reply = client.post(
        "/api/chat",
        json={"chatId": chat_id, "intent": "send", "content": "What is the test phrase in the uploaded document?"},
        timeout=120.0,
    )
    reply.raise_for_status()
    frames = [json.loads(line[6:]) for line in reply.text.splitlines() if line.startswith("data: ")]
    deltas = [f for f in frames if f.get("type") == "delta"]
    done_frames = [f for f in frames if f.get("type") == "done"]
    assert deltas and done_frames and not done_frames[-1].get("truncated"), f"chat stream incomplete: {frames}"
    sources = [src for f in frames if f.get("type") == "sources" for src in (f.get("sources") or [])]
    assert any(phrase in (src.get("snippet") or "") for src in sources), f"missing cited phrase in sources: {sources}"
    print("  ok    chat streamed SSE answer with cited PDF passage")

# 5. Verify model-gateway enforces sovereign mode (refuses cloud models with 403)
user_id = session["user"]["id"]
workspace_id = kubectl_exec(
    f"statefulset/{fullname}-postgres",
    ["psql", "-U", "postgres", "-d", "llm_dev_kit", "-At", "-c", f"SELECT workspace_id FROM core.memberships WHERE user_id = '{user_id.replace(chr(39), chr(39)*2)}' LIMIT 1;"],
).strip()
assert workspace_id, f"no workspace membership for {user_id!r}"

for blocked_model in ("openai/gpt-4o", "llama3.1-cloud"):
    probe = (
        "import json, pathlib, sys, urllib.error, urllib.request\n"
        "token = pathlib.Path('/run/secrets/MODEL_GATEWAY_TOKEN').read_text().strip()\n"
        "model, uid, wid = sys.argv[1:4]\n"
        "req = urllib.request.Request(\n"
        f"    'http://{fullname}-model-gateway:8010/chat',\n"
        "    data=json.dumps({'model': model, 'messages': [{'role': 'user', 'content': 'ping'}], 'stream': True}).encode(),\n"
        "    headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json', 'X-On-Behalf-Of': uid, 'X-Workspace-Id': wid},\n"
        "    method='POST',\n"
        ")\n"
        "try:\n"
        "    print(urllib.request.urlopen(req, timeout=5).status)\n"
        "except urllib.error.HTTPError as e:\n"
        "    print(e.code)\n"
    )
    code = kubectl_exec(f"deploy/{fullname}-core-api", ["python", "-c", probe, blocked_model, user_id, workspace_id]).strip()
    assert code == "403", f"expected 403 for {blocked_model!r} in sovereign mode, got {code!r}"
    print(f"  ok    model-gateway refuses {blocked_model} in sovereign mode (403)")

# 6. Verify audit events recorded with egress = false
egress_count = kubectl_exec(
    f"statefulset/{fullname}-postgres",
    ["psql", "-U", "postgres", "-d", "llm_dev_kit", "-At", "-c", "SELECT COUNT(*) FROM core.audit_events WHERE egress;"],
).strip()
assert egress_count == "0", f"expected 0 egress audit events, got {egress_count!r}"
print("  ok    core.audit_events records zero egress calls")

denied_count = kubectl_exec(
    f"statefulset/{fullname}-postgres",
    ["psql", "-U", "postgres", "-d", "llm_dev_kit", "-At", "-c", f"SELECT COUNT(*) FROM core.audit_events WHERE action = 'model.denied' AND actor = '{user_id.replace(chr(39), chr(39)*2)}' AND NOT egress;"],
).strip()
assert int(denied_count) >= 2, f"expected >=2 model.denied audit events, got {denied_count!r}"
print(f"  ok    core.audit_events recorded {denied_count} model.denied events")
PY

echo "==> Testing idempotent helm upgrade (revision 2 migration Job)"
helm upgrade "$RELEASE" "$CHART" "${HELM_ARGS[@]}" --set config.logLevel=DEBUG --wait --timeout 5m
kubectl -n "$NAMESPACE" wait --for=condition=complete "job/${FULLNAME}-migrate-r2" --timeout=120s
echo "  ok    helm upgrade --wait completed with migrate-r2"

echo "All Kubernetes Helm smoke checks passed!"
