#!/usr/bin/env bash
# DEVNET ONLY: proof of the AMM vault migration to OracleAmmMatcher b8208ca, against a mirror that is at the CURRENT
# mainnet state (lean-r4-eth-devnet-mirror.sh + lean-mainnet-r4-eth.ts --live: 3faf5b3 matcher, 1,584 B ctx bound, LP
# holding inventory). Logs -> $OUT_DIR/b82-*.log
#   1 snapshot (LP + 3faf5b3 reference quotes) + DRY migration (must say: program is not b8208ca)
#   2 upgrade the matcher program IN PLACE to b8208ca
#   3 old-ctx probe: the old ctx is rejected, LP funds untouched and withdrawable
#   4 migration LIVE run 1   5 migration LIVE run 2 (must send 0 setup txs)
#   6 anti-spoof + fee-on-top probe
#   7 feed-only keepers (BTC + ETH) running: fills keep working with the tight maxFeedAge
#   8 keepers stopped: the AMM fails closed (feedStale)
# Usage: OUT_DIR=<mirror dir> scripts/lean-r4-amm-b8208ca-devnet-proof.sh
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
S="${STAGING:-/home/ubuntu/build-tree/staging}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
rc=0
run() { local name="$1"; shift; echo "=== $name"; "$@" > "$OUT_DIR/b82-$name.log" 2>&1; local e=$?; tail -n 1 "$OUT_DIR/b82-$name.log" | cut -c1-220; [ $e -eq 0 ] || { echo "    (exit $e)"; rc=1; }; }
cp "$OUT_DIR/manifest.json" "$OUT_DIR/manifest.before-b8208ca.json"
run 1a-snapshot "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts snapshot
run 1b-dry-before-upgrade "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts
run 2-upgrade scripts/lean-r4-eth-devnet-deploy.sh oracle_amm_matcher "$S/b8208ca/oracle_amm_matcher.so"
run 3-old-ctx "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts old-ctx
run 4a-dry "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts
run 4b-live1 "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live
run 5-live2 "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live
# keepers: feed-only mode needs fresh feeds for the probes below as well (tight maxFeedAge)
for SYM in BTC ETH; do
  RUN_EXEC=1 LEAN_SYMBOL=$SYM LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" STATS_MS=30000 nohup "$R" scripts/_lean-quote-keeper.ts --live > "$OUT_DIR/b82-keeper-$SYM.log" 2>&1 &
  echo $! > "$OUT_DIR/qk-$SYM.pid"
done
sleep 12
run 6-spoof "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts spoof
ROUNDS="${ROUNDS:-6}" run 7-live "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts live
for SYM in BTC ETH; do kill "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null; done
sleep 3
grep -h "final:\|feed-only writes ON" "$OUT_DIR"/b82-keeper-*.log | cut -c1-260
run 8-stopped "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts stopped
grep -h "setup transactions sent" "$OUT_DIR/b82-4b-live1.log" "$OUT_DIR/b82-5-live2.log"
exit $rc
