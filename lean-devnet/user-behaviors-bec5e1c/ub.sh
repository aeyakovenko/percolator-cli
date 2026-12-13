#!/usr/bin/env bash
# DEVNET ONLY. "Normal user behaviors" audit of percolator-lean bec5e1c on the bc2a0c6 flash-liq devnet bed
# (lean-devnet/flash-liq-bc2a0c6: same program ids / markets / mock-Pyth feeds; program source == bec5e1c up to comments).
#   ub.sh j <phase> [args]       scripts/_ub2-devnet.ts <phase> (rows -> journey/rows.jsonl)
#   ub.sh bed <args>             scripts/_r9-liq9-bed.ts (goto <btc%> <eth%> | state | ...)
#   ub.sh run <script.ts> [args]
#   ub.sh drive-start | drive-stop
# The RPC key is read from ~/.helius into the URL only and masked in every output.
set -uo pipefail
B=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$B/../.." && pwd); cd "$REPO"
export LIQ_OUT="$B/bed" UB_OUT="$B/journey"
export R9_MANIFEST="$LIQ_OUT/manifest-fl-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-bc2a0c6-fl-devnet"
export R9_SCRATCH="/tmp/lean-bc2a0c6-fl"
export V2_KEY_DIR="$R9_KEY_DIR"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mkdir -p "$LIQ_OUT" "$UB_OUT" "$R9_SCRATCH"
case "${1:-}" in
  j) shift; scripts/lean-r9-devnet.sh run scripts/_ub2-devnet.ts "$@" ;;
  bed) shift; scripts/lean-r9-devnet.sh run scripts/_r9-liq9-bed.ts "$@" ;;
  run) shift; scripts/lean-r9-devnet.sh run "$@" ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx scripts/_r9-liq9-drive.ts 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver-log.txt'" >/dev/null 2>&1 &
    sleep 6; echo "driver started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver-log.txt" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  *) echo "usage: $0 j <phase> | bed <args> | run <ts> | drive-start | drive-stop" >&2; exit 64 ;;
esac
