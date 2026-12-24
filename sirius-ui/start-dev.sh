#!/bin/sh

echo "🚀 Starting Sirius UI Development Server..."

# Same default as start-prod — keeps dev parity when SIRIUS_API_KEY_FILE is empty in env.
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

# Keep container node_modules in sync with package manifests.
# Dev uses a persistent named volume for /app/node_modules, which can drift when deps change.
if [ -f "/app/package.json" ] && [ -f "/app/package-lock.json" ]; then
    CURRENT_DEPS_HASH=$(cat /app/package.json /app/package-lock.json | sha256sum | awk '{print $1}')
    STORED_DEPS_HASH=""
    if [ -f "/app/node_modules/.deps-hash" ]; then
        STORED_DEPS_HASH=$(cat /app/node_modules/.deps-hash)
    fi

    if [ "$CURRENT_DEPS_HASH" != "$STORED_DEPS_HASH" ]; then
        echo "📦 Dependency manifest changed; running npm install..."
        npm install || exit 1
        mkdir -p /app/node_modules
        echo "$CURRENT_DEPS_HASH" > /app/node_modules/.deps-hash
    else
        echo "✅ Dependencies are up to date"
    fi
fi

# Start System Monitor if available
if [ -d "/system-monitor" ] && [ -f "/system-monitor/main.go" ]; then
    echo "📊 Starting System Monitor..."
    cd /system-monitor
    CONTAINER_NAME=sirius-ui go run main.go >> /tmp/system-monitor.log 2>&1 &
    SYSTEM_MONITOR_PID=$!
    echo "✅ System Monitor started with PID: $SYSTEM_MONITOR_PID"
    cd /app
else
    echo "⚠️  System Monitor not found, skipping..."
fi

# Start App Administrator if available
if [ -d "/app-administrator" ] && [ -f "/app-administrator/main.go" ]; then
    echo "🔧 Starting App Administrator..."
    cd /app-administrator
    CONTAINER_NAME=sirius-ui go run main.go >> /tmp/administrator.log 2>&1 &
    ADMINISTRATOR_PID=$!
    echo "✅ App Administrator started with PID: $ADMINISTRATOR_PID"
    cd /app
else
    echo "⚠️  App Administrator not found, skipping..."
fi

echo "🔍 Checking database connection..."

# Configure persistent SQLite database location (defaults to /app/prisma-data/dev.db)
export UI_DATABASE_URL="${UI_DATABASE_URL:-file:/app/prisma-data/dev.db}"

if [ "$UI_DATABASE_URL" = "file:/app/prisma-data/dev.db" ]; then
    if mkdir -p /app/prisma-data 2>/dev/null && [ -w /app/prisma-data ]; then
        if [ ! -f "/app/prisma-data/dev.db" ] && [ -f "/app/prisma/dev.db" ]; then
            echo "📦 Migrating existing SQLite database from /app/prisma/dev.db to /app/prisma-data/dev.db..."
            cp /app/prisma/dev.db /app/prisma-data/dev.db || exit 1
            for suffix in -journal -wal -shm; do
                if [ -f "/app/prisma/dev.db${suffix}" ]; then
                    cp "/app/prisma/dev.db${suffix}" "/app/prisma-data/dev.db${suffix}" || exit 1
                fi
            done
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

# Apply any pending migrations
echo "📁 Applying database migrations (${UI_DATABASE_URL})..."
(cd /app && npx prisma migrate deploy) || exit 1

echo "🌱 Running database seed..."
(cd /app && npx prisma db seed) || exit 1

echo "🎯 Starting Next.js development server..."
exec npm run dev