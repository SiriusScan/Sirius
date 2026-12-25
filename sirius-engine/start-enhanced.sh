#!/bin/bash

# Enhanced startup script for sirius-engine v2.1
# Handles both development (with volume mounts) and production (using compiled binaries)

# Function to cleanup child processes with explicit exit code
cleanup_and_exit() {
    local exit_code=${1:-0}
    echo "Shutting down services (exit code ${exit_code})..."
    pkill -P $$ 2>/dev/null || true
    exit "$exit_code"
}

# Handle clean termination signals (SIGTERM/SIGINT -> exit 0)
handle_signal() {
    echo "Received termination signal, shutting down cleanly..."
    cleanup_and_exit 0
}

# Function to check if a core service is running (unexpected crash -> exit 1)
check_service() {
    local service_name=$1
    local pid=$2
    if ! kill -0 "$pid" 2>/dev/null; then
        echo "Error: $service_name failed to start or crashed unexpectedly"
        cleanup_and_exit 1
    fi
}

# Function to check if binary exists in directory
has_binary() {
    local service_path=$1
    local binary_name=$2
    [ -f "$service_path/$binary_name" ] && [ -x "$service_path/$binary_name" ]
}

# Function to check if `air` (live-reload tool) is available on PATH.
# Older sirius-engine images installed air to /root/go/bin without
# adding that directory to PATH. The current Dockerfile fixes this,
# but we keep the fallback so a dev volume-mounted into an older image
# still gets live reload via the absolute path.
has_air() {
    command -v air >/dev/null 2>&1 || [ -x /root/go/bin/air ]
}

# Run `air` regardless of whether it is on PATH.
run_air() {
    if command -v air >/dev/null 2>&1; then
        air "$@"
    else
        /root/go/bin/air "$@"
    fi
}

# Function to determine the correct path for a service
get_service_path() {
    local service_name=$1
    local mount_path="/app-$service_name"
    local src_path="/app-$service_name-src"
    local built_path="/$service_name"
    local binary_name="$service_name"
    if [ "$service_name" = "agent" ]; then
        binary_name="server"
    fi

    # In production mode, always prefer compiled binaries in /app-<service>
    if [ "${GO_ENV:-production}" = "production" ] && [ -d "$mount_path" ] && has_binary "$mount_path" "$binary_name"; then
        echo "$mount_path"
    # Check if volume mount exists and has Go files (development mode with volume mount)
    elif [ -d "$mount_path" ] && [ -f "$mount_path/go.mod" ]; then
        echo "$mount_path"
    # Check if compiled binary exists without a dev source mount
    elif [ -d "$mount_path" ] && has_binary "$mount_path" "$binary_name"; then
        echo "$mount_path"
    # Check if source directory exists (development mode without volume mount)
    elif [ -d "$src_path" ] && [ -f "$src_path/go.mod" ]; then
        echo "$src_path"
    # Otherwise use built-in repository (development fallback)
    elif [ -d "$built_path" ] && [ -f "$built_path/go.mod" ]; then
        echo "$built_path"
    else
        echo ""
    fi
}

# Trap SIGTERM and SIGINT for clean exit 0
trap handle_signal SIGTERM SIGINT

echo "Starting Sirius Engine services..."
echo "Environment: ${GO_ENV:-production}"

# The mounted secret file is the single runtime source of truth for the
# internal API key. Export it for child processes that still expect env access.
if [ -z "${SIRIUS_API_KEY_FILE:-}" ]; then
    echo "Error: SIRIUS_API_KEY_FILE is required and must point to a readable secret file."
    exit 1
fi
if [ ! -r "$SIRIUS_API_KEY_FILE" ]; then
    echo "Error: internal API key file is not readable: $SIRIUS_API_KEY_FILE"
    exit 1
fi

SIRIUS_API_KEY="$(tr -d '\r\n' < "$SIRIUS_API_KEY_FILE")"
if [ -z "$SIRIUS_API_KEY" ]; then
    echo "Error: internal API key file is empty: $SIRIUS_API_KEY_FILE"
    exit 1
fi
export SIRIUS_API_KEY

# Support file-backed PostgreSQL password fallback when POSTGRES_PASSWORD is unset
if [ -z "${POSTGRES_PASSWORD:-}" ] && [ -n "${POSTGRES_PASSWORD_FILE:-}" ]; then
    if [ ! -r "$POSTGRES_PASSWORD_FILE" ]; then
        echo "Error: POSTGRES_PASSWORD_FILE is not readable: $POSTGRES_PASSWORD_FILE"
        exit 1
    fi
    POSTGRES_PASSWORD="$(tr -d '\r\n' < "$POSTGRES_PASSWORD_FILE" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    if [ -z "$POSTGRES_PASSWORD" ]; then
        echo "Error: POSTGRES_PASSWORD_FILE is empty: $POSTGRES_PASSWORD_FILE"
        exit 1
    fi
    export POSTGRES_PASSWORD
fi

# The agent listener needs both TLS files. Up to v1.3.0 this container ran as UID
# 999, so a key that only that user could read has to be opened to UID or GID 1001.
if [ "${GRPC_TRANSPORT:-}" = "tls" ]; then
    for tls_file in "${GRPC_TLS_CERT_FILE:-}" "${GRPC_TLS_KEY_FILE:-}"; do
        if [ -n "$tls_file" ] && [ ! -r "$tls_file" ]; then
            echo "Error: agent gRPC TLS file is not readable by UID $(id -u) / GID $(id -g): $tls_file"
            echo "Check GRPC_TLS_CERT_HOST_PATH and GRPC_TLS_KEY_HOST_PATH, then on the host: chgrp 1001 <file> && chmod 640 <file>"
            exit 1
        fi
    done
fi

validate_required_env() {
    local var_name=$1
    local value
    value=$(printenv "$var_name")
    if [ -z "$value" ]; then
        echo "Error: required environment variable '$var_name' is not set"
        exit 1
    fi
}

validate_required_binary() {
    local binary_name=$1
    local install_hint=$2
    if ! command -v "$binary_name" >/dev/null 2>&1; then
        echo "Error: required runtime binary '$binary_name' is not available in sirius-engine container."
        echo "$install_hint"
        exit 1
    fi
}

validate_postgres_connection() {
    local max_attempts=30
    local attempt=0

    echo "Validating PostgreSQL connectivity with runtime credentials..."
    while [ "$attempt" -lt "$max_attempts" ]; do
        if PGPASSWORD="$POSTGRES_PASSWORD" psql -h "$POSTGRES_HOST" -p "${POSTGRES_PORT:-5432}" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT 1" >/dev/null 2>&1; then
            echo "PostgreSQL connectivity validated."
            return 0
        fi
        attempt=$((attempt + 1))
        sleep 2
    done

    echo "Error: unable to connect to PostgreSQL with configured credentials."
    exit 1
}

validate_api_key_contract() {
    local max_attempts=30
    local attempt=0
    local probe_url="${SIRIUS_API_URL%/}/host/"

    echo "Validating API key contract with sirius-api at ${probe_url} ..."

    while [ "$attempt" -lt "$max_attempts" ]; do
        http_status=$(curl -sS --max-time 15 -o /tmp/sirius-api-auth-probe.out -w "%{http_code}" \
            -H "X-API-Key: $SIRIUS_API_KEY" \
            "$probe_url" || true)

        # 000 = connection/DNS failure — API not reachable yet or wrong SIRIUS_API_URL
        if [ "$http_status" = "000" ]; then
            echo "  ... waiting for sirius-api (attempt $((attempt + 1))/${max_attempts}, no TCP/HTTP response)"
            attempt=$((attempt + 1))
            sleep 2
            continue
        fi

        if [ "$http_status" = "401" ] || [ "$http_status" = "403" ]; then
            echo "Error: sirius-engine API key was rejected by sirius-api (HTTP $http_status on GET /host/)."
            echo "Check: the mounted sirius_api_key secret matches across services; avoid per-service shell overrides (use installer + recreate)."
            if [ -s /tmp/sirius-api-auth-probe.out ]; then
                echo "Response body (first 512 bytes):"
                head -c 512 /tmp/sirius-api-auth-probe.out | tr -d '\0' || true
                echo ""
            fi
            exit 1
        fi

        # Success: authenticated GET /host/ must return 2xx (not 404 from wrong service)
        if [ "$http_status" -ge 200 ] && [ "$http_status" -lt 300 ]; then
            echo "API key contract validated (HTTP $http_status)."
            return 0
        fi

        # Transient proxy/gateway — retry
        if [ "$http_status" = "502" ] || [ "$http_status" = "503" ] || [ "$http_status" = "504" ]; then
            echo "  ... waiting for sirius-api (HTTP $http_status)"
            attempt=$((attempt + 1))
            sleep 2
            continue
        fi

        echo "Error: unexpected HTTP $http_status from ${probe_url} (expected 2xx after auth)."
        if [ -s /tmp/sirius-api-auth-probe.out ]; then
            head -c 512 /tmp/sirius-api-auth-probe.out | tr -d '\0' || true
            echo ""
        fi
        exit 1
    done

    echo "Error: unable to reach sirius-api at ${probe_url} after ${max_attempts} attempts (connection/DNS or wrong URL)."
    exit 1
}

validate_required_env "POSTGRES_HOST"
validate_required_env "POSTGRES_USER"
validate_required_env "POSTGRES_PASSWORD"
validate_required_env "POSTGRES_DB"
validate_required_env "SIRIUS_API_URL"
# API_BASE_URL must match SIRIUS_API_URL when both are set (compose mirrors them; manual drift breaks agent/scanner)
if [ -n "${API_BASE_URL:-}" ]; then
    if [ "${API_BASE_URL%/}" != "${SIRIUS_API_URL%/}" ]; then
        echo "Error: API_BASE_URL must equal SIRIUS_API_URL (got API_BASE_URL=${API_BASE_URL} SIRIUS_API_URL=${SIRIUS_API_URL})."
        exit 1
    fi
fi
validate_required_binary "psql" "This release image is missing PostgreSQL client tooling. Pull a corrected sirius-engine image for the active release tag and restart."
validate_postgres_connection
validate_api_key_contract

# Start system monitor if available (non-fatal telemetry sidecar)
SYSTEM_MONITOR_PID=""
if [ -d "/system-monitor" ]; then
    echo "Starting system monitor..."
    cd /system-monitor
    if [ "$GO_ENV" = "development" ] && [ -f "main.go" ]; then
        echo "Running system monitor with go run (development mode)"
        CONTAINER_NAME=sirius-engine go run main.go >> /tmp/system-monitor.log 2>&1 &
    elif [ -f "./system-monitor" ] && [ -x "./system-monitor" ]; then
        echo "Running system monitor binary (production mode)"
        CONTAINER_NAME=sirius-engine ./system-monitor >> /tmp/system-monitor.log 2>&1 &
    else
        echo "Error: System monitor not found (neither main.go nor binary)"
        exit 1
    fi
    SYSTEM_MONITOR_PID=$!
    sleep 2
    # Check if system monitor started, but don't fail if it didn't
    if ! kill -0 "$SYSTEM_MONITOR_PID" 2>/dev/null; then
        echo "Warning: System Monitor failed to start, but continuing with other services"
        SYSTEM_MONITOR_PID=""
    else
        echo "System monitor started with PID: $SYSTEM_MONITOR_PID"
    fi
else
    echo "Warning: System monitor directory not found"
fi

# Start app administrator if available (non-fatal administrative sidecar)
ADMINISTRATOR_PID=""
if [ -d "/app-administrator" ]; then
    echo "Starting app administrator..."
    cd /app-administrator
    if [ "$GO_ENV" = "development" ] && [ -f "main.go" ]; then
        echo "Running app administrator with go run (development mode)"
        CONTAINER_NAME=sirius-engine go run main.go >> /tmp/administrator.log 2>&1 &
    elif [ -f "./administrator" ] && [ -x "./administrator" ]; then
        echo "Running app administrator binary (production mode)"
        CONTAINER_NAME=sirius-engine ./administrator >> /tmp/administrator.log 2>&1 &
    else
        echo "Error: App administrator not found (neither main.go nor binary)"
        exit 1
    fi
    ADMINISTRATOR_PID=$!
    sleep 1
    # Check if app administrator started, but don't fail if it didn't
    if ! kill -0 "$ADMINISTRATOR_PID" 2>/dev/null; then
        echo "Warning: App Administrator failed to start, but continuing with other services"
        ADMINISTRATOR_PID=""
    else
        echo "App administrator started with PID: $ADMINISTRATOR_PID"
    fi
else
    echo "Warning: App administrator directory not found"
fi

# Determine service paths
SCANNER_PATH=$(get_service_path "scanner")
TERMINAL_PATH=$(get_service_path "terminal")
AGENT_PATH=$(get_service_path "agent")

echo "Service paths determined:"
echo "  Scanner: $SCANNER_PATH"
echo "  Terminal: $TERMINAL_PATH"
echo "  Agent: $AGENT_PATH"

# Start scanner service (core service: fail fast if missing or fails to start)
SCANNER_PID=""
if [ -n "$SCANNER_PATH" ]; then
    cd "$SCANNER_PATH"
    echo "Starting scanner service from $SCANNER_PATH..."
    if [ "$GO_ENV" = "development" ]; then
        # Use air for hot reload if .air.toml exists AND air is installed
        if [ -f ".air.toml" ] && has_air; then
            echo "Running scanner with air (hot reload enabled)"
            run_air &
        elif [ -f ".air.toml" ]; then
            echo "Warning: scanner has .air.toml but 'air' is not installed; falling back to go run"
            go run main.go &
        else
            echo "Running scanner with go run (development mode, no .air.toml)"
            go run main.go &
        fi
    elif has_binary "$SCANNER_PATH" "scanner"; then
        echo "Running production scanner binary"
        ./scanner &
    else
        echo "Running scanner with go run (fallback)"
        go run main.go &
    fi
    SCANNER_PID=$!
    sleep 2
    if ! kill -0 "$SCANNER_PID" 2>/dev/null; then
        echo "Error: Scanner failed to start; aborting sirius-engine startup."
        cleanup_and_exit 1
    fi
    echo "Scanner started with PID: $SCANNER_PID"
else
    echo "Error: Scanner service path not found; aborting sirius-engine startup."
    cleanup_and_exit 1
fi

# Start terminal service if path is available
TERMINAL_PID=""
if [ -n "$TERMINAL_PATH" ]; then
    cd "$TERMINAL_PATH"
    echo "Starting terminal service from $TERMINAL_PATH..."
    if [ "$GO_ENV" = "development" ]; then
        # Use air for hot reload if .air.toml exists AND air is installed
        if [ -f ".air.toml" ] && has_air; then
            echo "Running terminal with air (hot reload enabled)"
            run_air &
        elif [ -f ".air.toml" ]; then
            echo "Warning: terminal has .air.toml but 'air' is not installed; falling back to go run"
            go run cmd/main.go &
        else
            echo "Running terminal with go run (development mode, no .air.toml)"
            go run cmd/main.go &
        fi
    elif has_binary "$TERMINAL_PATH" "terminal"; then
        echo "Running production terminal binary"
        ./terminal &
    else
        echo "Running terminal with go run (fallback)"
        go run cmd/main.go &
    fi
    TERMINAL_PID=$!
    sleep 2
    check_service "Terminal" "$TERMINAL_PID"
    echo "Terminal started with PID: $TERMINAL_PID"
else
    echo "Warning: Terminal service path not found"
fi

# Start agent service if path is available (fail fast when GRPC_TRANSPORT=tls)
AGENT_SERVER_PID=""
if [ -n "$AGENT_PATH" ] && [ -d "$AGENT_PATH" ] && { has_binary "$AGENT_PATH" "server" || [ -f "$AGENT_PATH/go.mod" ]; }; then
    echo "Starting agent server from $AGENT_PATH..."
    if [ "$GO_ENV" = "development" ] && [ -f "$AGENT_PATH/go.mod" ]; then
        cd "$AGENT_PATH"
        # Use air for hot reload if .air.toml exists AND air is installed
        if [ -f ".air.toml" ] && has_air; then
            echo "Starting agent server with air (hot reload enabled, development mode)"
            run_air < /dev/null &
            AGENT_SERVER_PID=$!
        elif [ -f ".air.toml" ]; then
            echo "Warning: agent has .air.toml but 'air' is not installed; falling back to go run"
            go run cmd/server/main.go < /dev/null &
            AGENT_SERVER_PID=$!
        else
            echo "Starting agent server with go run (development mode, no .air.toml)"
            go run cmd/server/main.go < /dev/null &
            AGENT_SERVER_PID=$!
        fi
    else
        # Keep runtime artifacts (e.g., command logs) in a writable location.
        cd /engine
        if has_binary "$AGENT_PATH" "server"; then
            echo "Running production agent server binary"
            "$AGENT_PATH/server" < /dev/null &
            AGENT_SERVER_PID=$!
        else
            echo "Running agent server with go run (fallback)"
            cd "$AGENT_PATH"
            go run cmd/server/main.go < /dev/null &
            AGENT_SERVER_PID=$!
        fi
    fi
    sleep 2
    if ! kill -0 "$AGENT_SERVER_PID" 2>/dev/null; then
        if [ "${GRPC_TRANSPORT:-}" = "tls" ]; then
            echo "Error: Agent Server failed to start with GRPC_TRANSPORT=tls; aborting sirius-engine startup."
            cleanup_and_exit 1
        fi
        echo "Warning: Agent Server failed to start, but continuing with other services"
        AGENT_SERVER_PID=""
    else
        echo "Agent server started with PID: $AGENT_SERVER_PID"
    fi
else
    if [ "${GRPC_TRANSPORT:-}" = "tls" ]; then
        echo "Error: Agent server path not found or invalid while GRPC_TRANSPORT=tls; aborting sirius-engine startup."
        cleanup_and_exit 1
    fi
    echo "Warning: Agent server path not found or invalid"
fi

echo "Services started successfully. Monitoring..."

# Monitor services
while true; do
    # Auxiliary sidecars: log warning on crash so active scans are never killed
    if [ -n "$SYSTEM_MONITOR_PID" ]; then
        if ! kill -0 "$SYSTEM_MONITOR_PID" 2>/dev/null; then
            echo "Warning: System Monitor (PID $SYSTEM_MONITOR_PID) exited unexpectedly; continuing core engine services"
            SYSTEM_MONITOR_PID=""
        fi
    fi
    if [ -n "$ADMINISTRATOR_PID" ]; then
        if ! kill -0 "$ADMINISTRATOR_PID" 2>/dev/null; then
            echo "Warning: App Administrator (PID $ADMINISTRATOR_PID) exited unexpectedly; continuing core engine services"
            ADMINISTRATOR_PID=""
        fi
    fi
    # Core services: fail fast with exit code 1 so orchestrator restarts container
    if [ -n "$SCANNER_PID" ]; then
        check_service "Scanner" "$SCANNER_PID"
    fi
    if [ -n "$TERMINAL_PID" ]; then
        check_service "Terminal" "$TERMINAL_PID"
    fi
    if [ -n "$AGENT_SERVER_PID" ]; then
        check_service "Agent Server" "$AGENT_SERVER_PID"
    fi
    sleep 5
done
