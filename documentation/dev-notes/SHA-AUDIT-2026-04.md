---

## title: "Engine Submodule SHA Audit — April 2026"
description: "Pre-overhaul audit of every component pin baked into sirius-engine, with proposed canonical SHAs and per-repo work to land first."
template: "TEMPLATE.documentation-standard"
llm_context: "high"
categories: ["development", "architecture", "operations"]
tags: ["docker", "submodules", "pinning", "release-engineering"]
related_docs:
  - "README.engine-component-pinning.md"
  - "../dev/architecture/README.docker-architecture.md"
  - "../dev/README.development.md"

# Engine Submodule SHA Audit — April 2026

This document records the state of every external component baked into the
`sirius-engine` image at the time the engine pin reconciliation work was
planned, the proposed new pins, and any per-repo work that must land before
each pin can be moved.

> **Status:** Decision document for the *Engine Pin Reconciliation, sed Removal,
> Dev-Mode Overhaul* effort. Do not edit historical fields once a pin moves;
> add follow-up rows instead.

## Authoritative pin surfaces


| Surface              | File                                                                     | Role                                                                |
| -------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Image build defaults | `sirius-engine/Dockerfile`                                               | Authoritative SHAs for local and release builds                     |
| CI fallback args     | `.github/workflows/ci.yml` (`build-engine`, `build-api`)                 | Used when the workflow doesn't pass `env.*_COMMIT_SHA`              |
| Repository dispatch  | `.github/workflows/ci.yml` (`workflow_dispatch` + `repository_dispatch`) | Lets minor-projects bump `env.*_COMMIT_SHA` after their own release |


All three surfaces must agree. The `check-pin-consistency.yml` guardrail
(Phase 5 of the overhaul) enforces this going forward.

## Component matrix

For each component below:

- **Current pin** is what the Dockerfile bakes into the image today.
- **Local HEAD** is the SHA of the local clone at audit time.
- **CI fallback** is the literal in `.github/workflows/ci.yml`.
- **Proposed pin** is the SHA we will move to in Phase 3, *after* any
prerequisite work in Phases 1–2 lands.

### `app-agent` (`SiriusScan/app-agent`)


| Field                        | Value                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Current Dockerfile pin       | `50b405a`                                                                                                                             |
| CI fallback (`build-engine`) | `50b405a`                                                                                                                             |
| Local HEAD (`origin/main`)   | `d2e1a78`                                                                                                                             |
| Distance pin → HEAD          | 12 commits                                                                                                                            |
| Uncommitted at audit         | 19 modified, 10 untracked (file_search fix + in-flight `family/sirius` work)                                                          |
| Proposed pin                 | New SHA produced by Phase 1a commit (`fix(template): use modules.IsKnownDetectionType for validation`), expected on `main` after push |


**Why it must move:** the running engine is failing template validation for
the new `file_search` detection type because the pinned SHA predates both
the `file_search` module and the `internal/modules/detection_types.go`
single-source-of-truth introduced for this overhaul.

**Prerequisite work (Phase 1a):**

- Stage and commit *only* the file_search drift fix:
  - `internal/modules/detection_types.go` (new)
  - `internal/modules/detection_types_registry_test.go` (new)
  - `internal/template/valkey/storage.go` (refactor to call
  `modules.IsKnownDetectionType`)
- Push to `origin/main`. The new SHA becomes `APP_AGENT_COMMIT_SHA`.
- The remaining ~26 uncommitted files (`internal/family/sirius/`*,
`cmd/sirius-connector`, `cmd/sirius-scan-template`,
`cmd/sirius-scan-inventory`, `internal/agent/sync_adapter.go`, the
command/registry refactor, etc.) are unrelated in-flight work and stay
uncommitted; they will be landed separately and pinned in a later cycle.

### `app-scanner` (`SiriusScan/app-scanner`)


| Field                        | Value                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| Current Dockerfile pin       | `5213ec4`                                                                             |
| CI fallback (`build-engine`) | `4a47f73` (older, drift)                                                              |
| Local HEAD (`origin/main`)   | `5213ec4`                                                                             |
| Distance pin → HEAD          | 0 commits                                                                             |
| Uncommitted at audit         | 0                                                                                     |
| Proposed pin                 | New SHA produced by Phase 2 commit (sed → real source), expected on `main` after push |


**Why it must move:** the Dockerfile applies nine inline `sed` patches to
`internal/scan/manager.go` during the build (lines 181–189). These need to
be encoded as real source so the build is reproducible from `git` alone.

**Drift to fix in CI:** the `build-engine` job still falls back to
`APP_SCANNER_COMMIT_SHA=4a47f73`, an *older* SHA than the Dockerfile pin.
Phase 3b aligns the CI fallback with the Dockerfile.

**Prerequisite work (Phase 2):**

- Encode all nine sed effects directly in `internal/scan/manager.go`:
  - Insert the `if updateErr := sm.scanUpdater.Update(...) { ... }` block
  after the existing `LogScanError` call at line 386 in the
  `template_not_found` branch.
  - Replace the first `if ctx.Err() != nil {` with `if false && ctx.Err() != nil {`
  (this is the existing semantic; a follow-up should remove the dead branch
  entirely once we understand why it was disabled).
  - Replace the `return fmt.Errorf("failed to submit host data with source attribution: %w", err)` with a `slog.Warn` continuation.
- Verify with `go build ./...` and the existing scanner tests.
- Push to `origin/main`. The new SHA becomes `APP_SCANNER_COMMIT_SHA`.

### `app-terminal` (`SiriusScan/app-terminal`)


| Field                        | Value                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| Current Dockerfile pin       | `main` (floating!)                                                                                 |
| CI fallback (`build-engine`) | `main` (floating!)                                                                                 |
| Local HEAD (`origin/main`)   | `9ddd654`                                                                                          |
| Distance pin → HEAD          | n/a (floating)                                                                                     |
| Uncommitted at audit         | 3 (cosmetic refactors in `cmd/main.go`, `internal/queue/queue.go`, `internal/terminal/manager.go`) |
| Proposed pin                 | `9ddd654`                                                                                          |


**Why it must move:** floating `main` pins make builds non-reproducible.
Pinning to the current HEAD lets us bump deliberately.

**Prerequisite work (Phase 1b):** none for the pin itself. The 3 uncommitted
files are local style edits and stay out of this cycle.

### `sirius-nse` (`SiriusScan/sirius-nse`)


| Field                        | Value                                        |
| ---------------------------- | -------------------------------------------- |
| Current Dockerfile pin       | `main` (floating!)                           |
| CI fallback (`build-engine`) | `main` (floating!)                           |
| Local HEAD (`origin/main`)   | `a58e8c5`                                    |
| Distance pin → HEAD          | n/a (floating)                               |
| Uncommitted at audit         | 1 (untracked `scripts/script.db` cache file) |
| Proposed pin                 | `a58e8c5`                                    |


**Why it must move:** floating `main`. NSE manifest content directly affects
scanner behavior; non-deterministic builds are unacceptable.

### `pingpp` (`SiriusScan/pingpp`)


| Field                        | Value                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| Current Dockerfile pin       | `master` (floating!)                                                                         |
| CI fallback (`build-engine`) | **missing entirely** (CI does not pass a value, so the Dockerfile default is the only floor) |
| Local HEAD (`origin/master`) | `9508a16`                                                                                    |
| Distance pin → HEAD          | n/a (floating)                                                                               |
| Uncommitted at audit         | 0                                                                                            |
| Proposed pin                 | `9508a16`                                                                                    |


**Why it must move:** floating `master` plus a missing CI arg means a
`pingpp` change can land in the engine image with no signal at the
Sirius repo. Phase 3a/3b adds the explicit pin and the CI arg.

#### November 24, 2026 scanner packaging cutover

The engine pins scanner `b75527622ed8fc8d05e1973eb94f458e207fca3e`. That revision selects
`github.com/SiriusScan/pingpp@v0.0.0-20261125012228-a6e4289ccaf4` from source
`a6e4289ccaf46421257f418d3f4a8b30c76d863b`. The engine build resolves the same module as standalone
scanner CI. The release manifest keeps the compatible
`PINGPP_COMMIT_SHA` field and reads it from the scanner dependency
mapping for this and later canonical scanner revisions.

### `go-api` (`SiriusScan/go-api`)


| Field                        | Value                                   |
| ---------------------------- | --------------------------------------- |
| Current Dockerfile pin       | `v0.0.17` (tag)                         |
| CI fallback (`build-engine`) | `v0.0.14` (older tag)                   |
| CI fallback (`build-api`)    | `v0.0.15` (different older tag)         |
| Local HEAD (`origin/main`)   | `3cf1719` (= `v0.0.17`)                 |
| Distance pin → HEAD          | 0 commits                               |
| Uncommitted at audit         | 1 (`README.md` doc edits)               |
| Proposed pin                 | `v0.0.17` (no change — only realign CI) |


**Why it must move:** the CI fallbacks are outdated *and* disagree between
the engine and api jobs. Phase 3b realigns both to `v0.0.17`. Tag pins are
preferred for `go-api` because it is also consumed as a library by other
Sirius services.

## Summary table


| Component      | Current pin | Proposed pin | Floating?    | New commit needed first?              |
| -------------- | ----------- | ------------ | ------------ | ------------------------------------- |
| `app-agent`    | `50b405a`   | `7a22039`    | No           | **Yes (Phase 1a + procyon excision)** |
| `app-scanner`  | `5213ec4`   | `cd3943c`    | No           | **Yes (Phase 2 + Phase 4 .air.toml)** |
| `app-terminal` | `main`      | `5745e43`    | **Yes → No** | **Yes (.air.toml + slog refactor)**   |
| `sirius-nse`   | `main`      | `a58e8c5`    | **Yes → No** | No                                    |
| `pingpp`       | `master`    | `9508a16`    | **Yes → No** | No                                    |
| `go-api`       | `v0.0.17`   | `v0.0.17`    | No           | No (CI realign only)                  |


### April 2026 follow-up: procyon excision

After the initial overhaul shipped, the in-flight `family/sirius` work in
`app-agent` was retooled to drop the procyon plugin layer entirely
(`hashicorp/go-plugin` + `hashicorp/go-hclog` + the `replace github.com/SiriusScan/procyon => ../../procyon` directive that blocked CI).
The pure-Go runtime under `internal/family/sirius/` (connector runner,
contract, runtime, bootstrap) is preserved and is what `cmd/agent` and
`cmd/server` now spin up. New `app-agent` SHA: `7a22039` — see commit
"refactor(agent): consolidate sirius runtime; drop procyon plugin layer".

`app-terminal` advanced from `9ddd654` to `5745e43` to publish the
`.air.toml` hot-reload config + the slog logging refactor that the engine
dev-mode workflow already assumed.

**Published:** 2026-04-22. The combined engine GHCR push landed in Sirius
commit `37235a4` (CI run `24793795066`). The multi-arch
`ghcr.io/siriusscan/sirius-engine:latest` manifest now resolves to digest
`sha256:682a81f8…dfdc99` and embeds `app-agent@7a22039` plus
`app-terminal@5745e43`. The pre-existing `Public Stack Contract` job
failure (`open .env: permission denied`) is unrelated to engine pinning
and tracked separately; it has failed on the last four `main` pushes
without affecting the engine/UI/API/infra image publish steps.

With procyon out of `app-agent/go.mod`, the upstream CI blocker that
forced the `replace` directive workaround is gone. Future `app-agent`
SHA bumps no longer require the local `procyon/` working tree to exist.

> The `app-scanner` pin landed at `cd3943c` rather than the earlier
> `ca1ef2f` (Phase 2 sed→source rewrite) because Phase 4's
> dev-mode overhaul required a follow-up commit to its `.air.toml`
> (CGO + send_interrupt + include_dir documentation). Both commits
> are part of the same overhaul and ship together.

### July 2026 follow-up: public API Module contract

| Component | Previous pin | New pin | Reason |
| --- | --- | --- | --- |
| `go-api` | `c7c42d4444c8637140ab0e29743184fface5b12f` | `ebd42f4239ec2d0c99e3e7c463a5fc181f57737f` | Add and harden the public v1 compile-time Module contract required for Community/Pro composition. |

The new pin contains `4f48af4` (Module interface, RouteSetter adapter, registry,
Community ordering, capability hook) and `ebd42f4` (atomic registration,
nil/typed-nil rejection, single-mount lifecycle, defensive inventory, and
order/duplicate-preserving route inspection). Sirius consumes the matching immutable
pseudo-version in `sirius-api/go.mod` and uses the full SHA in API/engine Dockerfiles,
Compose, CI fallbacks, and the core schema map.

Validation for the bump includes `go test -race ./sirius/module`, the real Community
route-inventory and extension-registration contract, API runner image construction,
pin-consistency checks, core-manifest tests, Community-independence scanning, and the
Sirius integration test.

### November 24 bug hunt component pins

| Component | Previous | Selected | Reason |
| --- | --- | --- | --- |
| app-scanner | `15e25fb` | `cbf4535` | Resolve the template once per admitted job and preserve the effective selection for each host. |
| app-agent | `227f3f8` | `9df3f87` | Provide offline repository validation for content CI. The packaged agent and server retain their existing protocol and admission contracts. |
| go-api | `2ceb095` | `eec099d` | Serialize core schema migrations, expose a read-only startup check, and support scoped host history. Sirius API uses SDK `v0.0.33`, which matches the core migrator and engine source pins. |

The scanner still uses Go SDK v0.0.26 and the agent uses v0.0.24 at these revisions.

### November 24 follow-up for report history and PostgreSQL credentials

The API module locks, one-shot migrator and engine SDK source use go-api
`v0.0.38` at `18f26a4cacb098975791be91d13f2a88eca546b1`. The release adds
core migration `012_scan_history_journal` for the host journal index
and preserves password characters when the API and migrator connect to
PostgreSQL. The scanner and agent retain the SDK versions selected by
their own module locks. The packaged terminal uses this SDK source via
`../go-api`. Its standalone CI checks a v0.0.36 sibling checkout.
[Standalone terminal CI](https://github.com/SiriusScan/app-terminal/pull/5)

### November 24 follow-up for template repository imports

The packaged engine advances app-agent from `9df3f87a9f59e0fdb1f6237e46ca67b90b185378` to
`34d8dee3abb733f9b9b291867c13d2bbe12a6a90` after [app-agent #18](https://github.com/SiriusScan/app-agent/pull/18).
The engine checks the complete repository before updating catalog records and
publishes each standard template with a Valkey ownership check. The official
module manifests passed offline validation on Linux and Windows before the
engine pin advanced.

The agent uses Go SDK `v0.0.24`, protocol `1.0.0`, and admission contract `1.0.0` at this pin.

### November 24 follow-up for resource observations

The six monitor-bearing Sirius images advance `app-system-monitor` from the
previous engine pin `d4780cff46c98d6d030d03a4c73a40a78c7895ae` to
`abbeea729b909a239a376806f5b3541bc3b585bc`. The collector retains its
five-second sample interval and expires each key after 60 seconds. Version 2
observations encode unsupported measurements as JSON null and retain measured
zero. The Dockerfile defaults, CI fallback arguments and core manifest fixture
use the same SHA. [Upstream collector update](https://github.com/SiriusScan/app-system-monitor/pull/4)

### November 24 follow-up for terminal output capture

The engine advances `app-terminal` from `5745e43ca1f2ad3936a02a51cc77bfcf33ee95c1` to
`55d76dc405e6c2d49ae39222705d5fa24a4343c0` after [app-terminal #4](https://github.com/SiriusScan/app-terminal/pull/4).
The worker caps captured stdout and stderr at 64 KiB each, continues draining
overflow, and marks truncated replies in the existing text format. The
Dockerfile, CI fallback, and Core manifest fixture use the same revision.

### November 24 follow-up for network inventory report status

The engine advances app-scanner from `cb294ea1616619b458fe9352b49e525aa4299e01` to
`f8dc73f16a62e4d218521cdec4aabecfeb70bd5a` after [app-scanner #26](https://github.com/SiriusScan/app-scanner/pull/26).
The worker records a version 1 summary of accepted, rejected and unconfirmed
inventory submissions as part of the network scan state. The deployment
retains the scanner's Go SDK v0.0.36 and pingpp module locks. Core projects the
summary in the scanner dashboard, exports and REST status.

### December 11 follow-up for the Wave 2 scanner and Scribe modules

The engine advances `app-scanner` from `68fbaa435b2b99af8f52883793819b952f48002f`
to `8ee6ea1635e80778688eb9fdce7c65388874e06a`. The scanner embeds
`github.com/SiriusScan/scribe v1.143.0` with 32 registered capabilities and zero
`SIRIUS-REVIEW` paths. Its module locks select `go-api v0.0.39` at
`7ceec67b623b064b1bb7bf7ad61a5bca88ff6d60` and
`pingpp v0.0.0-20261212013259-dfde490ccca2` at `dfde490ccca213f4a351894f0b227a075517bc7a`.

The engine also advances `sirius-scripts` (`SIRIUS_NSE_COMMIT_SHA`) from
`b4a6590d9c6c8ba0b9ca2f55bf2550f52c4a162c` to `6a8958ec2deab83b0b6209e4a54e6e26f527af5a`,
with 45 published Scribe modules and the changes from `#83` and `#85` preserved.
The engine's `GO_API_COMMIT_SHA` and `sirius-api` remain on `go-api v0.0.38`
at `18f26a4cacb098975791be91d13f2a88eca546b1`.

### December 12 follow-up for the Scribe catalog

The engine advances `sirius-scripts` (`SIRIUS_NSE_COMMIT_SHA`) from
`6a8958ec2deab83b0b6209e4a54e6e26f527af5a` to `d282a5e8c92c41b8fcce27eb036746a4bf342a9c`
after [sirius-scripts #88](https://github.com/SiriusScan/sirius-scripts/pull/88).
This catalog-only update adds a close-delimited TRACE empty-body guard
(`[TRACE-parser]` regression suite: 62/62) and renames a local variable in
`http-container-release` (45/45 dual-CLI checks; 12/12 byte-identical recompositions).
Upstream verification against the unchanged `app-scanner` pin
`8ee6ea1635e80778688eb9fdce7c65388874e06a` passed `TestPublishedCoreCatalog`
with `-race` (45/45) and 7/7 live hex loopbacks. SDK pins remain unchanged.

### December 2026 hardening follow-up (`v1.3.1`)

All component pins, utility binary pins across all six Dockerfiles, `sirius-api/go.mod(.prod)`, `docker-compose.build.yaml`, core manifest metadata, and `.github/workflows/ci.yml` fallbacks are synchronized to the following immutable revisions:

| Component | Pin / Version | Commit SHA | Notes |
| --- | --- | --- | --- |
| `go-api` | `v0.0.39` | `7ceec67b623b064b1bb7bf7ad61a5bca88ff6d60` | Used by `sirius-api` (`go.mod` / `go.mod.prod`), `sirius-migrate`, `app-scanner`, and `app-terminal` sibling checkout. |
| `app-scanner` | pinned SHA | `8ee6ea1635e80778688eb9fdce7c65388874e06a` | Locks `go-api v0.0.39`, `pingpp v0.0.0-20261212013259-dfde490ccca2` (`dfde490ccca213f4a351894f0b227a075517bc7a`), and `scribe v1.143.0`, all verified via `go version -m scanner` in `sirius-engine/Dockerfile`. |
| `app-terminal` | pinned SHA | `bd77d90025015b674ca9478a5773615c96c8d3ea` | Built with `GOWORK=off -mod=readonly` and clean `go.mod`/`go.sum` guard. |
| `sirius-scripts` (`SIRIUS_NSE_COMMIT_SHA`) | pinned SHA | `d282a5e8c92c41b8fcce27eb036746a4bf342a9c` | Curated NSE and Scribe module repository. |
| `app-agent` | pinned SHA | `33730853e8a3767eecfef1022692e289ce1307de` | Retains `go-api v0.0.24`, protocol `1.0.0`, admission `1.0.0`; built with `GOWORK=off -mod=readonly`. |
| `app-system-monitor` | pinned SHA | `e1da594571c1282eafd2e4fb6c1fdb671fc497d9` | Synchronized across all 6 Dockerfiles and all 4 CI build jobs (`build-ui`, `build-api`, `build-engine`, `build-infra`). |
| `app-administrator` | pinned SHA | `b156de9ebfa79f74c776187ac29f1016e5397a80` | Now explicitly checked out and enforced across `sirius-engine`, `sirius-api`, `sirius-ui` Dockerfiles and CI build jobs. |

The scanner and `sirius-scripts` pins keep the newer revisions already on `main`
(the `Wave 2` and `Scribe catalog` follow-ups above). The engine's `GO_API_COMMIT_SHA`
and `sirius-api` move from `v0.0.38` to `v0.0.39`, which is the version the scanner
already locks. `go-api v0.0.40` stays out: it adds migration 013, which has no down
migration.

## Risk register

- `**app-scanner` sed → source rewrite (Phase 2)** is the highest-risk
change. The current `sed` block is fragile and the source it patches has
drifted since the patches were authored; we may discover the patches no
longer apply cleanly. Mitigation: hold the old `sed` block in a draft
branch until the rewritten source has run a real scan.
- `**app-agent` partial commit (Phase 1a)** intentionally leaves the
in-flight `family/sirius` worktree untouched. We must double-check `git diff --staged` before committing to avoid accidentally pulling in the
refactored `internal/server/server.go`, `internal/agent/agent.go`, etc.
- **CI fallback realignment (Phase 3b)** changes the floor for builds that
*don't* override `env.*_COMMIT_SHA`. Any in-flight workflow run that
relied on the old floats will need a re-run, but this is desirable.

## Open questions deferred to a later cycle

- Should the in-flight `internal/family/sirius/`* work in `app-agent`
become its own minor-version release (`v1.2.0`)? Tracked in the
`app-agent` repo, not in this overhaul.
- Should we move all engine submodules to tagged releases (matching
`go-api`'s pattern)? Probably yes; this overhaul does not enforce it
but the new `check-pin-consistency.yml` guardrail (Phase 5) makes it
easier to adopt later by failing on floating `main`/`master` refs.
- The two unreviewed sed patches (`if ctx.Err() != nil` short-circuit and
the `failed to submit host data with source attribution` warning) need
follow-up to understand the original motivation. Today we are only
preserving the existing semantic, not endorsing it.