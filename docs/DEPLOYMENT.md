# Quilltap Production Deployment Guide

## Overview

Quilltap uses **SQLite** for data storage and the **local filesystem** for files. SQLite is self-contained and requires no external database services. The Docker image is the recommended way to run Quilltap in production.

## Table of Contents

- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Environment Variables](#environment-variables)
- [Host Port Forwarding](#host-port-forwarding)
- [Reverse Proxy Setup](#reverse-proxy-setup)
- [Plugin Management](#plugin-management)
- [Data Management](#data-management)
- [Monitoring](#monitoring)
- [Backup Strategy](#backup-strategy)
- [Updating](#updating)
- [Container Contents](#container-contents)
- [Troubleshooting](#troubleshooting)

## Prerequisites

### Server Requirements

- **Operating System**: Any Linux distribution, macOS, or Windows with Docker support
- **RAM**: Minimum 2GB, recommended 4GB+
- **Storage**: Minimum 10GB SSD
- **CPU**: 2+ cores recommended
- **Docker**: Docker Engine 20.10+ or Docker Desktop

### Optional

- **Domain name** with DNS pointing to your server (for HTTPS)
- **Reverse proxy** (Nginx, Caddy, Traefik) for SSL termination

## Quick Start

### 1. Run the Container

```bash
docker run -d \
  --name quilltap \
  -p 3000:3000 \
  -v /path/to/data:/app/quilltap \
  foundry9/quilltap
```

Open `http://localhost:3000` and you're running. On first launch, you'll be guided through a setup wizard that generates your encryption key automatically.

### 2. Production Configuration

For a production deployment, configure additional environment variables:

```bash
docker run -d \
  --name quilltap \
  --restart unless-stopped \
  -p 3000:3000 \
  -v /home/quilltap/data:/app/quilltap \
  -e BASE_URL="https://yourdomain.com" \
  foundry9/quilltap
```

**CRITICAL SECURITY NOTES:**

1. **Backup the `.dbkey` file** — The encryption pepper is auto-generated on first run and stored in `data/quilltap.dbkey` inside your data directory. There is one key file per instance, and all three databases open with it. Without this file, your encrypted databases cannot be decrypted. Use a persistent volume so the key file survives container rebuilds.
2. **Optional passphrase protection** — You can protect the `.dbkey` file with a passphrase via the setup wizard or settings. If set, the passphrase is required on every startup (or after an auto-lock timeout). If the `.dbkey` file is lost and a passphrase was set, the database is unrecoverable.
3. **Auto-lock** — Passphrase-protected instances support an idle timer that automatically locks the database after a configurable period of inactivity, requiring the passphrase to resume.

## Environment Variables

### Production

Only needed when exposing Quilltap on a custom domain. For local use, everything has sensible defaults.

| Variable | Description | Default |
|----------|-------------|---------|
| `BASE_URL` | Your production URL | `http://localhost:3000` |

### Networking

| Variable | Description | Default |
|----------|-------------|---------|
| `QUILLTAP_HOST` | Address the server binds to. Outside Docker the default is loopback only; set `0.0.0.0` to listen on every interface (see [Network exposure](#network-exposure)). The CLI's `--host` flag sets it. When it is unset, `HOSTNAME` is used only if it holds an IP address or `localhost`; a machine name in `HOSTNAME` is ignored. A bind other than loopback is logged as a warning at start-up | `127.0.0.1` (`0.0.0.0` in the Docker image) |
| `QUILLTAP_ALLOWED_HOSTS` | Comma-separated host names and IP addresses the server answers to, besides loopback and the host of `BASE_URL`. `*.example.com` matches subdomains; write an IPv6 address in brackets. An IP address needs listing only while the server is bound to loopback (see [Network exposure](#network-exposure)) | — |
| `QUILLTAP_HOST_IP` | Host gateway IP for localhost URL rewriting. Auto-detected in Docker; **required** to enable rewriting in a self-managed VM | Auto-detected in Docker |

### Network exposure

**Quilltap has no login.** It is a single-user application: anyone who can reach its port can read and change everything in it, run terminals, and install plugins. Treat the port as the boundary.

- **Bare metal / CLI:** the server listens on `127.0.0.1` only. To reach it from another machine, start it with `quilltap --host 0.0.0.0` (or `QUILLTAP_HOST=0.0.0.0`) and only do so on a network you trust.
- **Docker:** the image listens on `0.0.0.0` *inside* the container, and the port you publish with `-p` is the boundary. Prefer `-p 127.0.0.1:3000:3000` unless other machines need it.
- **Host names:** the server refuses requests addressed to a host name it does not recognise. Loopback names and addresses (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`) always work; the host of `BASE_URL` is added automatically; add any other name (`nas.local`, a reverse proxy's domain) to `QUILLTAP_ALLOWED_HOSTS`.
- **IP addresses:** a server bound to any address other than loopback (`--host 0.0.0.0`, the Docker image) answers to every IP address. One bound to loopback, the default outside Docker, refuses an IP address that is not loopback, unless `BASE_URL` or `QUILLTAP_ALLOWED_HOSTS` names it. This matters only when something on the same machine forwards to Quilltap and passes the address on, such as a reverse proxy that people open as `http://192.168.1.20`.
- **Other sites:** API requests that a browser marks as coming from another site or origin are refused, and no CORS headers are sent.
- **Internet exposure:** put it behind a reverse proxy that adds authentication (HTTP basic auth, an SSO proxy, a VPN). TLS alone is not enough.

### Encryption

| Variable | Description | Default |
|----------|-------------|---------|
| `ENCRYPTION_MASTER_PEPPER` | Master encryption key (optional, auto-generated via /setup) | Auto-generated |

### Database

| Variable | Description | Default |
|----------|-------------|---------|
| `SQLITE_WAL_MODE` | `true` switches to Write-Ahead Logging; otherwise each database uses a single-file `truncate` journal, which is safer in cloud-synced data directories | `false` |
| `SQLITE_BUSY_TIMEOUT` | Max wait for database locks (ms) | `5000` |
| `SQLITE_FOREIGN_KEYS` | Enforce foreign keys in the main database; `false` turns enforcement off there (diagnostics only, logged as a warning at startup) | `true` |
| `SQLITE_SYNCHRONOUS` | SQLite `synchronous` pragma, lowercase (`off`, `normal`, `full`, `extra`); applies to all three databases | `full` |
| `SQLITE_CACHE_SIZE` | SQLite `cache_size` pragma: positive is pages, negative is KiB (e.g. `-131072` for 128 MiB); applies to all three databases | `-64000` (about 64 MB) |

The database files always live in the instance's `data/` directory: `quilltap.db`, `quilltap-llm-logs.db` and `quilltap-mount-index.db`. To keep them somewhere else, move the whole instance and set `QUILLTAP_DATA_DIR` (or `--data-dir` / `--instance`; in Docker, mount the volume at `/app/quilltap`). The old per-file variables `SQLITE_PATH`, `SQLITE_LLM_LOGS_PATH` and `SQLITE_MOUNT_INDEX_PATH` are no longer supported: Quilltap refuses to start when one of them points anywhere but that database's file in `data/`, rather than open a new, empty database, and logs a warning when one names exactly the default file.

### Cloud-synced data directories (macOS)

At startup Quilltap downloads any iCloud Drive / File Provider placeholders in the data directory before opening the database, so an evicted file is never read as empty.

| Variable | Description | Default |
|----------|-------------|---------|
| `QUILLTAP_SKIP_CLOUD_MATERIALIZE` | Set to `1` to skip the placeholder download pass | (unset) |
| `QUILLTAP_CLOUD_MATERIALIZE_STALL_MS` | How long a single download may make no progress before it is given up (ms, minimum 1000) | `30000` |

### Timezone

| Variable | Description | Default |
|----------|-------------|---------|
| `QUILLTAP_TIMEZONE` | IANA timezone name (e.g., `America/New_York`, `Europe/London`, `Asia/Tokyo`) for timestamp injection. Auto-detected in Electron app. | System default (usually UTC in Docker) |
| `TZ` | Standard Unix timezone for the process clock. Governs the paths that read local time directly rather than the formatting chain: episodic day-references ("today"/"yesterday" recall windows), the autonomous-room daily token budget rollover at local midnight, and croner schedule evaluation. | System default (UTC in Docker) |

Setting either one in Docker is enough: the container entrypoint copies whichever is present into the other, with `QUILLTAP_TIMEZONE` winning if both are set and disagree. No `tzdata` package is needed — Node resolves `TZ` through its bundled ICU.

Setting only one *outside* the entrypoint (a bare `node server.js`, say) leaves the two halves disagreeing: chat timestamps on your clock, schedules and recall windows on UTC.

**The startup scripts set this for you.** `scripts/start-quilltap.sh`, `scripts/start-quilltap.ps1`, and `npm run start:docker` detect the host's IANA timezone and pass it as `QUILLTAP_TIMEZONE`, so a container started through any of them follows your clock rather than UTC. Supplying your own value always wins:

```bash
./scripts/start-quilltap.sh -e "QUILLTAP_TIMEZONE=Europe/Paris"   # explicit zone
./scripts/start-quilltap.sh -e "QUILLTAP_TIMEZONE=UTC"            # pin to UTC
```

Each script prints what it resolved (`Timezone:  America/Chicago (detected)`), and falls back to UTC with a note if the host zone can't be determined. If you invoke `docker run` yourself, pass it explicitly:

```bash
docker run -d -e "QUILLTAP_TIMEZONE=$(node -p 'Intl.DateTimeFormat().resolvedOptions().timeZone')" foundry9/quilltap:latest
```

Use an IANA name, not an abbreviation — `America/Chicago`, not `CDT`. ICU can't resolve abbreviations and will silently fall back to UTC, so the scripts reject them rather than pass them through.

### Logging

| Variable | Description | Default |
|----------|-------------|---------|
| `LOG_LEVEL` | Logging level (`error`, `warn`, `info`, `debug`) | `info` |
| `LOG_OUTPUT` | Where logs go (`console`, `file`, `both`) | `console` |
| `NODE_ENV` | Environment | `production` |

### AI providers

| Variable | Description | Default |
|----------|-------------|---------|
| `OPENAI_BASE_URL` | Sends every request of the **OpenAI** provider (chat, images, embeddings, moderation, key checks, model lists), and the OpenAI API key with it, to another server that speaks OpenAI's API, such as a company gateway. Give the API root with its `/v1`. An embedding profile with a base URL of its own uses that instead. Other providers ignore it | `https://api.openai.com/v1` |

### Themes

| Variable | Description | Default |
|----------|-------------|---------|
| `QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY` | Ed25519 public key for the official theme registry; when set, that registry is a trusted source in a new list of registries. It is added when the list is first made, by the server or by `quilltap themes registry`, if the process that makes it has the key. It is never added to a list that is already there, so set the variable for the CLI too if you use it first. `QUILLTAP_OFFICIAL_REGISTRY_PUBLIC_KEY` is read as a fallback name | (empty: the official registry is not added as a source on first run) |

### Development

| Variable | Description | Default |
|----------|-------------|---------|
| `ELECTRON_DEV` | Any value marks the process as running under the Electron shell in development; recorded in the instance lock's environment type | (unset) |

### Plugins

| Variable | Description | Default |
|----------|-------------|---------|
| `SITE_PLUGINS_ENABLED` | Comma-separated plugin IDs, or `all` | `all` |
| `SITE_PLUGINS_DISABLED` | Comma-separated plugin IDs to disable | (empty) |

## Accessing Host Services (Ollama, LM Studio, etc.)

If you run local services on your host machine (Ollama, LM Studio, MCP servers), Quilltap automatically rewrites `localhost` and `127.0.0.1` URLs to point at the host gateway. This means you can configure `http://localhost:11434` in the UI and it will work transparently in Docker — no manual port forwarding needed.

On Linux, add `--add-host` so the container can resolve the host IP:

```bash
docker run -d \
  --name quilltap \
  -p 3000:3000 \
  -v /path/to/data:/app/quilltap \
  --add-host=host.docker.internal:host-gateway \
  foundry9/quilltap
```

On **macOS and Windows**, Docker Desktop provides `host.docker.internal` automatically — no extra flags needed.

### Override Host IP

If automatic detection doesn't work in your environment, set the `QUILLTAP_HOST_IP` environment variable to the IP address of your host machine:

```bash
docker run -d \
  --name quilltap \
  -p 3000:3000 \
  -v /path/to/data:/app/quilltap \
  -e QUILLTAP_HOST_IP="192.168.1.100" \
  foundry9/quilltap
```

In Docker this overrides `host.docker.internal`. In a **self-managed virtual machine** it is the only supported route: Quilltap cannot detect a hand-rolled VM, so `QUILLTAP_HOST_IP` both switches rewriting on and supplies the gateway address. Set it to whatever address inside the VM reaches your host's loopback.

## Reverse Proxy Setup

For production with HTTPS, put a reverse proxy in front of Quilltap. Quilltap has no login of its own, so the proxy should also authenticate (see [Network exposure](#network-exposure)). Set `BASE_URL` to the public URL (or list the domain in `QUILLTAP_ALLOWED_HOSTS`); otherwise requests forwarded with the public `Host` header are refused. The same goes for a proxy that is opened by a bare IP address and passes it on to a Quilltap that is bound to loopback: list that IP address. Here are examples for common proxies:

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;

    client_max_body_size 0;   # no limit: backups and attachments can be large

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }
}

server {
    listen 80;
    server_name yourdomain.com;
    return 301 https://$server_name$request_uri;
}
```

### Caddy

```
yourdomain.com {
    reverse_proxy localhost:3000
}
```

Caddy handles SSL automatically via Let's Encrypt.

## Plugin Management

### npm-Installed Plugins in Docker

Plugins are stored in the data directory which is mounted from the host, so they persist across container restarts.

The volume mount includes the plugins directory:

```
/path/to/data/                   # Host data directory
├── data/                        # SQLite database
├── files/                       # User files
├── logs/                        # Application logs
└── plugins/
    └── npm/                     # npm-installed plugins
        ├── qtap-plugin-foo/
        │   └── node_modules/
        │       └── qtap-plugin-foo/
        │           └── manifest.json
        └── registry.json        # Tracks installed plugins
```

### Installing Plugins

Plugins can be installed via the Settings > Plugins page in the web UI, or via API:

```bash
curl -X POST https://yourdomain.com/api/v1/plugins?action=install \
  -H "Content-Type: application/json" \
  -d '{"packageName": "qtap-plugin-example"}'
```

The plugin is loaded as soon as it is installed; no restart is needed.

## Data Management

Quilltap stores application data in two places:

1. **Three SQLite database files** in `/app/quilltap/data/` — `quilltap.db` (characters, chats, memories, settings), `quilltap-mount-index.db` (document stores, uploaded files and images) and `quilltap-llm-logs.db` (LLM request logs)
2. **File storage** in `/app/quilltap/files/` — thumbnails, archived characters and other loose files

### Storage Monitoring

```bash
# Check database file sizes
docker exec quilltap ls -lh /app/quilltap/data

# Check database integrity (the databases are encrypted, so use the Quilltap CLI)
docker exec quilltap quilltap db integrity
```

## Monitoring

### Application Health Check

```bash
curl -i http://localhost:3000/api/health
# Expected response: 200 OK
```

| Status | Meaning |
|---|---|
| `200` | Start-up has finished, and the database, file storage and table structure are healthy. |
| `503` | Start-up is still running (also just after an unlock) or has failed, or a check found a problem. The JSON body says which. |
| `423` | The instance is locked and waiting for its passphrase. |
| `409` | Start-up stopped because another process holds the database, or because a newer version of Quilltap has already used it. |

### Container Status

```bash
# View container status
docker ps --filter name=quilltap

# View logs
docker logs -f quilltap

# Monitor resource usage
docker stats quilltap
```

### Set Up Monitoring Alerts

```bash
# Using curl + cron to check health every 5 minutes
*/5 * * * * curl -f http://yourdomain.com/api/health || \
  mail -s "Quilltap health check failed" admin@yourdomain.com
```

## Backup Strategy

### Automated Daily Backups

```bash
#!/bin/bash
# /home/quilltap/backup-quilltap.sh

BACKUP_DIR="/home/quilltap/backups"
DATA_DIR="/home/quilltap/data"  # Your mounted data directory
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

mkdir -p "$BACKUP_DIR"

# Snapshot all three databases (main, LLM logs, mount index). A plain `cp` of
# a database the server has open can catch it mid-write, whatever the journal
# mode; `quilltap db backup` has the running server make each copy, which keeps
# the encryption. It exits 6 when the server does not answer; if the server is
# in a container published on another port, add --port <port>. A failed backup
# stops the script here, before it deletes any older archive.
SNAPSHOT="$BACKUP_DIR/quilltap_$TIMESTAMP"
if ! npx quilltap db backup --data-dir "$DATA_DIR" --out "$SNAPSHOT"; then
  echo "$(date): Backup FAILED; older archives were kept" >> "$BACKUP_DIR/backup.log"
  exit 1
fi
# The snapshots are encrypted with the instance's key: keep the key with them.
cp "$DATA_DIR/data/quilltap.dbkey" "$SNAPSHOT/" || exit 1
tar -czf "$SNAPSHOT.tar.gz" -C "$BACKUP_DIR" "quilltap_$TIMESTAMP" || exit 1
rm -rf "$SNAPSHOT"

# Keep only last 7 days
find "$BACKUP_DIR" -name "quilltap_*.tar.gz" -mtime +7 -delete

echo "$(date): Backup completed: $TIMESTAMP" >> "$BACKUP_DIR/backup.log"
```

Add to crontab:

```bash
crontab -e
# Add: 0 2 * * * /home/quilltap/backup-quilltap.sh
```

See [Backup & Restore Guide](BACKUP-RESTORE.md) for detailed procedures.

## Updating

### From Docker Hub

```bash
# Pull latest image
docker pull foundry9/quilltap:latest

# Stop and remove old container
docker stop quilltap
docker rm quilltap

# Start with new image (same arguments as before)
docker run -d \
  --name quilltap \
  --restart unless-stopped \
  -p 3000:3000 \
  -v /home/quilltap/data:/app/quilltap \
  -e BASE_URL="https://yourdomain.com" \
  foundry9/quilltap:latest

# Verify it's working
docker logs -f quilltap
curl https://yourdomain.com/api/health
```

### Rollback

```bash
# If something goes wrong, use the previous image tag
docker stop quilltap
docker rm quilltap
docker run -d --name quilltap ... foundry9/quilltap:previous-version
```

An older version refuses to open databases that a newer one has started to change. Before you start the previous image, restore a backup made before the update: all three database files from the same start, out of `data/backups/`. See the [Backup & Restore Guide](BACKUP-RESTORE.md).

## Container Contents

The production image is built on [Wolfi](https://github.com/wolfi-dev)
(`cgr.dev/chainguard/wolfi-base`), a glibc distribution whose packages are rebuilt
continuously. It replaced `node:24-bookworm-slim` in 4.13 because every finding
left in the Debian image (util-linux, zlib, ncurses, systemd libraries, gzip, acl)
had no fix available, and Debian 13 scanned no better. Its package manager is
`apk`, not `apt-get`.

Node.js is the one thing `apk` does not manage. It is the official Node 24 build
(the binary from the `node:24-bookworm-slim` image the build stages use), copied
to `/usr/local/bin/node`. Wolfi's own `nodejs-24` package was used until 5.0, but
Wolfi stopped updating it in November 2026 and it fell behind Node's security
releases. A newer Node arrives with a newer Quilltap image; `apk upgrade` inside
a running container does not change it.

The image is deliberately minimal. Beyond Node.js and the application itself, it
ships only what a code path actually invokes:

| Present | Why |
| --- | --- |
| `node` | The container's only command (`node server.js`) |
| `bash` | Ariel's terminal — the PTY hard-codes `/bin/bash` |
| `zip`, `unzip` | Backup creation and restore shell out to these |
| `quilltap` | The CLI, for in-container debugging (`quilltap db tables`) |

**Deliberately absent:** `npm`, `npx`, `corepack`, `yarn`, `perl`, `git`, `curl`,
`wget`, `jq`.

Each was removed to shrink the image's CVE surface, and none is on a code path:

- **npm / npx / corepack / yarn** are not installed (only the `node` binary is
  copied into the image). Plugin installation does not use them — Quilltap downloads and
  extracts registry tarballs over HTTP directly, so Settings → Plugins and the
  install API work exactly as before.
- **perl** is not installed. Nothing in Quilltap invokes it; it used to arrive
  only as a dependency of `git`.
- **git / curl / wget / jq** were previously pre-installed as a convenience toolbox
  for the LLM shell agent. The `curl` **tool** your characters use is a plugin that
  makes HTTP requests from within Node, so it is unaffected. Only a human typing at
  Ariel's bash prompt loses these commands.

If your deployment genuinely needs one of them, layer it on top rather than
patching the base:

```dockerfile
FROM foundry9/quilltap:latest
USER root
RUN apk add --no-cache curl
USER quilltap
```

Be aware that you are reintroducing that package's vulnerabilities, and that
`git` in particular pulls `perl` in behind it.

Non-Docker installations are unaffected — they use whatever tools are already on
the host.

## Troubleshooting

### Application Won't Start

```bash
# Check logs
docker logs quilltap

# Common issues:
# - Port 3000 already in use
# - Encryption key needs setup (open http://localhost:3000/setup)
# - SQLite database file not writable (check volume permissions)

# Check container is running
docker ps --filter name=quilltap
```

### Permission Issues

```bash
# If SQLite database isn't writable, check ownership
ls -la /path/to/data/data/

# The container runs as uid 1001 (user quilltap)
# Ensure your data directory is writable by uid 1001
sudo chown -R 1001:1001 /path/to/data/
```

### High Memory Usage

```bash
# Check memory usage
docker stats quilltap

# If high, restart the container
docker restart quilltap

# The image sets a Node.js heap limit of 4096 MB (via NODE_OPTIONS).
# To change it, override at runtime:
docker run -e NODE_OPTIONS="--max-old-space-size=8192" ... foundry9/quilltap
```

### Data Not Persisting

```bash
# Verify volume mount is correct
docker inspect quilltap | grep -A 5 Mounts

# Check SQLite database contains data
docker exec quilltap quilltap db count characters
```

## Production Checklist

Before going live, verify:

- [ ] Data directory is mounted with proper permissions (uid 1001)
- [ ] `BASE_URL` is set to your production URL (if using a custom domain), and any other host name, or IP address of a proxy in front of a loopback-bound server, is in `QUILLTAP_ALLOWED_HOSTS`
- [ ] The published port is reachable only by machines you trust, or the reverse proxy authenticates (Quilltap has no login)
- [ ] Encryption key is securely backed up
- [ ] Reverse proxy is configured with SSL (if exposing to internet)
- [ ] SQLite database backup is scheduled
- [ ] Monitoring/alerts are configured
- [ ] Firewall rules are configured
- [ ] Application health check is working
- [ ] Container restart policy is set (`--restart unless-stopped`)

## Security Checklist

- [ ] SSH key-only authentication (no password login)
- [ ] Firewall configured (UFW or similar)
- [ ] Regular security updates
- [ ] Strong encryption key (32+ characters)
- [ ] SSL/TLS via reverse proxy
- [ ] Authentication via reverse proxy, VPN or SSO (Quilltap has none of its own)
- [ ] Rate limiting via reverse proxy
- [ ] No sensitive files in version control
- [ ] Container running as non-root user (built-in)

## Support & Resources

- **Documentation**: [README.md](../README.md)
- **Backup Guide**: [BACKUP-RESTORE.md](BACKUP-RESTORE.md)
- **GitHub Issues**: https://github.com/foundry-9/quilltap-server/issues
- **Email Support**: charles.sebold@foundry-9.com
