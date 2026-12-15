#!/usr/bin/env bash
# Share the locally running Reune stack with testers through a Pinggy HTTPS
# tunnel. Prerequisites: the local stack (Postgres, LSP, merchant node, merchant
# worker, API, workers) is already running, as it is for `pnpm dev` setups.
#
# Usage: ./scripts/share-local.sh
# Ctrl-C stops the tunnel (the preview server keeps running in the background).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREVIEW_LOG="${TMPDIR:-/tmp}/reune-preview.log"

if ! curl -fsS -m 3 http://127.0.0.1:8787/api/health >/dev/null 2>&1; then
  echo "Local API is not answering on http://127.0.0.1:8787." >&2
  echo "Start the local Reune stack first." >&2
  exit 1
fi

if ! curl -fsS -m 3 http://127.0.0.1:4173/ >/dev/null 2>&1; then
  echo "Starting Vite preview on http://127.0.0.1:4173 ..."
  (
    cd "$ROOT/apps/web"
    nohup node ./node_modules/vite/bin/vite.js preview > "$PREVIEW_LOG" 2>&1 &
  )
  for _ in $(seq 1 20); do
    if curl -fsS -m 2 http://127.0.0.1:4173/ >/dev/null 2>&1; then break; fi
    sleep 0.5
  done
  if ! curl -fsS -m 2 http://127.0.0.1:4173/ >/dev/null 2>&1; then
    echo "Preview server failed to start; see $PREVIEW_LOG" >&2
    exit 1
  fi
fi

echo "Opening public HTTPS tunnel to localhost:4173 (frontend + /api proxy)..."
echo "Keep this terminal open; the free tunnel expires after about 60 minutes."
exec ssh -o StrictHostKeyChecking=accept-new \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -p 443 -R0:127.0.0.1:4173 a.pinggy.io
