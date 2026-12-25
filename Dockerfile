# Build base — includes native-module compilation tools (NOT used in production)
# Debian bookworm-slim on Node 24 LTS (glibc, not musl) — picked over Alpine for
# fewer unfixed-CVE flags and a more conventional native-module build environment.
FROM node:24-bookworm-slim AS build-base

# Refresh package index and apply security patches
RUN apt-get update \
    && apt-get -y upgrade \
    && rm -rf /var/lib/apt/lists/*

# Install build dependencies for node-pty (no Linux prebuild). The SQLite3 Multiple Ciphers
# driver ships prebuilt Node-API binaries and needs no compiler.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Install all dependencies (for building)
FROM build-base AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY scripts/fix-node-pty-permissions.js scripts/sync-pdf-worker.js ./scripts/
RUN npm ci

# Install production-only dependencies (for the final image)
FROM build-base AS deps-prod
WORKDIR /app

COPY package.json package-lock.json ./
COPY scripts/fix-node-pty-permissions.js scripts/sync-pdf-worker.js ./scripts/
RUN npm ci --omit=dev && npm rebuild

# What of that install the image needs: the packages server/externals.json
# lists, with everything they need and this platform's binaries, and the
# bundled CLI's dependencies. Everything else the server uses is in its bundle.
COPY server/externals.json ./server/
COPY scripts/copy-externals.mjs ./scripts/
COPY scripts/lib/standalone-tree.mjs ./scripts/lib/
COPY packages/quilltap/package.json ./packages/quilltap/
RUN node scripts/copy-externals.mjs /app /ship

# Development stage
FROM build-base AS development
WORKDIR /app

# Copy package files
COPY package.json package-lock.json ./
COPY scripts/fix-node-pty-permissions.js scripts/sync-pdf-worker.js ./scripts/

# Install all dependencies (including dev dependencies for development)
RUN npm ci

# Copy source code
COPY . .

# Rebuild native modules for the current Debian/glibc platform (node-pty)
RUN npm rebuild

# Generate self-signed localhost certificate for dev SSL usage
# (openssl ships in bookworm-slim, but install explicitly for clarity)
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p certs && \
    openssl req -x509 -nodes -newkey rsa:2048 \
      -keyout certs/localhost-key.pem \
      -out certs/localhost.pem \
      -days 365 \
      -subj "/C=US/ST=Development/L=Local/O=Quilltap Dev/OU=Dev/CN=localhost" \
      -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"

# Same entrypoint as production, so the timezone knobs stay in lockstep here too
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 3000

# Without it the server listens on the container's own loopback, where a
# published port cannot reach it. The Angular dev server stays on loopback: the
# server relays to it.
ENV QUILLTAP_HOST="0.0.0.0"

# How the server knows it is in a container where the runtime leaves no
# /.dockerenv (Podman, containerd). An /app folder does not count (#944).
ENV DOCKER_CONTAINER=true

ENTRYPOINT ["entrypoint.sh"]
# What `npm run dev` runs, without npm in front. As the container's first
# process npm ends on `docker stop` without passing the signal on: the
# container exited 1 and the server was killed before it could close its
# databases and release the instance lock (#863). The supervisor passes
# SIGTERM to the server and exits with its code, 0 for a clean stop.
CMD ["node_modules/.bin/tsx", "server/dev-supervisor.ts"]

# Build stage
FROM build-base AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build the plugins, the server with the job child (Vite -> dist/server/) and
# the Angular app (ng build -> dist/web/).
# NODE_OPTIONS caps V8 heap to prevent OOM-kills in memory-constrained containers
RUN NODE_OPTIONS="--max-old-space-size=3072" npm run build

# Assemble the tree that ships, dist/standalone/, and check it. The release
# tarball and the published images hold the same tree: scripts/stage-standalone.mjs
# is the one place that says what is in it. The externals come from the
# production install above.
RUN --mount=type=bind,from=deps-prod,source=/app,target=/production \
    node scripts/stage-standalone.mjs --install /production \
    && node scripts/assert-standalone-portable.mjs

# Production stage — Wolfi, not Debian. Clean image WITHOUT build tools.
#
# Every finding left in the bookworm image was a Debian OS package with no fix
# available (util-linux, zlib, ncurses, systemd libs, gzip, acl — "affected",
# "fix_deferred" or "will_not_fix"), and trixie scanned worse. Wolfi is glibc
# (2.44, above the SQLite driver's 2.35 floor), rebuilds its packages
# continuously, and scans clean. Only this stage ships, so the build stages
# above stay on node:24-bookworm-slim, where npm 11 (the same as CI's) installs
# the lockfile. node_modules built there (glibc 2.36) load unchanged on Wolfi's
# newer glibc; all three native modules are Node-API.
#
# Unpinned on purpose: wolfi-base is rebuilt daily, and a moving tag is what
# invalidates the build cache so `apk upgrade` actually fetches new fixes.
FROM cgr.dev/chainguard/wolfi-base:latest AS production
WORKDIR /app

# Runtime packages, upgraded on every build:
#   - libstdc++ — Node and node-pty's native binding link it
#   - bash — required by Ariel's terminal (PTY hard-codes /bin/bash)
#   - zip + unzip — backup/restore (lib/backup/restore/archive.ts and
#     lib/backup/backup-service.ts shell out to `unzip` / `zip`)
#
# The sed is what makes the upgrade real. wolfi-base records every package it
# ships in /etc/apk/world at an exact version (`glibc-2.44=2.44-r39`), and apk
# never moves a package past the version world names, so `apk upgrade` alone
# changes nothing. With the versions taken off, a base older than the package
# index (a local build without --pull, a cached layer) is brought up to date.
#
# git/curl/wget/jq were previously pre-installed here as a convenience toolbox for
# the LLM shell agent. They were removed for CVE surface (git dragged in perl,
# curl/git pulled libssh2) and none of them are on a code path — the `curl`
# *tool* is qtap-plugin-curl, which uses Node's fetch(), not the binary.
RUN sed -i 's/=.*//' /etc/apk/world \
    && apk upgrade --no-cache \
    && apk add --no-cache libstdc++ bash zip unzip \
    && mkdir -p /usr/local/bin

# Node itself: the official binary from the build stage, the same one that
# compiled node-pty there. Not Wolfi's `nodejs-24` package — Wolfi's public
# repository stops rebuilding a Node line some time after a newer one arrives
# (nodejs-22 in August 2026, nodejs-24 that November), and the package sat at
# 24.22.3 with sixteen fixable findings while 24.24.0 had been out for weeks.
# The official binary carries its own OpenSSL, ICU, libuv, nghttp2 and c-ares
# and links only glibc, libstdc++ and libgcc, so the packages nodejs-24 pulled
# in are gone as well. Scanners still see it (as node@<version>). Only the
# binary is copied: no npm, npx, corepack or yarn.
COPY --from=deps-prod /usr/local/bin/node /usr/local/bin/node
COPY --from=deps-prod /usr/local/LICENSE /usr/share/licenses/node/LICENSE

ENV NODE_ENV=production
ENV DOCKER_CONTAINER=true

# Create non-root user (busybox addgroup/adduser). UID/GID 1001 is kept from the
# Debian image so existing volumes stay writable.
RUN addgroup -S -g 1001 nodejs \
    && adduser -S -D -H -u 1001 -G nodejs -s /sbin/nologin quilltap

# Create data directories (data, files, logs, plugins/npm)
RUN mkdir -p /app/quilltap/data /app/quilltap/files /app/quilltap/logs /app/quilltap/plugins/npm && \
    chown -R quilltap:nodejs /app/quilltap

# Copy the tree that ships: server.js, the server's bundle, the Angular app, the
# bundled plugins, themes and help. It holds no native package but node-pty.
COPY --from=builder --chown=quilltap:nodejs /app/dist/standalone ./

# Lay this platform's own packages over it (node-pty already compiled)
COPY --from=deps-prod /ship/node_modules ./node_modules

# Keep only this image's SQLite3 Multiple Ciphers driver prebuild. better-sqlite3-multiple-ciphers
# ships eight per-platform binaries plus its compile-time sources; the loader
# only ever reads lib/ and prebuilds/<platform>-<arch>.node. Each arch builds on
# a native runner, so process.arch is the image's arch. Fails the build if the
# expected prebuild is missing.
RUN node -e "const fs=require('fs'),p=require('path');const d='node_modules/better-sqlite3';const keep='linux-'+process.arch+'.node';const pb=p.join(d,'prebuilds');if(!fs.existsSync(p.join(pb,keep))){console.error('missing SQLCipher prebuild '+keep);process.exit(1)}for(const f of fs.readdirSync(pb))if(f!==keep)fs.rmSync(p.join(pb,f));for(const x of ['deps','src','binding.gyp'])fs.rmSync(p.join(d,x),{recursive:true,force:true});console.log('kept '+keep)"

# Bundle the quilltap CLI so debugging inside the container can use
# `quilltap db tables`, `quilltap db sql --database mounts "..."`, etc. The CLI's
# runtime deps (better-sqlite3-multiple-ciphers, sharp, tar, yauzl) all live
# in the root /app/node_modules above, so Node's module resolution walking
# up from /app/packages/quilltap/bin reuses them — no duplicate install.
COPY --from=builder --chown=quilltap:nodejs /app/packages/quilltap ./packages/quilltap
RUN ln -s /app/packages/quilltap/bin/quilltap.js /usr/local/bin/quilltap

# Copy entrypoint script
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# No npm / npx / corepack / yarn and no perl in this image: only the `node`
# binary is copied from the build stage, and nothing pulls perl in. The container's
# only command is `node server.js`, and plugin installs go through
# lib/plugins/registry-client.ts, which downloads and extracts registry tarballs
# over HTTP rather than shelling out to the npm CLI.

USER quilltap

EXPOSE 3000

ENV PORT=3000
# QUILLTAP_HOST is the bind address the server reads. HOSTNAME stays beside it
# for anything that still reads it; the server honours HOSTNAME only when it
# holds an IP address or localhost (lib/net/bind-address.ts).
ENV QUILLTAP_HOST="0.0.0.0"
ENV HOSTNAME="0.0.0.0"
ENV NODE_OPTIONS="--max-old-space-size=4096"

ENTRYPOINT ["entrypoint.sh"]
CMD ["node", "server.js"]
