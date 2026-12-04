#!/usr/bin/env bash
# Start the permissionless LIQUIDATOR + REFRESHER keeper (scripts/_lean-liquidator.ts): ONE process for all markets of
# the manifest. Idempotent and cron-safe: the keeper holds a lock file (/tmp/lean-liquidator-<id>.lock), so a second
# instance exits immediately while one is alive. Log: ~/lean-liquidator.out (LIQUIDATOR_LOG overrides).
#
#   scripts/lean-liquidator-start.sh            start --live in the background (needs the liquidator key, see below)
#   scripts/lean-liquidator-start.sh --dry      run ONE dry tick in the foreground (nothing is sent; works without the key)
#   scripts/lean-liquidator-start.sh --health   exit 0 ok / 1 degraded / 2 ticks failing / 3 not reporting
#
# Settings: plain KEY=VALUE lines in $LEAN_LIQUIDATOR_ENV (default ~/.lean-liquidator.env), sourced here so a cron
# restart keeps the same mode (a value set in that file wins over the environment). Useful keys (all optional, the
# header of scripts/_lean-liquidator.ts documents every one):
#   LEAN_MANIFEST=lean-mainnet-r4.json         (relative to the repo, or absolute; e.g. lean-mainnet-r5.json)
#   LIQUIDATOR_KEYPAIR=~/.config/solana/lean-mainnet-liquidator.json   fee payer + receiver of the liquidation fees
#   LIQ_PORTFOLIO=<pubkey>                     portfolio owned by that key: solvent legs are TAKEN OVER (mode 1, adl
#                                              untouched) instead of ADL-closed (mode 0 pins insurance withdrawals)
#   SOLVENT_POLICY=above-dust|near-bankrupt|never   DUST_NOTIONAL_USD=1   BUDGET_SOL_PER_DAY=0.1   POLL_MS=5000
# PAUSE: while ~/.lean-liquidator.pause exists nothing is started. Remove the file to resume.
# The keeper never creates or funds keys: if the key file is missing it prints how to create it and exits 2.
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${LEAN_LIQUIDATOR_ENV:-$HOME/.lean-liquidator.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
case "${LEAN_MANIFEST:-}" in
  "") ;;                                     # the keeper's default: lean-mainnet-r4.json in the repo
  /*) ;;
  *) export LEAN_MANIFEST="$PWD/$LEAN_MANIFEST" ;;
esac
case "${1:-}" in
  --health) exec npx -y tsx scripts/_lean-liquidator.ts --health 2> >(grep -v '^npm warn' >&2) ;;
  --dry) exec npx -y tsx scripts/_lean-liquidator.ts --dry --once 2> >(grep -v '^npm warn' >&2) ;;
  ""|--live) ;;
  *) echo "usage: $0 [--live | --dry | --health]" >&2; exit 64 ;;
esac
[ -e "$HOME/.lean-liquidator.pause" ] && exit 0
LOG="${LIQUIDATOR_LOG:-$HOME/lean-liquidator.out}"
nohup npx -y tsx scripts/_lean-liquidator.ts --live >> "$LOG" 2>&1 &
echo "liquidator started (pid $!), log $LOG"
