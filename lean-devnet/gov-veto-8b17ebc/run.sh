#!/usr/bin/env bash
# DEVNET ONLY: percolator-lean 8b17ebc veto smoke (scripts/_gov-veto-devnet.ts).
#   run.sh <log> <phase>    output (api-key masked) tee'd to lean-devnet/gov-veto-8b17ebc/logs/<log>.txt
# Env passed through: GV_TAG (one set of realms / distributor per tag), GV_EPOCH (slots, default 200).
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
D="$WT/lean-devnet/gov-veto-8b17ebc"; mkdir -p "$D/logs"
LOG="$D/logs/$1.txt"; PHASE="$2"
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
npx tsx scripts/_gov-veto-devnet.ts "$PHASE" 2>&1 | mask | tee "$LOG"
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
