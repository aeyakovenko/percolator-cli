#!/usr/bin/env bash
# DEVNET ONLY. Build a fresh mirror in the CURRENT MAINNET SHAPE and bring every program to a given revision:
#   lean-r4-eth-devnet-mirror.sh (887ba02 state, core -> 3faf5b3) -> ETH expansion proof -> b8208ca OracleAmm migration
#   proof -> core upgraded in place to $CORE_SO (default 911a5fb) -> OracleAmm upgraded in place to $AMM_SO (default b8cca72).
# Result: BTC + ETH markets, cross prize portfolio vs counterparty, OracleAmm vault [BTC, ETH] bound to an LP holding
# inventory, insurance receipts, a third-party hunter long — on the binaries mainnet runs.
#   OUT_DIR=<new scratch dir> lean-upgrade-mirror-current.sh
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR to a NEW scratch directory}"
S="${STAGING:-/home/ubuntu/build-tree/staging}"
CORE_SO="${CORE_SO:-$S/911a5fb/percolator.so}"; AMM_SO="${AMM_SO:-$S/b8cca72/oracle_amm_matcher.so}"
cd "$(dirname "$0")/.."
mkdir -p "$OUT_DIR"
scripts/lean-r4-eth-devnet-mirror.sh > "$OUT_DIR/mirror.log" 2>&1; tail -n 1 "$OUT_DIR/mirror.log"
scripts/lean-r4-eth-devnet-proof.sh > "$OUT_DIR/eth-proof.summary" 2>&1; grep -c "ok, 0 failed" "$OUT_DIR/eth-proof.summary"
scripts/lean-r4-amm-b8208ca-devnet-proof.sh > "$OUT_DIR/b82-proof.summary" 2>&1; grep "AMM-B8208CA LIVE" "$OUT_DIR/b82-proof.summary" | tail -n 1
scripts/lean-r4-eth-devnet-deploy.sh percolator "$CORE_SO" | head -n 2
scripts/lean-r4-eth-devnet-deploy.sh oracle_amm_matcher "$AMM_SO" | head -n 2
echo "mirror ready: $OUT_DIR/manifest.json"
