#!/usr/bin/env bash
# DEVNET ONLY: run.sh <phase> [log-name] — scripts/_antt-insfull-devnet.ts with the Helius devnet RPC (key masked in all output)
# phases in order: setup lean extend to-antt antt to-lean lean2 cleanup compare   (restore = to-lean, idempotent)
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd); cd "$REPO"
D=lean-devnet/antt-insfull-ea503af; LOG="$D/${2:-$1}.txt"
SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")" npx tsx scripts/_antt-insfull-devnet.ts "$1" 2>&1 \
  | sed -u -E 's/(api[-_]?key=)[^ &"]+/\1***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn' | tee -a "$LOG"
exit "${PIPESTATUS[0]}"
