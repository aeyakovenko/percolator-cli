#!/usr/bin/env bash
# Start the ROUND-5 Pyth oracle keepers of the v2 deployment (programs at 08abab6 since 2026-12-07; funded BTC/ETH +
# legacy BTC0/ETH0 once lean-mainnet-v2-funded.json is complete, else BTC/ETH of lean-mainnet-v2.json): scripts/_lean-quote-keeper.ts with
# ORACLE_SOURCE=pyth, one process per market. Nothing here touches the round-4 keepers: other manifest, other lock /
# health files (per market account), other budget directory (per program id), other logs, its own settings file.
#
#   scripts/lean-r5-keepers-start.sh            start both --live in the background
#   scripts/lean-r5-keepers-start.sh --dry      the same processes with --dry (no transaction is sent)
#   scripts/lean-r5-keepers-start.sh --print    print the effective settings and exit
#
# Idempotent and cron-safe: each keeper holds a per-market lock, a second instance exits at once.
# Logs: ~/lean-r5-keeper-btc.out, ~/lean-r5-keeper-eth.out (R5_KEEPER_LOG_DIR overrides the directory).
# PAUSE: while ~/.lean-r5-keepers.pause (R5_KEEPERS_PAUSE overrides the path) exists nothing is started.
# ROUND 6: once lean-mainnet-v3.json is complete (scripts/lean-mainnet-r6-migrate.ts, step 6) it is the default manifest:
# keepers for its BTC / ETH only (PYTH_SEED_TAG=r6). The round-5 markets are RESOLVED and get no keeper.
#
# Settings: plain KEY=VALUE lines in $LEAN_R5_KEEPERS_ENV (default ~/.lean-r5-keepers.env), sourced here; a value set
# there or in the environment wins over the round-5 defaults below. The round-4 file ~/.lean-r4-keepers.env is NOT read.
#
# ROUND-5 DEFAULTS (markets at maxMove 5 bps: the mark moves at most 5 bps per push, 2.5 bps per slot at best; the
# keeper's own defaults are the maxMove-100 values and would throttle — lean-devnet/dcf6996/README.md, verdict 3). FUNDING: no duty —
# at 08abab6 the adapter crank (the only thing these keepers send besides the Pyth post) computes and pays funding itself
# inside the market's frozen cap (funded markets: cap 5 bps / 8 h, fundingBpsPerStep 1); legacy BTC0/ETH0 carry none):
#   LEAN_MANIFEST=lean-mainnet-v2-funded.json when complete (scripts/lean-mainnet-r5-migrate.ts), else lean-mainnet-v2.json
#   ORACLE_SOURCE=pyth  FEED_ONLY=0      the markets are Pyth-fed from birth; the OracleAmm reads the same Pyth account
#   THRESHOLD_BPS=4                      push on a 4 bps gap between the Pyth price and the mark
#   MIN_INTERVAL_MS=2000                 small gaps are pushed at most every 2 s (a gap above 8 bps is never delayed)
#   MAX_PUSHES_PER_HOUR=1800             the hourly brake on PRICE pushes (the devnet rehearsal sent ~280 / h per market)
#   FEED_MAX_AGE_S=30  FEED_AGE_LEAD_S=10   FEED-AGE trigger: a Pyth update is posted as soon as the price account is
#                                        20 s old, whatever the gap, so the account stays younger than 30 s in a flat
#                                        market (the ctx's maxFeedAge is 300 s: past it every AMM fill fails 300)
#   BUDGET_SOL_PER_DAY=0.5               ONE hard budget shared by both keepers (BUDGET_DIR default
#                                        ~/.cache/lean-keeper-budget/<v2 program id>: never the round-4 directory).
#                                        The feed-age posts and the liveness pushes are reserved first; the governor
#                                        raises THRESHOLD_BPS when spend runs ahead; an EMPTY bucket stops the feed-age
#                                        posts too (ALARM).
# Not defaulted here (set them in the settings file): ORACLE_KEYPAIR / FUNDER_KEYPAIR / FEE_PAYER (who pays the fees —
# a v2 market has no operator oracle key), PRIORITY_MICROLAMPORTS, PYTH_KEY_FILE.
#
# AFTER scripts/lean-mainnet-r5-migrate.ts (it writes lean-mainnet-v2-funded.json; nothing else has to be configured):
# as soon as that manifest exists and LEAN_MANIFEST is not set explicitly, this script serves FOUR markets from it —
#   BTC, ETH      the funded markets: the settings above, PYTH_SEED_TAG=fd (R5_FUNDED_SEED_TAG)
#   BTC0, ETH0    the legacy (06b4f17-born, unfunded) markets, CRANK ONLY: same gap trigger (R5_LEGACY_THRESHOLD_BPS,
#                 default = THRESHOLD_BPS), FEED_MAX_AGE_S=0 (no OracleAmm reads their feed any more; the liveness push
#                 at 0.4 x maxStaleness keeps them out of StartWindDown, which anyone may call after 9000 slots without
#                 an oracle update — their buffers would then go to the reward pot), PYTH_SEED_TAG=pv
# The two sets post the SAME two Pyth feeds with the same fee payer: they must not share the encoded-VAA scratch
# account, hence the two seed tags. "pv" is the legacy set's on purpose: a keeper that was started before the migration
# (from lean-mainnet-v2.json, where the legacy markets are called BTC / ETH) holds the lock of its market account and
# uses "pv"; it keeps serving that market until it is restarted, and the BTC0 / ETH0 instance started here exits at
# once on the lock. Logs of the legacy set: lean-r5-keeper-btc0.out / -eth0.out.
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${LEAN_R5_KEEPERS_ENV:-$HOME/.lean-r5-keepers.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
# the funded manifest counts only once the migration has FINISHED it (step 6 adds the legacy markets BTC0 / ETH0 last)
funded_ready() { [ -r "$PWD/lean-mainnet-v2-funded.json" ] && node -e 'const m=require(process.argv[1]);process.exit(m.verifiedAt&&m.markets&&m.markets.BTC&&m.markets.ETH&&m.markets.BTC0&&m.markets.ETH0?0:1)' "$PWD/lean-mainnet-v2-funded.json" 2>/dev/null; }
# ROUND 6 (scripts/lean-mainnet-r6-migrate.ts): lean-mainnet-v3.json counts once its step 6 has stamped it complete. It
# then wins over every round-5 manifest: the round-5 markets are RESOLVED (a keeper on one of them can only fail).
v3_ready() { [ -r "$PWD/lean-mainnet-v3.json" ] && node -e 'const m=require(process.argv[1]);process.exit(m.round6CompleteAt&&m.verifiedAt&&m.markets&&m.markets.BTC&&m.markets.ETH?0:1)' "$PWD/lean-mainnet-v3.json" 2>/dev/null; }
# ROUND 7 (scripts/lean-mainnet-r7-migrate.ts): lean-mainnet-v4.json counts once its step 4 has stamped it complete; it
# then wins over lean-mainnet-v3.json. The round-6 markets get no NEW keeper from here (a running one keeps its lock
# and keeps serving until it is stopped — required while a third party still holds something there).
v4_ready() { [ -r "$PWD/lean-mainnet-v4.json" ] && node -e 'const m=require(process.argv[1]);process.exit(m.round7CompleteAt&&m.verifiedAt&&m.markets&&m.markets.BTC&&m.markets.ETH?0:1)' "$PWD/lean-mainnet-v4.json" 2>/dev/null; }
if [ -z "${LEAN_MANIFEST:-}" ]; then
  if v4_ready; then LEAN_MANIFEST=lean-mainnet-v4.json; elif v3_ready; then LEAN_MANIFEST=lean-mainnet-v3.json; elif funded_ready; then LEAN_MANIFEST=lean-mainnet-v2-funded.json; fi
fi
export LEAN_MANIFEST="${LEAN_MANIFEST:-lean-mainnet-v2.json}"
case "$LEAN_MANIFEST" in /*) ;; *) export LEAN_MANIFEST="$PWD/$LEAN_MANIFEST" ;; esac
# The LAYOUT is read from the manifest that is served (also one named explicitly, e.g. a devnet mirror):
#   2 = round 6 (round >= 6): BTC ETH only, PYTH_SEED_TAG=r6; nothing is started for its resolvedMarkets
#   1 = round 5 after the 08abab6 migration (it lists BTC0 / ETH0): BTC ETH (funded) + BTC0 ETH0 (legacy, crank only)
#   0 = round 5 as deployed: BTC ETH
# the Pyth scratch-account tag of a round >= 6 manifest is r<round>: a round-6 keeper that keeps running next to the
# round-7 ones posts the same feeds with the same fee payer and must not share their encoded-VAA account
ROUND_TAG=r$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(Number(m.round)||6))' "$LEAN_MANIFEST" 2>/dev/null || echo 6)
MIGRATED=$(node -e 'const m=require(process.argv[1]);process.stdout.write(Number(m.round)>=6?"2":m.markets&&m.markets.BTC0&&m.markets.ETH0?"1":"0")' "$LEAN_MANIFEST" 2>/dev/null || echo 0)
export ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" FEED_ONLY="${FEED_ONLY:-0}"
export THRESHOLD_BPS="${THRESHOLD_BPS:-4}" MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-2000}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-1800}"
export FEED_MAX_AGE_S="${FEED_MAX_AGE_S:-30}" FEED_AGE_LEAD_S="${FEED_AGE_LEAD_S:-10}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.5}"
MODE="--live"
case "${1:-}" in
  ""|--live) ;;
  --dry) MODE="--dry" ;;
  --print)
    [ "$MIGRATED" = 2 ] && echo "ROUND-6+ layout: BTC ETH (PYTH_SEED_TAG=${R6_SEED_TAG:-$ROUND_TAG}); the round-5 markets are resolved, no keeper"
    [ "$MIGRATED" = 1 ] && echo "MIGRATED layout: BTC ETH (funded, PYTH_SEED_TAG=${R5_FUNDED_SEED_TAG:-fd}) + BTC0 ETH0 (legacy, crank only: THRESHOLD_BPS=${R5_LEGACY_THRESHOLD_BPS:-$THRESHOLD_BPS} FEED_MAX_AGE_S=0 PYTH_SEED_TAG=pv)"
    echo "LEAN_MANIFEST=$LEAN_MANIFEST ORACLE_SOURCE=$ORACLE_SOURCE FEED_ONLY=$FEED_ONLY THRESHOLD_BPS=$THRESHOLD_BPS MIN_INTERVAL_MS=$MIN_INTERVAL_MS MAX_PUSHES_PER_HOUR=$MAX_PUSHES_PER_HOUR FEED_MAX_AGE_S=$FEED_MAX_AGE_S FEED_AGE_LEAD_S=$FEED_AGE_LEAD_S BUDGET_SOL_PER_DAY=$BUDGET_SOL_PER_DAY (settings file: $ENV_FILE$([ -r "$ENV_FILE" ] || echo ' — not present'))"
    exit 0 ;;
  *) echo "usage: $0 [--live | --dry | --print]" >&2; exit 64 ;;
esac
[ -e "${R5_KEEPERS_PAUSE:-$HOME/.lean-r5-keepers.pause}" ] && exit 0
[ -r "$LEAN_MANIFEST" ] || { echo "manifest $LEAN_MANIFEST does not exist (deploy round 5 first: scripts/lean-v2-deploy.ts)" >&2; exit 2; }
ABI=$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(m.abi??"r4"))' "$LEAN_MANIFEST" 2>/dev/null || echo "?")
[ "$ABI" = "v2" ] || { echo "manifest $LEAN_MANIFEST is abi \"$ABI\", not a round-5 (v2) manifest: refusing (the round-4 keepers have their own start script)" >&2; exit 2; }
# the cluster the manifest claims selects the RPC of the wrapper (which reads ~/.helius without printing it)
export LEAN_CLUSTER=$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(m.cluster??"mainnet").startsWith("devnet")?"devnet":"mainnet")' "$LEAN_MANIFEST")
LOGDIR="${R5_KEEPER_LOG_DIR:-$HOME}"
# R5_KEEPER_SYMBOLS (default "BTC ETH"; in the migrated layout "BTC ETH BTC0 ETH0"): the manifest's market keys to serve
if [ "$MIGRATED" = 1 ]; then SYMBOLS="${R5_KEEPER_SYMBOLS:-BTC ETH BTC0 ETH0}"; elif [ "$MIGRATED" = 2 ]; then SYMBOLS="BTC ETH"; else SYMBOLS="${R5_KEEPER_SYMBOLS:-BTC ETH}"; fi
for sym in $SYMBOLS; do
  log="$LOGDIR/lean-r5-keeper-$(echo "$sym" | tr 'A-Z' 'a-z').out"
  case "$sym" in
    *0) # a legacy market: crank only
      LEAN_SYMBOL=$sym THRESHOLD_BPS="${R5_LEGACY_THRESHOLD_BPS:-$THRESHOLD_BPS}" FEED_MAX_AGE_S=0 PYTH_SEED_TAG=pv nohup scripts/lean-quote-keeper-run.sh "$MODE" >> "$log" 2>&1 & ;;
    *) if [ "$MIGRATED" = 2 ]; then
         LEAN_SYMBOL=$sym PYTH_SEED_TAG="${R6_SEED_TAG:-$ROUND_TAG}" nohup scripts/lean-quote-keeper-run.sh "$MODE" >> "$log" 2>&1 &
       elif [ "$MIGRATED" = 1 ]; then
         LEAN_SYMBOL=$sym PYTH_SEED_TAG="${R5_FUNDED_SEED_TAG:-fd}" nohup scripts/lean-quote-keeper-run.sh "$MODE" >> "$log" 2>&1 &
       else
         LEAN_SYMBOL=$sym nohup scripts/lean-quote-keeper-run.sh "$MODE" >> "$log" 2>&1 &
       fi ;;
  esac
  echo "round-5 $sym keeper started ($MODE, pid $!), log $log"
done
