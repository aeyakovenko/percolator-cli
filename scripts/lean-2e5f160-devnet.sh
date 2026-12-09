#!/usr/bin/env bash
# DEVNET ONLY. percolator-lean 2e5f160 (Grok F3 / F7: oracle_adapter + reward_module): the devnet runs behind
# lean-devnet/2e5f160/README.md, on the round-7 mirror of lean-devnet/42efdfa (inplace/manifest-mirror.json; the five
# programs there run c1edaff = what mainnet runs).
#   scripts/lean-2e5f160-devnet.sh start|stop          the PRODUCTION start scripts (2 Pyth keepers + liquidator) on the
#                                                      mirror; logs -> lean-devnet/2e5f160/keepers/
#   scripts/lean-2e5f160-devnet.sh set <rev> <program> scripts/_lean-42efdfa-devnet.ts set (ExtendProgram when needed,
#                                                      then the pinned <rev> ELF onto the SAME program id)
#   scripts/lean-2e5f160-devnet.sh inplace <phase> ... scripts/_lean-42efdfa-devnet.ts (programs | snapshot | diff | money)
#   scripts/lean-2e5f160-devnet.sh x <phase> ...       scripts/_lean-2e5f160-devnet.ts (state | watch | f3 | reward-*)
#   scripts/lean-2e5f160-devnet.sh canary <args>       scripts/lean-r7-canary.ts --devnet on the mirror (fees for the pots)
# Everything is written to lean-devnet/2e5f160/; the RPC key is read from ~/.helius into the URL only and masked.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/2e5f160
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
KEYS="$HOME/.config/solana/lean-42efdfa-inplace-devnet"; MIRROR="$REPO/lean-devnet/42efdfa/inplace/manifest-mirror.json"
SCRATCH="${X2E_SCRATCH:-${TMPDIR:-/tmp}/lean-2e5f160-rehearsal}"
mkdir -p "$D"
case "${1:-}" in
  start)
    L="$REPO/$D/${2:-keepers}"; mkdir -p "$L" "$SCRATCH"
    printf 'ORACLE_KEYPAIR=%s\nFEE_PAYER=oracle\nBUDGET_SOL_PER_DAY=5\n' "$KEYS/liquidator.json" > "$SCRATCH/keepers.env"
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\nHEALTH_FILE=%s\nBUDGET_DIR=%s\n' "$KEYS/liquidator.json" "$SCRATCH/liquidator.lock" "$SCRATCH/liquidator.health.json" "$SCRATCH/liq-budget" > "$SCRATCH/liquidator.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$MIRROR" LEAN_R5_KEEPERS_ENV="$SCRATCH/keepers.env" R5_KEEPERS_PAUSE="$SCRATCH/keepers.pause" R5_KEEPER_LOG_DIR="$L" scripts/lean-r5-keepers-start.sh --live
    LEAN_MANIFEST="$MIRROR" LEAN_R5_LIQUIDATOR_ENV="$SCRATCH/liquidator.env" R5_LIQUIDATOR_PAUSE="$SCRATCH/liquidator.pause" R5_LIQUIDATOR_LOG="$L/liquidator.out" scripts/lean-r5-liquidator-start.sh --live ;;
  stop)
    # ONLY the mirror's two markets (the lock files are per market) and this rehearsal's own liquidator lock
    for mk in $(node -e 'const m=require(process.argv[1]);console.log(Object.values(m.markets).map(x=>x.market).join(" "))' "$MIRROR"); do
      f="${TMPDIR:-/tmp}/lean-quote-keeper-$mk.lock"; [ -r "$f" ] || { echo "$mk: no keeper lock"; continue; }
      pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "$mk: keeper pid $pid stopped" || echo "$mk: pid $pid already gone"
    done
    f="$SCRATCH/liquidator.lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  set)
    shift
    X42_MANIFEST="$MIRROR" X42_KEY_DIR="$KEYS" X42_OUT="$REPO/$D" npx tsx scripts/_lean-42efdfa-devnet.ts set "$@" 2>&1 | mask ;;
  inplace)
    shift
    X42_MANIFEST="$MIRROR" X42_KEY_DIR="$KEYS" X42_OUT="$REPO/$D" npx tsx scripts/_lean-42efdfa-devnet.ts "$@" 2>&1 | mask ;;
  x)
    shift
    X2E_MANIFEST="$MIRROR" X2E_OUT="$REPO/$D" npx tsx scripts/_lean-2e5f160-devnet.ts "$@" 2>&1 | mask ;;
  canary)
    shift
    CK="$KEYS/canary-mirror"; mkdir -p -m 700 "$CK"
    CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$CK" npx tsx scripts/lean-r7-canary.ts --devnet "$@" 2>&1 | mask ;;
  *) echo "usage: $0 start [logdir] | stop | set <rev> <program> | inplace <phase> | x <phase> | canary <args>" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
