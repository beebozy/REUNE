#!/usr/bin/env bash
# Smoke-check the VPS stack after `docker compose up -d`.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
set -a
# shellcheck disable=SC1091
. "$ROOT/.env"
set +a

echo "== API health (loopback) =="
curl -fsS "http://127.0.0.1:8787/api/health"
echo

echo "== Merchant worker health =="
curl -fsS "http://127.0.0.1:8790/health" | python3 -m json.tool

echo "== LSP status =="
"$ROOT/scripts/fiber-rpc.sh" lsp lsp_get_status '[]' | python3 -m json.tool

echo "== Merchant node info =="
"$ROOT/scripts/fiber-rpc.sh" merchant node_info '[]' | python3 -c '
import json, sys
data = json.load(sys.stdin)
if data.get("error"):
    print(json.dumps(data["error"], indent=2))
    sys.exit(1)
r = data["result"]
print(json.dumps({
    "version": r.get("version"),
    "pubkey": r.get("pubkey"),
    "chain_hash": r.get("chain_hash"),
    "peers_count": r.get("peers_count"),
    "channel_count": r.get("channel_count"),
}, indent=2))
'

if [ -n "${API_DOMAIN:-}" ]; then
  echo "== API health (public HTTPS) =="
  if curl -fsS "https://${API_DOMAIN}/api/health"; then
    echo
  else
    echo "Public HTTPS check failed (DNS/TLS not ready yet?)."
  fi
fi
