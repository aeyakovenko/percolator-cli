#!/usr/bin/env bash
# DEVNET ONLY. Re-runnable issue #20 check for a v2 deployment made by `scripts/lean-v2-deploy.ts --devnet`.
#
#   scripts/lean-v2-issue20-devnet.sh <manifest.json> [key-dir] [out-tag]
#
# 1  ZERO LAG   AMM opens (tight + the tightest profile) and a REDUCING fill at maxMove 4, 5, 6 with mark == feed
#               (each case's own adapter is cranked until the mark sits on the feed; probes after every crank)
# 2  LAG        the same probes with the mark created 6 .. 300 bps away from the feed (both directions), maxMove 5
# 3  CENSORSHIP slots from "liquidatable" to "first bad debt" at maxMove 5 with MM 500 / IM 1000 and MM 1000 / IM 2000
#               (operator oracle at the fastest accepted pace; then the production keeper liquidates and winds down)
# Each step also probes the CORE band (bilateral open at min(8 x maxMove, IM - MM): OK; one atom beyond: 130).
# What to read in the output: d6d9c11 (OracleAmm on the raw maxMove band): every AMM column of step 1 is 604.
# dcf6996 (matcher gets the opening cap; mode-1 exits unbanded): step 1 all OK; in step 2 the mode-0 / mode-4 columns
# turn 604 only once lag + conf + edge exceeds the cap, the "mode-1 EXIT with a limit" columns stay OK at every lag.
# Results: <manifest dir>/proof/gate-<tag>-*.json, params-5<tag>-mm*.json and the .txt logs next to them.
# Env: MOVES (default "4 5 6"), LAG_MOVE (5), CEN_MOVE (5), SKIP_CENSORSHIP=1, SKIP_PROBES=1. Sends devnet transactions only
# (every script asserts the devnet genesis hash before each signature). No secret is printed.
set -euo pipefail
MANI=${1:?usage: lean-v2-issue20-devnet.sh <manifest.json> [key-dir] [out-tag]}
KEYS=${2:-$HOME/.config/solana/lean-dcf6996-devnet}
TAG=${3:-issue20}
REPO=$(cd "$(dirname "$0")/.." && pwd)
OUT=$(dirname "$MANI")/proof
mkdir -p "$OUT"
MOVES=${MOVES:-"4 5 6"}; LAG_MOVE=${LAG_MOVE:-5}; CEN_MOVE=${CEN_MOVE:-5}
export V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS
cd "$REPO"

npx tsx scripts/_lean-devnet-mint.ts 20000 2>&1 | grep -v 'npm warn'   # the probes create ~15 markets with three funded LPs each

if [ "${SKIP_PROBES:-0}" != 1 ]; then
zero=$(for m in $MOVES; do printf '%s:0,' "$m"; done); zero=${zero%,}
echo "== 1 zero lag: $zero"
TAG=$TAG-zero CASES=$zero CATCHUP=25 ROUNDS=1 npx tsx scripts/_lean-d6d9c11-gate-devnet.ts 2>&1 | grep -v 'npm warn' | tee "$OUT/issue20-$TAG-1-zero-lag.txt"

lag=$(for l in 6 16 24 32 40 60 300 -16 -32 -60 -300; do printf '%s:%s,' "$LAG_MOVE" "$l"; done); lag=${lag%,}
echo "== 2 lag: $lag"
TAG=$TAG-lag CASES=$lag ROUNDS=3 npx tsx scripts/_lean-d6d9c11-gate-devnet.ts 2>&1 | grep -v 'npm warn' | tee "$OUT/issue20-$TAG-2-lag.txt"

fi

if [ "${SKIP_CENSORSHIP:-0}" != 1 ]; then
  echo "== 3 censorship at maxMove $CEN_MOVE: MM 500 / IM 1000 and MM 1000 / IM 2000 (in parallel; ~10-20 min)"
  ( ONLY=A MAX_MOVE_BPS=$CEN_MOVE IM_BPS=1000 MM_BPS=500 TAG=$TAG-mm500 npx tsx scripts/_lean-v2-params-devnet.ts 2>&1 | grep -v 'npm warn' > "$OUT/issue20-$TAG-3-censorship-mm500.txt" ) &
  ( ONLY=A MAX_MOVE_BPS=$CEN_MOVE IM_BPS=2000 MM_BPS=1000 TAG=$TAG-mm1000 npx tsx scripts/_lean-v2-params-devnet.ts 2>&1 | grep -v 'npm warn' > "$OUT/issue20-$TAG-3-censorship-mm1000.txt" ) &
  wait
  grep -h "RESULT A" "$OUT/issue20-$TAG-3-censorship-mm500.txt" "$OUT/issue20-$TAG-3-censorship-mm1000.txt" || true
fi
echo "ISSUE20-CHECK done -> $OUT"
