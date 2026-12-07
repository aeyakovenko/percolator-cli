#!/usr/bin/env bash
# Start the ROUND-5 Pyth oracle keepers (BTC and ETH) of a v2 (06b4f17) deployment: scripts/_lean-quote-keeper.ts with
# ORACLE_SOURCE=pyth, one process per market. Nothing here touches the round-4 keepers: other manifest, other lock /
# health files (per market account), other budget directory (per program id), other logs, its own settings file.
#
#   scripts/lean-r5-keepers-start.sh            start both --live in the background
#   scripts/lean-r5-keepers-start.sh --dry      the same processes with --dry (no transaction is sent)
#   scripts/lean-r5-keepers-start.sh --print    print the effective settings and exit
#
# Idempotent and cron-safe: each keeper holds a per-market lock, a second instance exits at once.
# Logs: ~/lean-r5-keeper-btc.out, ~/lean-r5-keeper-eth.out (R5_KEEPER_LOG_DIR overrides the directory).
# PAUSE: while ~/.lean-r5-keepers.pause exists nothing is started.
#
# Settings: plain KEY=VALUE lines in $LEAN_R5_KEEPERS_ENV (default ~/.lean-r5-keepers.env), sourced here; a value set
# there or in the environment wins over the round-5 defaults below. The round-4 file ~/.lean-r4-keepers.env is NOT read.
#
# ROUND-5 DEFAULTS (markets at maxMove 5 bps: the mark moves at most 5 bps per push, 2.5 bps per slot at best; the
# keeper's own defaults are the maxMove-100 values and would throttle — lean-devnet/dcf6996/README.md, verdict 3). FUNDING: no duty —
# at 06b4f17 the oracle authority supplies funding, the markets' oracle authority is the adapter PDA, and its crank (the
# only thing these keepers send besides the Pyth post) always passes fundE6 = 0; the round-5 markets carry no funding cap):
#   LEAN_MANIFEST=lean-mainnet-v2.json   (relative to the repo or absolute; the manifest scripts/lean-v2-deploy.ts writes)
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
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${LEAN_R5_KEEPERS_ENV:-$HOME/.lean-r5-keepers.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
export LEAN_MANIFEST="${LEAN_MANIFEST:-lean-mainnet-v2.json}"
case "$LEAN_MANIFEST" in /*) ;; *) export LEAN_MANIFEST="$PWD/$LEAN_MANIFEST" ;; esac
export ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" FEED_ONLY="${FEED_ONLY:-0}"
export THRESHOLD_BPS="${THRESHOLD_BPS:-4}" MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-2000}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-1800}"
export FEED_MAX_AGE_S="${FEED_MAX_AGE_S:-30}" FEED_AGE_LEAD_S="${FEED_AGE_LEAD_S:-10}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.5}"
MODE="--live"
case "${1:-}" in
  ""|--live) ;;
  --dry) MODE="--dry" ;;
  --print)
    echo "LEAN_MANIFEST=$LEAN_MANIFEST ORACLE_SOURCE=$ORACLE_SOURCE FEED_ONLY=$FEED_ONLY THRESHOLD_BPS=$THRESHOLD_BPS MIN_INTERVAL_MS=$MIN_INTERVAL_MS MAX_PUSHES_PER_HOUR=$MAX_PUSHES_PER_HOUR FEED_MAX_AGE_S=$FEED_MAX_AGE_S FEED_AGE_LEAD_S=$FEED_AGE_LEAD_S BUDGET_SOL_PER_DAY=$BUDGET_SOL_PER_DAY (settings file: $ENV_FILE$([ -r "$ENV_FILE" ] || echo ' — not present'))"
    exit 0 ;;
  *) echo "usage: $0 [--live | --dry | --print]" >&2; exit 64 ;;
esac
[ -e "$HOME/.lean-r5-keepers.pause" ] && exit 0
[ -r "$LEAN_MANIFEST" ] || { echo "manifest $LEAN_MANIFEST does not exist (deploy round 5 first: scripts/lean-v2-deploy.ts)" >&2; exit 2; }
ABI=$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(m.abi??"r4"))' "$LEAN_MANIFEST" 2>/dev/null || echo "?")
[ "$ABI" = "v2" ] || { echo "manifest $LEAN_MANIFEST is abi \"$ABI\", not a round-5 (v2) manifest: refusing (the round-4 keepers have their own start script)" >&2; exit 2; }
# the cluster the manifest claims selects the RPC of the wrapper (which reads ~/.helius without printing it)
export LEAN_CLUSTER=$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(m.cluster??"mainnet").startsWith("devnet")?"devnet":"mainnet")' "$LEAN_MANIFEST")
LOGDIR="${R5_KEEPER_LOG_DIR:-$HOME}"
# R5_KEEPER_SYMBOLS (default "BTC ETH"): the manifest's market keys to serve — "BTC0 ETH0" are the legacy (06b4f17-born,
# unfunded) markets of a manifest written by scripts/lean-mainnet-r5-migrate.ts
for sym in ${R5_KEEPER_SYMBOLS:-BTC ETH}; do
  log="$LOGDIR/lean-r5-keeper-$(echo "$sym" | tr 'A-Z' 'a-z').out"
  LEAN_SYMBOL=$sym nohup scripts/lean-quote-keeper-run.sh "$MODE" >> "$log" 2>&1 &
  echo "round-5 $sym keeper started ($MODE, pid $!), log $log"
done
