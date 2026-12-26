# syntax=docker/dockerfile:1
# One slim base, one stage per microservice. Each stage installs only its own
# requirements, so images stay small and rebuilds only touch the changed service.

# The gateway image is now plain nginx: the frontend is the `web` service
# (Next.js), which nginx reverse-proxies rather than serving from disk.
# nginx.conf is baked in so the published gateway image runs standalone
# without bind mounts; docker-compose.yml still bind-mounts it over the top
# so local config edits need no rebuild.
# The "starting up" fallback page is baked in — it's static and never changes.
# 1.27.3+ is needed for re-resolving upstreams (`resolve` in nginx.conf).
FROM nginx:1.27.5-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10 AS gateway
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY nginx/starting.html /usr/share/nginx/html/_starting.html


# Non-root gateway for the v3 lite profile (read-only rootfs, port 8080).
FROM gateway AS edge
RUN apk upgrade --no-cache
COPY nginx/nginx.lite.conf /etc/nginx/nginx.conf
USER nginx
EXPOSE 8080


FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Telemetry kill list: no library reports usage from this machine.
# ANONYMIZED_TELEMETRY is chromadb's client (the store also turns it off in
# code), HF_HUB_* is huggingface_hub's, OTEL_SDK_DISABLED stops the
# OpenTelemetry SDK exporting anything, and LITELLM_TELEMETRY_DISABLED covers
# LiteLLM's. DO_NOT_TRACK is the cross-tool convention for the rest.
ENV DO_NOT_TRACK=1 \
    ANONYMIZED_TELEMETRY=False \
    HF_HUB_DISABLE_TELEMETRY=1 \
    OTEL_SDK_DISABLED=true \
    LITELLM_TELEMETRY_DISABLED=True

# Pull in Debian security patches published after the base image was cut.
# Cache mounts persist apt's index/archive across builds without baking them
# into the image (the mounts themselves never become layers), so there's
# nothing left to `rm -rf` afterwards.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && apt-get upgrade -y --no-install-recommends

RUN useradd --create-home appuser
WORKDIR /app


# Each stage installs its third-party dependencies from the service's
# hash-locked requirements.lock (scripts/lock-python.sh writes it): every
# distribution pinned, and refused unless its hash matches. ldk_core and the
# service's first-party plugins are then installed from source as real
# distributions (not just copied), because plugins are found through their
# entry-point metadata; --no-deps and --no-build-isolation keep that step from
# fetching anything the lock did not pin. pip check proves the result is
# consistent.
FROM base AS llm-service
ENV LITELLM_LOCAL_MODEL_COST_MAP=True
COPY services/llm_service/requirements.lock /tmp/requirements.lock
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --require-hashes -r /tmp/requirements.lock
COPY services/core /src/core
COPY services/plugins/ollama /src/plugins/ollama
COPY services/plugins/litellm /src/plugins/litellm
COPY services/plugins/auth /src/plugins/auth
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-deps --no-build-isolation "/src/core[telemetry]" /src/plugins/ollama \
        /src/plugins/litellm /src/plugins/auth \
    && pip check
COPY services/devkit_common/src/devkit_common ./devkit_common
COPY services/llm_service/src/llm_service ./llm_service
USER appuser
EXPOSE 8010
CMD ["uvicorn", "llm_service.main:app", "--host", "0.0.0.0", "--port", "8010"]


FROM base AS rag-service
COPY services/rag_service/requirements.lock /tmp/requirements.lock
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --require-hashes -r /tmp/requirements.lock
COPY services/core /src/core
COPY services/plugins/chroma /src/plugins/chroma
COPY services/plugins/loader_pdf /src/plugins/loader_pdf
COPY services/plugins/loader_text /src/plugins/loader_text
COPY services/plugins/chunker_fixed /src/plugins/chunker_fixed
COPY services/plugins/auth /src/plugins/auth
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-deps --no-build-isolation "/src/core[telemetry]" /src/plugins/chroma \
        /src/plugins/loader_pdf /src/plugins/loader_text /src/plugins/chunker_fixed /src/plugins/auth \
    && pip check
COPY services/devkit_common/src/devkit_common ./devkit_common
COPY services/rag_service/src/rag_service ./rag_service
USER appuser
EXPOSE 8020
CMD ["uvicorn", "rag_service.main:app", "--host", "0.0.0.0", "--port", "8020"]


FROM base AS mcp-service
COPY services/mcp_service/requirements.lock /tmp/requirements.lock
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --require-hashes -r /tmp/requirements.lock
COPY services/core /src/core
COPY services/plugins/tools /src/plugins/tools
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-deps --no-build-isolation /src/core /src/plugins/tools \
    && pip check
COPY services/devkit_common/src/devkit_common ./devkit_common
COPY services/mcp_service/src/mcp_service ./mcp_service
USER appuser
CMD ["python", "-m", "mcp_service.main"]


FROM base AS core-api
COPY services/core_api/requirements.txt /tmp/requirements.txt
COPY services/core /src/core
COPY services/plugins/auth /src/plugins/auth
COPY services/plugins/ratelimit_redis /src/plugins/ratelimit_redis
COPY services/core_api /src/core_api
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install -r /tmp/requirements.txt "/src/core[telemetry]" /src/plugins/auth \
        /src/plugins/ratelimit_redis /src/core_api
COPY services/devkit_common/src/devkit_common ./devkit_common
COPY services/core_api/alembic.ini ./alembic.ini
USER appuser
EXPOSE 8030
CMD ["uvicorn", "core_api.main:app_from_env", "--factory", "--host", "0.0.0.0", "--port", "8030", "--no-access-log"]


FROM base AS model-gateway
ENV LITELLM_LOCAL_MODEL_COST_MAP=True
COPY services/core_api/requirements.txt /tmp/core-api-requirements.txt
COPY services/core /src/core
COPY services/plugins/ollama /src/plugins/ollama
COPY services/plugins/litellm /src/plugins/litellm
COPY services/core_api /src/core_api
COPY services/model_gateway /src/model_gateway
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install -r /tmp/core-api-requirements.txt "/src/core[telemetry]" \
        /src/plugins/ollama /src/plugins/litellm /src/core_api /src/model_gateway
COPY services/devkit_common/src/devkit_common ./devkit_common
USER appuser
EXPOSE 8010
CMD ["uvicorn", "model_gateway.main:app_from_env", "--factory", "--host", "0.0.0.0", "--port", "8010", "--no-access-log"]


FROM base AS ingest-worker
COPY services/core_api/requirements.txt /tmp/core-api-requirements.txt
COPY services/core /src/core
COPY services/plugins/loader_pdf /src/plugins/loader_pdf
COPY services/plugins/loader_docx /src/plugins/loader_docx
COPY services/plugins/chunker_fixed /src/plugins/chunker_fixed
COPY services/plugins/chunker_recursive /src/plugins/chunker_recursive
COPY services/core_api /src/core_api
COPY services/ingest_worker /src/ingest_worker
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install -r /tmp/core-api-requirements.txt "/src/core[telemetry]" \
        /src/plugins/loader_pdf /src/plugins/loader_docx \
        /src/plugins/chunker_fixed /src/plugins/chunker_recursive \
        /src/core_api /src/ingest_worker
COPY services/devkit_common/src/devkit_common ./devkit_common
USER appuser
CMD ["python", "-m", "ingest_worker.main"]
