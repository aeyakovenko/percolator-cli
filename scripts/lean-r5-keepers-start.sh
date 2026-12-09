#!/usr/bin/env bash
# Start the Pyth oracle keepers of the live deployment (scripts/lean-live-manifest.sh: lean-mainnet-v5.json, round 8, BTC and ETH):
# scripts/_lean-quote-keeper.ts with ORACLE_SOURCE=pyth, one process per market. Called by cron every 5 minutes.
# (The file, log and settings names keep their "r5" from the round the keepers were introduced in: cron, the
# settings files and the watchers refer to them.)
#
#   scripts/lean-r5-keepers-start.sh            start both --live in the background
#   scripts/lean-r5-keepers-start.sh --dry      the same processes with --dry (no transaction is sent)
#   scripts/lean-r5-keepers-start.sh --print    print the effective settings and exit
#
# Idempotent and cron-safe: each keeper holds a per-market lock, a second instance exits at once.
# Logs: ~/lean-r5-keeper-btc.out, ~/lean-r5-keeper-eth.out (R5_KEEPER_LOG_DIR overrides the directory).
# PAUSE: while ~/.lean-r5-keepers.pause (R5_KEEPERS_PAUSE overrides the path) exists nothing is started.
#
# Settings: plain KEY=VALUE lines in $LEAN_R5_KEEPERS_ENV (default ~/.lean-r5-keepers.env), sourced here; a value set
# there or in the environment wins over the defaults below.
#
# DEFAULTS (markets at maxMove 5 bps: the mark moves at most 5 bps per push, 2.5 bps per slot at best; the keeper's own
# defaults would throttle). FUNDING: no duty — the adapter crank (the only thing these keepers send besides the Pyth
# post) computes and pays funding itself inside the market's frozen cap (5 bps / 8 h, fundingBpsPerStep 1):
#   LEAN_MANIFEST=<the live manifest>    (a manifest named explicitly, e.g. a devnet mirror, is served as it is)
#   ORACLE_SOURCE=pyth                   the markets are Pyth-fed from birth; the OracleAmm reads the same Pyth account
#   THRESHOLD_BPS=4                      push on a 4 bps gap between the Pyth price and the mark
#   MIN_INTERVAL_MS=2000                 small gaps are pushed at most every 2 s (a gap above 8 bps is never delayed)
#   MAX_PUSHES_PER_HOUR=1800             the hourly brake on PRICE pushes
#   FEED_MAX_AGE_S=30  FEED_AGE_LEAD_S=10   FEED-AGE trigger: a Pyth update is posted as soon as the price account is
#                                        20 s old, whatever the gap, so the account stays younger than 30 s in a flat
#                                        market (the ctx's maxFeedAge is 300 s: past it every AMM fill fails 300)
#   BUDGET_SOL_PER_DAY=0.5               ONE hard budget shared by both keepers (BUDGET_DIR default
#                                        ~/.cache/lean-keeper-budget/<program id>). The feed-age posts and the liveness
#                                        pushes are reserved first; the governor raises THRESHOLD_BPS when spend runs
#                                        ahead; an EMPTY bucket stops the feed-age posts too (ALARM).
#   PYTH_SEED_TAG=r<round of the manifest>   the keepers' encoded-VAA scratch account: two keeper sets that post the
#                                        same feeds with the same fee payer must not share it (R6_SEED_TAG overrides)
# Not defaulted here (set them in the settings file): ORACLE_KEYPAIR / FUNDER_KEYPAIR / FEE_PAYER (who pays the fees —
# the markets have no operator oracle key), PRIORITY_MICROLAMPORTS, PYTH_KEY_FILE.
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${LEAN_R5_KEEPERS_ENV:-$HOME/.lean-r5-keepers.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
export LEAN_MANIFEST="${LEAN_MANIFEST:-$(scripts/lean-live-manifest.sh)}"
case "$LEAN_MANIFEST" in /*) ;; *) export LEAN_MANIFEST="$PWD/$LEAN_MANIFEST" ;; esac
ROUND_TAG=r$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(Number(m.round)||8))' "$LEAN_MANIFEST" 2>/dev/null || echo 8)
SEED_TAG="${R6_SEED_TAG:-$ROUND_TAG}"
export ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}"
export THRESHOLD_BPS="${THRESHOLD_BPS:-4}" MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-2000}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-1800}"
export FEED_MAX_AGE_S="${FEED_MAX_AGE_S:-30}" FEED_AGE_LEAD_S="${FEED_AGE_LEAD_S:-10}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.5}"
SYMBOLS="BTC ETH"
MODE="--live"
case "${1:-}" in
  ""|--live) ;;
  --dry) MODE="--dry" ;;
  --print)
    echo "markets: $SYMBOLS (PYTH_SEED_TAG=$SEED_TAG)"
    echo "LEAN_MANIFEST=$LEAN_MANIFEST ORACLE_SOURCE=$ORACLE_SOURCE THRESHOLD_BPS=$THRESHOLD_BPS MIN_INTERVAL_MS=$MIN_INTERVAL_MS MAX_PUSHES_PER_HOUR=$MAX_PUSHES_PER_HOUR FEED_MAX_AGE_S=$FEED_MAX_AGE_S FEED_AGE_LEAD_S=$FEED_AGE_LEAD_S BUDGET_SOL_PER_DAY=$BUDGET_SOL_PER_DAY (settings file: $ENV_FILE$([ -r "$ENV_FILE" ] || echo ' — not present'))"
    exit 0 ;;
  *) echo "usage: $0 [--live | --dry | --print]" >&2; exit 64 ;;
esac
[ -e "${R5_KEEPERS_PAUSE:-$HOME/.lean-r5-keepers.pause}" ] && exit 0
[ -r "$LEAN_MANIFEST" ] || { echo "manifest $LEAN_MANIFEST does not exist" >&2; exit 2; }
# fail closed: only a manifest of the ABI this checkout speaks, with both markets
node -e 'const m=require(process.argv[1]);process.exit(m.abi==="v2"&&m.markets&&process.argv.slice(2).every((s)=>m.markets[s]&&m.markets[s].market)?0:1)' "$LEAN_MANIFEST" $SYMBOLS 2>/dev/null \
  || { echo "manifest $LEAN_MANIFEST is not an abi \"v2\" manifest with the markets $SYMBOLS: refusing" >&2; exit 2; }
# the cluster the manifest claims selects the RPC of the wrapper (which reads ~/.helius without printing it)
export LEAN_CLUSTER=$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(m.cluster??"mainnet").startsWith("devnet")?"devnet":"mainnet")' "$LEAN_MANIFEST")
LOGDIR="${R5_KEEPER_LOG_DIR:-$HOME}"
for sym in $SYMBOLS; do
  log="$LOGDIR/lean-r5-keeper-$(echo "$sym" | tr 'A-Z' 'a-z').out"
  LEAN_SYMBOL=$sym PYTH_SEED_TAG="$SEED_TAG" nohup scripts/lean-quote-keeper-run.sh "$MODE" >> "$log" 2>&1 &
  echo "$sym keeper started ($MODE, pid $!), log $log"
done
