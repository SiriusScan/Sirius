# Custom RabbitMQ image with system monitoring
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

FROM rabbitmq:3.12-management

# Copy pre-built system-monitor binary from shared base image
COPY --from=go-binaries /usr/local/bin/system-monitor /usr/local/bin/system-monitor
RUN chmod +x /usr/local/bin/system-monitor

# Startup script: signal handling, broker login reconciliation, system monitor
COPY start-with-monitor.sh /usr/local/bin/start-with-monitor.sh
RUN sed -i 's/\r$//' /usr/local/bin/start-with-monitor.sh && \
    chmod 755 /usr/local/bin/start-with-monitor.sh && \
    bash -n /usr/local/bin/start-with-monitor.sh

ENV VALKEY_HOST=sirius-valkey
ENV VALKEY_PORT=6379
ENV CONTAINER_NAME=sirius-rabbitmq

# The marker exists until the broker accepts the configured login. Keep in sync
# with docker-compose.yaml, which overrides this healthcheck.
HEALTHCHECK --interval=30s --timeout=15s --start-period=60s --retries=5 \
    CMD test ! -e /tmp/sirius-rabbitmq-pending && rabbitmq-diagnostics -q ping

ENTRYPOINT ["/usr/local/bin/start-with-monitor.sh"]
