#!/usr/bin/env bash
# DEVNET ONLY. deploy-all.sh [names...]: deploy at fresh ids (keys in $K). core-new = frozen-97abf93 (candidate),
# core-ctl = frozen-fb14c64 (control); adapter / matcher (byte-identical in both trees, taken from frozen-fb14c64) and the
# mock feed (sbpfv3 build) are shared. new + aux paid by the main smoke funder, ctl by the fresh ctl funder.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); . "$D/env.sh"
for x in core-ctl:$CTL/percolator.so:$FC adapter:$CTL/oracle_adapter.so:$F matcher:$CTL/oracle_amm_matcher.so:$F feed:$FEEDSO:$F core-new:$NEW/percolator.so:$F; do
  IFS=: read -r n so a <<< "$x"
  if [ $# -gt 0 ] && ! printf '%s\n' "$@" | grep -qx "$n"; then continue; fi
  "$D/deploy.sh" "$n" "$so" "$K/$n.json" "$K/buf-$n.json" "$a"
done
