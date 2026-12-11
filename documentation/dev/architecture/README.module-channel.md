---
title: "Module Update Channel & Scribe Runtime"
description: "Architecture, configuration, security model, and operator runbook for the Sirius runtime module update channel (NSE scripts, embedded Scribe modules, and agent templates)."
template: "TEMPLATE.documentation-standard"
version: "1.0.0"
last_updated: "2026-12-10"
author: "Sirius Team"
tags: ["module-channel", "scribe", "nse", "agent-templates", "deployment", "air-gapped", "scanner"]
categories: ["architecture", "deployment", "operations"]
difficulty: "intermediate"
prerequisites: ["docker-compose", "git"]
related_docs:
  - "README.engine-component-pinning.md"
  - "ARCHITECTURE.nse-repository-management.md"
  - "README.docker-architecture.md"
  - "../operations/README.module-channel-release.md"
dependencies:
  - "docker-compose.yaml"
  - "docker-compose.prod.yaml"
  - "docker-stack.swarm.yaml"
  - ".env.production.example"
  - "sirius-engine/Dockerfile"
llm_context: "high"
search_keywords:
  [
    "module channel",
    "scribe",
    "NSE_AUTO_UPDATE",
    "NSE_SYNC_INTERVAL",
    "AGENT_TEMPLATE_SYNC_INTERVAL",
    "defaults.json",
    "patch review candidate",
    "air-gapped",
  ]
---

# Module Update Channel & Scribe Runtime

## Purpose

This document defines how vulnerability detection modules reach running Sirius installations without requiring container rebuilds for routine content updates, and how the embedded Scribe module runtime complements Nmap Scripting Engine (NSE) scripts and agent templates inside `sirius-engine`. It is written for operators managing Sirius deployments (online or air-gapped) and engineers integrating with the scanner and agent template pipelines.

## When to Use

- **Responding to a newly published critical check**: Follow the operator runbook under **How to Use** to verify whether an install receives the update automatically or needs an image pull.
- **Configuring update cadence or pinning module refs**: Reference the environment variable contract before editing `.env`, Compose overlays, or Swarm stacks.
- **Deploying in air-gapped or restricted networks**: Follow the air-gapped configuration procedure to disable outbound fetches and run from the baked baseline or an internal mirror.
- **Understanding scan profile execution and Scribe findings**: Reference **What It Is** for `defaults.json`, `scribe/manifest.json`, `scribe:<id>` profile entries, and `patch review candidate` records.
- **Avoid When**: You need to bump engine build-time component SHAs for a release; use `documentation/dev/operations/README.module-channel-release.md` and `documentation/dev/architecture/README.engine-component-pinning.md` instead.

## How to Use

### Operator Runbook: "A New Critical Check Was Published — What Do I Do?"

#### Case A: Install is already running an engine image with the runtime module channel

If `NSE_AUTO_UPDATE=true` and `AGENT_TEMPLATE_AUTO_SYNC=true` (the defaults):

1. **Wait for automatic sync (no action required)**:
   - `app-scanner` checks `NSE_REPO_URL` (`NSE_REPO_REF`) every `NSE_SYNC_INTERVAL` (default `1h`) and re-syncs the catalog to Valkey.
   - `app-agent` server checks agent templates every `AGENT_TEMPLATE_SYNC_INTERVAL` (default `1h`).
   - Any newly published check listed in `defaults.json` (NSE) or flagged `enabled_by_default: true` in `scribe/manifest.json` (Scribe) automatically joins every built-in scan profile (including the default `high-risk` profile) on the next scan.
2. **Sync immediately (optional, without waiting for the interval)**:
   - In the Sirius UI, click **Sync modules now** (publishes `{"action":"sync_modules"}` on RabbitMQ queue `scan_control`, triggering an immediate fetch + catalog re-sync in `app-scanner`).
   - For agent templates, click **Sync** in the Agent Templates view.
   - Start a scan using a built-in profile (or a custom profile referencing `scribe:<id>` / the script ID).
3. **If you pinned `NSE_REPO_REF` or disabled auto-update**:
   - Update `NSE_REPO_REF` (or sync your internal mirror at `NSE_REPO_URL`), recreate `sirius-engine` (`docker compose up -d sirius-engine`), or pull a newer engine image whose `SIRIUS_NSE_COMMIT_SHA` baseline includes the check.

#### Case B: Older install (engine image predates the runtime module channel)

Older `sirius-engine` images do not fetch `sirius-scripts` (formerly `sirius-nse`) at runtime, do not include the embedded Scribe runtime, and do not auto-enroll new default modules into built-in profiles. Upgrade the container stack first:

```bash
# Standard Compose deployment (uses IMAGE_TAG:-latest)
docker compose pull && docker compose up -d

# Production overlay deployment
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml pull
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d
```

If `.env` pins an older release tag in `IMAGE_TAG` (for example a pre-channel tag), clear `IMAGE_TAG=` to track `latest` or update `IMAGE_TAG` to a release tag that includes the runtime channel before running `docker compose pull`.

### Air-Gapped and Restricted-Network Operation

1. **Disable all runtime outbound fetches** (use the image-baked baseline only):
   Set the following in `.env` (or your Swarm/Compose environment) and recreate `sirius-engine`:

   ```dotenv
   NSE_AUTO_UPDATE=false
   AGENT_TEMPLATE_AUTO_SYNC=false
   ```

   When `NSE_AUTO_UPDATE=false`, `app-scanner` performs zero network fetches and loads NSE scripts and Scribe modules exclusively from `NSE_BASE_PATH` (`/sirius-scripts`, baked at build time from `SIRIUS_NSE_COMMIT_SHA`). When `AGENT_TEMPLATE_AUTO_SYNC=false`, `app-agent` skips automatic periodic template network syncs. To deliver new checks in a fully air-gapped environment, pull or import a newer `sirius-engine` image.

2. **Use an internal Git mirror with controlled promotion**:

   ```dotenv
   NSE_REPO_URL=https://git.internal.example/security/sirius-scripts.git
   NSE_REPO_REF=v2026.12.01
   NSE_AUTO_UPDATE=true
   NSE_SYNC_INTERVAL=1h
   ```

   `NSE_REPO_REF` may point to a branch, tag, or reviewed commit SHA.

3. **Disable periodic polling while keeping startup and manual sync**:
   Set `NSE_SYNC_INTERVAL=0` and/or `AGENT_TEMPLATE_SYNC_INTERVAL=0`. Startup sync and manual on-demand sync continue to work when auto-update is enabled.

## What It Is

### The Three Module Types

`sirius-engine` runs two detection subsystems (`app-scanner` for network scanning and `app-agent` server for host-based agent templates) backed by three module types:

| Module Type | Runtime | Upstream Repository | Engine Location | Default Enrollment |
| --- | --- | --- | --- | --- |
| **NSE scripts** | Nmap Scripting Engine (`nmap`), orchestrated by `app-scanner` | `SiriusScan/sirius-scripts` | `/sirius-scripts` (`nse/` symlinked at `/usr/local/share/nmap/scripts`) | Listed in `defaults.json` |
| **Scribe modules** | Embedded Go library (`github.com/SiriusScan/scribe`) linked into `app-scanner` | `SiriusScan/sirius-scripts` | `/sirius-scripts/scribe/` with `scribe/manifest.json` | `enabled_by_default: true` in `scribe/manifest.json` |
| **Agent templates** | `app-agent` server + remote agents | `SiriusScan/sirius-agent-modules` | Synced by `app-agent` server into Valkey catalog | Managed via agent template catalog |

#### Embedded Scribe Runtime

Scribe (`github.com/SiriusScan/scribe`) is linked directly into `app-scanner` as a Go module dependency — there is **no separate Scribe binary** and **no extra Dockerfile pin** (its version is locked in `app-scanner/go.mod` and `go.sum`, the same model used for `pingpp`). Scribe executes Lua `"sirius"`-dialect detection modules inside a sandboxed VM without spawning external processes.

### Repositories and Layout

#### Scanner Module Repository (`SiriusScan/sirius-scripts`)

At image build time, `sirius-engine/Dockerfile` clones `SiriusScan/sirius-scripts` at `SIRIUS_NSE_COMMIT_SHA` into `/sirius-scripts` as a full Git checkout owned by the runtime user `sirius`, with `git` installed in the runtime image and no external volume required. That baked checkout is the **offline and fallback baseline**.

```text
/sirius-scripts/
├── nse/                   # NSE scripts (symlinked to /usr/local/share/nmap/scripts)
├── manifest.json          # NSE script catalog metadata
├── defaults.json          # NSE script IDs automatically run by every built-in scan profile
└── scribe/
    ├── manifest.json      # Scribe module catalog (id, path, sha256, title, cve, severity, capabilities, enabled_by_default)
    └── *.lua              # Scribe Lua detection modules
```

Each entry in `scribe/manifest.json` declares:

- `id`: unique module identifier (referenced in scan profiles as `scribe:<id>`)
- `path`: relative path to the Lua module under `scribe/`
- `sha256`: expected SHA-256 digest of the module file
- `title`, `cve`, `severity`: finding metadata
- `capabilities`: explicit list of permitted target-communication primitives (`http.get`, `http.head`, `tcp.exchange`)
- `enabled_by_default`: boolean; when `true`, the module runs in all built-in scan profiles
- `review` (optional): `{"path": "<dotted path into the module's result data>", "min": <number>}`; tells the scanner when a result with verdict `"unknown"` should be surfaced as a patch review candidate (see **How Results Surface**)

#### Agent Template Repository (`SiriusScan/sirius-agent-modules`)

The `app-agent` server syncs standard host-based detection templates from `SiriusScan/sirius-agent-modules` into Valkey so the UI and connected agents see newly published templates.

### How Updates Reach an Install

Sirius uses a two-layer delivery model:

1. **Container image updates (`latest` / pinned SemVer tags)**:
   - `docker-compose.yaml` defaults to `ghcr.io/siriusscan/sirius-engine:${IMAGE_TAG:-latest}` with `pull_policy: ${SIRIUS_IMAGE_PULL_POLICY:-always}`.
   - `docker-compose.prod.yaml` forces `pull_policy: always`.
   - `docker-stack.swarm.yaml` references `ghcr.io/siriusscan/sirius-engine:${IMAGE_TAG:-latest}`.
   - Every push to `SiriusScan/Sirius` `main` rebuilds and publishes `:latest` (amd64 + arm64).
   - Pulling new images delivers binary upgrades (`app-scanner`, `app-agent`, embedded Scribe runtime updates) and refreshes the baked `SIRIUS_NSE_COMMIT_SHA` fallback baseline.
2. **Runtime module channel**:
   - Once on an engine image that supports the runtime channel, new NSE scripts, Scribe modules, and agent templates are fetched over HTTPS directly from their module repositories without pulling or recreating containers.

### Sync Triggers and Intervals

- **Scanner (`sirius-scripts` — NSE scripts + Scribe modules)**:
  1. **Startup**: fetches `NSE_REPO_URL` at `NSE_REPO_REF` into `NSE_BASE_PATH` (unless `NSE_AUTO_UPDATE=false`) and syncs the catalog to Valkey.
  2. **Periodic**: repeats the fetch and catalog re-sync every `NSE_SYNC_INTERVAL` (default `1h`; `0` disables the periodic timer).
  3. **On-demand**: clicking **Sync modules now** in the UI sends `{"action":"sync_modules"}` over RabbitMQ `scan_control`; `app-scanner` fetches immediately and re-syncs the catalog.
- **Agent server (`sirius-agent-modules`)**:
  1. **Startup**: syncs agent templates when `app-agent` server initializes.
  2. **Periodic**: re-syncs every `AGENT_TEMPLATE_SYNC_INTERVAL` (default `1h`; `0` disables the periodic timer) when `AGENT_TEMPLATE_AUTO_SYNC=true`.
  3. **On-demand**: manual **Sync** action from the Agent Templates UI.

### Environment Variables

All seven variables are passed through to `sirius-engine` in `docker-compose.yaml`, `docker-compose.prod.yaml`, `docker-stack.swarm.yaml`, and documented in `.env.production.example` using `${VAR:-default}` defaults:

| Variable | Default | Type / Format | Effect |
| --- | --- | --- | --- |
| `NSE_REPO_URL` | `https://github.com/SiriusScan/sirius-scripts.git` | Git HTTPS URL | Repository containing NSE scripts, `defaults.json`, and `scribe/` modules. |
| `NSE_REPO_REF` | `main` | Git branch, tag, or commit SHA | Ref fetched by `app-scanner` on startup, periodic, and on-demand syncs. |
| `NSE_SYNC_INTERVAL` | `1h` | Go duration (`30m`, `1h`, `0`) | Interval between periodic scanner module checks. `0` disables periodic checks. |
| `NSE_AUTO_UPDATE` | `true` | Boolean (`true` / `false`) | Set to `false` to disable all scanner network fetches (air-gapped mode). |
| `NSE_BASE_PATH` | `/sirius-scripts` | Container filesystem path | Local checkout directory for `sirius-scripts` inside `sirius-engine`. |
| `AGENT_TEMPLATE_SYNC_INTERVAL` | `1h` | Go duration (`30m`, `1h`, `0`) | Interval between periodic agent template repository syncs. `0` disables periodic checks. |
| `AGENT_TEMPLATE_AUTO_SYNC` | `true` | Boolean (`true` / `false`) | Set to `false` to disable automatic agent template repository syncs. |

Leaving any variable unset preserves the defaults above.

### Default-Flagged Modules and Built-In Profiles

- **NSE**: `defaults.json` in `sirius-scripts` specifies script IDs that `app-scanner` merges into every built-in scan profile (such as `high-risk`) in addition to the profile's own scripts.
- **Scribe**: every module in `scribe/manifest.json` with `enabled_by_default: true` automatically executes in built-in profiles. Operators can also add specific Scribe modules to custom profiles using the `scribe:<id>` naming convention.
- **Custom profiles**: a custom profile runs exactly the entries it lists. To have it also run the default-flagged NSE scripts and Scribe modules (including ones published later), add the reserved entry `sirius:defaults` (the **Include Sirius default modules** toggle in the profile editor) or use the wildcard `*`. Profiles without either entry do not pick up newly published default modules.
- **Entry validation**: each entry is `*`, `sirius:defaults`, `scribe:<id>`, or a single NSE script name. Anything else (comma lists, boolean expressions, option-like strings) is rejected by the API on save and dropped with a warning by the scanner.
- **Resilience**: unknown script names referenced by a profile are logged and skipped instead of failing the scan.

### How Results Surface

- **NSE findings**: reported through the standard Nmap/NSE pipeline. Negated verdicts (checks explicitly reporting a target as not vulnerable) are no longer persisted as confirmed vulnerabilities.
- **Scribe findings**: stored under source `scribe`, preserving attribution alongside `nmap` and agent sources.
- **Result mapping**: for each module run on a target, `app-scanner` stores:

  | Module result | Stored record |
  | --- | --- |
  | One or more `findings` | One record per finding. The id is the finding id when it is a CVE id, otherwise `SCRIBE-<MODULE-ID>-<FINDING-ID>`. |
  | Verdict `"vulnerable"`, no findings | One record built from the manifest entry. The id is the first `cve` in the manifest entry, otherwise `SCRIBE-<MODULE-ID>`; severity comes from the manifest. |
  | Verdict `"unknown"`, no findings, flagged as a review candidate | One informational record with id `SIRIUS-REVIEW-<CVE>`, risk 0 and tag `patch-review`. |
  | Anything else (`"not_vulnerable"`, skipped, error, timeout) | Nothing. A module error never fails the scan. |

- **Patch review candidates**: some conditions cannot be confirmed over the network alone (for example, an unpatched build cannot be told apart from a backported vendor fix). A module result with verdict `"unknown"` is surfaced as a single informational `"patch review candidate"` record, rather than a confirmed vulnerability or a silent omission, when either the module sets `data.patch_review_candidate=true`, or the manifest entry has a `review` rule and the value at `review.path` in the module's result data is a number at or above `review.min` (with no `min`, the value must be `true`). The manifest rule lets the threshold be tuned in the module repository without changing the module or the scanner.

### Failure Behaviour

Module fetches are **fail-open to the last known good local checkout**:

- If the engine is offline, DNS/TLS fails, GitHub is unreachable, or the remote ref cannot be fetched, the scanner and agent server log the error and **keep the currently installed modules** (either the last successful runtime fetch or the image-baked `SIRIUS_NSE_COMMIT_SHA` baseline).
- Active and subsequent scans continue using the existing local modules without failing.
- When connectivity returns, the next periodic tick or manual **Sync modules now** refreshes the checkout and catalog.

### Security Considerations

- **Modules are executable code**: NSE Lua scripts, Scribe Lua modules, and agent templates execute inside `sirius-engine` during scans. Treat the module repository as a privileged supply-chain input.
- **Transport and source trust**: By default, the runtime channel fetches from the official `SiriusScan` repositories over HTTPS using system CA certificates.
- **Scribe sandboxing**: Scribe executes Lua modules with no `io` or `os` libraries, enforces CPU/memory/time execution budgets, validates module SHA-256 digests against `scribe/manifest.json`, and restricts target network I/O strictly to explicitly declared capabilities (`http.get`, `http.head`, `tcp.exchange`).
- **Operator change control**: Environments with strict change-management policies can:
  - Pin `NSE_REPO_REF` to a reviewed tag or commit SHA.
  - Mirror `SiriusScan/sirius-scripts` internally and set `NSE_REPO_URL`.
  - Set `NSE_AUTO_UPDATE=false` and `AGENT_TEMPLATE_AUTO_SYNC=false` so modules only change when a vetted container image is promoted.

## Troubleshooting

### FAQ

**Q: Do I need to mount a volume at `/sirius-scripts` in production?**
A: No. `sirius-engine` ships with a full Git checkout at `/sirius-scripts` owned by user `sirius`, and updates it in place at runtime. Volume-mounting `/sirius-scripts` is only used in `docker-compose.dev.yaml` for local module authoring.

**Q: What happens if my container restarts after a runtime sync?**
A: On container recreate, `/sirius-scripts` starts from the image-baked `SIRIUS_NSE_COMMIT_SHA` baseline and immediately fetches `NSE_REPO_REF` on startup (when `NSE_AUTO_UPDATE=true`).

**Q: Why did a Scribe check produce a "patch review candidate" record instead of a confirmed vulnerability?**
A: The module returned verdict `"unknown"` and flagged the target as a review candidate (through `data.patch_review_candidate=true` or the `review` rule in its manifest entry): the target matched exposure indicators that need local patch verification rather than a definitive remote confirmation.

### Command Reference

```bash
# Inspect effective module-channel env vars rendered by Compose
docker compose config | grep -E 'NSE_|AGENT_TEMPLATE_'

# Check current checked-out sirius-scripts commit inside running sirius-engine
docker exec sirius-engine git -C /sirius-scripts rev-parse --short HEAD

# Inspect scanner and agent module sync logs
docker compose logs --no-color sirius-engine | grep -Ei 'sync_modules|sirius-scripts|scribe|template.*sync'

# Verify RabbitMQ scan_control queue has active consumers
docker compose exec sirius-rabbitmq rabbitmqctl list_queues name consumers | grep scan_control
```

### Common Issues and Solutions

| Issue | Symptoms | Solution |
| --- | --- | --- |
| New module not appearing after publish | Catalog unchanged past `NSE_SYNC_INTERVAL` | Check `NSE_AUTO_UPDATE=true`, verify outbound HTTPS to `NSE_REPO_URL`, or click **Sync modules now** and check `sirius-engine` logs. |
| Older install ignores `NSE_*` variables | No runtime fetch logs; Scribe modules never run | Pull a current engine image: `docker compose pull && docker compose up -d`. |
| Unexpected outbound traffic in air-gapped network | Engine logs Git fetch attempts | Set `NSE_AUTO_UPDATE=false` and `AGENT_TEMPLATE_AUTO_SYNC=false` in `.env`, then run `docker compose up -d sirius-engine`. |
| Invalid duration error on startup | Sync timer fails to parse interval | Use valid Go duration strings (`30m`, `1h`, `24h`) or `0` to disable periodic sync. |

### Debugging Steps

1. Confirm effective environment variables inside the container: `docker exec sirius-engine env | grep -E '^(NSE_|AGENT_TEMPLATE_)'`.
2. Confirm `/sirius-scripts` is writable by user `sirius` and has valid Git metadata: `docker exec sirius-engine git -C /sirius-scripts status -sb`.
3. Confirm `scribe/manifest.json` and `defaults.json` exist in `/sirius-scripts` and inspect `sirius-engine` logs after clicking **Sync modules now**.

### Log Analysis

```bash
# Watch sync activity during startup or after clicking "Sync modules now"
docker compose logs -f sirius-engine | grep -Ei 'nse|scribe|sync_modules|template'
```

## Related Documentation

- `documentation/dev/architecture/README.engine-component-pinning.md` — Build-time component pins, including `SIRIUS_NSE_COMMIT_SHA` as the baked fallback baseline.
- `documentation/dev/operations/README.module-channel-release.md` — Ordered release checklist and verified pin surfaces for shipping module channel and Scribe updates.
- `documentation/dev/architecture/ARCHITECTURE.nse-repository-management.md` — Valkey source-of-truth boundaries between scanner, Valkey, API, and UI.
- `documentation/dev/architecture/README.docker-architecture.md` — Engine container architecture and service topology.

## LLM Context

- **Key Concepts**: Two-layer updates (image `:latest` pulls + runtime module channel); three module types (NSE scripts, embedded Scribe Lua modules, agent templates); `SIRIUS_NSE_COMMIT_SHA` as offline/fallback baseline; `defaults.json` and `scribe/manifest.json` `enabled_by_default` auto-enrollment into built-in profiles.
- **Technical Context**: Scribe is embedded in `app-scanner` as a Go module (`github.com/SiriusScan/scribe`), sandboxed without `io`/`os` and gated by capabilities (`http.get`, `http.head`, `tcp.exchange`). On-demand sync uses RabbitMQ `scan_control` `{"action":"sync_modules"}`.
- **Edge Cases**: Air-gapped installs (`NSE_AUTO_UPDATE=false`, `AGENT_TEMPLATE_AUTO_SYNC=false`); offline fetch failures retain current local modules; Scribe `"unknown"` + review candidate (`data.patch_review_candidate=true` or the manifest `review` rule) records one informational `"patch review candidate"`.
- **Integration Points**: `docker-compose.yaml`, `docker-compose.prod.yaml`, `docker-stack.swarm.yaml`, `.env.production.example`, `sirius-engine/Dockerfile`, Valkey catalog, RabbitMQ `scan_control`.

---

_This document follows the Sirius Documentation Standard. For questions about documentation structure, see `documentation/dev/ABOUT.documentation.md`._
