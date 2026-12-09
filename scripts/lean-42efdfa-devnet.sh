#!/usr/bin/env bash
# DEVNET ONLY. percolator-lean 42efdfa (Typed-DSL Core + #42 / #45 / #46): the devnet runs behind lean-devnet/42efdfa/README.md.
#   scripts/lean-42efdfa-devnet.sh mirror        the live round-7 layout at the LIVE code (8dc1bbe = the 08abab6 core /
#                                                adapter / matcher / reward ELFs + the 8dc1bbe insurance module) on NEW
#                                                devnet program ids: two Pyth-fed markets at IM 500 / MM 250, 3-seed pools,
#                                                buffers (bufferAuth = the funder), an OracleAmm ctx + LP, ONE cross
#                                                portfolio at 95 % of the IM limit, the shared takeover portfolio
#                                                -> lean-devnet/42efdfa/inplace/manifest-mirror.json
#   scripts/lean-42efdfa-devnet.sh bed <cmd>     scripts/_r7-cross-liq-devnet.ts on the mirror's programs (TAG=U): the same
#                                                layout on two CUSTOM-feed markets whose price we drive
#   scripts/lean-42efdfa-devnet.sh canary <args> scripts/lean-r7-canary.ts --devnet on the bed (the ~19.8x canary)
#   scripts/lean-42efdfa-devnet.sh start|stop    the PRODUCTION start scripts (2 keepers + liquidator) on the mirror
#   scripts/lean-42efdfa-devnet.sh liq-bed start|stop   the PRODUCTION liquidator on the bed's manifest (own session)
#   scripts/lean-42efdfa-devnet.sh inplace <phase> [args]   scripts/_lean-42efdfa-devnet.ts on the mirror + bed
#   scripts/lean-42efdfa-devnet.sh fresh         a complete 42efdfa deployment on new ids (V2_REV=42efdfa)
#                                                -> lean-devnet/42efdfa/manifest-v2-devnet.json
#   scripts/lean-42efdfa-devnet.sh issues <rev> <which>   scripts/_lean-42efdfa-issues-devnet.ts (#42 / #45 / #46 on a core of <rev>)
#   scripts/lean-42efdfa-devnet.sh run <script.ts> [args]
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
# No mainnet pause / lock / health file is read or written: everything of the keepers lives in $SCRATCH.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/42efdfa
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
KEYS="$HOME/.config/solana/lean-42efdfa-inplace-devnet"; MIRROR="$REPO/$D/inplace/manifest-mirror.json"
FRESH_KEYS="$HOME/.config/solana/lean-42efdfa-devnet"; FRESH_MANI="$REPO/$D/manifest-v2-devnet.json"
BED_OUT="$REPO/$D/inplace/bed"; BED_MANI="$BED_OUT/manifest-bed-U.json"
SCRATCH="${X42_SCRATCH:-${TMPDIR:-/tmp}/lean-42efdfa-rehearsal}"
TARGET="${TARGET_USD:-693.42}"
# the round-7 runbook's environment (scripts/lean-mainnet-r7-migrate.ts deployEnv)
LAYOUT=(PRIZE_USD="$TARGET" BUFFER_USD="$TARGET" BUFFER_AUTH=wallet INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 MAX_FRONT_BPS=5000 MAX_MOVE_BPS=5 IM_BPS=500 MM_BPS=250 LIQ_USD=45 LIQ_LAYOUT=shared PRIZE_LAYOUT=cross PRIZE_LEVERAGE=max AMM_CAPS=prize FUND_CAP_8H_BPS=5 FUND_BPS_PER_STEP=1 V2_ROUND=7)
case "${1:-}" in
  mirror)
    mkdir -p "$D/inplace"
    env "${LAYOUT[@]}" V2_REV=8dc1bbe V2_DEVNET_KEY_DIR="$KEYS" V2_MANIFEST="$MIRROR" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  fresh)
    env "${LAYOUT[@]}" V2_REV=42efdfa V2_DEVNET_KEY_DIR="$FRESH_KEYS" V2_MANIFEST="$FRESH_MANI" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  bed)
    shift; mkdir -p "$BED_OUT"
    V2_MANIFEST="${BED_BASE:-$MIRROR}" V2_DEVNET_KEY_DIR="${BED_KEYS:-$KEYS}" OUT="${BED_DIR:-$BED_OUT}" TAG="${TAG:-U}" TARGET_USD="$TARGET" npx tsx scripts/_r7-cross-liq-devnet.ts "$@" 2>&1 | mask ;;
  canary)
    shift
    CK="$KEYS/canary-${CANARY_TAG:-bed}"; mkdir -p -m 700 "$CK"
    CANARY_MANIFEST="${CANARY_MANIFEST:-$BED_MANI}" CANARY_KEY_DIR="$CK" npx tsx scripts/lean-r7-canary.ts --devnet "$@" 2>&1 | mask ;;
  start)
    L="$REPO/$D/inplace/${2:-logs-keepers}"; mkdir -p "$L" "$SCRATCH"
    printf 'ORACLE_KEYPAIR=%s\nFEE_PAYER=oracle\nBUDGET_SOL_PER_DAY=5\n' "$KEYS/liquidator.json" > "$SCRATCH/keepers.env"
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\nHEALTH_FILE=%s\nBUDGET_DIR=%s\n' "$KEYS/liquidator.json" "$SCRATCH/liquidator.lock" "$SCRATCH/liquidator.health.json" "$SCRATCH/liq-budget" > "$SCRATCH/liquidator.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$MIRROR" LEAN_R5_KEEPERS_ENV="$SCRATCH/keepers.env" R5_KEEPERS_PAUSE="$SCRATCH/keepers.pause" R5_KEEPER_LOG_DIR="$L" scripts/lean-r5-keepers-start.sh --live
    LEAN_MANIFEST="$MIRROR" LEAN_R5_LIQUIDATOR_ENV="$SCRATCH/liquidator.env" R5_LIQUIDATOR_PAUSE="$SCRATCH/liquidator.pause" R5_LIQUIDATOR_LOG="$L/liquidator.out" scripts/lean-r5-liquidator-start.sh --live ;;
  stop)
    for mk in $(node -e 'const m=require(process.argv[1]);console.log(Object.values(m.markets).map(x=>x.market).join(" "))' "$MIRROR"); do
      f="${TMPDIR:-/tmp}/lean-quote-keeper-$mk.lock"; [ -r "$f" ] || { echo "$mk: no keeper lock"; continue; }
      pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "$mk: keeper pid $pid stopped" || echo "$mk: pid $pid already gone"
    done
    f="$SCRATCH/liquidator.lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  liq-bed)
    mkdir -p "$SCRATCH" "$BED_OUT"
    LM="${LIQ_MANIFEST:-$BED_MANI}"; LOG="${LIQ_LOG:-$BED_OUT/liquidator-bed.txt}"
    case "${2:-}" in
      start)
        setsid bash -c "LEAN_MANIFEST='$LM' LEAN_RPC_URL='$RPC' LIQUIDATOR_KEYPAIR='${BED_KEYS:-$KEYS}/liquidator.json' WINDDOWN_CLOSE=on POLL_MS=2000 TAKEOVER_SLICE=on UNLOAD=on TAKEOVER_WHEN_STUCK=stop BUFFER_MIN_USD=1 BUDGET_SOL_PER_DAY=2 STATS_MS=60000 BUDGET_DIR=$SCRATCH/liq-bed LOCK_FILE=$SCRATCH/liq-bed.lock HEALTH_FILE=$SCRATCH/liq-bed.health npx tsx scripts/_lean-liquidator.ts --live 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LOG'" &
        echo $! > "$SCRATCH/liq-bed.pgid"; echo "bed liquidator started (session $(cat "$SCRATCH/liq-bed.pgid")) -> $LOG" ;;
      stop)
        P=$(cat "$SCRATCH/liq-bed.pgid" 2>/dev/null) || { echo "no bed liquidator"; exit 0; }
        kill -INT -- "-$P" 2>/dev/null; sleep 6; kill -TERM -- "-$P" 2>/dev/null; rm -f "$SCRATCH/liq-bed.pgid"; echo "bed liquidator stopped" ;;
      *) echo "liq-bed start|stop" >&2; exit 64 ;;
    esac ;;
  inplace)
    shift
    X42_MANIFEST="$MIRROR" X42_BED="$BED_OUT/bed-U.json" X42_KEY_DIR="$KEYS" X42_OUT="$REPO/$D/inplace" npx tsx scripts/_lean-42efdfa-devnet.ts "$@" 2>&1 | mask ;;
  issues)
    shift
    X42_KEY_DIR="$HOME/.config/solana/lean-42efdfa-issues-devnet" X42_OUT="$REPO/$D/issues" npx tsx scripts/_lean-42efdfa-issues-devnet.ts "$@" 2>&1 | mask ;;
  run)
    shift; npx tsx "$@" 2>&1 | mask ;;
  *) echo "usage: $0 mirror | bed <cmd> | canary <args> | start | stop | liq-bed start|stop | inplace <phase> | fresh | issues <rev> <which> | run <script.ts> [args]" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
