#!/usr/bin/env bash
# DEVNET ONLY: run.sh <phase> [log-name] — scripts/_antt-ins-swap-devnet.ts with the Helius devnet RPC (key masked in all output)
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd); cd "$REPO"
D=lean-devnet/antt-ins-ea503af; LOG="$D/${2:-$1}.txt"
SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")" npx tsx scripts/_antt-ins-swap-devnet.ts "$1" 2>&1 \
  | sed -u -E 's/(api[-_]?key=)[^ &"]+/\1***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn' | tee -a "$LOG"
exit "${PIPESTATUS[0]}"
