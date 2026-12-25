#!/usr/bin/env bash
# Checks the broker login handling of the sirius-rabbitmq image against real
# containers: upgrade from a guest/guest volume, fresh volume, changed password,
# old Compose settings with the new image, bad settings, and a clean stop.
#
# Usage: testing/container-testing/test-rabbitmq-upgrade.sh [image]
#   Without an image, ./sirius-rabbitmq is built first.
#   OLD_IMAGE   image that creates the volume to upgrade
#               (default ghcr.io/siriusscan/sirius-rabbitmq:v1.3.0)
#
# Uses its own network and volumes, publishes no ports and needs no bind mounts,
# so it also works with a remote DOCKER_HOST.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${1:-}"
OLD_IMAGE="${OLD_IMAGE:-ghcr.io/siriusscan/sirius-rabbitmq:v1.3.0}"
PREFIX="${TEST_PREFIX:-sirius-rmq-test}-$$"
NET="$PREFIX-net"
WORK="$(mktemp -d)"
FAILED=0

NEW_USER=sirius
# Characters that break naive quoting in shells, URLs and Erlang terms.
FIRST_PASS="p@ss:w/rd\$HOME '\"\\ #%é"
SECOND_PASS=rotated-0123456789abcdef

cleanup() {
    docker ps -aq --filter "name=^${PREFIX}-" | xargs -r docker rm -f -v >/dev/null 2>&1 || true
    docker volume ls -q --filter "name=^${PREFIX}-" | xargs -r docker volume rm >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
    [ -n "${BUILT:-}" ] && docker image rm "$BUILT" >/dev/null 2>&1 || true
    rm -rf "$WORK"
}
trap cleanup EXIT

pass() { echo "  ok    $1"; }
fail() { echo "  FAIL  $1"; FAILED=1; }
check() { # description, command...
    local what="$1"; shift
    if "$@"; then pass "$what"; else fail "$what"; fi
}
refute() { local what="$1"; shift; if "$@"; then fail "$what"; else pass "$what"; fi; }

# rabbitmq.conf as shipped up to v1.3.0.
cat > "$WORK/old.conf" <<'CONF'
listeners.tcp.default = 5672
default_vhost = /
default_user = guest
default_pass = guest
default_permissions.configure = .*
default_permissions.read = .*
default_permissions.write = .*
loopback_users = none
CONF
cp "$ROOT/rabbitmq/rabbitmq.conf" "$WORK/new.conf"
chmod 644 "$WORK"/*.conf

# start NAME IMAGE CONF [docker args...]
start() {
    local name="$PREFIX-$1" image="$2" conf="$3"; shift 3
    docker create --name "$name" --hostname sirius-rabbitmq --network "$NET" "$@" \
        --health-cmd 'test ! -e /tmp/sirius-rabbitmq-pending && rabbitmq-diagnostics -q ping' \
        --health-interval 3s --health-timeout 15s --health-retries 3 --health-start-period 90s \
        "$image" >/dev/null
    docker cp -q "$WORK/$conf" "$name:/etc/rabbitmq/rabbitmq.conf"
    docker start "$name" >/dev/null
}

health() { docker inspect -f '{{.State.Health.Status}}' "$PREFIX-$1"; }
await_healthy() {
    local i
    for i in $(seq 1 90); do
        [ "$(health "$1")" = healthy ] && return 0
        [ "$(docker inspect -f '{{.State.Running}}' "$PREFIX-$1")" = true ] || break
        sleep 1
    done
    docker logs --tail 40 "$PREFIX-$1" >&2
    return 1
}

# The old image is healthy as soon as the Erlang node answers, which can be
# before the broker accepts connections.
await_old() { await_healthy "$1" && docker exec "$PREFIX-$1" rabbitmqctl -q await_startup; }

# amqp_login HOST USER PASSWORD: AMQP 0-9-1 login over the network, from another container.
amqp_login() {
    docker exec -i -e H="$PREFIX-$1" -e U="$2" -e P="$3" "$PREFIX-client" python3 - <<'PY'
import os, socket, struct, sys
def frame(s):
    head = b""
    while len(head) < 7:
        part = s.recv(7 - len(head))
        if not part: sys.exit(1)
        head += part
    size = struct.unpack(">BHI", head)[2] + 1
    body = b""
    while len(body) < size:
        part = s.recv(size - len(body))
        if not part: sys.exit(1)
        body += part
    return struct.unpack(">HH", body[:4])
s = socket.create_connection((os.environ["H"], 5672), 10); s.settimeout(20)
s.sendall(b"AMQP\0\0\x09\x01")
assert frame(s) == (10, 10)
sasl = b"\0" + os.environ["U"].encode() + b"\0" + os.environ["P"].encode()
pay = struct.pack(">HHI", 10, 11, 0) + b"\x05PLAIN" + struct.pack(">I", len(sasl)) + sasl + b"\x05en_US"
s.sendall(struct.pack(">BHI", 1, 0, len(pay)) + pay + b"\xce")
try:
    sys.exit(0 if frame(s) == (10, 30) else 1)
except OSError:  # the broker drops the connection after a refused login
    sys.exit(1)
PY
}

admin() { # HOST USER PASSWORD rabbitmqadmin args...
    local host="$PREFIX-$1" user="$2" password="$3"; shift 3
    docker exec "$PREFIX-client" rabbitmqadmin -q -H "$host" -u "$user" -p "$password" "$@"
}

log_has() { # NAME TEXT
    local log
    log="$(docker logs "$PREFIX-$1" 2>&1)"
    [[ "$log" == *"$2"* ]]
}
stops_cleanly() { # NAME
    docker stop -t 60 "$PREFIX-$1" >/dev/null
    [ "$(docker inspect -f '{{.State.ExitCode}}/{{.State.OOMKilled}}' "$PREFIX-$1")" = "0/false" ] &&
        log_has "$1" "RabbitMQ stopped." && log_has "$1" "msg_store_persistent' is stopped"
}

docker network create "$NET" >/dev/null
if [ -z "$IMAGE" ]; then
    BUILT="$PREFIX-image:test"; IMAGE="$BUILT"
    docker build -q -t "$IMAGE" "$ROOT/sirius-rabbitmq" >/dev/null
fi
docker run -d --name "$PREFIX-client" --network "$NET" --entrypoint sleep "$IMAGE" infinity >/dev/null
echo "Image: $IMAGE"

echo "Volume created by $OLD_IMAGE with guest/guest, then this image"
start old "$OLD_IMAGE" old.conf -v "$PREFIX-up:/var/lib/rabbitmq"
await_old old
check "guest works on the old version" amqp_login old guest guest
admin old guest guest declare queue name=scan durable=true >/dev/null
admin old guest guest publish routing_key=scan payload=survives properties='{"delivery_mode":2}' >/dev/null
docker stop -t 60 "$PREFIX-old" >/dev/null
start up "$IMAGE" new.conf -v "$PREFIX-up:/var/lib/rabbitmq" \
    -e RABBITMQ_DEFAULT_USER="$NEW_USER" -e RABBITMQ_DEFAULT_PASS="$FIRST_PASS"
# While the marker is there, the container must not be healthy and guest must be shut out.
early=0
for _ in $(seq 1 60); do
    docker exec "$PREFIX-up" test -e /tmp/sirius-rabbitmq-pending || break
    [ "$(health up)" = healthy ] && docker exec "$PREFIX-up" test -e /tmp/sirius-rabbitmq-pending && early=1
    amqp_login up guest guest 2>/dev/null && early=2
    [ "$(docker inspect -f '{{.State.Running}}' "$PREFIX-up")" = true ] || break
done
check "not healthy and no guest login over the network before the login is applied" [ "$early" = 0 ]
check "becomes healthy" await_healthy up
check "configured user can log in" amqp_login up "$NEW_USER" "$FIRST_PASS"
refute "guest/guest is refused" amqp_login up guest guest
check "guest no longer exists" sh -c "! docker exec $PREFIX-up rabbitmqctl -q list_users | grep -q '^guest'"
check "queue and message are still there" sh -c "docker exec '$PREFIX-up' rabbitmqctl -q list_queues name messages | grep -Eq '^scan[[:space:]]+1\$'"
refute "password is not in the log" log_has up "$FIRST_PASS"
docker restart -t 60 "$PREFIX-up" >/dev/null
check "healthy again after a restart" await_healthy up
check "configured user can log in after a restart" amqp_login up "$NEW_USER" "$FIRST_PASS"
check "docker stop shuts the broker down cleanly" stops_cleanly up

echo "Changed password on the same volume"
start rotated "$IMAGE" new.conf -v "$PREFIX-up:/var/lib/rabbitmq" \
    -e RABBITMQ_DEFAULT_USER="$NEW_USER" -e RABBITMQ_DEFAULT_PASS="$SECOND_PASS"
check "becomes healthy" await_healthy rotated
check "new password works" amqp_login rotated "$NEW_USER" "$SECOND_PASS"
refute "previous password is refused" amqp_login rotated "$NEW_USER" "$FIRST_PASS"
check "message is still there" sh -c "docker exec '$PREFIX-rotated' rabbitmqctl -q list_queues name messages | grep -Eq '^scan[[:space:]]+1\$'"
refute "password is not in the log" log_has rotated "$SECOND_PASS"
docker stop -t 60 "$PREFIX-rotated" >/dev/null

echo "Going back to $OLD_IMAGE keeps the configured user"
start back "$OLD_IMAGE" old.conf -v "$PREFIX-up:/var/lib/rabbitmq"
check "becomes healthy" await_old back
check "configured user can log in" amqp_login back "$NEW_USER" "$SECOND_PASS"

echo "Fresh volume"
start fresh "$IMAGE" new.conf -v "$PREFIX-fresh:/var/lib/rabbitmq" \
    -e RABBITMQ_DEFAULT_USER="$NEW_USER" -e RABBITMQ_DEFAULT_PASS="$FIRST_PASS"
check "becomes healthy" await_healthy fresh
check "configured user can log in" amqp_login fresh "$NEW_USER" "$FIRST_PASS"
check "configured user has administrator rights" admin fresh "$NEW_USER" "$FIRST_PASS" list users name tags
refute "guest/guest is refused" amqp_login fresh guest guest

echo "This image with the settings of v1.2.10 and v1.3.0"
start compat "$IMAGE" old.conf -v "$PREFIX-compat:/var/lib/rabbitmq"
check "becomes healthy" await_healthy compat
check "guest still works" amqp_login compat guest guest
check "docker stop shuts the broker down cleanly" stops_cleanly compat

echo "Settings that cannot work"
start placeholder "$IMAGE" new.conf \
    -e RABBITMQ_DEFAULT_USER="$NEW_USER" -e RABBITMQ_DEFAULT_PASS=change-me-strong-rabbitmq-password
check "placeholder password is not accepted" [ "$(docker wait "$PREFIX-placeholder")" = 1 ]
start broken "$IMAGE" new.conf \
    -e RABBITMQ_DEFAULT_USER="$NEW_USER" -e RABBITMQ_DEFAULT_PASS="$FIRST_PASS" -e RABBITMQ_DEFAULT_VHOST=/
docker exec "$PREFIX-broken" touch /tmp/sirius-rabbitmq-pending
docker stop -t 60 "$PREFIX-broken" >/dev/null
check "docker stop during startup exits cleanly" \
    [ "$(docker inspect -f '{{.State.ExitCode}}' "$PREFIX-broken")" = 0 ]

if [ "$FAILED" = 0 ]; then echo "All broker login checks passed."; else echo "Some broker login checks failed."; exit 1; fi
