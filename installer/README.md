# Sirius Installer

`sirius-installer` is the first-run setup utility for Sirius startup, secrets, and agent gRPC TLS configuration.

## What it does

- Reads template values from `.env.production.example`
- Merges with existing `.env` values (idempotent by default; interactive re-runs seed defaults from `.env` so custom URLs are preserved)
- Generates missing or placeholder required secrets:
  - `SIRIUS_API_KEY` (written to `./secrets/sirius_api_key.txt`, mounted at `/run/secrets/sirius_api_key`)
  - `POSTGRES_PASSWORD`
  - `RABBITMQ_DEFAULT_USER` (defaults to `sirius`) and `RABBITMQ_DEFAULT_PASS`
  - `NEXTAUTH_SECRET`
  - `INITIAL_ADMIN_PASSWORD` (login username: `admin`)
- Builds URL-encoded `DATABASE_URL` and `RABBITMQ_URL` from individual credentials
  - `DATABASE_URL` is rebuilt whenever `POSTGRES_PASSWORD` is generated
  - `RABBITMQ_URL` follows the login of the bundled broker: `guest` is replaced and a changed password is taken over. Host, port, virtual host and options stay as they are
  - A `RABBITMQ_URL` that points to any host other than `sirius-rabbitmq` is never changed
- Keeps the exact text of every existing `.env` value it does not change, including quotes and `${NAME}` references
- Keeps an `IMAGE_TAG` you set, unless it names a release older than v1.3.1. These Compose files need newer images, so an older pin is cleared and reported
- Automatically aligns `CORS_ALLOWED_ORIGINS` with `NEXTAUTH_URL` (keeping `http://localhost:3000` by default)
- Escapes `$` as `$$` in `.env` so Docker Compose passes literal `$` characters in passwords safely
- Auto-provisions a self-signed X.509 v3 agent gRPC TLS certificate (`./secrets/grpc-server.crt`, ECDSA P-256, 825 days) and PKCS#8 private key (`./secrets/grpc-server.key`) when absent (skipped when `GRPC_TLS_CERT_HOST_PATH` or `GRPC_TLS_KEY_HOST_PATH` names another file, also if the installer cannot see that file from its container)
- Warns and continues when the file system does not store Unix modes or owners, for example a Windows drive in WSL or an SMB share. A secret that the containers could not read otherwise then gets mode `0644`
- Restores host workspace ownership when run as root in Docker:
  - `.env` is owned by the host workspace UID:GID with mode `0600`
  - `./secrets/` (`0750`), `sirius_api_key.txt` (`0640`), `grpc-server.key` (`0640`), and `grpc-server.crt` (`0644`) are owned by `hostUID:1001` so the host user manages them and all non-root Sirius containers (UID/GID `1001`) can read them with zero world access to private keys
- Supports interactive and non-interactive modes, `--force` regeneration, and `--no-print-secrets`

## Recommended usage from repository root

Use the installer Compose entrypoint (preferred):

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer
```

The Compose file builds the installer from your checkout on every run, so an image from an earlier release is never reused. See [Upgrading to v1.3.1](../documentation/UPGRADE-v1.3.1.md) for upgrades.

## Local usage

```bash
cd installer
go run ./cmd/sirius-installer --template ../.env.production.example --output ../.env
```

## Non-interactive usage

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer \
  --non-interactive \
  --no-print-secrets
```

## Useful flags

- `--force`: regenerate required secrets and the installer's own self-signed gRPC TLS files even if they already exist. A certificate you put in `./secrets` yourself is kept. The password of an existing UI login does not change
- `--non-interactive`: never prompt; suitable for CI/user-data
- `--no-print-secrets`: suppress secret values in installer output
- `--admin-password`: set an explicit `INITIAL_ADMIN_PASSWORD`
- `--nextauth-url`, `--next-public-sirius-api-url`, `--sirius-api-url`, `--cors-origins`: override URL/CORS settings
