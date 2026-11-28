#!/usr/bin/env bash
# DEVNET ONLY. N-hop in-place upgrade proof following the exact chain mainnet took: fresh percolator id on <base.so>,
# mirror the state, then for every INTERMEDIATE hop: upgrade in place + verify bytes + live activity under that
# version (fills, keeper push, a NEW insurance receipt); finally lean-upgrade-run.sh <final.so> (probe, upgrade,
# AFTER smoke, insurance #117 cases, full unwind, deficit scenarios, new-market / forceHaircut stage, reward epoch).
#   OUT_DIR=<dir with fresh keypairs> lean-upgrade-multihop.sh <base.so> <hop1.so> [<hop2.so> ...] <final.so>
set -uo pipefail
export OUT_DIR="${OUT_DIR:?set OUT_DIR}"
BASE="$1"; shift
T="npx -y tsx"
filt() { grep --line-buffered -v "npm warn" | sed -u -E 's/api-key=[^ "&]*/api-key=***/g'; }
bash scripts/lean-upgrade-deploy.sh percolator "$BASE" 160000 2>&1 | grep -E "^deploy|Program Id"
$T scripts/_lean-upgrade-setup.ts 2>&1 | filt > "$OUT_DIR/run-setup.log"; tail -1 "$OUT_DIR/run-setup.log"
$T scripts/_lean-upgrade-ins117.ts pre 2>&1 | filt > "$OUT_DIR/run-ins117-pre.log"; tail -1 "$OUT_DIR/run-ins117-pre.log"
PROG="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).percolator)' "$OUT_DIR/manifest.json")"
n=0
while [ "$#" -gt 1 ]; do
  n=$((n + 1)); HOP="$1"; shift
  bash scripts/lean-upgrade-deploy.sh percolator "$HOP" 2>&1 | grep -E "^deploy|Program Id"
  $T scripts/_lean-upgrade-verify.ts "$PROG" "$HOP" 2>&1 | filt
  $T scripts/_lean-upgrade-smoke.ts live "hop$n" 2>&1 | filt > "$OUT_DIR/run-live-hop$n.log"; tail -1 "$OUT_DIR/run-live-hop$n.log"
done
EXTRA=yes bash scripts/lean-upgrade-run.sh "$1" yes
