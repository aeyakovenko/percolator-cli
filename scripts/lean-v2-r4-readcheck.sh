#!/usr/bin/env bash
# READ-ONLY check that the dual-ABI client still serves the LIVE round-4 mainnet manifest (abi r4): the oi monitor (one
# snapshot) and the liquidator in --dry --once (plans + RPC simulations only). Sends NOTHING; its lock / health / budget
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
rm -rf "$TMP"
