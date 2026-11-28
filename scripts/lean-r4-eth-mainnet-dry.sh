#!/usr/bin/env bash
# READ-ONLY mainnet preview: runs scripts/lean-mainnet-r4-eth.ts (or SCRIPT=scripts/lean-mainnet-r4-amm-b8208ca.ts) in DRY mode (no --live:
# nothing is sent, the manifest is not written) against the mainnet RPC. Refuses --live.
# The Helius key is read from ~/.helius, never printed, and masked in all output.
set -euo pipefail
for a in "$@"; do [ "$a" = "--live" ] && { echo "this wrapper is DRY only" >&2; exit 1; }; done
cd "$(dirname "$0")/.."
set +x
key="$(tr -d ' \n\r' < "$HOME/.helius")"
export SOLANA_RPC_URL="https://mainnet.helius-rpc.com/?api-key=${key}"
unset key
unset CONFIRM_MAINNET
export LEAN_MANIFEST="${LEAN_MANIFEST:-lean-mainnet-r4.json}"
npx -y tsx "${SCRIPT:-scripts/lean-mainnet-r4-eth.ts}" "$@" 2>&1 | grep -v '^npm warn' | sed -E 's/api-key=[^ "&]*/api-key=***/g'
exit "${PIPESTATUS[0]}"
