#!/bin/sh

echo "🚀 Starting Sirius UI Production Server..."

# File-backed internal API key (see docker-compose.yaml secrets). If the host .env
# contains an empty SIRIUS_API_KEY_FILE=, Compose may pass through an empty
# value and skip the default — normalize here. Do not set SIRIUS_API_KEY in
# .env; use secrets/sirius_api_key.txt via the installer.
: "${SIRIUS_API_KEY_FILE:=/run/secrets/sirius_api_key}"
export SIRIUS_API_KEY_FILE

load_secret_env() {
    VAR_NAME="$1"
    FILE_VAR_NAME="$2"
    eval "CUR_VALUE=\${$VAR_NAME:-}"
    if [ -n "$CUR_VALUE" ]; then
        return 0
    fi
    eval "FILE_PATH=\${$FILE_VAR_NAME:-}"
    if [ -n "$FILE_PATH" ]; then
        if [ ! -r "$FILE_PATH" ]; then
            echo "❌ Secret file for $VAR_NAME is not readable at: $FILE_PATH"
            exit 1
        fi
        FILE_VALUE="$(tr -d '\r\n' < "$FILE_PATH" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
        if [ -z "$FILE_VALUE" ]; then
            echo "❌ Secret file for $VAR_NAME is empty: $FILE_PATH"
            exit 1
        fi
        eval "${VAR_NAME}=\"\$FILE_VALUE\""
        export "$VAR_NAME"
    fi
}

require_env() {
    VAR_NAME="$1"
    eval "VAR_VALUE=\${$VAR_NAME:-}"
    if [ -z "$VAR_VALUE" ]; then
        echo "❌ Missing required environment variable: $VAR_NAME"
        exit 1
    fi
}

require_readable_file() {
    VAR_NAME="$1"
    eval "FILE_PATH=\${$VAR_NAME:-}"
    if [ -z "$FILE_PATH" ]; then
        echo "❌ $VAR_NAME is not set. Run: docker compose -f docker-compose.installer.yaml run --rm sirius-installer"
        exit 1
    fi
    if [ ! -r "$FILE_PATH" ]; then
        echo "❌ Internal API key is not readable at: $FILE_PATH (check ./secrets/sirius_api_key.txt and compose secrets:)"
        exit 1
    fi
}

load_secret_env "NEXTAUTH_SECRET" "NEXTAUTH_SECRET_FILE"
load_secret_env "INITIAL_ADMIN_PASSWORD" "INITIAL_ADMIN_PASSWORD_FILE"

require_env "NEXTAUTH_SECRET"
require_env "INITIAL_ADMIN_PASSWORD"
require_readable_file "SIRIUS_API_KEY_FILE"

SIRIUS_API_KEY="$(tr -d '\r\n' < "$SIRIUS_API_KEY_FILE")"
if [ -z "$SIRIUS_API_KEY" ]; then
    echo "❌ Internal API key file is empty: $SIRIUS_API_KEY_FILE"
    exit 1
fi
export SIRIUS_API_KEY

# Start system monitor if available
if [ -f "/system-monitor/system-monitor" ] && [ -x "/system-monitor/system-monitor" ]; then
    echo "📊 Starting system monitor..."
    cd /system-monitor
    CONTAINER_NAME=sirius-ui ./system-monitor >> /tmp/system-monitor.log 2>&1 &
    SYSTEM_MONITOR_PID=$!
    echo "✅ System monitor started with PID: $SYSTEM_MONITOR_PID"
    cd /app
else
    echo "⚠️  System monitor binary not found or not executable"
fi

# Start app administrator if available
if [ -f "/app/administrator" ] && [ -x "/app/administrator" ]; then
    echo "🔧 Starting app administrator..."
    CONTAINER_NAME=sirius-ui /app/administrator &
    ADMINISTRATOR_PID=$!
    echo "✅ App administrator started with PID: $ADMINISTRATOR_PID"
else
    echo "⚠️  App administrator binary not found or not executable"
fi

# Configure persistent SQLite database location (defaults to /app/prisma-data/dev.db)
export UI_DATABASE_URL="${UI_DATABASE_URL:-file:/app/prisma-data/dev.db}"

if [ "$UI_DATABASE_URL" = "file:/app/prisma-data/dev.db" ]; then
    if mkdir -p /app/prisma-data 2>/dev/null && [ -w /app/prisma-data ]; then
        # Only finds a database in this container or in a mount. The one of a
        # replaced container is gone; documentation/UPGRADE-v1.3.1.md has the steps
        # to carry it over before the upgrade.
        if [ ! -f "/app/prisma-data/dev.db" ] && [ -f "/app/prisma/dev.db" ]; then
            echo "📦 Migrating existing SQLite database from /app/prisma/dev.db to /app/prisma-data/dev.db..."
            cp /app/prisma/dev.db /app/prisma-data/dev.db || exit 1
            for suffix in -journal -wal -shm; do
                if [ -f "/app/prisma/dev.db${suffix}" ]; then
                    cp "/app/prisma/dev.db${suffix}" "/app/prisma-data/dev.db${suffix}" || exit 1
                fi
            done
        elif [ ! -f "/app/prisma-data/dev.db" ]; then
            echo "🆕 No login database found; creating one with user admin and INITIAL_ADMIN_PASSWORD."
        fi
    else
        echo "⚠️  /app/prisma-data is not writable; falling back to /app/prisma/dev.db"
        mkdir -p /app/prisma || exit 1
        export UI_DATABASE_URL="file:/app/prisma/dev.db"
    fi
else
    case "$UI_DATABASE_URL" in
        file:/*)
            DB_FILE_PATH="${UI_DATABASE_URL#file:}"
            DB_FILE_PATH="${DB_FILE_PATH%%\?*}"
            DB_DIR="$(dirname "$DB_FILE_PATH")"
            mkdir -p "$DB_DIR" 2>/dev/null || true
            ;;
    esac
fi

echo "📁 Applying database migrations (${UI_DATABASE_URL})..."
(cd /app && npx prisma migrate deploy) || exit 1

echo "🌱 Running database seed..."
(cd /app && npx prisma db seed) || exit 1

echo "🎯 Starting Next.js production server..."
exec npm start