# syntax=docker/dockerfile:1

# --- base ---------------------------------------------------------------
# openssl is required by Prisma's query engine. Shared by every stage below
# so the apt install (and its network fetch of the package index) happens
# once per build instead of three times.
FROM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS base
WORKDIR /app

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends openssl ca-certificates

# --- deps -----------------------------------------------------------------
FROM base AS deps

COPY package.json package-lock.json ./
COPY prisma ./prisma
# `npm ci` runs the postinstall (prisma generate), which needs the schema above.
RUN --mount=type=cache,target=/root/.npm \
    npm ci

# --- build ------------------------------------------------------------------
FROM base AS build

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV DO_NOT_TRACK=1

# sqlite (default) or postgresql, for the v3 lite profile. `npm run build`
# regenerates the Prisma client from the switched schema, and the runtime stage
# copies that schema for `prisma db push`.
ARG DATABASE_PROVIDER=sqlite
RUN node prisma/use-provider.mjs "$DATABASE_PROVIDER"

# Config is validated at startup, but `next build` still evaluates it while
# prerendering the few static pages, so placeholders have to exist here.
#
# They are set inline on the RUN command rather than via ENV or ARG: that scopes
# them to this single command, so they never land in image metadata and no
# scanner can mistake them for real credentials. Compose injects the real values
# at runtime.
RUN DATABASE_URL="file:/tmp/build.db" \
    AUTH_SECRET="build-placeholder-not-a-real-credential" \
    npm run build

# --- runtime ----------------------------------------------------------------
FROM base AS runtime

RUN useradd --system --uid 1001 --create-home nextjs

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV DO_NOT_TRACK=1
ENV OTEL_SDK_DISABLED=true
# The Prisma CLI (run by prisma/migrate.mjs) otherwise asks checkpoint.prisma.io
# for updates on every run.
ENV CHECKPOINT_DISABLE=1
ENV PORT=3000
# Standalone's server.js binds to $HOSTNAME, and Docker sets that to the
# container ID by default, so the server would listen there instead of on a
# reachable address -- the healthcheck (and nginx's upstream) probe
# 127.0.0.1 from inside the container, so both would fail to connect while
# the app was in fact running.
ENV HOSTNAME="0.0.0.0"

# Next's build-time tracing (`output: 'standalone'`) copies only the files the
# server actually requires, not the whole node_modules: ~900 MB down to the
# tens of MB below, including @prisma/client's generated query engine, which
# the tracer follows because the app imports it. `package.json` and
# `next.config.mjs` come along inside .next/standalone already.
COPY --chown=nextjs:nextjs --from=build /app/.next/standalone ./
COPY --chown=nextjs:nextjs --from=build /app/.next/static ./.next/static
COPY --chown=nextjs:nextjs --from=build /app/public ./public
COPY --chown=nextjs:nextjs --from=build /app/prisma ./prisma
COPY --chown=nextjs:nextjs --from=build /app/docker-entrypoint.mjs ./docker-entrypoint.mjs

# The Prisma CLI itself is not traced: prisma/migrate.mjs runs it from Compose's
# one-off web-migrate service, never from server code, and it is a
# devDependency besides. Installed on its own, pinned to the version this
# image built the client with (read from package.json, which standalone
# output keeps a full copy of), rather than copying node_modules/prisma's
# own large and separately-versioned dependency tree.
RUN --mount=type=cache,target=/root/.npm \
    PRISMA_VERSION=$(node -p "require('./package.json').devDependencies.prisma") && \
    mkdir -p /tmp/prisma-cli && \
    node -e "fs=require('node:fs'); fs.writeFileSync('/tmp/prisma-cli/package.json', JSON.stringify({private:true,dependencies:{prisma:process.argv[1]},overrides:{'deepmerge-ts':'^8.0.0',effect:'^3.22.1'}}))" "$PRISMA_VERSION" && \
    npm install --no-save --no-package-lock --omit=dev --prefix /tmp/prisma-cli && \
    cp -a /tmp/prisma-cli/node_modules/. node_modules/ && \
    rm -rf /tmp/prisma-cli \
        /usr/local/lib/node_modules/npm \
        /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm \
        /usr/local/bin/npx \
        /usr/local/bin/corepack && \
    chown -R nextjs:nextjs node_modules

# SQLite lives here; mount a volume so history survives container replacement.
# A plain (non -R) chown: ownership is set per file on each COPY above
# instead, since `chown -R` over content already in a lower image layer makes
# the overlay filesystem copy every file into a new layer just to relabel it,
# roughly doubling the image.
RUN mkdir -p /data /app/.next/cache && chown nextjs:nextjs /data /app/.next/cache
VOLUME /data

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --retries=10 --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# The server only serves. Schema changes are committed migrations
# (prisma/migrations), applied once before it starts by `node prisma/migrate.mjs`
# from this same image: Compose's web-migrate service. `compose.lite.yml` overrides
# CMD with `node docker-entrypoint.mjs` to load Docker secrets and push the
# Postgres `app` schema. `server.js` is standalone's own entry point.
CMD ["node", "server.js"]
