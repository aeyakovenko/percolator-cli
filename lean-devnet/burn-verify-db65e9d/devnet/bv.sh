#!/usr/bin/env bash
# DEVNET ONLY. Burn-verify bed for percolator-lean db65e9d: a FRESH round-11-shaped deployment (6 programs at NEW ids, the
# db65e9d ELFs == the mainnet pins, mock-Pyth feeds, insurance + buffer module pools, vault AMM, cross prize, liquidator),
# then the upgrade authority of all 6 programs burned (--final), then a full permissionless exit.
# A copy of scripts/_r11-liq.sh with its OWN key dir / scratch / manifest (never the liq11 ones).
#   bv.sh deploy | run <script.ts> [args] | bed <args> | drive-start | drive-stop | liq-start | liq-stop
# Every output passes mask(); the RPC key is read from ~/.helius into the URL only.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../../.." && pwd); cd "$REPO"
export LIQ_OUT="$REPO/lean-devnet/burn-verify-db65e9d/devnet/bed"
export R9_MANIFEST="$LIQ_OUT/manifest-bv-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-db65e9d-burnverify-devnet"
export R9_SCRATCH="/tmp/lean-db65e9d-burnverify"
export V2_KEY_DIR="$R9_KEY_DIR"
export V2_BUILD_DIR=/home/ubuntu/build-tree/db65e9d/percolator-lean/build
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
mkdir -p "$LIQ_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" V2_ROUND=11 VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 PRIZE_USD="${PRIZE_USD:-100}" BUFFER_AUTH=module BUFFER_USD="${BUFFER_USD:-20}" LIQ_USD="${LIQ_USD:-45}" \
      INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 LIQ_LAYOUT=shared \
      npx tsx scripts/_r11-liq-deploy.ts --devnet 2>&1 | mask ;;
  run) shift; scripts/lean-r9-devnet.sh run "$@" ;;
  bed) shift; scripts/lean-r9-devnet.sh run scripts/_r9-liq9-bed.ts "$@" ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    DRV="${DRIVER:-scripts/_r9-liq9-drive.ts}"
    R9_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx $DRV 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver-log.txt'" >/dev/null 2>&1 &
    sleep 5; echo "driver $DRV started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver-log.txt" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  liq-start) touch "$R9_SCRATCH/keepers.pause"; scripts/lean-r9-devnet.sh start "$LIQ_OUT/keepers" ;;
  liq-stop)
    f="$R9_SCRATCH/liquidator-$(basename "$R9_MANIFEST" .json).lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  *) echo "usage: $0 deploy | run <script.ts> [args] | bed <args> | drive-start | drive-stop | liq-start | liq-stop" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
