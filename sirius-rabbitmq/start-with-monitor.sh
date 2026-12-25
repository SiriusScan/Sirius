#!/bin/bash
# Starts RabbitMQ and keeps the broker login in step with the environment.
#
# RabbitMQ creates RABBITMQ_DEFAULT_USER only while its data directory is empty.
# On an existing volume a new user name or a new password would never be applied,
# so this script applies them after every start. The container healthcheck stays
# red (see PENDING_FILE) until that has succeeded, so clients never connect with
# a login that does not exist yet.
set -uo pipefail

# Read by the healthcheck in the Dockerfile and in docker-compose.yaml.
readonly PENDING_FILE=/tmp/sirius-rabbitmq-pending
readonly COOKIE_FILE=/var/lib/rabbitmq/.erlang.cookie
readonly ADVANCED_CONFIG=/etc/rabbitmq/advanced.config
readonly LOGIN_ATTEMPTS=5

BROKER_USER="${RABBITMQ_DEFAULT_USER:-}"
BROKER_PASS="${RABBITMQ_DEFAULT_PASS:-}"
BROKER_VHOST="${RABBITMQ_DEFAULT_VHOST:-/}"
BROKER_PID=""
SETUP_PID=""

log() { echo "[sirius-rabbitmq] $*"; }

# Run rabbitmqctl as the broker's own user, so that it can never create an
# Erlang cookie the broker cannot read.
ctl() {
    if [ "$(id -u)" = "0" ]; then
        gosu rabbitmq timeout 60 rabbitmqctl "$@"
    else
        timeout 60 rabbitmqctl "$@"
    fi
}

# ctl_password COMMAND: run COMMAND for the configured user with the password on
# stdin, so it never shows up in the process list. rabbitmqctl reads stdin only
# when it is called with exactly these two arguments; any option turns it off.
ctl_password() {
    printf '%s\n' "$BROKER_PASS" | ctl "$1" "$BROKER_USER" >/dev/null
}

broker_alive() { kill -0 "$BROKER_PID" 2>/dev/null; }

await_broker() {
    until [ -s "$COOKIE_FILE" ]; do
        broker_alive || return 1
        sleep 1
    done
    until ctl await_startup >/dev/null 2>&1; do
        broker_alive || return 1
        sleep 2
    done
}

# Prints the tags of a user, fails when the user does not exist.
user_tags() {
    printf '%s\n' "$1" | awk -F '\t' '
        NR == FNR { name = $0; next }
        $1 == name { print $2; found = 1 }
        END { exit !found }' - <(printf '%s\n' "$2")
}

login_works() {
    ctl_password authenticate_user 2>/dev/null
}

reconcile_login() {
    local users tags
    users="$(ctl list_users -q --no-table-headers)" || return 1

    if ! tags="$(user_tags "$BROKER_USER" "$users")"; then
        log "Creating broker user '$BROKER_USER'."
        ctl_password add_user || return 1
        tags=""
    elif ! login_works; then
        log "Updating the password of broker user '$BROKER_USER'."
        ctl_password change_password || return 1
    fi

    case "$tags" in
        *administrator*) ;;
        *) ctl set_user_tags "$BROKER_USER" administrator >/dev/null || return 1 ;;
    esac
    ctl set_permissions -p "$BROKER_VHOST" "$BROKER_USER" '.*' '.*' '.*' >/dev/null || return 1

    # Never remove the old login before the configured one is known to work.
    login_works || return 1
    if [ "$BROKER_USER" != "guest" ] && user_tags guest "$users" >/dev/null; then
        log "Removing the built-in 'guest' user."
        ctl delete_user guest >/dev/null || return 1
    fi
}

finish_startup() {
    local attempt

    await_broker || return 0

    CONTAINER_NAME="${CONTAINER_NAME:-sirius-rabbitmq}" \
        /usr/local/bin/system-monitor >> /tmp/system-monitor.log 2>&1 &

    if [ -n "$BROKER_USER" ] && [ -n "$BROKER_PASS" ]; then
        for attempt in $(seq 1 "$LOGIN_ATTEMPTS"); do
            broker_alive || return 0
            if reconcile_login; then
                rm -f "$PENDING_FILE"
                log "Ready. Broker user '$BROKER_USER' matches the configuration."
                return 0
            fi
            log "Could not apply the broker login (attempt $attempt of $LOGIN_ATTEMPTS)."
            sleep 5
        done
        log "ERROR: broker user '$BROKER_USER' does not match RABBITMQ_DEFAULT_USER and" \
            "RABBITMQ_DEFAULT_PASS. The container stays unhealthy so that clients do not start" \
            "with a login that fails. See the messages above, correct .env and recreate this container."
        return 1
    fi

    if [ -n "$BROKER_USER$BROKER_PASS" ]; then
        log "WARNING: set both RABBITMQ_DEFAULT_USER and RABBITMQ_DEFAULT_PASS." \
            "Only one is set, so the broker users were left unchanged."
    else
        log "RABBITMQ_DEFAULT_USER and RABBITMQ_DEFAULT_PASS are not set; broker users left unchanged."
    fi
    rm -f "$PENDING_FILE"
    log "Ready."
}

shutdown_handler() {
    trap '' TERM INT
    log "Stopping RabbitMQ..."
    [ -n "$SETUP_PID" ] && kill -TERM "$SETUP_PID" 2>/dev/null
    if [ -n "$BROKER_PID" ]; then
        # The broker drops a signal that arrives in the first second of its start,
        # so repeat it. Further signals do not disturb a shutdown in progress.
        while kill -TERM "$BROKER_PID" 2>/dev/null; do
            sleep 2
        done
        wait "$BROKER_PID" 2>/dev/null
    fi
    log "RabbitMQ stopped."
    exit 0
}

# As PID 1, a signal that arrives before this line is lost, so keep it early.
trap shutdown_handler TERM INT

case "$BROKER_PASS" in
    change-me*)
        log "ERROR: RABBITMQ_DEFAULT_PASS still has the placeholder from .env.production.example." \
            "Run the Sirius installer to generate a password:" \
            "docker compose -f docker-compose.installer.yaml run --rm sirius-installer"
        exit 1
        ;;
    [[:space:]]* | *[[:space:]])
        log "ERROR: RABBITMQ_DEFAULT_PASS must not start or end with a space."
        exit 1
        ;;
esac

touch "$PENDING_FILE"

# The mounted rabbitmq.conf lets 'guest' log in over the network, which older
# installations need. Once another user is configured, limit guest to loopback
# from the first second, not only after reconcile_login has removed it.
if [ -n "$BROKER_USER" ] && [ -n "$BROKER_PASS" ] && [ "$BROKER_USER" != "guest" ]; then
    if [ -e "$ADVANCED_CONFIG" ] || [ -n "${RABBITMQ_ADVANCED_CONFIG_FILE:-}" ]; then
        log "Using the advanced.config that is already present."
    else
        export RABBITMQ_ADVANCED_CONFIG_FILE=/tmp/sirius-rabbitmq-advanced.config
        echo '[{rabbit, [{loopback_users, [<<"guest">>]}]}].' > "$RABBITMQ_ADVANCED_CONFIG_FILE"
        chmod 644 "$RABBITMQ_ADVANCED_CONFIG_FILE"
    fi
fi

log "Starting RabbitMQ..."
docker-entrypoint.sh rabbitmq-server &
BROKER_PID=$!

finish_startup &
SETUP_PID=$!

wait "$BROKER_PID"
BROKER_EXIT=$?
kill -TERM "$SETUP_PID" 2>/dev/null
log "RabbitMQ exited with status $BROKER_EXIT."
exit "$BROKER_EXIT"
