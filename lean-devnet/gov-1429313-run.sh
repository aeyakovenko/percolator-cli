#!/usr/bin/env bash
# DEVNET ONLY: percolator-lean 1429313 (#95-A) governance verification (scripts/_gov-1429313-devnet.ts).
#   gov-1429313-run.sh <log> <phase>   phases: deploy | gov | inc | stack | reserve | hijack
set -uo pipefail
WT=$(cd "$(dirname "$0")/.." && pwd); cd "$WT"
D="$WT/lean-devnet/gov-1429313"; mkdir -p "$D/logs"
LOG="$D/logs/$1.txt"; PHASE="$2"
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
GV_REV=fe3ad04 npx tsx scripts/_gov-1429313-devnet.ts "$PHASE" 2>&1 | mask | tee "$LOG"
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
