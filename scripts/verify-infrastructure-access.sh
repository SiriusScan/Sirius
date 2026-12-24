#!/usr/bin/env bash
# Verify who can reach the infrastructure services (RabbitMQ, PostgreSQL, Valkey).
#
#   verify-infrastructure-access.sh --config
#       Render the Compose files and check that, by default, every published
#       infrastructure port is bound to loopback. No containers are started.
#
#   verify-infrastructure-access.sh
#       Check the running stack: port bindings, reachability from the host's
#       other addresses, and that the broker accepts only the configured account.
#
# Container names default to the `container_name` values in docker-compose.yaml.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CTR_RABBITMQ="${SIRIUS_CONTRACT_CONTAINER_RABBITMQ:-sirius-rabbitmq}"
CTR_POSTGRES="${SIRIUS_CONTRACT_CONTAINER_POSTGRES:-sirius-postgres}"
CTR_VALKEY="${SIRIUS_CONTRACT_CONTAINER_VALKEY:-sirius-valkey}"

fail() { echo "❌ $*" >&2; exit 1; }

command -v jq >/dev/null 2>&1 || fail "jq is required"

verify_config() {
  local label="$1"
  shift
  local rendered target service port hosts
  # A caller's own override must not change what this checks: the default.
  rendered="$(cd "${PROJECT_ROOT}" && env -u SIRIUS_INFRA_BIND_ADDR \
    docker compose --env-file /dev/null "$@" config --format json)"

  for target in sirius-rabbitmq:5672 sirius-rabbitmq:15672 sirius-postgres:5432 sirius-valkey:6379; do
    service="${target%%:*}"
    port="${target##*:}"
    hosts="$(jq -r --arg s "${service}" --argjson p "${port}" \
      '.services[$s].ports[]? | select(.target == $p) | .host_ip // "all interfaces"' <<<"${rendered}")"
    [ "${hosts}" = "127.0.0.1" ] \
      || fail "${label}: ${service} port ${port} must be published once, on 127.0.0.1 (found: ${hosts:-not published})"
  done
  # No other infrastructure port may be published outside loopback either.
  hosts="$(jq -r '.services | to_entries[]
    | select(.key | IN("sirius-rabbitmq", "sirius-postgres", "sirius-valkey"))
    | .key as $s | .value.ports[]? | select(.host_ip != "127.0.0.1") | "\($s):\(.target)"' <<<"${rendered}")"
  [ -z "${hosts}" ] || fail "${label}: infrastructure ports published outside loopback: ${hosts}"
  echo "✅ ${label}: infrastructure ports default to loopback"
}

if [ "${1:-}" = "--config" ]; then
  # Compose refuses to render without these; the values are never used.
  for name in POSTGRES_PASSWORD NEXTAUTH_SECRET INITIAL_ADMIN_PASSWORD RABBITMQ_DEFAULT_PASS RABBITMQ_URL; do
    export "${name}=render-only"
  done
  verify_config "docker-compose.yaml" -f docker-compose.yaml
  for overlay in prod dev build; do
    verify_config "docker-compose.yaml + docker-compose.${overlay}.yaml" \
      -f docker-compose.yaml -f "docker-compose.${overlay}.yaml"
  done
  exit 0
fi
[ "$#" -eq 0 ] || fail "unknown argument: $1"

port_is_open() {
  timeout 5 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$1" "$2" 2>/dev/null
}

other_addresses="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9.]+$' || true)"

for target in "${CTR_RABBITMQ}:5672" "${CTR_RABBITMQ}:15672" "${CTR_POSTGRES}:5432" "${CTR_VALKEY}:6379"; do
  container="${target%%:*}"
  port="${target##*:}"
  hosts="$(docker inspect "${container}" --format '{{json .NetworkSettings.Ports}}' \
    | jq -r --arg p "${port}/tcp" '[.[$p][]?.HostIp] | unique | join(",")')"
  [ "${hosts}" = "127.0.0.1" ] \
    || fail "${container} port ${port} must be bound to 127.0.0.1 only (found: ${hosts:-not published})"
  port_is_open 127.0.0.1 "${port}" || fail "${container} port ${port} does not answer on loopback"
  for address in ${other_addresses}; do
    if port_is_open "${address}" "${port}"; then
      fail "${container} port ${port} answers on ${address}, not only on loopback"
    fi
  done
done
echo "✅ RabbitMQ, PostgreSQL and Valkey ports are bound to loopback only"

broker_user="$(docker exec "${CTR_RABBITMQ}" printenv RABBITMQ_DEFAULT_USER || true)"
[ -n "${broker_user}" ] || fail "RABBITMQ_DEFAULT_USER is not configured on ${CTR_RABBITMQ}"
[ "${broker_user}" != "guest" ] || fail "RabbitMQ must not be configured with the image's default account"

# The configured account goes first: if it works, a refusal below is about the
# account and not about a broker that is down.
docker exec "${CTR_RABBITMQ}" sh -c \
  'rabbitmqctl -q authenticate_user "$RABBITMQ_DEFAULT_USER" "$RABBITMQ_DEFAULT_PASS"' >/dev/null \
  || fail "RabbitMQ does not accept the configured account"
if docker exec "${CTR_RABBITMQ}" rabbitmqctl -q authenticate_user guest guest >/dev/null 2>&1; then
  fail "RabbitMQ accepts the default guest account"
fi

management_status() {
  curl -sS --max-time 15 -o /dev/null -w '%{http_code}' --config - http://127.0.0.1:15672/api/whoami
}
status="$(docker exec "${CTR_RABBITMQ}" sh -c \
  'printf "user = \"%s:%s\"\n" "$RABBITMQ_DEFAULT_USER" "$RABBITMQ_DEFAULT_PASS"' | management_status)"
[ "${status}" = "200" ] || fail "RabbitMQ management API refused the configured account (HTTP ${status})"
status="$(printf 'user = "guest:guest"\n' | management_status)"
[ "${status}" = "401" ] || fail "RabbitMQ management API expected 401 for the default guest account, got HTTP ${status}"
echo "✅ RabbitMQ accepts the configured account and rejects the default guest account"

# Services connect a moment after they report healthy.
connected=""
for _ in $(seq 1 15); do
  connected="$(docker exec "${CTR_RABBITMQ}" rabbitmqctl -q list_connections user --no-table-headers 2>/dev/null | sort -u || true)"
  [ -n "${connected}" ] && break
  sleep 2
done
[ "${connected}" = "${broker_user}" ] \
  || fail "Sirius services must be connected to RabbitMQ with the configured account (connected as: ${connected:-nobody})"
echo "✅ Sirius services are connected to RabbitMQ with the configured account"
