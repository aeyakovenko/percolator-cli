#!/usr/bin/env bash
# Start the reward-auction bidder (scripts/_lean-reward-bidder.ts). Idempotent and cron-safe: the daemon holds a lock
# file, and this script exits quietly when a daemon is already reporting health. Log: ~/lean-reward-bidder.out.
# NOT installed anywhere (no cron entry, nothing started by default): to run it,
#   1. create + fund the bidder key yourself (the tool never creates keys):
#        solana-keygen new --no-bip39-passphrase -o ~/.config/solana/lean-mainnet-bidder.json && chmod 600 ~/.config/solana/lean-mainnet-bidder.json
#        send it SOL: ~0.1 for fees/rent + the wSOL inventory (it wraps its own SOL; bids are ~0.9 x the pot's USD value)
#   2. put the settings in $LEAN_REWARD_BIDDER_ENV (default ~/.lean-reward-bidder.env, plain KEY=VALUE lines):
#        REWARD_BIDDER_LIVE=1          # without it this script only runs ONE dry pass (no transaction) and exits
#        LEAN_MANIFEST=lean-mainnet-r4.json   (or lean-mainnet-r5.json; every {market, rewardCfg} it lists is defended)
#        BID_FRACTION=0.90  MAX_BID_USD=25  BUDGET_SOL_PER_DAY=0.05  START_MODE=profit   ... see the header of the .ts
#   3. scripts/lean-reward-bidder-start.sh          (add it to cron every 5 min to have it restarted)
# PAUSE: while ~/.lean-reward-bidder.pause exists nothing is started.
# The RPC is LEAN_RPC_URL, or Helius built from ~/.helius for LEAN_CLUSTER (default mainnet); the key is never printed.
# The daemon itself refuses to sign unless the RPC's genesis hash matches the manifest's cluster.
set -u
export PATH="/home/ubuntu/.nvm/versions/node/v22.18.0/bin:$PATH"
cd "$(dirname "$0")/.."
[ -e "$HOME/.lean-reward-bidder.pause" ] && exit 0
ENV_FILE="${LEAN_REWARD_BIDDER_ENV:-$HOME/.lean-reward-bidder.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
export BIDDER_KEYPAIR="${BIDDER_KEYPAIR:-$HOME/.config/solana/lean-mainnet-bidder.json}"
if [ ! -r "$BIDDER_KEYPAIR" ]; then
  echo "bidder keypair $BIDDER_KEYPAIR does not exist — create and fund it first (see the header of this script); nothing started" >&2
  exit 2
fi
{ set +x; } 2>/dev/null
if [ -z "${LEAN_RPC_URL:-}" ]; then
  key_file="${HELIUS_KEY_FILE:-$HOME/.helius}"
  [ -r "$key_file" ] || { echo "cannot read $key_file (set LEAN_RPC_URL or HELIUS_KEY_FILE)" >&2; exit 1; }
  key="$(tr -d ' \n\r' < "$key_file")"
  [ -n "$key" ] || { echo "$key_file is empty" >&2; exit 1; }
  export LEAN_RPC_URL="https://${LEAN_CLUSTER:-mainnet}.helius-rpc.com/?api-key=${key}"
  unset key
fi
LOG="${LEAN_REWARD_BIDDER_LOG:-$HOME/lean-reward-bidder.out}"
if [ "${REWARD_BIDDER_LIVE:-0}" != "1" ]; then
  echo "=== $(date -u +%FT%TZ) reward-bidder DRY pass (REWARD_BIDDER_LIVE=1 not set: no transaction) ===" >> "$LOG"
  npx tsx scripts/_lean-reward-bidder.ts --once >> "$LOG" 2>&1
  exit $?
fi
# already running and reporting? (--health: 0 ok / 1 degraded / 2 failing / 3 not reporting)
npx tsx scripts/_lean-reward-bidder.ts --health >/dev/null 2>&1
[ $? -ne 3 ] && exit 0
echo "=== $(date -u +%FT%TZ) reward-bidder starting (--live) ===" >> "$LOG"
nohup npx tsx scripts/_lean-reward-bidder.ts --live >> "$LOG" 2>&1 &
