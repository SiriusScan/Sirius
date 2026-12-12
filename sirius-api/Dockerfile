# Multi-stage Dockerfile for sirius-api
#
# system-monitor and administrator are built in this file (no external GHCR base image).

# ─────────────────────────────────────────────────────────────────────────────
# Utility binaries: system-monitor + administrator
# ─────────────────────────────────────────────────────────────────────────────
FROM golang:1.24-alpine AS utility-go-binaries

ENV GOPROXY=https://proxy.golang.org,direct
ENV GOWORK=off

# Pin policy (utility binaries): ARG defaults MUST match sirius-engine/Dockerfile and ci.yml.
# Enforced by .github/workflows/check-pin-consistency.yml.
ARG APP_SYSTEM_MONITOR_COMMIT_SHA=e1da594571c1282eafd2e4fb6c1fdb671fc497d9
ARG APP_ADMINISTRATOR_COMMIT_SHA=b156de9ebfa79f74c776187ac29f1016e5397a80

RUN apk add --no-cache git ca-certificates tzdata

RUN git clone https://github.com/SiriusScan/app-system-monitor.git /tmp/system-monitor && \
    cd /tmp/system-monitor && \
    git checkout ${APP_SYSTEM_MONITOR_COMMIT_SHA} && \
    go mod download && \
    git diff --exit-code -- go.mod go.sum && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o /usr/local/bin/system-monitor main.go && \
    git diff --exit-code -- go.mod go.sum && \
    rm -rf /tmp/system-monitor

RUN git clone https://github.com/SiriusScan/app-administrator.git /tmp/administrator && \
    cd /tmp/administrator && \
    git checkout ${APP_ADMINISTRATOR_COMMIT_SHA} && \
    go mod download && \
    git diff --exit-code -- go.mod go.sum && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o /usr/local/bin/administrator main.go && \
    git diff --exit-code -- go.mod go.sum && \
    rm -rf /tmp/administrator

# ─────────────────────────────────────────────────────────────────────────────
# Development stage: for local development with volume mounts
# ─────────────────────────────────────────────────────────────────────────────
FROM golang:1.24-alpine AS development

RUN apk add --no-cache \
    git \
    ca-certificates \
    tzdata

RUN addgroup -g 1001 appgroup && \
    adduser -u 1001 -G appgroup -s /bin/sh -D appuser

WORKDIR /api

RUN chown -R appuser:appgroup /api

COPY start-dev.sh /start-dev.sh
RUN sed -i 's/\r$//' /start-dev.sh && chmod +x /start-dev.sh

USER appuser

EXPOSE 9001

CMD ["/start-dev.sh"]

# ─────────────────────────────────────────────────────────────────────────────
# Builder stage: compile the API binary
# ─────────────────────────────────────────────────────────────────────────────
FROM golang:1.24-alpine AS builder

ENV GOPROXY=https://proxy.golang.org,direct
ENV GOWORK=off

WORKDIR /app

RUN apk add --no-cache \
    git \
    ca-certificates \
    tzdata

# Copy source code
COPY . .

# Use production go.mod and go.sum (without local replace directive)
RUN cp go.mod.prod go.mod && cp go.sum.prod go.sum

RUN go mod download

RUN CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o sirius-api .

# Build the core schema migrator from the pinned go-api module (one-shot compose service).
ARG GO_API_COMMIT_SHA=7ceec67b623b064b1bb7bf7ad61a5bca88ff6d60
RUN git clone https://github.com/SiriusScan/go-api.git /tmp/go-api && \
    cd /tmp/go-api && \
    git checkout ${GO_API_COMMIT_SHA} && \
    go mod download && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o /app/migrate ./cmd/migrate && \
    rm -rf /tmp/go-api

# ─────────────────────────────────────────────────────────────────────────────
# Runtime stage
# ─────────────────────────────────────────────────────────────────────────────
FROM alpine:3.21 AS runner

RUN apk --no-cache add \
    ca-certificates \
    tzdata \
    curl

RUN addgroup -g 1001 appgroup && \
    adduser -u 1001 -G appgroup -s /bin/sh -D appuser

WORKDIR /app

RUN mkdir -p /system-monitor

# Copy API binary from builder stage
COPY --from=builder /app/sirius-api /app/sirius-api
COPY --from=builder /app/migrate /app/migrate
COPY start-runtime.sh /app/start-runtime.sh

COPY --from=utility-go-binaries /usr/local/bin/system-monitor /system-monitor/system-monitor
COPY --from=utility-go-binaries /usr/local/bin/administrator /app/administrator

RUN chmod +x /system-monitor/system-monitor /app/administrator /app/sirius-api /app/migrate /app/start-runtime.sh

RUN chown -R appuser:appgroup /app /system-monitor

USER appuser

EXPOSE 9001

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 CMD curl -fsS http://127.0.0.1:9001/health || exit 1

CMD ["/app/start-runtime.sh"]
