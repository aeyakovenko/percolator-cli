#!/usr/bin/env bash
# DEVNET ONLY: run.sh <phase> [log-name] — scripts/_antt-insfull-devnet-032604b.ts with the Helius devnet RPC (key masked in all output)
# phases in order: prep core extend to-lean setup rehearse lean to-antt antt to-lean lean2 cleanup token-deltas programdata compare
# long phases stop at a segment boundary after BUDGET_MS (default 300000): exit 3 = run the same phase again
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd); cd "$REPO"
D=lean-devnet/antt-insfull-032604b; LOG="$D/${2:-$1}.txt"
SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")" timeout 590 npx tsx scripts/_antt-insfull-devnet-032604b.ts "$1" 2>&1 \
  | sed -u -E 's/(api[-_]?key=)[^ &"]+/\1***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn' | tee -a "$LOG"
exit "${PIPESTATUS[0]}"
