# ==============================================================================
# Stage 1: Builder (installs root + frontend deps, compiles contracts & UI)
# ==============================================================================
FROM node:20-alpine AS builder

WORKDIR /app

# Install root dependencies (includes tsx, solc, typescript)
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Install frontend dependencies
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN npm --prefix frontend ci --no-audit --no-fund

# Copy project sources
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY contracts ./contracts
COPY config ./config
COPY database ./database
COPY frontend ./frontend

# Compile Solidity contracts -> artifacts/ & src/contracts/artifacts.ts
RUN npm run compile

# Build production Vite frontend -> frontend/dist
RUN npm --prefix frontend run build

# ==============================================================================
# Stage 2: Production Runtime (non-root node user on Alpine)
# ==============================================================================
FROM node:20-alpine AS production

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Copy runtime artifacts and dependencies with non-root ownership
COPY --from=builder --chown=node:node /app/package.json /app/package-lock.json /app/tsconfig.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/src ./src
COPY --from=builder --chown=node:node /app/scripts ./scripts
COPY --from=builder --chown=node:node /app/config ./config
COPY --from=builder --chown=node:node /app/database ./database
COPY --from=builder --chown=node:node /app/contracts ./contracts
COPY --from=builder --chown=node:node /app/artifacts ./artifacts
COPY --from=builder --chown=node:node /app/frontend/dist ./frontend/dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npx", "tsx", "scripts/startServer.ts"]
