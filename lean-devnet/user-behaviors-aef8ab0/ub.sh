#!/usr/bin/env bash
# DEVNET ONLY. "Normal user behaviors" audit of percolator-lean aef8ab0 (program source == d8dee78 == round-12 mainnet bytes;
# the d8dee78 ELFs are byte-identical to bc2a0c6: pins-d8dee78.json) on a FRESH round-11-shaped bed (NEW program ids,
# mock-Pyth feeds through the oracle adapter, the price driver, maxStaleness 2000 so a stale wind-down needs ~15 min).
#   ub.sh deploy                 scripts/_ub-deploy.ts --devnet with the d8dee78 ELFs
#   ub.sh j <phase> [args]       scripts/_ub3-devnet.ts <phase> (rows -> journey/rows.jsonl)
#   ub.sh bed <args>             scripts/_r9-liq9-bed.ts (goto <btc%> <eth%> | state | ...)
#   ub.sh run <script.ts> [args]
#   ub.sh drive-start | drive-stop
# The RPC key is read from ~/.helius into the URL only and masked in every output.
set -uo pipefail
B=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$B/../.." && pwd); cd "$REPO"
export LIQ_OUT="$B/bed" UB_OUT="$B/journey"
export R9_MANIFEST="$LIQ_OUT/manifest-ub3-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-aef8ab0-ub4-devnet"
export R9_SCRATCH="/tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/ub4"
export V2_KEY_DIR="$R9_KEY_DIR" UB_PINS="$B/pins-d8dee78.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
mkdir -p "$LIQ_OUT" "$UB_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" V2_ROUND=11 V2_BUILD_DIR=/home/ubuntu/build-tree/d8dee78/src/build VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 MAX_STALENESS=2000 \
      PRIZE_USD="${PRIZE_USD:-200}" INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 BUFFER_AUTH=module BUFFER_USD="${BUFFER_USD:-20}" LIQ_USD="${LIQ_USD:-45}" \
      INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 LIQ_LAYOUT=shared \
      npx tsx scripts/_ub-deploy.ts --devnet 2>&1 | mask ;;
  j) shift; scripts/lean-r9-devnet.sh run scripts/_ub3-devnet.ts "$@" ;;
  bed) shift; scripts/lean-r9-devnet.sh run scripts/_r9-liq9-bed.ts "$@" ;;
  run) shift; scripts/lean-r9-devnet.sh run "$@" ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx scripts/_r9-liq9-drive.ts 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver-log.txt'" >/dev/null 2>&1 &
    sleep 6; echo "driver started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver-log.txt" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  *) echo "usage: $0 deploy | j <phase> | bed <args> | run <ts> | drive-start | drive-stop" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
