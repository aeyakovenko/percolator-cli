#!/usr/bin/env bash
# DEVNET ONLY. Liquidations on a ROUND-10-layout deployment (9db4c10 matcher + vault: 1,856 B ctx, AMM entry cap 609; module pools, queued vault)
# ctx) under driven mock-Pyth prices (scripts/_r9-liq9-mock.ts), with the PRODUCTION liquidator of this checkout.
#   _r10-liq.sh deploy                   scripts/_r10-liq-deploy.ts --devnet (the runbook with the feed account + cranker substituted)
#   _r10-liq.sh run <script.ts> [args]   a script with the deployment's manifest / keys / devnet RPC (scripts/lean-r9-devnet.sh run)
#   _r10-liq.sh bed <args>               scripts/_r9-liq9-bed.ts
#   _r10-liq.sh drive-start | drive-stop the price driver (stands in for the two Pyth quote keepers; lock file with its pid)
#   _r10-liq.sh liq-start | liq-stop     the production liquidator through scripts/lean-r9-devnet.sh start (the Pyth keepers
#                                        are held back by their production PAUSE file: the feeds here are mock_pyth accounts)
# Evidence dir $LIQ_OUT (lean-devnet/9db4c10/liq10); the RPC key is read from ~/.helius into the URL only and masked.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
export LIQ_OUT="${LIQ_OUT:-$REPO/lean-devnet/9db4c10/liq10}"
export R9_MANIFEST="$LIQ_OUT/manifest-liq10-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-9db4c10-liq10-devnet"
export R9_SCRATCH="/tmp/lean-9db4c10-liq10"
export V2_KEY_DIR="$R9_KEY_DIR"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
mkdir -p "$LIQ_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" V2_ROUND=10 VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 PRIZE_USD="${PRIZE_USD:-200}" BUFFER_AUTH=module BUFFER_USD="${BUFFER_USD:-20}" LIQ_USD="${LIQ_USD:-45}" \
      INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 LIQ_LAYOUT=shared \
      npx tsx scripts/_r10-liq-deploy.ts --devnet 2>&1 | mask ;;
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
  *) echo "usage: $0 deploy | run <script.ts> [args] | bed <args> | drive-start | drive-stop | liq-start | liq-stop" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
