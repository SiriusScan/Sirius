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
  - Automatically refreshed whenever `POSTGRES_PASSWORD` / `RABBITMQ_DEFAULT_PASS` is generated (or when upgrading from legacy `guest:guest`)
  - Preserved as-is if you set them manually and the password is unchanged
- Automatically aligns `CORS_ALLOWED_ORIGINS` with `NEXTAUTH_URL` (keeping `http://localhost:3000` by default)
- Escapes `$` as `$$` in `.env` so Docker Compose passes literal `$` characters in passwords safely
- Auto-provisions a self-signed X.509 v3 agent gRPC TLS certificate (`./secrets/grpc-server.crt`, ECDSA P-256, 825 days) and PKCS#8 private key (`./secrets/grpc-server.key`) when absent (skipped when `GRPC_TLS_CERT_HOST_PATH` and `GRPC_TLS_KEY_HOST_PATH` already point to existing external files)
- Restores host workspace ownership when run as root in Docker:
  - `.env` is owned by the host workspace UID:GID with mode `0600`
  - `./secrets/` (`0750`), `sirius_api_key.txt` (`0640`), `grpc-server.key` (`0640`), and `grpc-server.crt` (`0644`) are owned by `hostUID:1001` so the host user manages them and all non-root Sirius containers (UID/GID `1001`) can read them with zero world access to private keys
- Supports interactive and non-interactive modes, `--force` regeneration, and `--no-print-secrets`

## Recommended usage from repository root

Use the installer Compose entrypoint (preferred):

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer
```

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

- `--force`: regenerate required secrets and self-signed gRPC TLS files even if they already exist
- `--non-interactive`: never prompt; suitable for CI/user-data
- `--no-print-secrets`: suppress secret values in installer output
- `--admin-password`: set an explicit `INITIAL_ADMIN_PASSWORD`
- `--nextauth-url`, `--next-public-sirius-api-url`, `--sirius-api-url`, `--cors-origins`: override URL/CORS settings
