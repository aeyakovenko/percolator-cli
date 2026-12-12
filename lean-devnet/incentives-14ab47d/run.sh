#!/usr/bin/env bash
# DEVNET ONLY: percolator-lean 14ab47d incentives checks (#95-B: scripts/_inc-95b-devnet.ts). Helius devnet RPC, output
# (api-key / Bearer masked) tee'd to lean-devnet/incentives-14ab47d/logs/<log>.txt.
#   run.sh <log> <script.ts> [args]
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
D="$WT/lean-devnet/incentives-14ab47d"; mkdir -p "$D/logs"
LOG="$D/logs/$1.txt"; shift
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
npx tsx "$@" 2>&1 | mask | tee "$LOG"
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
