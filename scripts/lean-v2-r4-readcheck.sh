#!/usr/bin/env bash
# READ-ONLY check that the dual-ABI client still serves the LIVE round-4 mainnet manifest (abi r4): the oi monitor (one
# snapshot), the liquidator in --dry --once (plans + RPC simulations only) and both quote keepers in --dry. Sends NOTHING; its lock / health / budget
# files go to a scratch directory so the running keepers are not disturbed. The Helius key is never printed.
set -u
cd "$(dirname "$0")/.."
{ set +x; } 2>/dev/null
key="$(tr -d ' \n\r' < "$HOME/.helius")"
export LEAN_RPC_URL="https://mainnet.helius-rpc.com/?api-key=${key}"
unset key
export LEAN_MANIFEST="$PWD/lean-mainnet-r4.json"
TMP="$(mktemp -d /tmp/lean-r4-readcheck.XXXXXX)"
mask() { sed -E 's/api-key=[^ "&]*/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep -v 'npm warn'; }
echo "--- oi monitor (--once) on lean-mainnet-r4.json"
npx tsx scripts/_lean-oi-monitor.ts --once 2>&1 | mask | cut -c1-700
echo "--- liquidator (--dry --once) on lean-mainnet-r4.json"
LOCK_FILE="$TMP/liq.lock" HEALTH_FILE="$TMP/liq.health" BUDGET_DIR="$TMP/liq-budget" npx tsx scripts/_lean-liquidator.ts --dry --once 2>&1 | mask | cut -c1-420
# The two r4 quote keepers exactly as scripts/lean-r4-keepers-start.sh starts them (same settings file, same TIGHT /
# Pyth-AMM profile), but --dry and with scratch lock / health / budget files: they plan pushes and simulate, send nothing
# and do not touch the files of the running keepers. KEEPER_DRY_S seconds each (default 40; 0 skips this part).
if [ "${KEEPER_DRY_S:-40}" != 0 ]; then
  ( ENV_FILE="${LEAN_KEEPERS_ENV:-$HOME/.lean-r4-keepers.env}"
    if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
    PYTH_AMM=$(node -e 'const m=require(process.argv[1]);process.stdout.write(Object.values(m.markets||{}).some(x=>x.ammFeed)?"0":"1")' "$LEAN_MANIFEST" 2>/dev/null || echo 0)
    if [ "${TIGHT:-0}" = "1" ] && [ "$PYTH_AMM" = "1" ]; then
      export ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" FEED_ONLY="${FEED_ONLY:-0}" FEED_BOOK_VOL="${FEED_BOOK_VOL:-0}" FEE_PAYER="${FEE_PAYER:-oracle}"
      export MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-1000}" HEARTBEAT_FRACTION="${HEARTBEAT_FRACTION:-0.011}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.22}"
      export FEED_STREAM="${FEED_STREAM:-1}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-600}"
      THRESHOLD_BPS="${THRESHOLD_BPS:-2}"; HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-7}"
    fi
    if [ "${TIGHT:-0}" = "1" ]; then
      export FEED_STREAM="${FEED_STREAM:-1}" FEED_BOOK_VOL="${FEED_BOOK_VOL:-1}" FEE_PAYER="${FEE_PAYER:-oracle}"
      export FEED_MOVE_BPS="${FEED_MOVE_BPS:-2}" MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-5000}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-600}"
      export BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.14}"
      THRESHOLD_BPS="${THRESHOLD_BPS:-5}"; HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-7}"
    fi
    for sym in BTC ETH; do
      echo "--- quote keeper $sym (--dry, ${KEEPER_DRY_S:-40} s, scratch lock / health / budget) on lean-mainnet-r4.json"
      ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" LEAN_SYMBOL=$sym HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-20}" THRESHOLD_BPS="${THRESHOLD_BPS:-10}" FEED_MAX_AGE=150 \
        LOCK_FILE="$TMP/qk-$sym.lock" HEALTH_FILE="$TMP/qk-$sym.health" BUDGET_DIR="$TMP/qk-budget" \
        timeout -s INT "${KEEPER_DRY_S:-40}" npx tsx scripts/_lean-quote-keeper.ts --dry 2>&1 | mask | cut -c1-420
    done )
fi
rm -rf "$TMP"
