#!/usr/bin/env bash
# DEVNET ONLY. AFTER-upgrade smoke on a mirror in the CURRENT MAINNET SHAPE (BTC + ETH, OracleAmm b8208ca vault):
# reuses the mirror's own validation tooling, so "before" = the lean-r4-eth / b8208ca proof runs that built the mirror.
#   1 oracle keeper cranks (BTC + ETH; each also writes the AMM feed)
#   2 feed keepers running: taker round trips against the OracleAmm vault on both markets
#   3 ETH probes (feed authority, direct quote, ETH wash trades: reward accrual + fee routing)
#   4 full state re-validation by the b8208ca migration script (must send 0 setup txs)
#   5 reward keeper LIVE epoch on the ETH and the BTC reward cfg     6 prize monitor (no ALERT)
#   OUT_DIR=<mirror dir> lean-upgrade-smoke-r4.sh <tag>      logs -> $OUT_DIR/smoke-<tag>-*.log
set -uo pipefail
TAG="${1:-after}"
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
rc=0
run() { local name="$1"; shift; "$@" > "$OUT_DIR/smoke-$TAG-$name.log" 2>&1; local e=$?; echo "[$name] exit $e | $(grep -E "ok,|cranked|DONE|epoch cycle|SKIP|ALERT|baseline|CHANGE" "$OUT_DIR/smoke-$TAG-$name.log" | tail -n 1 | cut -c1-230)"; [ $e -eq 0 ] || rc=1; }
run 1-crank-btc timeout 120 "$R" scripts/_lean-r4-crank.ts
LEAN_SYMBOL=ETH run 1-crank-eth timeout 120 "$R" scripts/_lean-r4-crank.ts
for SYM in BTC ETH; do
  RUN_EXEC=1 LEAN_SYMBOL=$SYM LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" STATS_MS=30000 nohup "$R" scripts/_lean-quote-keeper.ts --live > "$OUT_DIR/smoke-$TAG-keeper-$SYM.log" 2>&1 &
  echo $! > "$OUT_DIR/qk-$SYM.pid"
done
sleep 12
ROUNDS="${ROUNDS:-3}" run 2-amm-fills "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts live
run 3-eth-probes "$R" scripts/_r4-eth-devnet-probes.ts
# (lean-mainnet-r4-eth.ts is retired for a migrated vault and refuses to run; the migration script re-validates the state)
run 4-amm-state "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live
for SYM in BTC ETH; do kill "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null; done
sleep 3
grep -h "final:" "$OUT_DIR"/smoke-$TAG-keeper-*.log | cut -c1-200
grep -h "ERROR\|FATAL" "$OUT_DIR"/smoke-$TAG-keeper-*.log | head -5 | cut -c1-200
LEAN_SYMBOL=ETH MIN_NET_USD=-10 SOL_PRICE_USD=150 REWARD_BID_STATE_FILE="$OUT_DIR/reward-bid-eth-state.json" run 5-reward-eth timeout 400 "$R" scripts/_lean-r3-reward-bid.ts --live
MIN_NET_USD=-10 SOL_PRICE_USD=150 REWARD_BID_STATE_FILE="$OUT_DIR/reward-bid-btc-state.json" run 5-reward-btc timeout 400 "$R" scripts/_lean-r3-reward-bid.ts --live
run 6-monitor timeout 60 "$R" scripts/_lean-oi-monitor.ts --once
grep -h "setup transactions sent" "$OUT_DIR/smoke-$TAG-4-amm-state.log"
exit $rc
