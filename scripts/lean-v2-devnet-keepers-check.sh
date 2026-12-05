#!/usr/bin/env bash
# DEVNET ONLY. Run every production keeper / monitor ONCE against a manifest (default: the v2 devnet smoke manifest) to
# show that the same scripts that serve the r4 mainnet manifest work on the other ABI:
#   crank cron script (real Pyth push through the adapter), quote keeper (dry, 25 s), liquidator (dry, one tick),
#   reward bidder (dry, one tick), oi monitor (one snapshot).
# Usage: scripts/lean-v2-devnet-keepers-check.sh [manifest]          The Helius key is never printed.
set -u
cd "$(dirname "$0")/.."
MANI="${1:-$PWD/lean-devnet/v2.2-4fcb8ac/manifest-v2-devnet.json}"
{ set +x; } 2>/dev/null
key="$(tr -d ' \n\r' < "$HOME/.helius")"
export LEAN_RPC_URL="https://devnet.helius-rpc.com/?api-key=${key}"
unset key
export LEAN_MANIFEST="$MANI" ORACLE_SOURCE=pyth
KEYS="${V2_DEVNET_KEY_DIR:-$HOME/.config/solana/lean-v2.2-devnet}"
TMP="$(mktemp -d /tmp/lean-v2-keepers.XXXXXX)"
mask() { sed -E 's/api-key=[^ "&]*/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep -v 'npm warn'; }
abi="$(node -e 'process.stdout.write(String(require(process.argv[1]).abi ?? "r4"))' "$MANI")"
echo "manifest $(basename "$MANI") abi=$abi"
for sym in BTC ETH; do
  echo "--- crank cron script ($sym, real Pyth push through the oracle adapter)"
  LEAN_SYMBOL=$sym npx tsx scripts/_lean-r4-crank.ts 2>&1 | mask | tail -3
done
echo "--- quote keeper (BTC, --dry, 25 s)"
LEAN_SYMBOL=BTC LOCK_FILE="$TMP/qk.lock" HEALTH_FILE="$TMP/qk.health" BUDGET_DIR="$TMP/qk-budget" timeout 25 npx tsx scripts/_lean-quote-keeper.ts --dry 2>&1 | mask | head -12
echo "--- liquidator (--dry --once)"
LIQUIDATOR_KEYPAIR="$KEYS/liquidator.json" LOCK_FILE="$TMP/liq.lock" HEALTH_FILE="$TMP/liq.health" BUDGET_DIR="$TMP/liq-budget" npx tsx scripts/_lean-liquidator.ts --dry --once 2>&1 | mask | cut -c1-400
echo "--- reward bidder (dry, --once)"
BIDDER_KEYPAIR="$KEYS/liquidator.json" LOCK_FILE="$TMP/rb.lock" HEALTH_FILE="$TMP/rb.health" BUDGET_DIR="$TMP/rb-budget" STATE_DIR="$TMP/rb-state" npx tsx scripts/_lean-reward-bidder.ts --once 2>&1 | mask | cut -c1-400 | head -20
echo "--- oi monitor (--once)"
npx tsx scripts/_lean-oi-monitor.ts --once 2>&1 | mask | cut -c1-600
rm -rf "$TMP"
