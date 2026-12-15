#!/usr/bin/env bash
# One-time Fiber topology bootstrap after `docker compose up -d`:
#   1. Wait for LSP and merchant node RPC to answer.
#   2. Connect the merchant node to the LSP trampoline public P2P address.
#   3. Ensure the LSP has a public channel to the merchant node with enough
#      inbound liquidity (CHANNEL_CKB), opening one if needed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
set -a
# shellcheck disable=SC1091
. "$ROOT/.env"
set +a

: "${VPS_PUBLIC_IP:?VPS_PUBLIC_IP is required in deploy/.env}"
: "${OPERATOR_TOKEN:?OPERATOR_TOKEN is required in deploy/.env}"
CHANNEL_CKB="${CHANNEL_CKB:-50000}"
if ! [[ "$CHANNEL_CKB" =~ ^[0-9]+$ ]] || [ "$CHANNEL_CKB" -le 0 ]; then
  echo "CHANNEL_CKB must be a positive integer." >&2
  exit 1
fi

rpc() {
  local target="$1" method="$2" params="${3:-[]}"
  local body
  body="$(python3 -c '
import json, sys
print(json.dumps({"jsonrpc": "2.0", "id": 1, "method": sys.argv[1], "params": json.loads(sys.argv[2])}))
' "$method" "$params")"
  if [ "$target" = "lsp" ]; then
    curl -sS "http://127.0.0.1:8227" \
      -H 'content-type: application/json' \
      -H "authorization: Bearer ${OPERATOR_TOKEN}" \
      -d "$body"
  else
    curl -sS "http://127.0.0.1:8327" \
      -H 'content-type: application/json' \
      -d "$body"
  fi
}

# Print a nested result field or fail on an RPC error object.
json_result() {
  python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception as exc:
    print(f"invalid JSON: {exc}", file=sys.stderr)
    sys.exit(1)
if isinstance(data, dict) and data.get("error"):
    print("RPC error: " + json.dumps(data["error"]), file=sys.stderr)
    sys.exit(1)
value = data.get("result")
for part in sys.argv[1:]:
    if isinstance(value, dict):
        value = value.get(part)
    elif isinstance(value, list) and part.isdigit():
        value = value[int(part)] if int(part) < len(value) else None
    else:
        value = None
print("" if value is None else value)
' "$@"
}

wait_rpc() {
  local target="$1"
  local attempt
  for attempt in $(seq 1 60); do
    if [ "$target" = "lsp" ]; then
      if rpc lsp lsp_get_status '[]' | json_result public_node_id >/dev/null 2>&1; then
        return 0
      fi
    else
      if rpc merchant node_info '[]' | json_result pubkey >/dev/null 2>&1; then
        return 0
      fi
    fi
    sleep 2
  done
  echo "Timed out waiting for $target RPC. Check: docker compose logs $target" >&2
  return 1
}

echo "Waiting for Fiber RPC endpoints..."
wait_rpc lsp
wait_rpc merchant

lsp_pubkey="$(rpc lsp lsp_get_status '[]' | json_result public_node_id)"
merchant_pubkey="$(rpc merchant node_info '[]' | json_result pubkey)"
echo "LSP public node id:      $lsp_pubkey"
echo "Merchant node pubkey:    $merchant_pubkey"

echo "Connecting merchant node to LSP P2P at /ip4/${VPS_PUBLIC_IP}/tcp/8228 ..."
connect_payload="$(python3 -c '
import json, sys
print(json.dumps({"address": sys.argv[1], "pubkey": sys.argv[2]}))
' "/ip4/${VPS_PUBLIC_IP}/tcp/8228" "$lsp_pubkey")"
rpc merchant connect_peer "$connect_payload" >/dev/null || true

connected=0
for _ in $(seq 1 15); do
  if rpc merchant list_peers '[]' | python3 -c '
import json, sys
want = sys.argv[1]
data = json.load(sys.stdin)
peers = (data.get("result") or {}).get("peers") or []
sys.exit(0 if any(p.get("pubkey") == want for p in peers) else 1)
' "$lsp_pubkey"; then
    connected=1
    break
  fi
  sleep 1
done
if [ "$connected" -ne 1 ]; then
  echo "Merchant node did not connect to LSP. Check public IP/firewall TCP 8228 and docker compose logs." >&2
  exit 1
fi

target_shannons=$((CHANNEL_CKB * 100000000))

merchant_max_remote() {
  rpc merchant list_channels '[{}]' | python3 -c '
import json, sys
want = sys.argv[1]
data = json.load(sys.stdin)
if data.get("error"):
    print("RPC error: " + json.dumps(data["error"]), file=sys.stderr)
    sys.exit(1)
best = 0
for ch in (data.get("result") or {}).get("channels") or []:
    if ch.get("pubkey") != want:
        continue
    if (ch.get("state") or {}).get("state_name") != "ChannelReady":
        continue
    if ch.get("enabled") is False:
        continue
    best = max(best, int(str(ch.get("remote_balance", "0x0")), 16))
print(best)
' "$lsp_pubkey"
}

current="$(merchant_max_remote)"
echo "Merchant inbound remote_balance: $current shannons (target: $target_shannons)."

if [ "$current" -lt "$target_shannons" ]; then
  funding_hex="$(printf '0x%x' "$target_shannons")"
  open_payload="$(python3 -c '
import json, sys
print(json.dumps({"pubkey": sys.argv[1], "funding_amount": sys.argv[2], "public": True}))
' "$merchant_pubkey" "$funding_hex")"
  echo "Opening public channel from LSP to merchant for ${CHANNEL_CKB} CKB..."
  open_response="$(rpc lsp open_channel "$open_payload")"
  if ! printf '%s' "$open_response" | python3 -c '
import json, sys
data = json.load(sys.stdin)
if data.get("error"):
    print("open_channel error: " + json.dumps(data["error"]), file=sys.stderr)
    sys.exit(1)
' ; then
    echo "Channel open failed. Make sure the LSP wallet has enough on-chain testnet CKB" >&2
    echo "for ${CHANNEL_CKB} CKB plus fees." >&2
    exit 1
  fi

  echo "Waiting for channel to reach ChannelReady (up to 6 minutes)..."
  ready=0
  for _ in $(seq 1 180); do
    current="$(merchant_max_remote)"
    if [ "$current" -ge "$target_shannons" ]; then
      ready=1
      break
    fi
    sleep 2
  done
  if [ "$ready" -ne 1 ]; then
    echo "Timed out waiting for channel readiness; current inbound is $current shannons." >&2
    echo "Check: ./scripts/fiber-rpc.sh lsp list_channels '[{}]'" >&2
    exit 1
  fi
fi

echo
echo "Fiber topology ready."
echo "Merchant inbound remote_balance: $current shannons"
echo "Set these on Vercel and redeploy:"
echo "  VITE_API_BASE_URL=https://${API_DOMAIN}"
echo "  VITE_LSP_NODE_PUBKEY=${lsp_pubkey}"
