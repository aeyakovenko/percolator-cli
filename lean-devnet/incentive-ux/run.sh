#!/usr/bin/env bash
# DEVNET ONLY: the incentives user-journey test (scripts/_inc-ux-devnet.ts) on the round-11 devnet mirror.
# NOTE (fe3ad04): the script now targets percolator-lean fe3ad04 by default; for new runs use lean-devnet/incentives-fe3ad04/{gov-veto,ux}/run.sh (this wrapper writes into the 8b17ebc-era evidence dir).
#   run.sh <log> [script]     output (api-key / Bearer masked) tee'd to lean-devnet/incentive-ux/logs/<log>.txt
# Env passed through: IUX_TAG (one distributor + four wallets per tag), IUX_EPOCH (slots, default 200), IUX_FIXED.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
D="$WT/lean-devnet/incentive-ux"; mkdir -p "$D/logs"
LOG="$D/logs/$1.txt"; SCRIPT="${2:-scripts/_inc-ux-devnet.ts}"
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
npx tsx "$SCRIPT" 2>&1 | mask | tee "$LOG"
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
