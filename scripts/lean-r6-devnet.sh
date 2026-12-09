#!/usr/bin/env bash
# DEVNET ONLY. Round 6 (new markets on the 8dc1bbe insurance module): the devnet runs behind lean-devnet/r6/README.md.
#   scripts/lean-r6-devnet.sh mirror          a 06b4f17 deployment in the mainnet layout, exactly as the live round 5 was born
#                                             -> lean-devnet/r6/mirror/manifest-r5-mirror.json
#   scripts/lean-r6-devnet.sh mirror-migrate  scripts/lean-mainnet-r5-migrate.ts --devnet on it (in-place upgrade to 08abab6,
#                                             funded BTC / ETH at $555.73 per target, legacy BTC0 / ETH0 keep their buffers)
#                                             -> lean-devnet/r6/mirror/manifest-r5-mirror.funded.json = the live layout
#   scripts/lean-r6-devnet.sh migrate [args]  scripts/lean-mainnet-r6-migrate.ts --devnet on the mirror (extra args, e.g.
#                                             --wait, are passed through) -> lean-devnet/r6/manifest-v3-devnet.json
#   scripts/lean-r6-devnet.sh run <script.ts> [args]   any devnet script with the Helius devnet RPC in LEAN_RPC_URL /
#                                             SOLANA_RPC_URL (extra environment is passed through)
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
# Nothing here reads or writes the mainnet pause files: R6_KEEPERS_PAUSE / R6_LIQUIDATOR_PAUSE point into the rehearsal
# directory, and the devnet keepers are stopped by the pid in their own lock files.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/r6
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export LEAN_RPC_URL="$SOLANA_RPC_URL"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
KEYS="$HOME/.config/solana/lean-r6-mirror-devnet"
SCRATCH="${R6_SCRATCH:-${TMPDIR:-/tmp}/lean-r6-rehearsal}"; PAUSE_K="$REPO/$D/rehearsal/keepers.pause"; PAUSE_L="$REPO/$D/rehearsal/liquidator.pause"
MIRROR="$REPO/$D/mirror/manifest-r5-mirror.json"; FUNDED="$REPO/$D/mirror/manifest-r5-mirror.funded.json"
LAYOUT=(PRIZE_USD=694.20 LIQ_USD=80 LIQ_LAYOUT=shared BUFFER_USD=694.20 BUFFER_AUTH=none PRIZE_LAYOUT=pairs PRIZE_LEVERAGE=2 AMM_CAPS=prize INS_COOLDOWN_SLOTS=0)
case "${1:-}" in
  mirror)
    mkdir -p "$D/mirror"
    env "${LAYOUT[@]}" V2_REV=06b4f17 V2_DEVNET_KEY_DIR="$KEYS" V2_MANIFEST="$MIRROR" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  mirror-migrate)
    MIG_MANIFEST="$MIRROR" MIG_KEY_DIR="$KEYS" TARGET_USD="${TARGET_USD:-555.73}" npx tsx scripts/lean-mainnet-r5-migrate.ts --devnet 2>&1 | mask ;;
  migrate)
    shift
    R6_MANIFEST="$FUNDED" R6_KEY_DIR="$KEYS" R6_NEW_MANIFEST="$REPO/$D/manifest-v3-devnet.json" \
      R6_KEEPERS_PAUSE="${R6_KEEPERS_PAUSE:-$REPO/$D/rehearsal/keepers.pause}" R6_LIQUIDATOR_PAUSE="${R6_LIQUIDATOR_PAUSE:-$REPO/$D/rehearsal/liquidator.pause}" \
      npx tsx scripts/lean-mainnet-r6-migrate.ts --devnet "$@" 2>&1 | mask ;;
  third)
    shift; R6_MANIFEST="$FUNDED" R6_KEY_DIR="$KEYS" npx tsx scripts/_r6-devnet-third.ts "$@" 2>&1 | mask ;;
  start)   # start <manifest>: the PRODUCTION start scripts (keepers + liquidator) on a devnet manifest, devnet settings
    M="${2:?manifest}"; L="$REPO/$D/rehearsal/${3:-logs}"; mkdir -p "$L" "$SCRATCH"
    printf 'ORACLE_KEYPAIR=%s\nFEE_PAYER=oracle\nBUDGET_SOL_PER_DAY=5\n' "$KEYS/liquidator.json" > "$SCRATCH/keepers.env"
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\n' "$KEYS/liquidator.json" "$SCRATCH/liquidator.lock" > "$SCRATCH/liquidator.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$M" LEAN_R5_KEEPERS_ENV="$SCRATCH/keepers.env" R5_KEEPERS_PAUSE="$PAUSE_K" R5_KEEPER_LOG_DIR="$L" scripts/lean-r5-keepers-start.sh --live
    LEAN_MANIFEST="$M" LEAN_R5_LIQUIDATOR_ENV="$SCRATCH/liquidator.env" R5_LIQUIDATOR_PAUSE="$PAUSE_L" R5_LIQUIDATOR_LOG="$L/liquidator.out" scripts/lean-r5-liquidator-start.sh --live ;;
  stop-keepers)   # stop-keepers <manifest>: SIGTERM the quote keeper of every market of a devnet manifest, by the pid in ITS lock file
    M="${2:?manifest}"; grep -q '"cluster": "devnet' "$M" || { echo "not a devnet manifest" >&2; exit 2; }
    for mk in $(node -e 'const m=require(process.argv[1]);console.log(Object.values(m.markets).map(x=>x.market).join(" "))' "$M"); do
      f="${TMPDIR:-/tmp}/lean-quote-keeper-$mk.lock"; [ -r "$f" ] || { echo "$mk: no lock"; continue; }
      pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "$mk: keeper pid $pid stopped" || echo "$mk: pid $pid already gone"
    done ;;
  stop-liquidator)   # SIGTERM the rehearsal's liquidator, by the pid in ITS lock file (LOCK_FILE of the devnet settings)
    f="$SCRATCH/liquidator.lock"; [ -r "$f" ] || { echo "no liquidator lock $f"; exit 0; }
    pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone" ;;
  run)
    shift; npx tsx "$@" 2>&1 | mask ;;
  *) echo "usage: $0 mirror | mirror-migrate | migrate [args] | third <setup|withdraw|rival ...> | start <manifest> [logdir] | stop-keepers <manifest> | stop-liquidator | run <script.ts> [args]" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
