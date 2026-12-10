#!/usr/bin/env bash
# DEVNET ONLY. Round-9 core-upgrade liquidation rehearsal on the third round-8 mirror (driven mock-Pyth feeds).
#   _r9-liq.sh deploy                    the mirror: scripts/_r9-liq-deploy.ts --devnet with the LIVE (2bb0aa2) ELFs
#   _r9-liq.sh run <script.ts> [args]    a script with the mirror's manifest / keys / devnet RPC
#   _r9-liq.sh drive-start | drive-stop  the price driver (replaces the two Pyth quote keepers; lock file with its pid)
#   _r9-liq.sh liq-start | liq-stop      the PRODUCTION liquidator through scripts/lean-r5-liquidator-start.sh --live
#   _r9-liq.sh upgrade <program> <rev>   scripts/lean-r9-devnet.sh upgrade on this mirror
# Logs go to $LIQ_OUT (masked). The RPC key is read from ~/.helius into the URL only.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
export LIQ_OUT="${LIQ_OUT:-/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c/lean-devnet/6addc73/liq}"
export R9_MANIFEST="$LIQ_OUT/manifest-r8-mirror3.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-r9-liq-devnet"
export R9_SCRATCH="/tmp/lean-r9-liq-mirror3"
export V2_KEY_DIR="$R9_KEY_DIR"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
TAG=manifest-r8-mirror3
mkdir -p "$LIQ_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_BUILD_DIR=/home/ubuntu/build-tree/2bb0aa2/percolator-lean/build V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" \
      IM_BPS=500 MM_BPS=250 INS_WITHDRAW_DELAY_SLOTS=250 VAULT_LOCKUP_SLOTS=150 PRIZE_USD="${PRIZE_USD:-200}" BUFFER_USD="${BUFFER_USD:-20}" LIQ_USD="${LIQ_USD:-45}" LIQ_LAYOUT=shared \
      npx tsx scripts/_r9-liq-deploy.ts --devnet 2>&1 | mask ;;
  run)
    shift; SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx "$@" 2>&1 | mask ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx scripts/_r9-liq-drive.ts 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver.log'" >/dev/null 2>&1 &
    sleep 4; echo "driver started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver.log" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  liq-start)
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\nHEALTH_FILE=%s\nBUDGET_DIR=%s\n' "$R9_KEY_DIR/liquidator.json" "$R9_SCRATCH/liquidator-$TAG.lock" "$R9_SCRATCH/liquidator-$TAG.health.json" "$R9_SCRATCH/liq-budget-$TAG" > "$R9_SCRATCH/liquidator-$TAG.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$R9_MANIFEST" LEAN_R5_LIQUIDATOR_ENV="$R9_SCRATCH/liquidator-$TAG.env" R5_LIQUIDATOR_PAUSE="$R9_SCRATCH/liquidator.pause" R5_LIQUIDATOR_LOG="$LIQ_OUT/liquidator.out" "${LIQ_REPO:-.}/scripts/lean-r5-liquidator-start.sh" --live ;;   # LIQ_REPO: the checkout whose liquidator is started (default: this copy)
  liq-print)
    LEAN_MANIFEST="$R9_MANIFEST" LEAN_R5_LIQUIDATOR_ENV="$R9_SCRATCH/liquidator-$TAG.env" scripts/lean-r5-liquidator-start.sh --print ;;
  liq-stop)
    f="$R9_SCRATCH/liquidator-$TAG.lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  upgrade)
    scripts/lean-r9-devnet.sh upgrade "$2" "$3" ;;
  *) echo "usage: $0 deploy | run <script.ts> [args] | drive-start | drive-stop | liq-start | liq-stop | upgrade <program> <rev>" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
