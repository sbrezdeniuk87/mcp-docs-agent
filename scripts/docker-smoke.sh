#!/usr/bin/env bash
# Smoke test of the Docker image against a running Postgres + pgvector.
#   scripts/docker-smoke.sh <image> <database-url>
# CI: Postgres is a service container on localhost (host network). Locally (Docker Desktop
# has no host network) set SMOKE_NETWORK to a docker network the database is on; the port
# is then published on 127.0.0.1. Checks: start-up with
# DB_MIGRATE=1 on an empty database, /healthz, 401 without the key, MCP initialize and
# tools/list over HTTP, graceful shutdown on `docker stop` (SIGTERM).
set -euo pipefail

IMAGE="$1"
DATABASE_URL="$2"
PORT="${PORT:-3000}"
NAME="docs-server-smoke"
KEY="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
URL="http://127.0.0.1:${PORT}"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

if [ -n "${SMOKE_NETWORK:-}" ]; then
  NETWORK_ARGS=(--network "$SMOKE_NETWORK" -p "127.0.0.1:${PORT}:${PORT}")
else
  NETWORK_ARGS=(--network host)
fi

docker run -d --name "$NAME" "${NETWORK_ARGS[@]}" \
  -e DATABASE_URL="$DATABASE_URL" -e MCP_API_KEY="$KEY" -e DB_MIGRATE=1 -e PORT="$PORT" \
  "$IMAGE" >/dev/null

echo "waiting for /healthz..."
for _ in $(seq 1 60); do
  if curl -sf "$URL/healthz" >/dev/null; then break; fi
  sleep 1
done
curl -sf "$URL/healthz" || { docker logs "$NAME"; echo "not healthy"; exit 1; }
echo

status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL/mcp")
[ "$status" = 401 ] || { echo "expected 401 without a key, got $status"; exit 1; }
echo "401 without key: ok"

rpc() {
  curl -sf -X POST "$URL/mcp" \
    -H "Authorization: Bearer $KEY" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d "$1"
}
rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' \
  | grep -q '"docs-server"' || { echo "initialize failed"; exit 1; }
echo "initialize: ok"
tools=$(rpc '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
for tool in search_docs read_doc_contents create_doc edit_document; do
  echo "$tools" | grep -q "\"$tool\"" || { echo "tools/list misses $tool: $tools"; exit 1; }
done
echo "tools/list: ok"

started=$(date +%s%N)
docker stop -t 10 "$NAME" >/dev/null
echo "docker stop took $(( ($(date +%s%N) - started) / 1000000 )) ms"
docker logs "$NAME" 2>&1 | grep -q '"msg":"shutdown complete"' \
  || { docker logs "$NAME"; echo "no graceful shutdown"; exit 1; }
echo "graceful shutdown: ok"
