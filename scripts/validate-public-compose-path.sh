#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "${SCRIPT_DIR}")"

IMAGE_TAG_VALUE="${1:-${IMAGE_TAG:-latest}}"
: "${KEEP_PUBLIC_STACK_RUNNING:=0}"
: "${SIRIUS_IMAGE_PULL_POLICY:=always}"

cleanup() {
  if [ "${KEEP_PUBLIC_STACK_RUNNING}" = "1" ]; then
    return
  fi

  docker compose down --volumes --remove-orphans >/dev/null 2>&1 || true
}

trap cleanup EXIT

cd "${PROJECT_ROOT}"

echo "Resetting public compose stack state..."
docker compose down --volumes --remove-orphans >/dev/null 2>&1 || true

echo "Generating runtime config, secrets, and agent gRPC TLS credentials with installer..."
# Run the canonical installer command without UID/GID overrides: the installer
# restores host workspace ownership on .env (0600), sets hostUID:1001 on
# ./secrets/* (0640 for keys/secrets, 0644 for cert), and auto-generates
# ./secrets/grpc-server.{crt,key} when absent.
docker compose -f docker-compose.installer.yaml run --rm --build sirius-installer --non-interactive --no-print-secrets

if [ ! -r "${PROJECT_ROOT}/.env" ]; then
  echo "::error::Installer output ${PROJECT_ROOT}/.env is missing or not readable by $(id -un)"
  exit 1
fi

for required_secret in \
  "${PROJECT_ROOT}/secrets/sirius_api_key.txt" \
  "${PROJECT_ROOT}/secrets/grpc-server.crt" \
  "${PROJECT_ROOT}/secrets/grpc-server.key"; do
  if [ ! -s "${required_secret}" ]; then
    echo "::error::Installer did not provision required file: ${required_secret}"
    exit 1
  fi
done

GRPC_CERT_PATH="${GRPC_TLS_CERT_HOST_PATH:-${PROJECT_ROOT}/secrets/grpc-server.crt}"
export GRPC_CERT_PATH
export IMAGE_TAG="${IMAGE_TAG_VALUE}"
export SIRIUS_IMAGE_PULL_POLICY

echo "Verifying anonymous GHCR access for IMAGE_TAG=${IMAGE_TAG}..."
bash scripts/verify-ghcr-public-access.sh "${IMAGE_TAG}"

echo "Pulling compose-rendered public images..."
docker compose pull

echo "Starting public compose stack..."
docker compose up -d

# v1.1.0 predates TLS support in the agent server. Keep its independent
# release smoke useful while requiring TLS for every newer/other image tag.
if [ "${IMAGE_TAG_VALUE}" = "v1.1.0" ]; then
  echo "Historical v1.1.0 agent listener uses plaintext; skipping TLS handshake."
else
  echo "Verifying agent gRPC TLS..."
  timeout 120 bash -c 'until openssl s_client -connect 127.0.0.1:50051 -servername sirius-engine -verify_hostname sirius-engine -verify_return_error -CAfile "$GRPC_CERT_PATH" </dev/null >/dev/null 2>&1; do sleep 2; done'
fi

echo "Verifying runtime auth contract..."
bash scripts/verify-runtime-auth-contract.sh

echo "Public compose path validated for IMAGE_TAG=${IMAGE_TAG}."
