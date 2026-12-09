#!/usr/bin/env bash
# DEVNET ONLY. Round 8 (the live round moved onto the 2bb0aa2 insurance module, upgraded in place) rehearsed on a
# devnet mirror of the live round-7 layout (lean-devnet/r8/manifest-r7-mirror.json: the five cac0572 ELFs, two Pyth-fed
# markets IM 500 / MM 250, the ~19x cross against the OracleAmm, the canary, 152 B insurance pools with 88 B receipts,
# buffers with bufferAuth = the funder — lean-devnet/r8/README.md says how it was made).
#   scripts/lean-r8-devnet.sh start old|new [logdir]   the PRODUCTION start scripts (2 keepers + liquidator) on the old /
#                                                  the new manifest
#   scripts/lean-r8-devnet.sh migrate [args]       scripts/lean-mainnet-r8-migrate.ts --devnet [args] (env passes through)
#   scripts/lean-r8-devnet.sh third setup|out      scripts/_r8-devnet-third.ts: a third party with its own key
#   scripts/lean-r8-devnet.sh vault partial|unwind scripts/_r8-devnet-vault.ts: the LP vault with inventory open / unwound
#   scripts/lean-r8-devnet.sh monitor old|new      one line of scripts/_lean-oi-monitor.ts --once
#   scripts/lean-r8-devnet.sh stop old|new         SIGTERM that manifest's keepers / liquidator by the pid in THEIR lock files
#   scripts/lean-r8-devnet.sh run <script.ts> [args]
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
# Nothing here reads or writes a mainnet pause / lock / health file: the pause files point into the scratch directory,
# each liquidator has its own lock / health / budget files there, and the keepers' locks are per market account.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/r8
OLD="$REPO/$D/manifest-r7-mirror.json"; NEW="$REPO/$D/manifest-v5-devnet.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
KEYS="${R8_DEVNET_KEYS:-$HOME/.config/solana/lean-r7-mirror-devnet}"
SCRATCH="${R8_SCRATCH:-${TMPDIR:-/tmp}/lean-r8-rehearsal}"
which() { case "${1:-}" in old) echo "$OLD" ;; new) echo "$NEW" ;; *) echo "say old or new" >&2; exit 64 ;; esac; }
devnet_only() { grep -q '"cluster": "devnet' "$1" || { echo "$1 is not a devnet manifest" >&2; exit 2; }; }
case "${1:-}" in
  start)
    M=$(which "${2:-}") || exit 64; devnet_only "$M"; L="$REPO/$D/${3:-keepers-$2}"; mkdir -p "$L" "$SCRATCH"
    printf 'ORACLE_KEYPAIR=%s\nFEE_PAYER=oracle\nBUDGET_SOL_PER_DAY=5\n' "$KEYS/liquidator.json" > "$SCRATCH/keepers.env"
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\nHEALTH_FILE=%s\nBUDGET_DIR=%s\n' "$KEYS/liquidator.json" "$SCRATCH/liquidator-$2.lock" "$SCRATCH/liquidator-$2.health.json" "$SCRATCH/liq-budget-$2" > "$SCRATCH/liquidator-$2.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$M" LEAN_R5_KEEPERS_ENV="$SCRATCH/keepers.env" R5_KEEPERS_PAUSE="$SCRATCH/keepers.pause" R5_KEEPER_LOG_DIR="$L" scripts/lean-r5-keepers-start.sh --live
    LEAN_MANIFEST="$M" LEAN_R5_LIQUIDATOR_ENV="$SCRATCH/liquidator-$2.env" R5_LIQUIDATOR_PAUSE="$SCRATCH/liquidator.pause" R5_LIQUIDATOR_LOG="$L/liquidator.out" scripts/lean-r5-liquidator-start.sh --live ;;
  migrate)
    devnet_only "$OLD"; shift
    R8_MANIFEST="$OLD" R8_NEW_MANIFEST="$NEW" R8_KEY_DIR="$KEYS" R8_LIQ_HEALTH="$SCRATCH/liquidator-new.health.json" SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r8-migrate.ts --devnet "$@" 2>&1 | mask ;;
  vault)
    devnet_only "$NEW"; shift
    R8_NEW_MANIFEST="$NEW" SOLANA_RPC_URL="$RPC" npx tsx scripts/_r8-devnet-vault.ts "$@" 2>&1 | mask ;;
  third)
    devnet_only "$OLD"; shift
    R8_MANIFEST="$OLD" R8_KEY_DIR="$KEYS" SOLANA_RPC_URL="$RPC" npx tsx scripts/_r8-devnet-third.ts "$@" 2>&1 | mask ;;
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
  *) echo "usage: $0 start old|new [logdir] | migrate [args] | third setup|out | monitor old|new | stop old|new | run <script.ts> [args]" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
