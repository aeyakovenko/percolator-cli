#!/usr/bin/env bash
# DEVNET ONLY. LIVENESS/SAFETY gate rehearsal of percolator-lean b0a15c8 on a FRESH round-11-shaped devnet bed (new program ids,
# mock-Pyth feeds through the oracle adapter, the production liquidator, the price driver), upgrade authorities BURNED, then our full exit.
#   _lg.sh deploy                         scripts/_ub-deploy.ts --devnet (lean-v2-deploy with the b0a15c8 pins (== 864fb73 ELFs), mock feeds, #95-C deposit)
#   _lg.sh j <phase> [args]               scripts/_lg-devnet.ts <phase> (the user journey; rows -> $UB_OUT/rows.jsonl)
#   _lg.sh bed <args>                     scripts/_r9-liq9-bed.ts (goto <btc%> <eth%> | state | ...)
#   _lg.sh drive-start | drive-stop       the price driver
#   _lg.sh liq-start | liq-stop   the production liquidator (Pyth keepers held back: mock feeds)
# Everything under lean-devnet/liveness-gate-$LG_REV/ (LG_REV = b0a15c8 default, d381ea9); the RPC key is read from ~/.helius into the URL only and masked.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
LG_REV="${LG_REV:-b0a15c8}"   # the build under test (b0a15c8 bed, then the d381ea9 bed)
B="$REPO/lean-devnet/liveness-gate-$LG_REV"
export LIQ_OUT="$B/bed" UB_OUT="$B/journey"
export R9_MANIFEST="$LIQ_OUT/manifest-lg-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-${LG_REV}-lg-devnet"
export R9_SCRATCH="/tmp/lean-${LG_REV}-lg"
export V2_KEY_DIR="$R9_KEY_DIR" UB_PINS="$B/pins-${LG_REV}.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
mkdir -p "$LIQ_OUT" "$UB_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" V2_ROUND=11 V2_BUILD_DIR=/home/ubuntu/build-tree/${LG_REV}/src/build VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      PRIZE_USD="${PRIZE_USD:-200}" INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 BUFFER_AUTH=module BUFFER_USD="${BUFFER_USD:-20}" LIQ_USD="${LIQ_USD:-45}" \
      INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 LIQ_LAYOUT=shared \
      npx tsx scripts/_ub-deploy.ts --devnet 2>&1 | mask ;;
  j) shift; scripts/lean-r9-devnet.sh run scripts/_lg-devnet.ts "$@" ;;
  run) shift; scripts/lean-r9-devnet.sh run "$@" ;;
  bed) shift; scripts/lean-r9-devnet.sh run scripts/_r9-liq9-bed.ts "$@" ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx scripts/_r9-liq9-drive.ts 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver-log.txt'" >/dev/null 2>&1 &
    sleep 5; echo "driver started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver-log.txt" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  liq-start) touch "$R9_SCRATCH/keepers.pause"; scripts/lean-r9-devnet.sh start "$LIQ_OUT/keepers" ;;
  liq-stop)
    f="$R9_SCRATCH/liquidator-$(basename "$R9_MANIFEST" .json).lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  *) echo "usage: $0 deploy | j <phase> [args] | bed <args> | drive-start | drive-stop | liq-start | liq-stop" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
