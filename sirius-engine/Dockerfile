# Multi-stage Dockerfile for sirius-engine
#
# No external GHCR base images: utility Go binaries and engine runtime tools
# (Nmap from source, PowerShell) are built in this file.
#
# Stages: utility-go-binaries, nmap-builder, engine-runtime-base, builder,
#         development, runtime.

# ─────────────────────────────────────────────────────────────────────────────
# Utility binaries: system-monitor + administrator
# ─────────────────────────────────────────────────────────────────────────────
FROM golang:1.24-alpine AS utility-go-binaries

ENV GOPROXY=https://proxy.golang.org,direct
ENV GOWORK=off

RUN apk add --no-cache git ca-certificates tzdata

# Pin policy (utility binaries): ARG defaults MUST match ci.yml build-args.
# Enforced by .github/workflows/check-pin-consistency.yml.
ARG APP_SYSTEM_MONITOR_COMMIT_SHA=e1da594571c1282eafd2e4fb6c1fdb671fc497d9
ARG APP_ADMINISTRATOR_COMMIT_SHA=b156de9ebfa79f74c776187ac29f1016e5397a80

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
# Nmap compiled from source (build stage only; not shipped in final layers)
# ─────────────────────────────────────────────────────────────────────────────
FROM ubuntu:22.04 AS nmap-builder

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        build-essential \
        libpcap-dev \
        libssl-dev \
        libssh-dev \
        libicu-dev \
        automake \
        autoconf \
        libtool \
        perl \
        wget \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN cd /tmp && \
    wget -q https://nmap.org/dist/nmap-7.95.tar.bz2 && \
    tar xjf nmap-7.95.tar.bz2 && \
    cd nmap-7.95 && \
    touch aclocal.m4 configure Makefile.in config.h.in && \
    find . -name Makefile.in -exec touch {} \; && \
    ./configure --without-zenmap --without-nmap-update --without-ndiff && \
    make -j$(nproc) && \
    make install && \
    cd / && \
    rm -rf /tmp/nmap-7.95 /tmp/nmap-7.95.tar.bz2

# ─────────────────────────────────────────────────────────────────────────────
# Engine runtime base: Nmap binaries + PowerShell + runtime packages
# ─────────────────────────────────────────────────────────────────────────────
FROM ubuntu:22.04 AS engine-runtime-base

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        git \
        ca-certificates \
        tzdata \
        libpcap0.8 \
        libpcap-dev \
        postgresql-client \
        libicu70 \
        libssl3 \
        libssh-4 \
        curl \
        wget \
        bash \
        dos2unix \
        unzip \
        procps \
    && rm -rf /var/lib/apt/lists/*

COPY --from=nmap-builder /usr/local/bin/nmap /usr/local/bin/nmap
COPY --from=nmap-builder /usr/local/share/nmap /usr/local/share/nmap

RUN mkdir -p /opt/microsoft/powershell && \
    cd /opt/microsoft/powershell && \
    ARCH=$(uname -m) && \
    case "$ARCH" in \
        "aarch64") \
            wget -q https://github.com/PowerShell/PowerShell/releases/download/v7.4.6/powershell-7.4.6-linux-arm64.tar.gz && \
            tar -xf powershell-7.4.6-linux-arm64.tar.gz && \
            rm powershell-7.4.6-linux-arm64.tar.gz \
            ;; \
        "x86_64") \
            wget -q https://github.com/PowerShell/PowerShell/releases/download/v7.4.6/powershell-7.4.6-linux-x64.tar.gz && \
            tar -xf powershell-7.4.6-linux-x64.tar.gz && \
            rm powershell-7.4.6-linux-x64.tar.gz \
            ;; \
        *) echo "Unsupported architecture: $ARCH" && exit 1 ;; \
    esac && \
    chmod +x /opt/microsoft/powershell/pwsh && \
    ln -s /opt/microsoft/powershell/pwsh /usr/bin/pwsh

ENV PATH="/usr/local/bin:${PATH}"

RUN command -v bash     >/dev/null && \
    command -v curl     >/dev/null && \
    command -v nmap     >/dev/null && \
    command -v pwsh     >/dev/null && \
    command -v psql     >/dev/null && \
    command -v pkill    >/dev/null

# ─────────────────────────────────────────────────────────────────────────────
# Builder: engine Go services (CGO + libpcap for app-scanner)
# ─────────────────────────────────────────────────────────────────────────────
FROM golang:1.24-bullseye AS builder

ENV GOPROXY=https://proxy.golang.org,direct
ENV GOWORK=off

WORKDIR /build

# Bullseye security packages have moved to the Debian archive. Keep this
# builder on the older glibc required by the Ubuntu 22.04 runtime.
RUN sed -i "s|deb.debian.org/debian-security|archive.debian.org/debian-security|g" /etc/apt/sources.list && \
    apt-get -o Acquire::Check-Valid-Until=false update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
        git \
        ca-certificates \
        tzdata \
        build-essential \
        libpcap-dev \
    && rm -rf /var/lib/apt/lists/*

# Build arguments for submodule commit SHAs.
#
# Pin policy (enforced by .github/workflows/check-pin-consistency.yml):
#   - These ARG defaults are the canonical pins. CI fallbacks in
#     .github/workflows/ci.yml (build-engine, build-api, build-ui) MUST match.
#   - Floating refs (main/master) are forbidden; use a full SHA or a tag.
#   - When a minor-project is bumped, update the ARG default here, the
#     CI fallback, and SHA-AUDIT-2026-04.md (or its successor) in one PR.
#
# Audit doc: documentation/dev-notes/SHA-AUDIT-2026-04.md
ARG GO_API_COMMIT_SHA=7ceec67b623b064b1bb7bf7ad61a5bca88ff6d60
ARG APP_SCANNER_COMMIT_SHA=8ee6ea1635e80778688eb9fdce7c65388874e06a
ARG APP_TERMINAL_COMMIT_SHA=bd77d90025015b674ca9478a5773615c96c8d3ea
ARG SIRIUS_NSE_COMMIT_SHA=d282a5e8c92c41b8fcce27eb036746a4bf342a9c
ARG APP_AGENT_COMMIT_SHA=33730853e8a3767eecfef1022692e289ce1307de

WORKDIR /repos

# Clone go-api (needed as a sibling checkout by app-terminal's local replace directive)
RUN git clone https://github.com/SiriusScan/go-api.git && \
    cd go-api && \
    git checkout ${GO_API_COMMIT_SHA}

# Clone and build app-scanner (CGO_ENABLED=1, requires libpcap).
# All previous inline sed patches against internal/scan/manager.go have been
# upstreamed in app-scanner@ca1ef2f. See documentation/dev-notes/SHA-AUDIT-2026-04.md.
RUN git clone https://github.com/SiriusScan/app-scanner.git && \
    cd app-scanner && \
    git checkout ${APP_SCANNER_COMMIT_SHA} && \
    export GOWORK=off && \
    go mod download && \
    git diff --exit-code -- go.mod go.sum && \
    pingpp_version="$(go list -mod=readonly -m -f '{{if not .Replace}}{{.Version}}{{end}}' github.com/SiriusScan/pingpp)" && \
    test -n "${pingpp_version}" && \
    scribe_version="$(go list -mod=readonly -m -f '{{if not .Replace}}{{.Version}}{{end}}' github.com/SiriusScan/scribe)" && \
    test -n "${scribe_version}" && \
    CGO_ENABLED=1 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o scanner main.go && \
    go version -m scanner | awk -v version="${pingpp_version}" \
        '$1 == "dep" && $2 == "github.com/SiriusScan/pingpp" && $3 == version { print; found=1 } END { exit !found }' && \
    go version -m scanner | awk -v version="${scribe_version}" \
        '$1 == "dep" && $2 == "github.com/SiriusScan/scribe" && $3 == version { print; found=1 } END { exit !found }' && \
    git diff --exit-code -- go.mod go.sum

# Clone and build app-terminal
RUN git clone https://github.com/SiriusScan/app-terminal.git && \
    cd app-terminal && \
    git checkout ${APP_TERMINAL_COMMIT_SHA} && \
    export GOWORK=off && \
    go mod download && \
    git diff --exit-code -- go.mod go.sum && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o terminal cmd/main.go && \
    git diff --exit-code -- go.mod go.sum

# Clone and build app-agent
RUN git clone https://github.com/SiriusScan/app-agent.git && \
    cd app-agent && \
    git checkout ${APP_AGENT_COMMIT_SHA} && \
    export GOWORK=off && \
    go mod download && \
    git diff --exit-code -- go.mod go.sum && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o agent cmd/agent/main.go && \
    CGO_ENABLED=0 GOOS=linux go build -mod=readonly -ldflags="-w -s" -o server cmd/server/main.go && \
    git diff --exit-code -- go.mod go.sum

# Clone sirius-scripts (Nmap script library, no compilation needed)
RUN git clone https://github.com/SiriusScan/sirius-scripts.git && \
    cd sirius-scripts && \
    git checkout ${SIRIUS_NSE_COMMIT_SHA}

# ─────────────────────────────────────────────────────────────────────────────
# Development: hot-reload on engine-runtime-base
# ─────────────────────────────────────────────────────────────────────────────
FROM engine-runtime-base AS development

WORKDIR /engine

# Install Go 1.24 for hot-reload development (air requires Go 1.20+)
# Ubuntu 22.04's apt golang is 1.18; air's hugo dep needs 1.20+
RUN ARCH=$(uname -m) && \
    case "$ARCH" in \
        aarch64|arm64) GOARCH=arm64 ;; \
        x86_64|amd64)  GOARCH=amd64 ;; \
        *) echo "Unsupported: $ARCH" && exit 1 ;; \
    esac && \
    wget -q "https://go.dev/dl/go1.24.0.linux-${GOARCH}.tar.gz" -O /tmp/go.tar.gz && \
    rm -rf /usr/local/go && tar -C /usr/local -xzf /tmp/go.tar.gz && \
    rm /tmp/go.tar.gz && \
    ln -sf /usr/local/go/bin/go /usr/bin/go

ENV PATH="/usr/local/go/bin:${PATH}"

# Install a C toolchain so Air can rebuild app-scanner in-container.
# app-scanner pulls libpcap via cgo (CGO_ENABLED=1 in app-scanner/.air.toml);
# the runtime stage only ships libpcap.so, but the dev stage needs the
# full compiler + headers so `go build` succeeds on every save. Keeping
# this in the dev stage only avoids bloating the production runtime.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        build-essential \
        libpcap-dev \
    && rm -rf /var/lib/apt/lists/*

# Install air for live reloading. go install drops the binary in
# $GOPATH/bin (default /root/go/bin) which is not on PATH unless we add
# it explicitly. Without this, start-enhanced.sh's `air &` invocations
# silently fall back to broken behavior in dev mode.
RUN go install github.com/air-verse/air@v1.52.3
ENV PATH="/root/go/bin:${PATH}"

# Set up NSE directory structure
RUN mkdir -p /opt/sirius/nse && chmod -R 755 /opt/sirius

# Create application directories
RUN mkdir -p /app-scanner /app-terminal /app-agent /go-api /sirius-scripts /system-monitor /app-administrator

COPY --from=utility-go-binaries /usr/local/bin/system-monitor /system-monitor/system-monitor
COPY --from=utility-go-binaries /usr/local/bin/administrator /app-administrator/administrator
RUN chmod +x /system-monitor/system-monitor /app-administrator/administrator

# Copy built applications and repositories from builder stage (used as fallback sources)
COPY --from=builder /repos/app-scanner /app-scanner-src/
COPY --from=builder /repos/app-terminal /app-terminal-src/
COPY --from=builder /repos/app-agent /app-agent-src/
COPY --from=builder /repos/go-api /go-api/
COPY --from=builder /repos/sirius-scripts /sirius-scripts/

# Ensure sirius-scripts is readable
RUN chmod -R 755 /sirius-scripts

# Remove default Nmap scripts and symlink to sirius-scripts
RUN rm -rf /usr/local/share/nmap/scripts && \
    ln -sf /sirius-scripts/nse /usr/local/share/nmap/scripts

# Copy startup scripts. Per-service .air.toml lives inside each minor-
# project (app-agent, app-terminal, app-scanner) and is consumed via the
# dev-mode bind mount; the engine no longer ships its own orphan copy.
COPY start.sh /start.sh
COPY start-enhanced.sh /start-enhanced.sh

# Fix line endings and validate startup scripts
RUN dos2unix /start.sh /start-enhanced.sh && \
    chmod +x /start.sh /start-enhanced.sh && \
    /bin/bash -n /start-enhanced.sh

ENV GO_ENV=development
ENV PATH="/usr/local/bin:${PATH}"

EXPOSE 5174 50051

ENTRYPOINT ["/start-enhanced.sh"]

# ─────────────────────────────────────────────────────────────────────────────
# Runtime (production)
# ─────────────────────────────────────────────────────────────────────────────
FROM engine-runtime-base AS runtime

WORKDIR /engine

# Install libcap2-bin for fine-grained file capabilities on non-root binaries
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        libcap2-bin \
    && rm -rf /var/lib/apt/lists/*

# Set up NSE directory structure
RUN mkdir -p /opt/sirius/nse && chmod -R 755 /opt/sirius

# Create application directories (runtime ships binaries and required assets only;
# no leaked /app-*-src or /go-api source trees)
RUN mkdir -p /app-scanner/modules/nmap/args /app-terminal /app-agent /sirius-scripts /system-monitor /app-administrator

COPY --from=utility-go-binaries /usr/local/bin/system-monitor /system-monitor/system-monitor
COPY --from=utility-go-binaries /usr/local/bin/administrator /app-administrator/administrator
RUN chmod +x /system-monitor/system-monitor /app-administrator/administrator

# Copy compiled binaries and required runtime assets from builder stage
COPY --from=builder /repos/app-scanner/scanner /app-scanner/scanner
COPY --from=builder /repos/app-scanner/modules/nmap/args/args.txt /app-scanner/modules/nmap/args/args.txt
COPY --from=builder /repos/app-terminal/terminal /app-terminal/terminal
COPY --from=builder /repos/app-agent/agent /app-agent/agent
COPY --from=builder /repos/app-agent/server /app-agent/server
COPY --from=builder /repos/sirius-scripts /sirius-scripts/

# Ensure sirius-scripts is readable
RUN chmod -R 755 /sirius-scripts

# Remove default Nmap scripts and symlink to sirius-scripts
RUN rm -rf /usr/local/share/nmap/scripts && \
    ln -sf /sirius-scripts/nse /usr/local/share/nmap/scripts

# Enforce runtime startup contract
RUN command -v bash   >/dev/null && \
    command -v curl   >/dev/null && \
    command -v psql   >/dev/null && \
    command -v pkill  >/dev/null && \
    command -v nmap   >/dev/null && \
    command -v pwsh   >/dev/null && \
    command -v setcap >/dev/null

# Copy startup scripts. The runtime image does not ship a top-level
# .air.toml; production builds run pre-compiled binaries (see
# start-enhanced.sh), and dev-mode hot reload uses the per-service
# .air.toml provided by each bind-mounted minor-project.
COPY start.sh /start.sh
COPY start-enhanced.sh /start-enhanced.sh

# Fix line endings and validate startup scripts
RUN dos2unix /start.sh /start-enhanced.sh && \
    chmod +x /start.sh /start-enhanced.sh && \
    /bin/bash -n /start-enhanced.sh

# Non-root user. GID 1001 reads the ./secrets files that the installer writes. UID 999
# and the extra group 999 are the IDs used up to v1.3.0, so an agent TLS key that was
# opened to that user stays readable after an update.
RUN groupadd -g 1001 -r sirius && \
    groupadd -g 999 -r sirius-legacy && \
    useradd -u 999 -g sirius -G sirius-legacy -r -m -d /home/sirius -s /bin/bash sirius

# Change ownership for non-root execution (must precede setcap since chown clears capabilities)
RUN chown -R sirius:sirius \
    /engine /app-scanner /app-terminal /app-agent \
    /sirius-scripts /opt/sirius /system-monitor /app-administrator /home/sirius

# Apply file capabilities for non-root pingpp and Nmap network operations
# (only capabilities that every supported Compose file grants: the kernel refuses to
# start a binary whose effective file capabilities the container does not have, and
# Compose files up to v1.3.0 do not add NET_ADMIN)
RUN setcap cap_net_raw+ep /app-scanner/scanner && \
    setcap cap_net_raw,cap_net_bind_service+eip /usr/local/bin/nmap

USER sirius

EXPOSE 5174 50051

ENV GO_ENV=production
ENV PATH="/usr/local/bin:${PATH}"

ENTRYPOINT ["/start-enhanced.sh"]
