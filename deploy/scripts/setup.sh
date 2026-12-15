#!/usr/bin/env bash
# Prepare deploy/ on the VPS: generate Biscuit keys/operator token, render both
# Fiber node configs, and check that node CKB keys and .env secrets are present.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ ! -f "$ROOT/.env" ]; then
  echo "Missing $ROOT/.env. Copy .env.example to .env and fill it in first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. "$ROOT/.env"
set +a

if [ -z "${VPS_PUBLIC_IP:-}" ]; then
  echo "VPS_PUBLIC_IP is required in deploy/.env." >&2
  exit 1
fi
if ! [[ "$VPS_PUBLIC_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "VPS_PUBLIC_IP must be an IPv4 address (got: $VPS_PUBLIC_IP)." >&2
  exit 1
fi
CKB_RPC_URL="${CKB_RPC_URL:-https://testnet.ckb.dev/rpc}"

mkdir -p \
  "$ROOT/config/lsp" \
  "$ROOT/config/merchant" \
  "$ROOT/data/lsp/ckb" \
  "$ROOT/data/merchant/ckb"
chmod 700 "$ROOT/config/lsp" "$ROOT/config/merchant" \
  "$ROOT/data/lsp" "$ROOT/data/lsp/ckb" \
  "$ROOT/data/merchant" "$ROOT/data/merchant/ckb"

KEY_FILE="$ROOT/config/lsp/biscuit-private-key"
PUB_FILE="$ROOT/config/lsp/biscuit-public-key"
TOKEN_FILE="$ROOT/config/lsp/operator-token"
PERM_FILE="$ROOT/config/lsp/operator.bc"

if [ ! -f "$KEY_FILE" ] || [ ! -f "$PUB_FILE" ]; then
  if ! command -v biscuit >/dev/null 2>&1; then
    echo "biscuit CLI is required to generate the LSP Biscuit keypair/operator token." >&2
    echo "Install biscuit-cli 0.6.0-beta.2 or generate locally and copy the files." >&2
    exit 1
  fi
  rm -f "$KEY_FILE" "$PUB_FILE" "$TOKEN_FILE"
  keypair_out="$(biscuit keypair)"
  printf '%s\n' "$keypair_out" | sed -n 's/^Private key: //p' > "$KEY_FILE"
  printf '%s\n' "$keypair_out" | sed -n 's/^Public key: //p' > "$PUB_FILE"
  if [ ! -s "$KEY_FILE" ] || [ ! -s "$PUB_FILE" ]; then
    echo "Failed to parse biscuit keypair output." >&2
    exit 1
  fi
  chmod 600 "$KEY_FILE"
fi

cat > "$PERM_FILE" <<'EOF'
read("lsp");
write("lsp");
read("node");
read("channels");
write("channels");
read("peers");
write("peers");
EOF

if [ ! -s "$TOKEN_FILE" ]; then
  if ! command -v biscuit >/dev/null 2>&1; then
    echo "biscuit CLI is required to generate the operator token." >&2
    exit 1
  fi
  biscuit generate --private-key "$(cat "$KEY_FILE")" "$PERM_FILE" \
    | tr -d '\n' > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi

if [ -z "${OPERATOR_TOKEN:-}" ] || [ "${OPERATOR_TOKEN}" != "$(cat "$TOKEN_FILE")" ]; then
  if [ -z "${OPERATOR_TOKEN:-}" ]; then
    TOKEN_VALUE="$(cat "$TOKEN_FILE")"
    sed -i.bak "s|^OPERATOR_TOKEN=.*|OPERATOR_TOKEN=${TOKEN_VALUE}|" "$ROOT/.env"
    rm -f "$ROOT/.env.bak"
    OPERATOR_TOKEN="$TOKEN_VALUE"
    echo "Wrote generated OPERATOR_TOKEN into deploy/.env."
  else
    echo "WARNING: OPERATOR_TOKEN in deploy/.env does not match" >&2
    echo "         config/lsp/operator-token. Update one so they match." >&2
  fi
fi

BISCUIT_PUBLIC_KEY="$(cat "$PUB_FILE")"

render_config() {
  local template="$1"
  local output="$2"
  sed \
    -e "s|__VPS_PUBLIC_IP__|${VPS_PUBLIC_IP}|g" \
    -e "s|__BISCUIT_PUBLIC_KEY__|${BISCUIT_PUBLIC_KEY}|g" \
    -e "s|__CKB_RPC_URL__|${CKB_RPC_URL}|g" \
    "$template" > "$output"
  chmod 600 "$output"
}

render_config \
  "$ROOT/config/lsp/config.yml.template" \
  "$ROOT/config/lsp/config.yml"
render_config \
  "$ROOT/config/merchant/config.yml.template" \
  "$ROOT/config/merchant/config.yml"

if grep -q '__[A-Z_]*__' "$ROOT/config/lsp/config.yml" "$ROOT/config/merchant/config.yml"; then
  echo "A placeholder was not rendered in a generated config." >&2
  exit 1
fi

missing_keys=0
for name in lsp merchant; do
  key_path="$ROOT/data/$name/ckb/key"
  if [ ! -s "$key_path" ]; then
    missing_keys=1
    echo "MISSING CKB key for $name: $key_path"
  else
    chmod 600 "$key_path"
  fi
done

echo "Configs rendered:"
echo "  $ROOT/config/lsp/config.yml"
echo "  $ROOT/config/merchant/config.yml"

if [ "$missing_keys" -eq 1 ]; then
  cat <<'EOF'

Next: create/fund two separate CKB testnet node keys.
  1. Generate a wallet key per node (e.g. `ckb-cli account new`, then
     `ckb-cli account export ...`; never reuse LSP and merchant keys).
  2. Put the raw private key line in:
       deploy/data/lsp/ckb/key
       deploy/data/merchant/ckb/key
     and chmod 600 on both. Fiber encrypts them on first boot with
     LSP_FIBER_KEY_PASSWORD / MERCHANT_FIBER_KEY_PASSWORD.
  3. Fund both testnet addresses from the CKB testnet faucet.
  4. Re-run ./scripts/setup.sh to confirm no keys are missing.
EOF
fi
