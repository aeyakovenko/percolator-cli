#!/usr/bin/env bash
# Start the ROUND-5 liquidator (scripts/_lean-liquidator.ts) on the v2 manifest (programs at 08abab6 since 2026-12-07) with the round-5 settings.
# Nothing here touches a round-4 liquidator: other manifest, its own settings file, its own log, and the keeper's lock /
# health / budget files are per DEX.
#
#   scripts/lean-r5-liquidator-start.sh            start --live in the background
#   scripts/lean-r5-liquidator-start.sh --dry      ONE dry tick in the foreground (plans + simulations, nothing is sent)
#   scripts/lean-r5-liquidator-start.sh --health   exit 0 ok / 1 degraded / 2 ticks failing / 3 not reporting
#   scripts/lean-r5-liquidator-start.sh --print    print the effective settings and exit
#
# Idempotent and cron-safe (the keeper holds a lock file). Log: ~/lean-r5-liquidator.out (R5_LIQUIDATOR_LOG overrides).
# PAUSE: while ~/.lean-r5-liquidator.pause (R5_LIQUIDATOR_PAUSE overrides the path) exists nothing is started.
#
# Settings: plain KEY=VALUE lines in $LEAN_R5_LIQUIDATOR_ENV (default ~/.lean-r5-liquidator.env), sourced here; a value
# set there or in the environment wins over the defaults below. ~/.lean-liquidator.env (round 4) is NOT read.
#
# ROUND-5 DEFAULTS (the keeper's own defaults are the round-4 ones):
#   LEAN_MANIFEST=lean-mainnet-v2-funded.json when complete, else lean-mainnet-v2.json; its liquidator.portfolios.shared
#                                        is the ONE takeover portfolio (~$80) for both sides of both markets
#   WINDDOWN_CLOSE=on                    06b4f17+: a market in WINDDOWN is closed out at once (no exit window): Op 13 per
#                                        open leg, ResolveMarket, then ClaimResolved for every pending gain — the ONLY
#                                        way a wound-down market's winners are paid. All permissionless; this keeper
#                                        sends them so nobody has to
#   POLL_MS=2000                         a slice only cures the victim until the mark has moved ~100-200 bps further:
#                                        the capital's reach ($80: ~170 bps, ~28 s at the mark's top speed) must not be
#                                        spent waiting for the next poll
#   BUFFER_MIN_USD=100                   ALARM floor of a market's bad-debt buffer ($694.20 at launch)
#   BUDGET_SOL_PER_DAY=0.2
#   TAKEOVER_SLICE=on  UNLOAD=on  TAKEOVER_WHEN_STUCK=stop   (the keeper's defaults, listed here because round 5 relies on
#                                        them: slices sized to the takeover portfolio, each unloaded to the OracleAmm)
# The keeper's own capital (defaults of scripts/_lean-liquidator.ts whenever a takeover portfolio is configured; set
# them in the settings file to change them):
#   RECYCLE=on  RECYCLE_KEEP_USD=0       liquidation fees (paid to the liquidator's USDC ATA) are deposited back into
#                                        the takeover portfolio on the next quiet tick
#   TAKEOVER_MIN_USD=30                  ALARM + --health 1 while the takeover portfolio's free capital is below this
#   LIQ_SOL_MIN=0.05                     ALARM + --health 1 while the liquidator key holds less SOL
#   TOPUP_FROM_FUNDER=off                on: refill from FUNDER_KEYPAIR's USDC ATA (default ~/.config/solana/id.json)
#                                        to an equity of TOPUP_TARGET_USD (80; the live portfolio was launched with
#                                        45), at most TOPUP_MAX_USD_PER_DAY (50). OFF by default
# Not defaulted here: LIQUIDATOR_KEYPAIR (default ~/.config/solana/lean-mainnet-liquidator.json: fee payer, owner of the
# takeover portfolio, receiver of the liquidation fees — fund it with SOL), PRIORITY_MICROLAMPORTS.
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${LEAN_R5_LIQUIDATOR_ENV:-$HOME/.lean-r5-liquidator.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
# AFTER scripts/lean-mainnet-r5-migrate.ts: lean-mainnet-v2-funded.json lists all FOUR markets of the Dex (BTC / ETH
# funded, BTC0 / ETH0 legacy) with the same takeover portfolio and the new OracleAmm ctx. ONE liquidator serves them
# all; it is the default as soon as the file exists. A liquidator that was started before the migration holds the
# per-Dex lock on the old manifest (it does not know the funded markets, sends the 3-account Op 13 and unloads to the
# dead ctx): STOP IT ONCE after the migration — the next run of this script starts the new one.
# the funded manifest counts only once the migration has FINISHED it (step 6 adds the legacy markets BTC0 / ETH0 last)
funded_ready() { [ -r "$PWD/lean-mainnet-v2-funded.json" ] && node -e 'const m=require(process.argv[1]);process.exit(m.verifiedAt&&m.markets&&m.markets.BTC&&m.markets.ETH&&m.markets.BTC0&&m.markets.ETH0?0:1)' "$PWD/lean-mainnet-v2-funded.json" 2>/dev/null; }
# ROUND 6: lean-mainnet-v3.json, once scripts/lean-mainnet-r6-migrate.ts has stamped it complete, wins: its `markets` are the
# two round-6 markets only (the resolved round-5 ones are under `resolvedMarkets`, which no keeper reads). A liquidator
# started before holds the per-Dex lock on the old manifest: STOP IT ONCE after the migration.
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
export WINDDOWN_CLOSE="${WINDDOWN_CLOSE:-on}" POLL_MS="${POLL_MS:-2000}" BUFFER_MIN_USD="${BUFFER_MIN_USD:-100}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.2}"
export TAKEOVER_SLICE="${TAKEOVER_SLICE:-on}" UNLOAD="${UNLOAD:-on}" TAKEOVER_WHEN_STUCK="${TAKEOVER_WHEN_STUCK:-stop}"
if [ "${1:-}" = "--print" ]; then
  echo "LEAN_MANIFEST=$LEAN_MANIFEST WINDDOWN_CLOSE=$WINDDOWN_CLOSE POLL_MS=$POLL_MS BUFFER_MIN_USD=$BUFFER_MIN_USD BUDGET_SOL_PER_DAY=$BUDGET_SOL_PER_DAY TAKEOVER_SLICE=$TAKEOVER_SLICE UNLOAD=$UNLOAD TAKEOVER_WHEN_STUCK=$TAKEOVER_WHEN_STUCK RECYCLE=${RECYCLE:-on} RECYCLE_KEEP_USD=${RECYCLE_KEEP_USD:-0} TAKEOVER_MIN_USD=${TAKEOVER_MIN_USD:-30} LIQ_SOL_MIN=${LIQ_SOL_MIN:-${MIN_SOL:-0.05}} TOPUP_FROM_FUNDER=${TOPUP_FROM_FUNDER:-off}"
  exit 0
fi
[ -r "$LEAN_MANIFEST" ] || { echo "manifest $LEAN_MANIFEST does not exist (deploy round 5 first: scripts/lean-v2-deploy.ts)" >&2; exit 2; }
ABI=$(node -e 'const m=require(process.argv[1]);process.stdout.write(String(m.abi??"r4"))' "$LEAN_MANIFEST" 2>/dev/null || echo "?")
[ "$ABI" = "v2" ] || { echo "manifest $LEAN_MANIFEST is abi \"$ABI\", not a round-5 (v2) manifest: refusing (round 4: scripts/lean-liquidator-start.sh)" >&2; exit 2; }
case "${1:-}" in
  --health) exec npx -y tsx scripts/_lean-liquidator.ts --health 2> >(grep -v '^npm warn' >&2) ;;
  --dry) exec npx -y tsx scripts/_lean-liquidator.ts --dry --once 2> >(grep -v '^npm warn' >&2) ;;
  ""|--live) ;;
  *) echo "usage: $0 [--live | --dry | --health | --print]" >&2; exit 64 ;;
esac
[ -e "${R5_LIQUIDATOR_PAUSE:-$HOME/.lean-r5-liquidator.pause}" ] && exit 0
LOG="${R5_LIQUIDATOR_LOG:-$HOME/lean-r5-liquidator.out}"
nohup npx -y tsx scripts/_lean-liquidator.ts --live >> "$LOG" 2>&1 &
echo "round-5 liquidator started (pid $!), log $LOG"
