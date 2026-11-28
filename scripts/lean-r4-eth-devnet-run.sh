#!/usr/bin/env bash
# DEVNET ONLY wrapper for the round-4 ETH-expansion rehearsal: points a script at the rehearsal state in $OUT_DIR.
#   OUT_DIR=<scratch> scripts/lean-r4-eth-devnet-run.sh scripts/lean-mainnet-r4-eth.ts [--live] ...
# Sets SOLANA_RPC_URL / LEAN_RPC_URL (devnet Helius; key read from ~/.helius, never printed and masked in all output),
# LEAN_MANIFEST=$OUT_DIR/manifest.json, ORACLE_KEYPAIR=$OUT_DIR/oracle-keypair.json. Other env passes through.
set -euo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
set +x
key="$(tr -d ' \n\r' < "$HOME/.helius")"
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=${key}"
export LEAN_RPC_URL="$SOLANA_RPC_URL"
unset key
export LEAN_MANIFEST="${LEAN_MANIFEST:-$OUT_DIR/manifest.json}"
export ORACLE_KEYPAIR="${ORACLE_KEYPAIR:-$OUT_DIR/oracle-keypair.json}"
if [ "${RUN_EXEC:-}" = "1" ]; then exec node_modules/.bin/tsx "$@"; fi   # long-running daemons (they mask secrets themselves): signals reach the process directly
npx -y tsx "$@" 2>&1 | grep -v '^npm warn' | sed -E 's/api-key=[^ "&]*/api-key=***/g'
exit "${PIPESTATUS[0]}"
