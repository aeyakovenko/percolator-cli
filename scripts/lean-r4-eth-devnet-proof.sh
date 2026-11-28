#!/usr/bin/env bash
# DEVNET ONLY: the full ETH-expansion proof against a mirror built by lean-r4-eth-devnet-mirror.sh. Logs -> $OUT_DIR/proof-*.log
#   1 DRY   2 LIVE run 1   3 oracle cranks (BTC + ETH, each also writes the AMM feed)   4 LIVE run 2 (must send 0 setup txs)
#   5 on-chain spread-floor walk   6 probes (feed authority, direct quote, ETH reward accrual)   7 reward keeper on the ETH cfg   8 monitor
# Usage: OUT_DIR=<mirror dir> scripts/lean-r4-eth-devnet-proof.sh
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
rc=0
run() { local name="$1"; shift; echo "=== $name"; "$@" > "$OUT_DIR/proof-$name.log" 2>&1; local e=$?; tail -n 1 "$OUT_DIR/proof-$name.log" | cut -c1-220; [ $e -eq 0 ] || { echo "    (exit $e)"; rc=1; }; }
cp "$OUT_DIR/manifest.json" "$OUT_DIR/manifest.before-eth.json"
run 1-dry "$R" scripts/lean-mainnet-r4-eth.ts
run 2-live1 "$R" scripts/lean-mainnet-r4-eth.ts --live
run 3-crank-btc timeout 120 "$R" scripts/_lean-r4-crank.ts
LEAN_SYMBOL=ETH run 3-crank-eth timeout 120 "$R" scripts/_lean-r4-crank.ts
run 4-live2 "$R" scripts/lean-mainnet-r4-eth.ts --live
run 5-floor "$R" scripts/_r4-eth-devnet-floor.ts
run 6-probes "$R" scripts/_r4-eth-devnet-probes.ts
LEAN_SYMBOL=ETH REWARD_BID_STATE_FILE="$OUT_DIR/reward-bid-eth-state.json" run 7-reward-eth timeout 400 "$R" scripts/_lean-r3-reward-bid.ts --live
run 8-monitor timeout 60 "$R" scripts/_lean-oi-monitor.ts --once
grep -h "setup transactions sent" "$OUT_DIR/proof-2-live1.log" "$OUT_DIR/proof-4-live2.log"
exit $rc
