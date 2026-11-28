#!/usr/bin/env bash
# DEVNET ONLY. Build a fresh mirror of the live mainnet round-4 deployment for the ETH-expansion rehearsal:
#   1. deploy the round-4 LAUNCH-compatible core (887ba02: accepts the BTC market's grandfathered params) + matcher /
#      oracle_adapter / reward_module (byte-identical to mainnet), the 3faf5b3 OracleAmmMatcher and the feed program,
#      all on FRESH program ids kept in $OUT_DIR;
#   2. recreate the round-4 state (scripts/_r4-eth-devnet-setup.ts);
#   3. upgrade the core IN PLACE to the 3faf5b3 build (what mainnet will run before the expansion).
# Usage: OUT_DIR=<new scratch dir> scripts/lean-r4-eth-devnet-mirror.sh
set -euo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR to a NEW scratch directory}"
S="${STAGING:-/home/ubuntu/build-tree/staging}"
FEED_SO="${FEED_SO:-/home/ubuntu/percolator-cli/lean-devnet/mock-feed/target/deploy/mock_feed.so}"
cd "$(dirname "$0")/.."
D=scripts/lean-r4-eth-devnet-deploy.sh
"$D" percolator "$S/887ba02-mainnet/percolator.so" 110000
"$D" matcher "$S/887ba02-mainnet/matcher.so"
"$D" oracle_adapter "$S/887ba02-mainnet/oracle_adapter.so"
"$D" reward_module "$S/887ba02-mainnet/reward_module.so"
"$D" oracle_amm_matcher "$S/3faf5b3/oracle_amm_matcher.so" 45520
"$D" feed_program "$FEED_SO"
npx -y tsx scripts/_r4-eth-devnet-setup.ts 2>&1 | grep -v '^npm warn' | sed -E 's/api-key=[^ "&]*/api-key=***/g'
"$D" percolator "$S/3faf5b3/percolator.so"
echo "mirror ready: $OUT_DIR/manifest.json (core = 3faf5b3)"
