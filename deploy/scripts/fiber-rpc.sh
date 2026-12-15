#!/usr/bin/env bash
# Small operator helper for the loopback Fiber RPC endpoints on the VPS.
# Usage: ./scripts/fiber-rpc.sh lsp|merchant <method> '<params-json>'
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
set -a
# shellcheck disable=SC1091
. "$ROOT/.env"
set +a

target="${1:?usage: fiber-rpc.sh lsp|merchant method [params-json]}"
method="${2:?usage: fiber-rpc.sh lsp|merchant method [params-json]}"
params="${3:-[]}"

body="$(python3 -c '
import json, sys
print(json.dumps({"jsonrpc": "2.0", "id": 1, "method": sys.argv[1], "params": json.loads(sys.argv[2])}))
' "$method" "$params")"

case "$target" in
  lsp)
    if [ -z "${OPERATOR_TOKEN:-}" ]; then
      echo "OPERATOR_TOKEN is empty in deploy/.env" >&2
      exit 1
    fi
    curl -sS "http://127.0.0.1:8227" \
      -H 'content-type: application/json' \
      -H "authorization: Bearer ${OPERATOR_TOKEN}" \
      -d "$body"
    ;;
  merchant)
    curl -sS "http://127.0.0.1:8327" \
      -H 'content-type: application/json' \
      -d "$body"
    ;;
  *)
    echo "Unknown target '$target' (expected lsp or merchant)." >&2
    exit 1
    ;;
esac
