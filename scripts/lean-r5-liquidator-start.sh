#!/usr/bin/env bash
# Start the liquidator (scripts/_lean-liquidator.ts) of the live deployment (scripts/lean-live-manifest.sh: lean-mainnet-v5.json, round 8). Called by
# cron every 5 minutes. (The file, log and settings names keep their "r5" from the round the keeper was introduced in.)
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
# set there or in the environment wins over the defaults below.
#
# DEFAULTS:
#   LEAN_MANIFEST=<the live manifest>    its liquidator.portfolios.shared is the ONE takeover portfolio for both sides
#                                        of both markets (a manifest named explicitly is served as it is)
#   WINDDOWN_CLOSE=on                    a market in WINDDOWN is closed out at once (no exit window): op 13 per open
#                                        leg, ResolveMarket, then ClaimResolved for every pending gain — the ONLY way
#                                        a wound-down market's winners are paid. All permissionless; this keeper sends
#                                        them so nobody has to
#   POLL_MS=2000                         a slice only cures the victim until the mark has moved further: the capital's
#                                        reach must not be spent waiting for the next poll
#   BUFFER_MIN_USD=100                   ALARM floor of a market's bad-debt buffer ($694.20 at launch)
#   BUDGET_SOL_PER_DAY=0.2
#   TAKEOVER_SLICE=on  UNLOAD=on  TAKEOVER_WHEN_STUCK=stop   slices sized to the takeover portfolio, each unloaded to
#                                        the OracleAmm
# The keeper's own capital (defaults of scripts/_lean-liquidator.ts whenever a takeover portfolio is configured; set
# them in the settings file to change them):
#   RECYCLE=on  RECYCLE_KEEP_USD=0       liquidation fees (paid to the liquidator's USDC ATA) are deposited back into
#                                        the takeover portfolio on the next quiet tick
#   TAKEOVER_MIN_USD=30                  ALARM + --health 1 while the takeover portfolio's free capital is below this
#   LIQ_SOL_MIN=0.05                     ALARM + --health 1 while the liquidator key holds less SOL
#   TOPUP_FROM_FUNDER=off                on: refill from FUNDER_KEYPAIR's USDC ATA (default ~/.config/solana/id.json)
#                                        to an equity of TOPUP_TARGET_USD (80), at most TOPUP_MAX_USD_PER_DAY (50)
# Not defaulted here: LIQUIDATOR_KEYPAIR (default ~/.config/solana/lean-mainnet-liquidator.json: fee payer, owner of the
# takeover portfolio, receiver of the liquidation fees — fund it with SOL), PRIORITY_MICROLAMPORTS.
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${LEAN_R5_LIQUIDATOR_ENV:-$HOME/.lean-r5-liquidator.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
export LEAN_MANIFEST="${LEAN_MANIFEST:-$(scripts/lean-live-manifest.sh)}"
case "$LEAN_MANIFEST" in /*) ;; *) export LEAN_MANIFEST="$PWD/$LEAN_MANIFEST" ;; esac
export WINDDOWN_CLOSE="${WINDDOWN_CLOSE:-on}" POLL_MS="${POLL_MS:-2000}" BUFFER_MIN_USD="${BUFFER_MIN_USD:-100}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.2}"
export TAKEOVER_SLICE="${TAKEOVER_SLICE:-on}" UNLOAD="${UNLOAD:-on}" TAKEOVER_WHEN_STUCK="${TAKEOVER_WHEN_STUCK:-stop}"
if [ "${1:-}" = "--print" ]; then
  echo "LEAN_MANIFEST=$LEAN_MANIFEST WINDDOWN_CLOSE=$WINDDOWN_CLOSE POLL_MS=$POLL_MS BUFFER_MIN_USD=$BUFFER_MIN_USD BUDGET_SOL_PER_DAY=$BUDGET_SOL_PER_DAY TAKEOVER_SLICE=$TAKEOVER_SLICE UNLOAD=$UNLOAD TAKEOVER_WHEN_STUCK=$TAKEOVER_WHEN_STUCK RECYCLE=${RECYCLE:-on} RECYCLE_KEEP_USD=${RECYCLE_KEEP_USD:-0} TAKEOVER_MIN_USD=${TAKEOVER_MIN_USD:-30} LIQ_SOL_MIN=${LIQ_SOL_MIN:-${MIN_SOL:-0.05}} TOPUP_FROM_FUNDER=${TOPUP_FROM_FUNDER:-off}"
  exit 0
fi
[ -r "$LEAN_MANIFEST" ] || { echo "manifest $LEAN_MANIFEST does not exist" >&2; exit 2; }
# fail closed: only a manifest of the ABI this checkout speaks
node -e 'const m=require(process.argv[1]);process.exit(m.abi==="v2"&&m.markets?0:1)' "$LEAN_MANIFEST" 2>/dev/null \
  || { echo "manifest $LEAN_MANIFEST is not an abi \"v2\" manifest: refusing" >&2; exit 2; }
case "${1:-}" in
  --health) exec npx -y tsx scripts/_lean-liquidator.ts --health 2> >(grep -v '^npm warn' >&2) ;;
  --dry) exec npx -y tsx scripts/_lean-liquidator.ts --dry --once 2> >(grep -v '^npm warn' >&2) ;;
  ""|--live) ;;
  *) echo "usage: $0 [--live | --dry | --health | --print]" >&2; exit 64 ;;
esac
[ -e "${R5_LIQUIDATOR_PAUSE:-$HOME/.lean-r5-liquidator.pause}" ] && exit 0
LOG="${R5_LIQUIDATOR_LOG:-$HOME/lean-r5-liquidator.out}"
nohup npx -y tsx scripts/_lean-liquidator.ts --live >> "$LOG" 2>&1 &
echo "liquidator started (pid $!), log $LOG"
