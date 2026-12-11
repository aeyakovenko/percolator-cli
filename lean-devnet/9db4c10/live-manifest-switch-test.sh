#!/usr/bin/env bash
# Which manifest do the start scripts and liveManifestPath pick? Tested on a SCRATCH tree (copies of the three shell
# scripts + the real lean-mainnet-v6.json + a v7 candidate = the devnet rehearsal's manifest): nothing is started
# (--print only), nothing in the repository is touched. Usage: live-manifest-switch-test.sh
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); T=$(mktemp -d); mkdir -p "$T/scripts"
cp "$WT/scripts/lean-live-manifest.sh" "$WT/scripts/lean-r5-keepers-start.sh" "$WT/scripts/lean-r5-liquidator-start.sh" "$T/scripts/"
cp "$WT/lean-mainnet-v6.json" "$T/"
show() {
  echo "  scripts/lean-live-manifest.sh            -> $("$T/scripts/lean-live-manifest.sh")"
  echo "  lean-r5-keepers-start.sh --print         -> $(LEAN_R5_KEEPERS_ENV=/nonexistent "$T/scripts/lean-r5-keepers-start.sh" --print | sed -n 's/.*LEAN_MANIFEST=\([^ ]*\).*/\1/p' | xargs basename) ($(LEAN_R5_KEEPERS_ENV=/nonexistent "$T/scripts/lean-r5-keepers-start.sh" --print | sed -n 's/.*\(PYTH_SEED_TAG=[^)]*\)).*/\1/p'))"
  echo "  lean-r5-liquidator-start.sh --print      -> $(LEAN_R5_LIQUIDATOR_ENV=/nonexistent "$T/scripts/lean-r5-liquidator-start.sh" --print | sed -n 's/.*LEAN_MANIFEST=\([^ ]*\).*/\1/p' | xargs basename)"
  echo "  _lean-lib.ts liveManifestPath(<tree>)    -> $(cd "$WT" && npx tsx -e 'import("./scripts/_lean-lib.ts").then((m)=>console.log(require("path").basename(m.liveManifestPath(process.argv[1]))))' "$T" 2>/dev/null)"
}
echo "[1] no lean-mainnet-v7.json (today):"; show
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1]));delete m.round10CompleteAt;fs.writeFileSync(process.argv[2],JSON.stringify(m))' "$WT/lean-devnet/9db4c10/manifest-v7-devnet.json" "$T/lean-mainnet-v7.json"
echo "[2] lean-mainnet-v7.json exists but is NOT verified (no round10CompleteAt: step 4 has written it, step 5 has not passed):"; show
cp "$WT/lean-devnet/9db4c10/manifest-v7-devnet.json" "$T/lean-mainnet-v7.json"
echo "[3] lean-mainnet-v7.json with round10CompleteAt (step 5 passed):"; show
rm -rf "$T"
