#!/usr/bin/env bash
# DEVNET ONLY. Round 7 (the round-6 money moved onto new high-risk markets: one cross-margined prize against a new
# OracleAmm ctx) rehearsed on the devnet mirror of the live round-6 layout (lean-devnet/r6/manifest-v3-devnet.json: the
# result of the round-6 migration rehearsal — two Pyth-fed markets, per-market 2x prize pairs, a flat AMM LP, 3-seed
# 8dc1bbe insurance pools, buffers with bufferAuth = the funder, exactly as on mainnet).
#   scripts/lean-r7-devnet.sh prep                 copy that manifest to lean-devnet/r7/manifest-r6-mirror.json
#   scripts/lean-r7-devnet.sh start old|new [logdir]   the PRODUCTION start scripts (2 keepers + liquidator) on the old /
#                                                  the new manifest
#   scripts/lean-r7-devnet.sh migrate [args]       scripts/lean-mainnet-r7-migrate.ts --devnet [args] (env passes through)
#   scripts/lean-r7-devnet.sh third setup|out      scripts/_r7-devnet-third.ts: a third party with its own key
#   scripts/lean-r7-devnet.sh monitor old|new      one line of scripts/_lean-oi-monitor.ts --once
#   scripts/lean-r7-devnet.sh stop old|new         SIGTERM that manifest's keepers / liquidator by the pid in THEIR lock files
#   scripts/lean-r7-devnet.sh run <script.ts> [args]
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
# Nothing here reads or writes a mainnet pause / lock / health file: the pause files point into the scratch directory,
# each liquidator has its own lock / health / budget files there, and the keepers' locks are per market account.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/r7
OLD="$REPO/$D/manifest-r6-mirror.json"; NEW="$REPO/$D/manifest-v4-devnet.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
KEYS="${R7_DEVNET_KEYS:-$HOME/.config/solana/lean-r6-mirror-devnet}"
SCRATCH="${R7_SCRATCH:-${TMPDIR:-/tmp}/lean-r7-rehearsal}"
which() { case "${1:-}" in old) echo "$OLD" ;; new) echo "$NEW" ;; *) echo "say old or new" >&2; exit 64 ;; esac; }
devnet_only() { grep -q '"cluster": "devnet' "$1" || { echo "$1 is not a devnet manifest" >&2; exit 2; }; }
case "${1:-}" in
  prep)
    mkdir -p "$D"
    [ -e "$OLD" ] && { echo "$OLD exists already"; exit 0; }
    cp lean-devnet/r6/manifest-v3-devnet.json "$OLD"; devnet_only "$OLD"; echo "copied lean-devnet/r6/manifest-v3-devnet.json -> $OLD" ;;
  start)
    M=$(which "${2:-}") || exit 64; devnet_only "$M"; L="$REPO/$D/rehearsal/${3:-logs-$2}"; mkdir -p "$L" "$SCRATCH"
    printf 'ORACLE_KEYPAIR=%s\nFEE_PAYER=oracle\nBUDGET_SOL_PER_DAY=5\n' "$KEYS/liquidator.json" > "$SCRATCH/keepers.env"
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\nHEALTH_FILE=%s\nBUDGET_DIR=%s\n' "$KEYS/liquidator.json" "$SCRATCH/liquidator-$2.lock" "$SCRATCH/liquidator-$2.health.json" "$SCRATCH/liq-budget-$2" > "$SCRATCH/liquidator-$2.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$M" LEAN_R5_KEEPERS_ENV="$SCRATCH/keepers.env" R5_KEEPERS_PAUSE="$SCRATCH/keepers.pause" R5_KEEPER_LOG_DIR="$L" scripts/lean-r5-keepers-start.sh --live
    LEAN_MANIFEST="$M" LEAN_R5_LIQUIDATOR_ENV="$SCRATCH/liquidator-$2.env" R5_LIQUIDATOR_PAUSE="$SCRATCH/liquidator.pause" R5_LIQUIDATOR_LOG="$L/liquidator.out" scripts/lean-r5-liquidator-start.sh --live ;;
  migrate)
    devnet_only "$OLD"; shift
    R7_MANIFEST="$OLD" R7_NEW_MANIFEST="$NEW" R7_KEY_DIR="$KEYS" R7_LIQ_HEALTH="$SCRATCH/liquidator-new.health.json" SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r7-migrate.ts --devnet "$@" 2>&1 | mask ;;
  third)
    devnet_only "$OLD"; shift
    R7_MANIFEST="$OLD" R7_KEY_DIR="$KEYS" SOLANA_RPC_URL="$RPC" npx tsx scripts/_r7-devnet-third.ts "$@" 2>&1 | mask ;;
  monitor)
    M=$(which "${2:-}") || exit 64; devnet_only "$M"
    LEAN_MANIFEST="$M" LEAN_RPC_URL="$RPC" npx tsx scripts/_lean-oi-monitor.ts --once 2>&1 | mask ;;
  stop)
    M=$(which "${2:-}") || exit 64; devnet_only "$M"
    for mk in $(node -e 'const m=require(process.argv[1]);console.log(Object.values(m.markets).map(x=>x.market).join(" "))' "$M"); do
      f="${TMPDIR:-/tmp}/lean-quote-keeper-$mk.lock"; [ -r "$f" ] || { echo "$mk: no keeper lock"; continue; }
      pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "$mk: keeper pid $pid stopped" || echo "$mk: pid $pid already gone"
    done
    f="$SCRATCH/liquidator-$2.lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator ($2) pid $pid stopped" || echo "liquidator ($2) pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  run)
    shift; SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx "$@" 2>&1 | mask ;;
  *) echo "usage: $0 prep | start old|new [logdir] | migrate [args] | third setup|out | monitor old|new | stop old|new | run <script.ts> [args]" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
