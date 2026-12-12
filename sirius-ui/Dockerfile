# Multi-stage Dockerfile for sirius-ui with development and production stages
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
# Base stage: common Node.js dependencies
# ─────────────────────────────────────────────────────────────────────────────
FROM node:18-alpine AS base

# Install system and native build dependencies for all architectures.
# bcrypt may fall back to node-gyp compilation (notably on arm64/musl), which
# requires Python + make + g++ at install time.
RUN apk add --no-cache \
    libc6-compat \
    openssl \
    ca-certificates \
    git \
    python3 \
    make \
    g++

WORKDIR /app

# Copy package manifests and Prisma schema before dependency install for layer caching
COPY package.json package-lock.json ./
COPY bun.lockb* ./
COPY prisma ./prisma

# Replace bun commands with npm/npx equivalents for compatibility
COPY package.json package.json.bak
RUN sed -i 's/bunx prisma generate/npx prisma generate/g' package.json && \
    sed -i 's/bun next/npx next/g' package.json && \
    sed -i 's/bun run/npm run/g' package.json

# ─────────────────────────────────────────────────────────────────────────────
# Development stage
# ─────────────────────────────────────────────────────────────────────────────
FROM base AS development

# Non-root user: chown /app while it is still small (package files only from base).
# Avoids chown -R over node_modules after npm install (very slow on Docker Desktop).
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 -G nodejs nextjs && \
    mkdir -p /app/prisma-data && \
    chown -R nextjs:nodejs /app

ENV NPM_CONFIG_CACHE=/app/.npm-cache
ENV UI_DATABASE_URL=file:./dev.db

EXPOSE 3000

ENV NODE_ENV=development
ENV NEXT_TELEMETRY_DISABLED=1

USER nextjs

RUN npm ci

COPY --chown=nextjs:nodejs . .

RUN npx prisma generate

# Ensure image start-dev.sh wins over build context and has unix line endings.
USER root
COPY start-dev.sh /app/start-dev.sh
RUN sed -i 's/\r$//' /app/start-dev.sh && chmod +x /app/start-dev.sh && \
    chown nextjs:nodejs /app/start-dev.sh

USER nextjs

CMD ["/bin/sh", "/app/start-dev.sh"]

# ─────────────────────────────────────────────────────────────────────────────
# Builder stage: compile Next.js application
# ─────────────────────────────────────────────────────────────────────────────
FROM base AS builder

ARG NEXT_PUBLIC_CLIENTVAR

ENV UI_DATABASE_URL=file:./dev.db

# Install dependencies from locked package-lock.json BEFORE copying app sources
# so source edits reuse the cached node_modules layer.
RUN npm ci

COPY . .

# Remove .env files that interfere with Docker environment variables
RUN rm -f .env .env.local .env.development .env.production

# Generate Prisma client
RUN npx prisma generate

ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_CLIENTVAR=${NEXT_PUBLIC_CLIENTVAR}
ENV SKIP_ENV_VALIDATION=1
ENV SIRIUS_BUILD_STAGE=docker-build

# Inject ignoreBuildErrors flags for Docker build so TS/ESLint errors don't block
RUN cp next.config.mjs next.config.mjs.bak && \
    node -e "const fs=require('fs');const p='next.config.mjs';let c=fs.readFileSync(p,'utf8');c=c.replace('  swcMinify: true,','  swcMinify: true,\n  typescript: { ignoreBuildErrors: true },\n  eslint: { ignoreDuringBuilds: true },');fs.writeFileSync(p,c);" && \
    npx next build

# ─────────────────────────────────────────────────────────────────────────────
# Production runtime stage
# ─────────────────────────────────────────────────────────────────────────────
FROM node:18-alpine AS production

RUN apk add --no-cache \
    libc6-compat \
    openssl \
    ca-certificates

# Non-root user pinned to UID/GID 1001:1001 (nextjs:nodejs)
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 -G nodejs nextjs

WORKDIR /app

# Create system-monitor and writable persistent SQLite auth data directory
RUN mkdir -p /system-monitor /app/prisma-data && \
    chown -R nextjs:nodejs /app/prisma-data

COPY --chown=nextjs:nodejs --from=utility-go-binaries /usr/local/bin/system-monitor /system-monitor/system-monitor
COPY --chown=nextjs:nodejs --from=utility-go-binaries /usr/local/bin/administrator /app/administrator
RUN chmod +x /system-monitor/system-monitor /app/administrator

# Copy built Next.js application from builder stage (ownership set during copy — no full-tree chown)
COPY --chown=nextjs:nodejs --from=builder /app/public ./public
COPY --chown=nextjs:nodejs --from=builder /app/.next ./.next
COPY --chown=nextjs:nodejs --from=builder /app/node_modules ./node_modules
COPY --chown=nextjs:nodejs --from=builder /app/src ./src
COPY --chown=nextjs:nodejs --from=builder /app/prisma ./prisma
COPY --chown=nextjs:nodejs --from=builder /app/package.json ./package.json
COPY --chown=nextjs:nodejs --from=builder /app/next.config.mjs ./next.config.mjs

COPY --chown=nextjs:nodejs start-prod.sh /app/start-prod.sh
RUN sed -i 's/\r$//' /app/start-prod.sh && chmod +x /app/start-prod.sh

USER nextjs

EXPOSE 3000

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

CMD ["/app/start-prod.sh"]
