#!/usr/bin/env bash
# Preflight checks for the ticket-script deployment manifest.
#
# This does NOT deploy anything. It verifies that the manifest describes the
# binary that is actually in the repository and that required fields are filled
# in for the manifest's current status.
#
# Usage:
#   ./preflight.sh [manifest.json]
#
# Environment:
#   CKB_CLI              ckb-cli binary (default: ckb-cli)
#   ALLOW_MISSING_CKB_CLI=1  skip the CKB data-hash check if ckb-cli is absent

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_DIR="$(cd "$HERE/.." && pwd)"
MANIFEST="${1:-$HERE/manifest.json}"
BIN="$PACKAGE_DIR/build/release/ticket-script"
CKB_CLI="${CKB_CLI:-ckb-cli}"

if [[ ! -f "$MANIFEST" ]]; then
  echo "preflight: manifest not found: $MANIFEST" >&2
  exit 1
fi

if [[ ! -f "$BIN" ]]; then
  echo "preflight: binary not found: $BIN (run 'make build')" >&2
  exit 1
fi

CKB_DATA_HASH=""
if command -v "$CKB_CLI" >/dev/null 2>&1; then
  CKB_DATA_HASH="$("$CKB_CLI" util blake2b --binary-path "$BIN" --output-format json 2>/dev/null | tail -n 1 | tr -d '"[:space:]')"
fi

if [[ -z "$CKB_DATA_HASH" ]]; then
  if [[ "${ALLOW_MISSING_CKB_CLI:-0}" == "1" ]]; then
    echo "preflight: warning: ckb-cli unavailable; skipping CKB data-hash check" >&2
  else
    echo "preflight: ckb-cli is required to verify the CKB data hash" >&2
    echo "           install ckb-cli, or set ALLOW_MISSING_CKB_CLI=1 to skip" >&2
    exit 1
  fi
fi

MANIFEST="$MANIFEST" BIN="$BIN" CKB_DATA_HASH="$CKB_DATA_HASH" node <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");

const manifestPath = process.env.MANIFEST;
const binPath = process.env.BIN;
const ckbDataHash = process.env.CKB_DATA_HASH;

const errors = [];
const fail = (message) => errors.push(message);

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const binary = fs.readFileSync(binPath);
const sha256 = crypto.createHash("sha256").update(binary).digest("hex");
const size = binary.length;

if (manifest.schema_version !== 1) fail("schema_version must be 1");
if (!["devnet", "testnet"].includes(manifest.network)) {
  fail("network must be devnet or testnet");
}
if (
  !["draft", "candidate", "active", "retired", "rejected", "revoked"].includes(
    manifest.status,
  )
) {
  fail("status must be draft, candidate, active, retired, rejected, or revoked");
}

if (manifest.binary?.size_bytes !== size) {
  fail(`binary size mismatch: manifest ${manifest.binary?.size_bytes}, actual ${size}`);
}
if (manifest.binary?.sha256 !== sha256) {
  fail(`binary sha256 mismatch: manifest ${manifest.binary?.sha256}, actual ${sha256}`);
}
if (ckbDataHash && manifest.binary?.ckb_data_hash !== ckbDataHash) {
  fail(
    `CKB data hash mismatch: manifest ${manifest.binary?.ckb_data_hash}, actual ${ckbDataHash}`,
  );
}

const args = manifest.args_schema;
if (args?.length !== 96 || args?.fields?.length !== 3) {
  fail("args_schema must declare exactly 96 bytes and 3 fields");
} else {
  let end = 0;
  for (const field of args.fields) {
    if (field.offset !== end) fail(`args field ${field.name} is not contiguous`);
    end = field.offset + field.length;
  }
  if (end !== 96) fail(`args fields cover ${end} bytes, expected 96`);
}

const data = manifest.data_schema;
if (data?.length !== 121 || data?.version !== 1) {
  fail("data_schema must declare exactly 121 bytes and version 1");
} else {
  let end = 0;
  for (const field of data.fields) {
    if (field.offset !== end) fail(`data field ${field.name} is not contiguous`);
    end = field.offset + field.length;
  }
  if (end !== 121) fail(`data fields cover ${end} bytes, expected 121`);
}

const hex32 = (value) => typeof value === "string" && /^0x[0-9a-f]{64}$/.test(value);
const hashTypes = new Set(["data", "data1", "data2", "type"]);

if (manifest.status !== "draft") {
  if (!hex32(manifest.deployment?.code_hash)) fail("deployment.code_hash must be 32 bytes");
  if (!hashTypes.has(manifest.deployment?.hash_type)) fail("deployment.hash_type is invalid");
  if (!manifest.deployment?.dep) fail("deployment.dep is required");
  if (!hex32(manifest.issuer?.lock_hash)) fail("issuer.lock_hash must be 32 bytes");
}

if (manifest.status === "active") {
  if (!manifest.approved_by) fail("active deployment requires approved_by");
  if (!manifest.approved_at) fail("active deployment requires approved_at");
}

if (!Number.isInteger(manifest.canary?.max_issuances) || manifest.canary.max_issuances < 1) {
  fail("canary.max_issuances must be a positive integer");
}
if (!manifest.recognition?.recognized_statuses?.includes("active")) {
  fail("recognition.recognized_statuses must include active");
}
if (manifest.recognition?.recognized_statuses?.includes("candidate")) {
  fail("candidate deployments must not be recognized");
}
if (manifest.recognition?.reject_unknown_code_hash !== true) {
  fail("recognition.reject_unknown_code_hash must be true");
}
if (manifest.recognition?.reject_unknown_issuer !== true) {
  fail("recognition.reject_unknown_issuer must be true");
}
if (manifest.capacity?.reclaimable !== false) {
  fail("capacity.reclaimable must be false under ADR-0010 option A");
}

if (errors.length > 0) {
  console.error("preflight: FAILED");
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log("preflight: OK");
console.log(`  status:        ${manifest.status}`);
console.log(`  network:       ${manifest.network}`);
console.log(`  binary size:   ${size} bytes`);
console.log(`  sha256:        ${sha256}`);
if (ckbDataHash) console.log(`  ckb data hash: ${ckbDataHash}`);
console.log(`  canary limit:  ${manifest.canary.max_issuances} issuance(s)`);
NODE
