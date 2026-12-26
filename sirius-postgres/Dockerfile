# Custom PostgreSQL image with system monitoring
#
# Build system-monitor in-image so the postgres container is self-contained.
FROM golang:1.24-alpine AS go-binaries

ENV GOPROXY=https://proxy.golang.org,direct
ENV GOWORK=off

ARG APP_SYSTEM_MONITOR_COMMIT_SHA=e1da594571c1282eafd2e4fb6c1fdb671fc497d9
RUN apk add --no-cache git ca-certificates tzdata && \
    git clone https://github.com/SiriusScan/app-system-monitor.git /tmp/system-monitor && \
    cd /tmp/system-monitor && \
    git checkout ${APP_SYSTEM_MONITOR_COMMIT_SHA} && \
    go mod download && \
    git diff --exit-code -- go.mod go.sum && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o /usr/local/bin/system-monitor main.go && \
    git diff --exit-code -- go.mod go.sum && \
    rm -rf /tmp/system-monitor

FROM postgres:15-alpine

# Copy pre-built system-monitor binary from shared base image
COPY --from=go-binaries /usr/local/bin/system-monitor /usr/local/bin/system-monitor
RUN chmod +x /usr/local/bin/system-monitor

# Create startup script with signal handling and password reconciliation
RUN cat <<'EOF' > /usr/local/bin/start-with-monitor.sh
#!/bin/sh
set -eu

# Clear stale reconciliation sentinel before starting PostgreSQL
rm -f /tmp/pg-reconciled

shutdown_handler() {
    echo "Received signal, forwarding to PostgreSQL..."
    rm -f /tmp/pg-reconciled
    if [ -n "${POSTGRES_PID:-}" ]; then
        kill -TERM "$POSTGRES_PID" 2>/dev/null || true
        wait "$POSTGRES_PID" 2>/dev/null || true
    fi
    exit 0
}

trap shutdown_handler TERM INT

echo "Starting PostgreSQL..."
docker-entrypoint.sh postgres &
POSTGRES_PID=$!

PGUSER_RUNTIME="${POSTGRES_USER:-postgres}"
PGDB_RUNTIME="${POSTGRES_DB:-sirius}"

if [ -n "${POSTGRES_PASSWORD:-}" ]; then
    echo "Reconciling PostgreSQL user password from environment..."
    # First-time setup or crash recovery can take minutes on a slow host. Giving
    # up here would stop PostgreSQL in the middle of it, so wait while it runs.
    until pg_isready -h 127.0.0.1 -U "$PGUSER_RUNTIME" >/dev/null 2>&1; do
        if ! kill -0 "$POSTGRES_PID" 2>/dev/null; then
            echo "PostgreSQL stopped before it was ready"
            exit 1
        fi
        sleep 1
    done

    ESCAPED_POSTGRES_PASSWORD=$(printf "%s" "$POSTGRES_PASSWORD" | sed "s/'/''/g")
    # Standard input keeps the password out of the process list
    if ! printf "ALTER ROLE \"%s\" WITH PASSWORD '%s';\n" \
        "$PGUSER_RUNTIME" "$ESCAPED_POSTGRES_PASSWORD" |
        psql -v ON_ERROR_STOP=1 -U "$PGUSER_RUNTIME" -d "$PGDB_RUNTIME"; then
        echo "Failed to reconcile PostgreSQL password from environment"
        exit 1
    fi

    if ! PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -h 127.0.0.1 \
        -U "$PGUSER_RUNTIME" -d "$PGDB_RUNTIME" -c "SELECT 1;" >/dev/null; then
        echo "Password reconciliation verification failed for PostgreSQL"
        exit 1
    fi

    echo "PostgreSQL password reconciliation verified."
fi

# Mark reconciliation complete so healthcheck only reports healthy once credentials match
touch /tmp/pg-reconciled

echo "Starting system monitor..."
CONTAINER_NAME=sirius-postgres /usr/local/bin/system-monitor >> /tmp/system-monitor.log 2>&1 &

echo "All services started"
wait "$POSTGRES_PID"
EOF
RUN sed -i 's/\r$//' /usr/local/bin/start-with-monitor.sh && \
    chmod +x /usr/local/bin/start-with-monitor.sh
RUN test -x /usr/local/bin/start-with-monitor.sh && /bin/sh -n /usr/local/bin/start-with-monitor.sh

# Healthcheck script — waits for password reconciliation sentinel then uses pg_isready,
# avoiding Docker Compose $$ escaping issues across platforms.
RUN cat <<'EOF' > /usr/local/bin/pg-healthcheck.sh
#!/bin/sh
[ -f /tmp/pg-reconciled ] || exit 1
exec pg_isready -h 127.0.0.1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-sirius}"
EOF
RUN chmod +x /usr/local/bin/pg-healthcheck.sh && /bin/sh -n /usr/local/bin/pg-healthcheck.sh

ENV VALKEY_HOST=sirius-valkey
ENV VALKEY_PORT=6379
ENV CONTAINER_NAME=sirius-postgres

ENTRYPOINT ["/usr/local/bin/start-with-monitor.sh"]
