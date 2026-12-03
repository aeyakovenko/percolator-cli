#!/usr/bin/env bash
# Lazy BACKUP keeper for the ETH/USD market of the mainnet round-4 bounty (the price-watching quote keeper,
# `LEAN_SYMBOL=ETH scripts/lean-quote-keeper-run.sh --live`, is the primary). Pushes Pyth (via the adapter) only when the oracle
# is past 1/3 of its ~60-min window; the same transaction rewrites the AMM vault's ETH feed. NOT installed by anything:
# add it to cron yourself (e.g. every 15 min), next to lean-r4-crank-cron.sh (BTC).
export PATH="/home/ubuntu/.nvm/versions/node/v22.18.0/bin:$PATH"
cd /home/ubuntu/percolator-cli || exit 1
# both round-4 markets read Pyth through the oracle_adapter PDA (market admins burned): the direct UpdateOracle path is dead
export ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}"
echo "=== $(date -u +%FT%TZ) r4-eth-crank ==="
LEAN_SYMBOL=ETH npx tsx scripts/_lean-r4-crank.ts lazy 2>&1
