#!/usr/bin/env bash
# DEVNET ONLY. The round-7 cross position under a price we drive (scripts/_r7-cross-liq-devnet.ts, after its `setup`).
# MODE=liquidation (default):
#   1  NO liquidator: both marks walk UP together (PH_GAIN, default +6.5 %): the short leg loses, the long leg gains the
#      same; ALONE the short leg falls below maintenance. `probe` then simulates Liquidate in the long form (sibling
#      refreshed, its market trailing): positionHealthy.
#   2  the PRODUCTION liquidator (scripts/_lean-liquidator.ts --live with the round-5/6/7 start-script settings, incl.
#      the own-winner refresh policy) is started on the bed's manifest: it must NOT liquidate, and must refresh our legs.
#   3  the marks move AGAINST the cross (PH_LIQ): liquidatable -> the liquidator's takeovers / unloads; then further (PH_BK).
# MODE=winddown (a fresh bed): the bankrupt path and Op 13 on the cross portfolio.
#   1  a tiny 18x victim buys BTC from the AMM; the BTC buffer is withdrawn (op 25); NO liquidator: BTC falls (PH_WD,
#      default -6.5 %): the victim is bankrupt, the cross's BTC leg is under-margined but solvent.
#   2  the liquidator is started: mode 0 on the victim -> bad debt with an empty buffer -> the BTC market is WINDDOWN in
#      that liquidation -> Op 13 for every open BTC leg, the cross's and the LP's in the LONG form (their ETH sibling
#      refreshed first, the ETH market trailing) -> ResolveMarket -> ClaimResolved.
#   usage: [MODE=winddown] lean-r7-cross-liq-devnet.sh <deploy-manifest.json> <key-dir> <out-dir> <TAG>
# The liquidator runs in its OWN session (setsid) with its own lock / health / budget files and only that session is
# signalled at the end: no other keeper on this host is touched. Logs are masked; the RPC key is read from ~/.helius
# into the URL only.
set -uo pipefail
MANI=${1:?deploy manifest}; KEYS=${2:?key dir}; OUT=${3:?out dir}; TAG=${4:?tag}
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
grep -q '"cluster": "devnet' "$MANI" || { echo "not a devnet manifest" >&2; exit 2; }
LM="$OUT/manifest-bed-$TAG.json"; [ -r "$LM" ] || { echo "run '_r7-cross-liq-devnet.ts setup' for TAG=$TAG first" >&2; exit 2; }
T=$(mktemp -d)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
bed() { V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=$TAG SOLANA_RPC_URL="$RPC" npx tsx scripts/_r7-cross-liq-devnet.ts "$@" 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn'; }
liquidator() {
  setsid bash -c "LEAN_MANIFEST='$LM' LEAN_RPC_URL='$RPC' LIQUIDATOR_KEYPAIR='$KEYS/liquidator.json' WINDDOWN_CLOSE=on POLL_MS=2000 TAKEOVER_SLICE=on UNLOAD=on TAKEOVER_WHEN_STUCK=stop BUFFER_MIN_USD=1 BUDGET_SOL_PER_DAY=2 STATS_MS=60000 BUDGET_DIR=$T/liq LOCK_FILE=$T/liq.lock HEALTH_FILE=$T/liq.health npx tsx scripts/_lean-liquidator.ts --live 2>&1 | sed -u -E \"\$MASK\" | grep --line-buffered -v 'npm warn' >> '$OUT/liquidator-$TAG.txt'" &
  LPID=$!
}
stop_liquidator() { kill -INT -- "-$LPID" 2>/dev/null; sleep 6; kill -TERM -- "-$LPID" 2>/dev/null; wait 2>/dev/null; }
if [ "${MODE:-liquidation}" = winddown ]; then
  { bed victim; bed unbuffer BTC; } > "$OUT/$TAG-1-victim-and-buffer-out.txt"
  PHASES="${PH_WD:-A:-6.5;B:0}" bed drive > "$OUT/$TAG-2-drive-btc-down-no-liquidator.txt"
  bed probe > "$OUT/$TAG-3-probe.txt"
  liquidator
  sleep "${HOLD_WD:-90}"
  stop_liquidator
  bed report | tee "$OUT/$TAG-4-report.txt"
else
  PHASES="${PH_GAIN:-A:6.5;B:6.5}" bed drive > "$OUT/1-drive-both-up-no-liquidator.txt"
  bed probe > "$OUT/2-probe-liquidate-simulated.txt"
  liquidator
  sleep 10
  PHASES="hold:${HOLD_HEALTHY:-45}" bed drive > "$OUT/3-drive-hold-liquidator-on.txt"
  bed probe >> "$OUT/3-drive-hold-liquidator-on.txt"
  PHASES="${PH_LIQ:-A:3;B:9},hold:${HOLD_LIQ:-60},${PH_BK:-A:0;B:12},hold:${HOLD_BK:-45}" bed drive > "$OUT/4-drive-against-the-cross.txt"
  sleep 6
  stop_liquidator
  bed report | tee "$OUT/5-report.txt"
fi
echo "R7-CROSS-LIQ $TAG (${MODE:-liquidation}) done -> $OUT"
