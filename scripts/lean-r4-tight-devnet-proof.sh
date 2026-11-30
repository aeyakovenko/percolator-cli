#!/usr/bin/env bash
# DEVNET ONLY: the keeper-side proof of the tight AMM configuration on a mirror whose markets are ROTATED to the Pyth
# adapter (real Hermes stream, real Pyth posts + cranks, oracle key pays). Evidence -> $EVID (default lean-devnet/tight-amm).
#   1 SOAK      both keepers in the recommended setting for SOAK_MIN minutes (default 30, already started by the caller
#               with tag "soak" when SOAK_STARTED=1): measured writes / pushes / fees, projected SOL/day
#   2 FEES      every transaction the oracle key paid for during the soak, read back from the chain: sum(meta.fee) and
#               the key's balance drop vs the keepers' ledger
#   3 SMOKE     scripts/lean-mainnet-r4-amm-b8208ca.ts --live against the mirror at the tight params (keepers running)
#   4 HARD CAP  both keepers again with a TINY budget (CAP_SOL, default 0.004 SOL/day): the move triggers rise, then MOVE
#               writes stop, heartbeats continue and the feed never expires
# Usage: OUT_DIR=<mirror> [SOAK_STARTED=1 SOAK_T0=<epoch s>] scripts/lean-r4-tight-devnet-proof.sh
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
EVID="${EVID:-lean-devnet/tight-amm}"; mkdir -p "$EVID"
R=scripts/lean-r4-eth-devnet-run.sh; K=scripts/lean-r4-tight-devnet-keepers.sh
SOAK_MIN="${SOAK_MIN:-30}"; CAP_SOL="${CAP_SOL:-0.004}"; CAP_MIN="${CAP_MIN:-9}"
clean() { sed -E "s#$OUT_DIR#<mirror>#g; s/api-key=[^ \"&]*/api-key=***/g" | cut -c1-1400; }
keep='quote keeper started|fee payer|FEED_STREAM|FAST PATH|feed-only writes ON|budget governor ON|oracle authority|heartbeat: (feed|pyth|budget|price stream|fee payer)|final:|ALARM|ERROR|WARNING|GUARD|budget:'
if [ "${SOAK_STARTED:-0}" != "1" ]; then
  rm -rf "$OUT_DIR/budget-soak"; SOAK_T0=$(date +%s)
  THRESHOLD_BPS="${THRESHOLD_BPS:-4}" BUDGET_DIR="$OUT_DIR/budget-soak" "$K" start soak
fi
SOAK_T0="${SOAK_T0:?}"
while [ $(( $(date +%s) - SOAK_T0 )) -lt $(( SOAK_MIN * 60 )) ]; do sleep 10; done
echo "=== 3 smoke (keepers running)"
AMM_FLOOR_FEE_MULT="${AMM_FLOOR_FEE_MULT:-2}" "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live > "$OUT_DIR/tight-smoke.log" 2>&1 \
  || AMM_FLOOR_FEE_MULT="${AMM_FLOOR_FEE_MULT:-2}" "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live > "$OUT_DIR/tight-smoke.log" 2>&1
clean < "$OUT_DIR/tight-smoke.log" > "$EVID/smoke-4bps.txt"; tail -n 1 "$EVID/smoke-4bps.txt"
"$R" scripts/_r4-amm-quote-now.ts 2>&1 | clean > "$EVID/quote-now-devnet-tight.txt"
"$K" stop
for S in BTC ETH; do grep -E "$keep" "$OUT_DIR/tight-soak-keeper-$S.log" | clean > "$EVID/soak-keeper-$S.txt"; done
echo "=== 1 soak"; grep -h "final: feed\|final: budget\|final: pyth" "$EVID"/soak-keeper-*.txt | cut -c26-520
echo "=== 2 fees"
SINCE="$SOAK_T0" "$R" scripts/_r4-tight-fee-audit.ts 2>&1 | clean > "$EVID/soak-fee-audit.txt"; tail -n 6 "$EVID/soak-fee-audit.txt"
echo "=== 4 hard cap (budget $CAP_SOL SOL/day)"
rm -rf "$OUT_DIR/budget-cap"
THRESHOLD_BPS="${THRESHOLD_BPS:-4}" BUDGET_SOL_PER_DAY="$CAP_SOL" BUDGET_DIR="$OUT_DIR/budget-cap" STATS_MS=60000 "$K" start cap
sleep $(( CAP_MIN * 60 ))
for S in BTC ETH; do LEAN_SYMBOL=$S LOCK_FILE="$OUT_DIR/qk-$S.lock" HEALTH_FILE="$OUT_DIR/qk-$S.health.json" "$R" scripts/_lean-quote-keeper.ts --health 2>&1 | clean | cut -c1-300 > "$EVID/cap-health-$S.txt"; done
"$K" stop
for S in BTC ETH; do grep -E "$keep" "$OUT_DIR/tight-cap-keeper-$S.log" | clean > "$EVID/cap-keeper-$S.txt"; done
grep -h "budget: \|ALARM BUDGET\|ALARM feed\|final: feed\|final: budget" "$EVID"/cap-keeper-*.txt | cut -c26-460
cat "$EVID"/cap-health-*.txt
