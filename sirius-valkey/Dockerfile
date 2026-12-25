# Custom Valkey image with system monitoring and health checks
#
# Local fallback stage for quick-start reliability:
# build system-monitor directly so compose up works even if GHCR base images
# are temporarily unavailable.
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

FROM valkey/valkey:7.2-alpine

# Copy pre-built system-monitor binary from shared base image
COPY --from=go-binaries /usr/local/bin/system-monitor /usr/local/bin/system-monitor
RUN chmod +x /usr/local/bin/system-monitor

# Create startup script with signal handling and AOF persistence enabled
RUN cat <<'EOF' > /usr/local/bin/start-with-monitor.sh
#!/bin/sh
set -e

shutdown_handler() {
    echo "Received signal, forwarding to Valkey..."
    if [ -n "${VALKEY_PID:-}" ]; then
        kill -TERM "$VALKEY_PID" 2>/dev/null || true
        wait "$VALKEY_PID" 2>/dev/null || true
    fi
    exit 0
}

trap shutdown_handler TERM INT

echo "Starting Valkey..."
# With appendonly on, Valkey reads only the append-only files and ignores an
# existing dump.rdb. Volumes from releases up to v1.3.0 have nothing but that
# dump, so load it first and then let Valkey write the append-only files from it.
IMPORT_DUMP=no
if [ -s /data/dump.rdb ] && [ ! -e /data/appendonlydir/appendonly.aof.manifest ]; then
    IMPORT_DUMP=yes
    docker-entrypoint.sh valkey-server --appendonly no "$@" &
else
    docker-entrypoint.sh valkey-server --appendonly yes "$@" &
fi
VALKEY_PID=$!

echo "Waiting for Valkey to be ready..."
until [ "$(valkey-cli ping 2>/dev/null)" = "PONG" ]; do
    if ! kill -0 "$VALKEY_PID" 2>/dev/null; then
        wait "$VALKEY_PID"
        exit 1
    fi
    sleep 1 &
    wait $!
done

if [ "$IMPORT_DUMP" = "yes" ]; then
    if [ "$(valkey-cli config set appendonly yes)" = "OK" ]; then
        echo "Loaded the existing dump.rdb and turned on append-only persistence."
    else
        echo "WARNING: could not turn on append-only persistence; data is still saved to dump.rdb."
    fi
fi

echo "Starting system monitor..."
CONTAINER_NAME=sirius-valkey /usr/local/bin/system-monitor >> /tmp/system-monitor.log 2>&1 &

echo "All services started"
wait "$VALKEY_PID"
EOF
RUN chmod +x /usr/local/bin/start-with-monitor.sh && /bin/sh -n /usr/local/bin/start-with-monitor.sh

ENV VALKEY_HOST=sirius-valkey
ENV VALKEY_PORT=6379
ENV CONTAINER_NAME=sirius-valkey

ENTRYPOINT ["/usr/local/bin/start-with-monitor.sh"]
