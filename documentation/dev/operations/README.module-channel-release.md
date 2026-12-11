---
title: "Module Channel & Scribe Release Checklist"
description: "Ordered maintainer checklist, verified pin surfaces, core-manifest updates, and Scribe release-evidence verification steps to ship the runtime module update channel and embedded Scribe runtime."
template: "TEMPLATE.documentation-standard"
version: "1.0.0"
last_updated: "2026-12-10"
author: "Sirius Team"
tags: ["release", "pinning", "module-channel", "scribe", "core-manifest", "operations"]
categories: ["operations", "deployment", "release-engineering"]
difficulty: "advanced"
prerequisites: ["git", "docker", "go", "jq"]
related_docs:
  - "../architecture/README.module-channel.md"
  - "../architecture/README.engine-component-pinning.md"
  - "../../dev-notes/SHA-AUDIT-2026-04.md"
dependencies:
  - "sirius-engine/Dockerfile"
  - ".github/workflows/ci.yml"
  - ".github/workflows/check-pin-consistency.yml"
  - "scripts/core-manifest/component_dependencies.json"
  - "scripts/core-manifest/agent_contracts.json"
  - "scripts/core-manifest/scribe_evidence.go"
  - "scripts/core-manifest/DEPLOYMENT.md"
  - "scripts/generate-core-manifest.sh"
  - "testing/fixtures/core-manifest/core-manifest.fixture.yaml"
llm_context: "high"
search_keywords:
  [
    "release checklist",
    "pin bump",
    "APP_SCANNER_COMMIT_SHA",
    "APP_AGENT_COMMIT_SHA",
    "SIRIUS_NSE_COMMIT_SHA",
    "component_dependencies.json",
    "agent_contracts.json",
    "scribe-evidence",
  ]
---

# Module Channel & Scribe Release Checklist

## Purpose

This checklist defines the exact ordered steps and verified repository pin surfaces required to ship the runtime module update channel and embedded Scribe runtime in `SiriusScan/Sirius`. Maintainers use it to execute the atomic pin-bump commit after upstream component PRs merge, keep `core-manifest` generation and CI guardrails green, and run the Scribe offline release-evidence checks.

## When to Use

- **Shipping the module-channel and Scribe integration**: Follow every phase in order once the component PRs in `app-scanner`, `app-agent`, and `sirius-scripts` have merged.
- **Preparing a follow-up engine pin bump**: Reference the verified pin-surface table and `core-manifest` constraints before opening a pin PR.
- **Evaluating Scribe release evidence**: Use the Scribe evidence section when running `go run . --mode scribe-evidence` against a release inventory and lineage receipt.
- **Avoid When**: You only need operator instructions for running or configuring Sirius; see `documentation/dev/architecture/README.module-channel.md`.

## How to Use

### Phase 1: Merge Upstream Component PRs and Capture Inputs

Merge component changes in dependency order and record the exact values below before editing `SiriusScan/Sirius`:

1. **`SiriusScan/scribe`** (if a new Go module version/commit is required by `app-scanner`):
   - Record `<TODO_SCRIBE_VERSION>` (Go module version or pseudo-version from `app-scanner/go.mod`) and `<TODO_SCRIBE_COMMIT_SHA>` (full 40-char SHA).
2. **`SiriusScan/app-scanner`** (runtime module fetch + `defaults.json` + embedded Scribe runtime + unknown-script & negated-verdict fixes):
   - Merge to `main` and record `<TODO_APP_SCANNER_COMMIT_SHA>` (full 40-char SHA).
   - From `app-scanner/go.mod` at that commit, record:
     - `go_api_version`: `<TODO_SCANNER_GO_API_VERSION>` and `go_api_commit`: `<TODO_SCANNER_GO_API_COMMIT_SHA>`
     - `pingpp_version`: `<TODO_SCANNER_PINGPP_VERSION>` and `pingpp_commit`: `<TODO_SCANNER_PINGPP_COMMIT_SHA>`
     - `github.com/SiriusScan/scribe`: `<TODO_SCRIBE_VERSION>` / `<TODO_SCRIBE_COMMIT_SHA>` (confirm no `replace` directive in `go.mod`).
3. **`SiriusScan/app-agent`** (periodic template repository sync with `AGENT_TEMPLATE_SYNC_INTERVAL` and `AGENT_TEMPLATE_AUTO_SYNC`):
   - Merge to `main` and record `<TODO_APP_AGENT_COMMIT_SHA>` (full 40-char SHA).
   - From `app-agent/go.mod` at that commit, record `go_api_version` (`<TODO_AGENT_GO_API_VERSION>`) and `go_api_commit` (`<TODO_AGENT_GO_API_COMMIT_SHA>`).
   - From `app-agent/enrollment/version.go` at that commit, record `ProtocolVersion` (`<TODO_AGENT_PROTOCOL_VERSION>`) and `AdmissionContractVersion` (`<TODO_AGENT_ADMISSION_VERSION>`).
4. **`SiriusScan/sirius-scripts`** (`defaults.json`, `scribe/manifest.json`, and baseline Scribe/NSE content):
   - Merge to `main` and record `<TODO_SIRIUS_NSE_COMMIT_SHA>` (full 40-char SHA).
5. **Parallel `SiriusScan/Sirius` PRs**:
   - Ensure the Compose/docs slice (this branch), `sirius-api/` slice, and `sirius-ui/` slice are merged to `main` (or rebase the pin-bump branch onto them).

### Phase 2: Apply the Atomic Pin-Bump Commit in `SiriusScan/Sirius`

Update every required pin surface in **one atomic commit/PR** (never use floating refs such as `main` or `HEAD`):

1. **`sirius-engine/Dockerfile`** (`lines 176-180`):
   - Line `177`: set `ARG APP_SCANNER_COMMIT_SHA=<TODO_APP_SCANNER_COMMIT_SHA>`
   - Line `179`: set `ARG SIRIUS_NSE_COMMIT_SHA=<TODO_SIRIUS_NSE_COMMIT_SHA>`
   - Line `180`: set `ARG APP_AGENT_COMMIT_SHA=<TODO_APP_AGENT_COMMIT_SHA>`
   - Do **not** add a separate `ARG SCRIBE_COMMIT_SHA`; Scribe is linked into `app-scanner` through `go.mod`/`go.sum` (just like `pingpp`). Optionally extend lines `193-204` to assert the linked `github.com/SiriusScan/scribe` version via `go list -mod=readonly` and `go version -m scanner`, mirroring the `pingpp` verification block at lines `199-203`.

2. **`.github/workflows/ci.yml`** (`lines 563-569`, `build-engine` job):
   - Line `564`: `APP_SCANNER_COMMIT_SHA=${{ env.APP_SCANNER_COMMIT_SHA || '<TODO_APP_SCANNER_COMMIT_SHA>' }}`
   - Line `566`: `SIRIUS_NSE_COMMIT_SHA=${{ env.SIRIUS_NSE_COMMIT_SHA || '<TODO_SIRIUS_NSE_COMMIT_SHA>' }}`
   - Line `567`: `APP_AGENT_COMMIT_SHA=${{ env.APP_AGENT_COMMIT_SHA || '<TODO_APP_AGENT_COMMIT_SHA>' }}`
   - Values must match `sirius-engine/Dockerfile` character-for-character.

3. **`scripts/core-manifest/component_dependencies.json`** (`lines 2-35`, `36-49`, `50-60`):
   - Under `"app-scanner"` (`lines 2-35`), add key `"<TODO_APP_SCANNER_COMMIT_SHA>"` with `"go_api_version"`, `"go_api_commit"`, `"pingpp_version"`, and `"pingpp_commit"`.
   - Under `"app-agent"` (`lines 36-49`), add key `"<TODO_APP_AGENT_COMMIT_SHA>"` with `"go_api_version"` and `"go_api_commit"`.
   - Under `"sdk_releases"` (`lines 50-60`), ensure any newly referenced `go-api` SemVer tag maps to its full 40-char commit SHA.
   - **Scribe module version tracking (schema coupling)**: See **Scribe Module Metadata Schema Note** under **What It Is** before adding `scribe_version` / `scribe_commit` keys, because `scripts/core-manifest/main.go:213` decodes `CoreManifest` with `DisallowUnknownFields()`.

4. **`scripts/core-manifest/agent_contracts.json`** (`lines 1-14`):
   - Add key `"<TODO_APP_AGENT_COMMIT_SHA>"` with `"agent_protocol": "<TODO_AGENT_PROTOCOL_VERSION>"` and `"agent_admission": "<TODO_AGENT_ADMISSION_VERSION>"`.
   - Required whenever `APP_AGENT_COMMIT_SHA` moves; `scripts/generate-core-manifest.sh:155`, `scripts/core-manifest/main.go:339-344`, and `scripts/core-manifest/verify-component-sources.sh:51-57` fail closed if the pinned agent SHA is missing.

5. **`testing/fixtures/core-manifest/core-manifest.fixture.yaml`** (`lines 44-54`, `60`, `62`, `63`):
   - Update `component_dependencies.app-scanner` (`lines 44-49`: `source_commit`, plus `go_api_version`, `go_api_commit`, `pingpp_version`, and `scribe_version` if schema extended).
   - Update `component_dependencies.app-agent` (`lines 50-54`: `source_commit`, plus `go_api_version`, `go_api_commit` if changed).
   - Update `component_pins.APP_SCANNER_COMMIT_SHA` (`line 60`), `SIRIUS_NSE_COMMIT_SHA` (`line 62`), and `APP_AGENT_COMMIT_SHA` (`line 63`) (and `PINGPP_COMMIT_SHA` at `line 64` or `contracts.agent_*` at `lines 27-28` if changed).
   - Note: if `pingpp_version` / `PINGPP_COMMIT_SHA` changed, also update the assertions at `scripts/test-core-manifest.sh:189-192`.

6. **`documentation/dev-notes/SHA-AUDIT-2026-04.md`** (append after `line 315`, before `## Risk register` at `line 317`):
   - Do not modify historical rows. Append a new dated follow-up section recording previous vs. new SHAs for `app-scanner`, `app-agent`, and `sirius-scripts`, linked upstream PRs, and the locked `go-api`, `pingpp`, and `scribe` module versions.

### Phase 3: Local Pre-PR Verification

Run all local checks from the repository root before opening the pin-bump PR:

```bash
# 1. Core-manifest generator, golden fixture diff, Go unit tests, signing & community-independence checks
bash scripts/test-core-manifest.sh

# 2. Core-manifest Go test suite (including scribe_evidence_test.go)
(cd scripts/core-manifest && go test -v ./...)

# 3. Verify compose configs still render cleanly
POSTGRES_PASSWORD=dummy NEXTAUTH_SECRET=dummy INITIAL_ADMIN_PASSWORD=dummy \
  DATABASE_URL=postgresql://postgres:dummy@sirius-postgres:5432/sirius \
  docker compose -f docker-compose.yaml -f docker-compose.prod.yaml config -q

# 4. Optional: local engine image build check
docker compose -f docker-compose.yaml -f docker-compose.build.yaml build --no-cache sirius-engine
```

Confirm CI passes on the PR:
- `Check engine pin consistency` (`.github/workflows/check-pin-consistency.yml`)
- `core-manifest-tests` and `community-independence`
- Multi-arch `build-engine` (amd64 + arm64) and `merge-engine` after merge to `main`

### Phase 4: Scribe Release-Evidence Review and Release Publication

After the pin-bump PR merges to `main` and CI produces a `core-build-inventory` artifact for the release commit:

1. Verify source-to-manifest provenance (requires `gh` auth to query component repos):
   ```bash
   bash scripts/core-manifest/verify-component-sources.sh /path/to/core-manifest.yaml .
   ```
2. Run offline Scribe evidence review against the release manifest, `core-build-inventory.json`, raw `sirius-engine` OCI index bytes (do not reformat JSON), and approved Scribe lineage receipt (see **Scribe Release-Evidence Requirements** below):
   ```bash
   cd scripts/core-manifest
   go run . --mode scribe-evidence \
     --schema-map schema_map.json \
     --dockerfile ../../sirius-engine/Dockerfile \
     --inventory /path/to/core-build-inventory.json \
     --engine-index /path/to/engine-index.json \
     --scribe-receipt /path/to/receipt.json \
     --scribe-receipt-sha256 sha256:<TODO_RECEIPT_SHA256> \
     --scribe-scope <TODO_WORKFLOW_SCOPE_ID> \
     --scribe-scope-sha256 <TODO_SCOPE_SHA256> \
     /path/to/core-manifest.yaml
   ```
3. Verify `ghcr.io/siriusscan/sirius-engine:latest` updated cleanly, or cut a SemVer tag and run `.github/workflows/publish-release-image-tags.yml` per `documentation/OPERATIONS.md`.
4. Smoke-test a live Compose stack: verify startup sync logs, click **Sync modules now**, confirm a newly added module runs in a built-in scan profile, and confirm `NSE_AUTO_UPDATE=false` disables outbound fetches.

## What It Is

### Verified Pin Surfaces Reference

Every pin surface below was verified against the repository at the time this checklist was authored:

| File & Lines | Pin(s) / Metadata Covered | Required Edit on Pin Bump |
| --- | --- | --- |
| `sirius-engine/Dockerfile:177,179,180` | `APP_SCANNER_COMMIT_SHA`, `SIRIUS_NSE_COMMIT_SHA`, `APP_AGENT_COMMIT_SHA` | **Edit** ARG defaults to full 40-char SHAs. No separate Scribe ARG. |
| `sirius-engine/Dockerfile:193-204` | `app-scanner` build & `pingpp` module lock verification | Optional: add matching `go list -mod=readonly` + `go version -m scanner` assertion for `github.com/SiriusScan/scribe`. |
| `.github/workflows/ci.yml:564,566,567` | `build-engine` fallback build-args | **Edit** fallback literals to match `sirius-engine/Dockerfile` exactly. |
| `.github/workflows/check-pin-consistency.yml:55,59-106,125-128` | Guardrail for `PINS`, SHA/tag shape, Dockerfile ↔ CI parity, `PINGPP_COMMIT_SHA` ban, inline `sed -i` ban | **No edit** (must pass in CI). |
| `scripts/core-manifest/component_dependencies.json:2-35,36-49,50-60` | `app-scanner` (`go_api_*`, `pingpp_*`), `app-agent` (`go_api_*`), `sdk_releases` | **Edit** to add new `app-scanner` and `app-agent` SHA entries (and `sdk_releases` if `go-api` changed). See Scribe schema note below. |
| `scripts/core-manifest/agent_contracts.json:1-14` | `APP_AGENT_COMMIT_SHA` → `agent_protocol`, `agent_admission` | **Edit** to add new `app-agent` SHA entry matching `enrollment/version.go`. |
| `scripts/generate-core-manifest.sh:47-55,152-183` | Reads Dockerfile pins, `schema_map.json`, `agent_contracts.json`, `component_dependencies.json` | **No edit** for SHA-only bump; **Edit** lines `165-183` if adding `scribe_version`/`scribe_commit` to `core-manifest.yaml`. |
| `scripts/core-manifest/main.go:80-85,213,314-365` | Strict JSON validator (`DisallowUnknownFields`) for `CoreManifest` | **No edit** for SHA-only bump; **Edit** together with `generate-core-manifest.sh` if adding Scribe dependency fields. |
| `scripts/core-manifest/verify-component-sources.sh:14-60` | Verifies `go.mod`, `pingpp`, and `agent_contracts` against GitHub | **No edit** for SHA-only bump; extend alongside `main.go` if verifying `github.com/SiriusScan/scribe` in `app-scanner/go.mod`. |
| `testing/fixtures/core-manifest/core-manifest.fixture.yaml:44-54,60,62,63` | Golden manifest fixture diffed by `scripts/test-core-manifest.sh:316-326` | **Edit** `component_dependencies` and `component_pins` to match the updated Dockerfile/maps. |
| `scripts/test-core-manifest.sh:189-192` | Asserts canonical scanner `pingpp_version` and `PINGPP_COMMIT_SHA` | **Edit** only if scanner's `pingpp` version changes (or extend if adding Scribe assertions). |
| `documentation/dev-notes/SHA-AUDIT-2026-04.md:315` | Append-only SHA audit log | **Append** dated follow-up section before `## Risk register` (`line 317`). |
| `sirius-ui/Dockerfile:57` | Legacy `ARG SIRIUS_NSE_COMMIT_SHA=main` (not checked by `check-pin-consistency.yml`) | Awareness only; UI reads NSE catalog from Valkey at runtime. Do not mix into engine pin PR unless intentionally cleaning up UI build. |

### Scribe Module Metadata Schema Note

`scripts/generate-core-manifest.sh:168-169` projects all keys from `component_dependencies.json`'s `app-scanner.<sha>` object (except `pingpp_commit`) directly into `core-manifest.yaml`'s `component_dependencies.app-scanner` object, and `scripts/core-manifest/main.go:213` validates `core-manifest.yaml` with `dec.DisallowUnknownFields()` against `ComponentDependency` (`main.go:80-85`, which currently has only `source_commit`, `go_api_version`, `go_api_commit`, and `pingpp_version`).

Therefore, when adding Scribe module provenance (`scribe_version` / `scribe_commit`) to `scripts/core-manifest/component_dependencies.json`, update these files in the **same PR**:

1. `scripts/core-manifest/component_dependencies.json` — add `scribe_version` and `scribe_commit` to the scanner entry.
2. `scripts/generate-core-manifest.sh` (`lines 165-183`) — strip/validate `scribe_commit` and `scribe_version` (mirroring the `pingpp_version`/`pingpp_commit` handling).
3. `scripts/core-manifest/main.go` (`lines 80-85`, `290-296`, `314-326`, `360-365`) — add `ScribeVersion` to `ComponentDependency` and validate it against `component_dependencies.json`.
4. `scripts/core-manifest/verify-component-sources.sh` (`lines 30-50`) — verify `github.com/SiriusScan/scribe` in `app-scanner/go.mod` has no `replace` directive and matches the pinned version/commit.
5. `testing/fixtures/core-manifest/core-manifest.fixture.yaml` and `scripts/test-core-manifest.sh` — update golden fixture and provenance tests.

If an urgent engine pin bump lands *before* extending the `CoreManifest` schema, record only the currently supported keys (`go_api_version`, `go_api_commit`, `pingpp_version`, `pingpp_commit`) in `component_dependencies.json` and document the Scribe module version in `documentation/dev-notes/SHA-AUDIT-2026-04.md` until the schema extension PR merges.

### Scribe Release-Evidence Requirements (`scribe_evidence.go` & `DEPLOYMENT.md`)

Once Scribe is linked into `app-scanner`, the offline evidence tool in `scripts/core-manifest/scribe_evidence.go` (documented in `scripts/core-manifest/DEPLOYMENT.md:26-71`) checks release alignment as follows:

- **Offline contract**: `--mode scribe-evidence` rejects `--verify-digests` (`scribe_evidence.go:150-152`) and requires `--inventory` and `--engine-index` (`153-155`), where `--engine-index` must be the exact raw OCI multi-platform index bytes matching `inventory.images.sirius-engine.digest` and binding distinct `linux/amd64` and `linux/arm64` image manifests (`224-271`).
- **Without a receipt (`legacy_baseline`)**: omitting `--scribe-receipt` returns `status: "legacy_baseline"`, `release_qualified: false`, and `pending: ["scribe_receipt_missing"]` (`195-204`).
- **With a candidate receipt (`scope_matches_core_pins`)**: requires all four pinned arguments (`--scribe-receipt`, `--scribe-receipt-sha256`, `--scribe-scope`, `--scribe-scope-sha256`, `205-207`) and enforces:
  1. Receipt file bytes match `--scribe-receipt-sha256` with no duplicate JSON keys (`274-279`).
  2. `schema_version == 1` and `policy == "scribe-json-v1"` (`284-286`).
  3. Exact release tuple match against `core-manifest.yaml` (`287-292`):
     - `release.sirius_commit == manifest.metadata.source.commit`
     - `release.scanner_commit == manifest.component_pins.APP_SCANNER_COMMIT_SHA`
     - `release.catalog_revision == manifest.component_pins.SIRIUS_NSE_COMMIT_SHA`
  4. Valid 40-char SHAs (`scanner_commit`, `catalog_revision`, `scribe_commit`, `reference_revision`), non-empty `scribe_version` and `reference_version`, valid SHA-256 digests (`catalog_sha256`, `fixture_manifest_sha256`), and distinct valid `scribe_producer` and `reference_producer` identities (`293-301`).
  5. `results_sha256` matches the compact JSON digest of `scopes` (`303-309`), and `release_qualified` agrees with all scopes and `unconfigured_records` (`315-335`).
  6. The selected `--scribe-scope` has no `unconfigured_records`, matches `--scribe-scope-sha256` over the sorted required cases + normalized inputs + release tuple (`336-348`, `395-422`), and passes `checkScribeScope` (`356-388`: `qualified: true`, `reference_kind: "legacy"`, every required case in `state: "match"` with zero `unknown`/`invalid`/`findings` and matching `"vulnerable"` or `"not_vulnerable"` completed verdicts from both candidate and reference producers).
- **Remaining pending gates**: even when a receipt passes (`status: "scope_matches_core_pins"`), the verifier currently outputs `release_qualified: false` with `pending: ["platform_scanner_binary_binding", "packaged_scribe_module_resolution", "effective_catalog_digest_verification"]` (`216-221`) until the image-to-binary provenance and publish-time checks tracked by `SiriusScan/Sirius#183` are wired in.

## Troubleshooting

### FAQ

**Q: Why did `scripts/test-core-manifest.sh` fail after I bumped `APP_AGENT_COMMIT_SHA`?**
A: `APP_AGENT_COMMIT_SHA` must be present in both `scripts/core-manifest/component_dependencies.json` and `scripts/core-manifest/agent_contracts.json`, and `testing/fixtures/core-manifest/core-manifest.fixture.yaml` must match the generated output.

**Q: Why did `validate-core-manifest.sh` reject a new `scribe_version` key in `component_dependencies.json`?**
A: `scripts/core-manifest/main.go` decodes `CoreManifest` with `DisallowUnknownFields()`. Extend `main.go`, `generate-core-manifest.sh`, and `verify-component-sources.sh` in the same PR as adding the field.

### Command Reference

```bash
# Run full core-manifest + fixture + community-independence test suite
bash scripts/test-core-manifest.sh

# Check pin parity locally using the same rules as check-pin-consistency.yml
grep -E '^ARG (GO_API|APP_SCANNER|APP_TERMINAL|SIRIUS_NSE|APP_AGENT|APP_SYSTEM_MONITOR|APP_ADMINISTRATOR)_COMMIT_SHA=' sirius-engine/Dockerfile
grep -E '(GO_API|APP_SCANNER|APP_TERMINAL|SIRIUS_NSE|APP_AGENT|APP_SYSTEM_MONITOR|APP_ADMINISTRATOR)_COMMIT_SHA=' .github/workflows/ci.yml
```

### Common Issues and Solutions

| Issue | Symptoms | Solution |
| --- | --- | --- |
| Pin drift error in CI | `check-pin-consistency.yml` fails with `drift: Dockerfile=... CI=...` | Align `sirius-engine/Dockerfile:176-180` and `.github/workflows/ci.yml:563-569`. |
| Golden fixture mismatch | `test-core-manifest.sh` fails with `generated manifest drifted from checked-in golden fixture` | Update `testing/fixtures/core-manifest/core-manifest.fixture.yaml` to match the new pins and dependency versions. |
| Missing agent contract mapping | `generate-core-manifest.sh` fails with `agent contract mapping missing for <sha>` | Add `<sha>` to `scripts/core-manifest/agent_contracts.json` using constants from `app-agent/enrollment/version.go`. |
| Scribe receipt tuple mismatch | `scribe-evidence` fails with `release commit, scanner commit or catalog revision differs` | Regenerate the lineage receipt against the exact `Sirius`, `APP_SCANNER_COMMIT_SHA`, and `SIRIUS_NSE_COMMIT_SHA` commits in `core-manifest.yaml`. |

### Debugging Steps

1. Inspect `git diff sirius-engine/Dockerfile .github/workflows/ci.yml` to verify all bumped SHAs are 40-char lowercase hex and identical across both files.
2. Run `bash scripts/test-core-manifest.sh` and inspect any golden-fixture diff printed before exit.
3. Run `(cd scripts/core-manifest && go test -v ./...)` to confirm manifest and Scribe evidence unit tests pass.

### Log Analysis

```bash
# Inspect exact pin lines across Dockerfile, CI, and fixture
grep -nE 'APP_SCANNER_COMMIT_SHA|APP_AGENT_COMMIT_SHA|SIRIUS_NSE_COMMIT_SHA' \
  sirius-engine/Dockerfile .github/workflows/ci.yml testing/fixtures/core-manifest/core-manifest.fixture.yaml
```

## Related Documentation

- `documentation/dev/architecture/README.module-channel.md` — Architecture, env vars, security notes, and operator runbook for the runtime module channel and Scribe runtime.
- `documentation/dev/architecture/README.engine-component-pinning.md` — Authoritative engine pin policy and dispatch rules.
- `scripts/core-manifest/DEPLOYMENT.md` — Deployment metadata contract and offline Scribe evidence review commands.
- `documentation/dev-notes/SHA-AUDIT-2026-04.md` — Append-only historical SHA audit log.
- `documentation/OPERATIONS.md` — Gated Community release train and GHCR publication runbook.

## LLM Context

- **Key Concepts**: Atomic pin-bump workflow across Dockerfile, CI fallbacks, `component_dependencies.json`, `agent_contracts.json`, golden manifest fixture, and `SHA-AUDIT-2026-04.md`; offline Scribe lineage receipt verification (`scribe-json-v1`).
- **Technical Context**: Scribe is linked as a Go library in `app-scanner/go.mod` (no Dockerfile ARG); `CoreManifest` JSON validation uses `DisallowUnknownFields()`, coupling new dependency fields across `generate-core-manifest.sh`, `main.go`, `verify-component-sources.sh`, and the golden fixture.
- **Edge Cases**: `agent_contracts.json` is mandatory for every `APP_AGENT_COMMIT_SHA` bump; `scribe-evidence` requires raw unmodified OCI index bytes and currently leaves `release_qualified: false` pending Issue #183 checks.
- **Integration Points**: `sirius-engine/Dockerfile`, `.github/workflows/ci.yml`, `.github/workflows/check-pin-consistency.yml`, `scripts/core-manifest/`, `testing/fixtures/core-manifest/`.

---

_This document follows the Sirius Documentation Standard. For questions about documentation structure, see `documentation/dev/ABOUT.documentation.md`._
