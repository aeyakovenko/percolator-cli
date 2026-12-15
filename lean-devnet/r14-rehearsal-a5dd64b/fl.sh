#!/usr/bin/env bash
# DEVNET ONLY. Flash-liquidation test bed of the ROUND-14 ELFs (/home/ubuntu/build-tree/frozen-a5dd64b; a copy of
# lean-devnet/r13-rehearsal-1fe22d9/fl.sh): a FRESH round-13/14-shaped bed (NEW program ids, mock-Pyth feeds through the oracle adapter, the price driver). The production
# liquidator is NOT started (the flash keeper is the only liquidator on this bed).
#   fl.sh deploy                  scripts/_ub-deploy.ts --devnet with the a5dd64b pins / frozen ELFs
#   fl.sh run <script.ts> [args]  a script with this bed's manifest / keys and the devnet RPC (masked)
#   fl.sh bed <args>              scripts/_r9-liq9-bed.ts (goto <btc%> <eth%> | state | victim ... | probe ...)
#   fl.sh drive-start | drive-stop
# The RPC key is read from ~/.helius into the URL only and masked in every output.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd); cd "$REPO"
B="$REPO/lean-devnet/r14-rehearsal-a5dd64b"
export LIQ_OUT="$B/flash-bed" UB_OUT="$B/flash-bed/journey"
export R9_MANIFEST="$LIQ_OUT/manifest-fl-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-r14-devnet-a5dd64b/flash"
export R9_SCRATCH="/tmp/lean-r14-fl"
export V2_KEY_DIR="$R9_KEY_DIR" UB_PINS="$B/pins-a5dd64b.json"
unset LEAN_RPC_URL SOLANA_RPC_URL LEAN_MANIFEST
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
mkdir -p "$LIQ_OUT" "$UB_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" V2_ROUND=14 V2_BUILD_DIR=/home/ubuntu/build-tree/frozen-a5dd64b VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      PRIZE_USD="${PRIZE_USD:-200}" INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 BUFFER_AUTH=module BUFFER_USD="${BUFFER_USD:-20}" LIQ_USD="${LIQ_USD:-45}" \
      INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 LIQ_LAYOUT=shared \
      npx tsx scripts/_ub-deploy.ts --devnet 2>&1 | mask ;;
  run) shift; scripts/lean-r9-devnet.sh run "$@" ;;
  bed) shift; scripts/lean-r9-devnet.sh run scripts/_r9-liq9-bed.ts "$@" ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx scripts/_r9-liq9-drive.ts 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver-log.txt'" >/dev/null 2>&1 &
    sleep 5; echo "driver started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver-log.txt" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  *) echo "usage: $0 deploy | run <script.ts> [args] | bed <args> | drive-start | drive-stop" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
