#!/usr/bin/env bash
# Checks that the sirius-valkey image keeps the data of releases that saved it
# to dump.rdb only, and that going back to such a release keeps it as well.
#
# Usage: testing/container-testing/test-valkey-upgrade.sh [image]
#   Without an image, ./sirius-valkey is built first.
#   OLD_IMAGE   default ghcr.io/siriusscan/sirius-valkey:v1.3.0
#
# Uses its own volume, publishes no ports and works with a remote DOCKER_HOST.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${1:-}"
OLD_IMAGE="${OLD_IMAGE:-ghcr.io/siriusscan/sirius-valkey:v1.3.0}"
PREFIX="${TEST_PREFIX:-sirius-valkey-test}-$$"
FAILED=0

cleanup() {
    docker rm -f "$PREFIX" >/dev/null 2>&1 || true
    docker volume rm "$PREFIX" >/dev/null 2>&1 || true
    [ -n "${BUILT:-}" ] && docker image rm "$BUILT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ -z "$IMAGE" ]; then
    BUILT="$PREFIX-image:test"; IMAGE="$BUILT"
    docker build -q -t "$IMAGE" "$ROOT/sirius-valkey" >/dev/null
fi
echo "Image: $IMAGE"

cli() { docker exec "$PREFIX" valkey-cli "$@"; }
start() { # image
    docker run -d --name "$PREFIX" --network none -v "$PREFIX:/data" "$1" >/dev/null
    local i
    for i in $(seq 1 60); do
        [ "$(cli ping 2>/dev/null)" = PONG ] && [ "$(docker logs "$PREFIX" 2>&1 | grep -c 'All services started')" != 0 ] && return 0
        sleep 1
    done
    docker logs --tail 30 "$PREFIX" >&2
    return 1
}
stop() { docker stop -t 30 "$PREFIX" >/dev/null; docker rm "$PREFIX" >/dev/null; }
expect() { # description, wanted value, command...
    local what="$1" want="$2" got; shift 2
    got="$("$@" 2>&1 | tr -d '\r')"
    if [ "$got" = "$want" ]; then echo "  ok    $what"; else echo "  FAIL  $what (got '$got')"; FAILED=1; fi
}

start "$OLD_IMAGE"; cli set template:custom one >/dev/null; stop
start "$IMAGE"
expect "data saved by $OLD_IMAGE is there" one cli get template:custom
expect "append-only persistence is on" $'appendonly\nyes' cli config get appendonly
cli set template:later two >/dev/null
docker kill "$PREFIX" >/dev/null; docker rm "$PREFIX" >/dev/null
start "$IMAGE"
expect "old data is there after a hard stop" one cli get template:custom
expect "new data is there after a hard stop" two cli get template:later

echo "Going back to $OLD_IMAGE and forward again"
cli config set appendonly no >/dev/null
docker exec "$PREFIX" rm -rf /data/appendonlydir
stop
start "$OLD_IMAGE"
expect "data is there on the old version" two cli get template:later
cli set template:later three >/dev/null; stop
start "$IMAGE"
expect "changes made on the old version are there" three cli get template:later
stop

start_fresh() { docker volume rm "$PREFIX" >/dev/null; start "$IMAGE"; }
start_fresh
expect "append-only persistence is on for a new volume" $'appendonly\nyes' cli config get appendonly

if [ "$FAILED" = 0 ]; then echo "All Valkey upgrade checks passed."; else echo "Some Valkey upgrade checks failed."; exit 1; fi
