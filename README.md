# Sirius Scan

[![CI](https://github.com/SiriusScan/Sirius/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SiriusScan/Sirius/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/SiriusScan/Sirius?label=release)](https://github.com/SiriusScan/Sirius/releases)
[![Registry](https://img.shields.io/badge/registry-ghcr.io-blue)](https://github.com/orgs/SiriusScan/packages)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![Discord](https://img.shields.io/badge/community-discord-5865F2)](https://sirius.opensecurity.com/community)

![Sirius Scan Dashboard](/documentation/dash-dark.gif)

Sirius is an open-source vulnerability scanner with automated discovery, CVE-based detection, and a modern web UI. Clone the repository, run the installer, and start scanning.

## Quick Start

```bash
git clone https://github.com/SiriusScan/Sirius.git
cd Sirius
docker compose -f docker-compose.installer.yaml run --rm sirius-installer
docker compose up -d
```

Open **http://localhost:3000** and log in:

| | |
|---|---|
| **Username** | `admin` |
| **Password** | printed by the installer (look for `INITIAL_ADMIN_PASSWORD` in the output or `.env`) |

On first run, `sirius-installer` creates `.env`, writes the internal service key to `./secrets/sirius_api_key.txt`, generates non-guest RabbitMQ credentials, and auto-provisions a self-signed agent gRPC TLS certificate and key under `./secrets/grpc-server.{crt,key}`. It restores host ownership on `.env` (`0600`) and sets group `1001` permissions on `./secrets/*` (`0640` for keys/secrets, `0644` for the public cert) so all non-root containers can read them. To supply your own CA-signed gRPC TLS certificate and key, set `GRPC_TLS_CERT_HOST_PATH` and `GRPC_TLS_KEY_HOST_PATH` as described in [Agent gRPC TLS configuration](documentation/GRPC-TLS.md).

All six long-running services start automatically once the one-shot `sirius-migrate` service applies core database schema migrations and exits. The installer is idempotent and safe to re-run.

By default the installer leaves `IMAGE_TAG` unset, so Compose pulls **`latest`** from GHCR. To pin a release (for example `v1.3.1` in `.env`), only do so after that tag exists for **all six** container images; verify with `bash scripts/verify-ghcr-public-access.sh v1.3.1` from a shell that is not logged in to `ghcr.io`. These Compose files need images of `v1.3.1` or newer.

> **Requirements:** Docker Engine 20.10+ with Compose V2, 4 GB RAM, 10 GB disk. Works on Linux, macOS, and Windows (WSL2).

## What Sirius Does

- **Network Discovery** -- automated host and service enumeration via Nmap
- **Vulnerability Detection** -- CVE-based scanning with CVSS scoring
- **Risk Dashboards** -- real-time scanning progress, severity trends, and remediation guidance
- **Remote Agents** -- distributed scanning across multiple environments via gRPC
- **Interactive Terminal** -- PowerShell console for advanced scripting and automation
- **REST API** -- integrate with existing security workflows (`X-API-Key` auth on port 9001)

## Deployment Options

The installer step is always the same. Only the `docker compose up` command changes.

| Mode | Command | Use case |
|------|---------|----------|
| **Standard** | `docker compose up -d` | Most users -- pulls the full release stack from GHCR |
| **Development** | `docker compose -f docker-compose.yaml -f docker-compose.dev.yaml up -d` | Live-reload for local code work |
| **Source Build** | `docker compose -f docker-compose.yaml -f docker-compose.build.yaml up -d --build` | Explicit local full-stack builds |
| **Production** | `docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d` | Hardened settings, `pull_policy: always` |

### Non-interactive setup (CI / Terraform / automation)

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer --non-interactive --no-print-secrets
docker compose up -d
```

### Rotate secrets

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer --force
docker compose up -d --force-recreate
```

## Verify Installation

```bash
docker compose ps                    # all 6 long-running services should show "healthy" or "running" (sirius-migrate exits 0 after applying migrations)
curl http://localhost:3000           # UI responds
curl http://localhost:9001/health    # API responds
```

Expected services: `sirius-ui` (3000), `sirius-api` (9001), `sirius-engine` (50051), `sirius-migrate` (one-shot schema migrator, exits 0), `sirius-postgres` (`127.0.0.1:5432`), `sirius-rabbitmq` (`127.0.0.1:5672`, `127.0.0.1:15672`), `sirius-valkey` (`127.0.0.1:6379`).

## Architecture

```mermaid
graph TD
    subgraph clients [Clients]
        UI["Sirius UI (Next.js)"]
        CLI["Terminal and Agent Runtime"]
    end

    subgraph core [Core Services]
        API["Sirius API (Go/Fiber v2)"]
        Engine["Sirius Engine"]
    end

    subgraph infra [Infrastructure]
        MQ["RabbitMQ"]
        DB["PostgreSQL"]
        Cache["Valkey"]
    end

    UI -->|"HTTP/WebSocket"| API
    CLI -->|"gRPC (TLS)"| Engine
    API -->|"AMQP publish"| MQ
    MQ -->|"Queue consume"| Engine
    API -->|"SQL read/write"| DB
    Engine -->|"SQL read/write"| DB
    API -->|"Session/cache ops"| Cache
    Engine -->|"Scan state cache ops"| Cache
```

| Service | Technology | Ports | Purpose |
|---------|-----------|-------|---------|
| **sirius-ui** | Next.js 13, React, Tailwind | 3000 | Web interface |
| **sirius-api** | Go, Fiber v2 | 9001 | REST API and business logic |
| **sirius-engine** | Go + embedded gRPC agent | 50051 | Scanner, terminal, agent services |
| **sirius-migrate** | Go (one-shot from `sirius-api` image) | — | Applies core PostgreSQL schema migrations before API/engine start |
| **sirius-postgres** | PostgreSQL 15 | 127.0.0.1:5432 | Vulnerability and scan data |
| **sirius-rabbitmq** | RabbitMQ | 127.0.0.1:5672, 127.0.0.1:15672 | Inter-service messaging |
| **sirius-valkey** | Valkey (Redis-compatible) | 127.0.0.1:6379 | Cache and session data |

## Interface

| Dashboard | Scanner | Vulnerability Navigator |
|-----------|---------|------------------------|
| ![Dashboard](/documentation/dash-dark.gif) | ![Scanner](/documentation/scanner.jpg) | ![Vulnerabilities](/documentation/vulnerability-navigator.jpg) |

| Environment | Host Details | Terminal |
|-------------|--------------|----------|
| ![Environment](/documentation/environment.jpg) | ![Host](/documentation/host.jpg) | ![Terminal](/documentation/terminal.jpg) |

## API

Sirius exposes REST endpoints on port 9001, protected by the **internal service API key**. All services load this key strictly from the mounted Docker secret file configured by `SIRIUS_API_KEY_FILE` (default `/run/secrets/sirius_api_key`, mounted from `./secrets/sirius_api_key.txt`); do not pass `SIRIUS_API_KEY` as a plaintext environment variable. When run via `docker-compose.installer.yaml`, the installer writes `./secrets/sirius_api_key.txt` owned by `hostUID:1001` with mode **0640** so non-root app containers (GID `1001`) can read it with no world-read access.

```bash
API_KEY=$(cat secrets/sirius_api_key.txt)
curl http://localhost:9001/health
curl http://localhost:9001/host/ -H "X-API-Key: $API_KEY"
```

Full API docs: [REST API Reference](https://sirius.opensecurity.com/docs/api/rest/authentication)

## Security Recommendations

For production deployments:

1. **Rotate secrets** -- run the installer with `--force` to regenerate all credentials and self-signed TLS certs (the password of an existing UI login is not changed)
2. **Use CA-signed gRPC TLS certificates** -- replace the auto-generated `./secrets/grpc-server.{crt,key}` via `GRPC_TLS_CERT_HOST_PATH` and `GRPC_TLS_KEY_HOST_PATH` (see [Agent gRPC TLS configuration](documentation/GRPC-TLS.md))
3. **Restrict ports** -- infrastructure ports (`5432`, `6379`, `5672`, `15672`) bind to `127.0.0.1` by default (`SIRIUS_INFRA_BIND_ADDR`); expose only port 3000 (UI) through a firewall or reverse proxy
4. **Use a reverse proxy** -- put nginx or Traefik in front with TLS and update `NEXTAUTH_URL` (the installer aligns `CORS_ALLOWED_ORIGINS` automatically)
5. **Keep images updated** -- `docker compose pull && docker compose up -d`

### Updating Sirius and Detection Modules

- **From v1.2.10 or v1.3.0 to v1.3.1**: Follow the [v1.3.1 upgrade guide](./documentation/UPGRADE-v1.3.1.md). It keeps your data and moves RabbitMQ to its own login.
- **Container images**: Run `docker compose pull && docker compose up -d` (or include `-f docker-compose.prod.yaml` for production deployments) to pull updated `:latest` images. Older installations must pull an updated image to gain the runtime module channel and embedded Scribe runtime.
- **Detection modules at runtime**: Current `sirius-engine` images automatically fetch NSE scripts, Scribe modules (`SiriusScan/sirius-scripts`), and agent templates (`SiriusScan/sirius-agent-modules`) at startup, periodically (every `1h` by default), and on demand via **Sync modules now** in the UI. The build-time `SIRIUS_NSE_COMMIT_SHA` pin serves as the image-baked fallback and offline baseline rather than the sole source of modules.
- **Air-gapped installs**: Set `NSE_AUTO_UPDATE=false` and `AGENT_TEMPLATE_AUTO_SYNC=false` in `.env` to disable outbound module fetches. See [Module Update Channel & Scribe Runtime](./documentation/dev/architecture/README.module-channel.md) for all environment variables, security notes, and the operator runbook.

## Troubleshooting

Quick fixes for common problems:

| Problem | Fix |
|---------|-----|
| Services won't start | `docker compose logs <service>` to find the error |
| Dev overlay missing infra | Use both files: `-f docker-compose.yaml -f docker-compose.dev.yaml` |
| Port conflict | `lsof -i :3000` to find the conflicting process |
| Database connection error | `docker exec sirius-postgres pg_isready` |
| Stale secrets after reset | Re-run the installer, then `docker compose up -d --force-recreate` |

For detailed operational runbooks, verification procedures, and emergency recovery, see [Operations & Troubleshooting](./documentation/OPERATIONS.md).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, coding standards, and PR guidelines.

**Quick links:** [Issues](https://github.com/SiriusScan/Sirius/issues) | [Discussions](https://github.com/SiriusScan/Sirius/discussions) | [Discord](https://sirius.opensecurity.com/community)

## Further Reading

- [Installation Guide](https://sirius.opensecurity.com/docs/getting-started/installation)
- [Interface Tour](https://sirius.opensecurity.com/docs/getting-started/interface-tour)
- [Scanning Guide](https://sirius.opensecurity.com/docs/guides/scanning)
- [Docker Architecture](./documentation/dev/architecture/README.docker-architecture.md)
- [Module Update Channel & Scribe Runtime](./documentation/dev/architecture/README.module-channel.md)
- [System Architecture](./documentation/dev/architecture/README.architecture.md)
- [CI/CD Guide](./documentation/dev/architecture/README.cicd.md)
- [Operations & Troubleshooting](./documentation/OPERATIONS.md)
- [Upgrading to v1.3.1](./documentation/UPGRADE-v1.3.1.md)

## License

[MIT](./LICENSE)
