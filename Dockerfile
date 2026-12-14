# syntax=docker/dockerfile:1

# docs-server: MCP over Streamable HTTP. Build:  docker build -t docs-server .
# Debian slim, not Alpine: onnxruntime-node ships glibc binaries only.
FROM node:24-bookworm-slim AS base
WORKDIR /app

# 1. Compile TypeScript (needs devDependencies).
FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# 2. Production dependencies only, plus the embedding model baked into the image:
#    no ~90 MB download on every cold start, and the container never needs to reach
#    Hugging Face. transformers.js caches it under node_modules/@huggingface/transformers/.cache.
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force \
  # onnxruntime-node ships binaries for every OS (~220 MB of macOS/Windows ones): keep Linux.
  && rm -rf node_modules/onnxruntime-node/bin/napi-v*/darwin node_modules/onnxruntime-node/bin/napi-v*/win32
RUN node -e "import('@huggingface/transformers').then(({ pipeline }) => pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2'))"

# 3. Runtime: compiled JS, prod node_modules, SQL scripts (DB_MIGRATE / migrate-cli).
FROM base AS runtime
ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    HOST=0.0.0.0 \
    PORT=3000
COPY package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY db ./db
# Files stay root-owned (read-only for the app); the process runs unprivileged.
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Node as PID 1 is fine here: the server handles SIGTERM / SIGINT itself (graceful shutdown).
CMD ["node", "dist/index.js"]
