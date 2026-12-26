# Changelog

This file covers selected changes to Sirius Scan. See the [release archive](https://github.com/SiriusScan/Sirius/releases)
and [tag history](https://github.com/SiriusScan/Sirius/tags) for versions without individual entries, including v0.4.1.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.1] - Unreleased

### Added
- [Upgrade guide for v1.3.1](documentation/UPGRADE-v1.3.1.md) with tested steps from v1.2.10 and v1.3.0 and back to v1.3.0.
- The scan page shows what happened to every Scribe check the profile selected: with findings, passed, could not decide, did not finish, or did not run, with the reason in plain words. Scans without this data look as before.
- Runtime module update channel in `sirius-engine` for NSE scripts, Scribe modules (`SiriusScan/sirius-scripts`), and agent templates (`SiriusScan/sirius-agent-modules`) via startup sync, periodic intervals, and on-demand RabbitMQ `scan_control` `{"action":"sync_modules"}` triggers.
- Embedded Scribe detection module runtime (`github.com/SiriusScan/scribe`) linked into `app-scanner` for sandboxed, capability-gated Lua modules (`scribe/manifest.json`), storing confirmed findings under source `scribe`.
- Compose, Swarm, and `.env.production.example` passthrough for `NSE_REPO_URL`, `NSE_REPO_REF`, `NSE_SYNC_INTERVAL`, `NSE_AUTO_UPDATE`, `NSE_BASE_PATH`, `AGENT_TEMPLATE_SYNC_INTERVAL`, and `AGENT_TEMPLATE_AUTO_SYNC` with air-gapped opt-out support.
- Architecture and operator runbook documentation for the module channel (`documentation/dev/architecture/README.module-channel.md`) and release pin-bump checklist (`documentation/dev/operations/README.module-channel-release.md`).

### Changed
- PostgreSQL, Valkey and RabbitMQ ports bind to `127.0.0.1` by default. Set `SIRIUS_INFRA_BIND_ADDR` to publish them on another address.
- RabbitMQ uses a generated login instead of `guest`.
- The installer creates the agent gRPC TLS certificate and key.
- The UI login database is stored in the `ui_auth_data` volume, so a changed password survives a replaced container.
- The scan profile editor has one searchable checks picker for NSE scripts and Scribe modules, with module policy settings in the same place.
- The Restart button on the System Monitor page is removed because most requests never reached their container.
- `SIRIUS_NSE_COMMIT_SHA` in `sirius-engine/Dockerfile` now acts as the image-baked fallback/offline baseline rather than the only runtime source of scanner modules when `NSE_AUTO_UPDATE=true`.

### Fixed
- Dashboard counts load without connected agents, and a slow agent query no longer holds them back.
- The API answers 404 for unknown hosts. Host pages show stored ports, including IPv6 hosts and ports open on both TCP and UDP.
- Vulnerability details from the local catalog include the stored references again.
- System Logs opens without an error and shows the newest entries. The API reports an unavailable log store instead of returning sample lines.
- Agent templates keep every field when they are saved from the form, and older custom templates can be deleted.
- A scan with a failed or cancelled part is no longer shown as completed.
- RabbitMQ applies `RABBITMQ_DEFAULT_USER` and `RABBITMQ_DEFAULT_PASS` to existing data on every start and removes `guest`, so upgrades and changed passwords work without deleting the volume. The container is unhealthy until the login works.
- Valkey keeps the data of releases that saved it to `dump.rdb` only. Turning on append-only persistence no longer starts those volumes empty.
- Nmap starts in `sirius-engine` when an older Compose file does not grant `NET_ADMIN`.
- The installer is rebuilt on every run, keeps a `RABBITMQ_URL` for an external broker, keeps operator TLS files also with `--force`, and keeps `IMAGE_TAG` pins of v1.3.1 or later.
- The installer continues with a warning on file systems that do not store Unix modes or owners, and warns about an agent TLS certificate that is expired, about to expire or does not match its key.
- The `sirius-engine` healthcheck reports a stopped scanner process.
- The Swarm stack publishes the API and agent ports, keeps Valkey and RabbitMQ data in named volumes, and stops when a required value is missing.
- Newly published modules listed in `defaults.json` (NSE) or flagged `enabled_by_default` (`scribe/manifest.json`) now automatically run in built-in scan profiles (including `high-risk`).
- Unknown script names in scan profiles no longer fail scans.
- Negated NSE verdicts are no longer stored as confirmed vulnerability findings.

## Historical notes for v1.1.0 through v1.2.10

The following notes appear unchanged in every tag from [v1.1.0](https://github.com/SiriusScan/Sirius/blob/v1.1.0/CHANGELOG.md)
through [v1.2.10](https://github.com/SiriusScan/Sirius/blob/v1.2.10/CHANGELOG.md).
They do not identify which version introduced each change.

### Added
- Installer-first startup workflow under `installer/` with interactive and non-interactive configuration generation.
- Optional deployment hardening overlays: `docker-compose.secrets.yaml` and `docker-stack.swarm.yaml`.
- Architecture decision record documenting stateless root key auth model.

### Changed
- Installer startup now uses `docker-compose.installer.yaml` as the canonical entrypoint.
- Root compose and overlays now require security-critical startup variables (`SIRIUS_API_KEY`, `POSTGRES_PASSWORD`, `NEXTAUTH_SECRET`, `INITIAL_ADMIN_PASSWORD`).
- UI startup scripts enforce required auth/seed variables before migrations and seeding.
- API middleware now marks explicit auth mode (`infra_env` vs `valkey`) and uses constant-time root key comparison.
- Documentation updated for installer-first setup and stateless root-key lifecycle operations.

### Fixed
- UI production image build compatibility with stricter secret validation during build stage.
- Integration test expectation for protected API error handling under API-key middleware.

### Migration Notes
- Replace manual `.env` copying with installer:
  1. `docker compose -f docker-compose.installer.yaml run --rm sirius-installer`
  2. `docker compose up -d` (or include prod/dev overlays)
- Ensure these variables are present for startup:
  - `SIRIUS_API_KEY`
  - `POSTGRES_PASSWORD`
  - `NEXTAUTH_SECRET`
  - `INITIAL_ADMIN_PASSWORD`
- Existing `.env` values are preserved by default; use `docker compose -f docker-compose.installer.yaml run --rm sirius-installer --force` when rotating/re-generating secrets.

## [1.0.0] - 2026-02-17

### Added
- Production API key support across services, including new API key management endpoints and shared SDK updates.
- Expanded scanner, host, and vulnerability capabilities in both API and UI, including new workflows and richer data presentation.
- Security testing suite under `testing/security` to validate API surface, headers, auth pathways, and service protections.

### Changed
- CI/CD workflows were stabilized for release reliability, including improved build and integration behavior for pull requests.
- Docker deployment configuration was updated with production overrides and safer validation defaults for CI checks.
- Documentation coverage expanded significantly across architecture, operations, and scanner internals.

### Removed
- Legacy development artifacts and deprecated UI/router files used only for earlier prototyping phases.

### Fixed
- Multiple release-blocking issues in image publishing, dependency pinning, and integration test orchestration.
- Documentation linting script behavior in CI environments.

## [0.4.0] - 2025-10-11

### Added
- **System Monitoring Dashboard**: Complete real-time monitoring system with service health checks and centralized logging
- **Centralized Logging Infrastructure**: Valkey-based logging system with log submission, retrieval, and management APIs
- **Real-time Service Health Monitoring**: Comprehensive health checks for all microservices (UI, API, Engine, PostgreSQL, Valkey, RabbitMQ)
- **System Resource Monitoring**: Real container metrics collection with CPU, memory, disk, and network monitoring
- **Advanced Log Viewer**: TanStack Table-based log viewer with filtering, search, and real-time updates
- **System Monitor Binary**: Lightweight Go binary for collecting and reporting system metrics from each container
- **Log Retention Policies**: Automatic cleanup with configurable retention (24 hours for metrics, 7 days for logs)
- **Performance Optimization**: Efficient polling, pagination, and memory management for large datasets

### Enhanced
- **Container Build System**: Improved Docker builds with proper Go module management and production-ready configurations
- **API Health Endpoints**: Enhanced `/health` endpoint with comprehensive system health information
- **Frontend Performance**: Optimized React components with memoization and efficient state management
- **Error Handling**: Comprehensive error handling and retry logic throughout the monitoring system
- **User Experience**: Improved UI/UX with loading states, error indicators, and responsive design

### Fixed
- **Go Module Dependencies**: Resolved version conflicts between sirius-api, go-api, and app-scanner modules
- **Container Build Issues**: Fixed missing go.sum entries and production build configurations
- **RabbitMQ Connectivity**: Corrected health check patterns for reliable service monitoring
- **SSH Access Configuration**: Added proper SSH troubleshooting capability for demo deployments
- **CI/CD Pipeline**: Fixed GitHub Actions workflows for automated demo deployments

### Technical Improvements
- **Multi-stage Docker Builds**: Optimized container images with separate build and runtime stages
- **Production Go Modules**: Proper separation of development and production go.mod files
- **Automated Testing**: Enhanced container testing suite with health checks and integration tests
- **Infrastructure as Code**: Improved Terraform configurations with SSH access and proper networking
- **Documentation**: Comprehensive documentation for system monitoring features and troubleshooting

### Security
- **SSH Key Management**: Secure SSH access configuration for troubleshooting and maintenance
- **Container Security**: Improved container security with proper user permissions and minimal attack surface
- **Access Control**: Enhanced security group configurations with proper CIDR restrictions

## [0.3.2] - Previous Release

### Added
- Basic vulnerability scanning capabilities
- Docker-based deployment system
- Web-based user interface
- PostgreSQL database integration
- RabbitMQ message queue system
- Valkey caching layer

---

## Release Notes

### v0.4.0 - System Monitoring & Observability

This major release introduces comprehensive system monitoring and observability capabilities to SiriusScan. The new monitoring dashboard provides real-time insights into system health, performance metrics, and centralized logging.

**Key Features:**
- **Real-time Monitoring**: Live health checks and system metrics
- **Centralized Logging**: Unified log collection and management
- **Performance Tracking**: Container resource utilization monitoring
- **Troubleshooting Tools**: Enhanced debugging and diagnostic capabilities

**Breaking Changes:** None

**Migration Guide:** No migration required. The monitoring features are additive and don't affect existing functionality.

**Upgrade Instructions:**
1. Pull the latest changes: `git pull origin main`
2. Rebuild containers: `docker compose down && docker compose up -d --build`
3. Access the new monitoring dashboard at `/system-monitor`

**Known Issues:** None

**Contributors:** Development Team
