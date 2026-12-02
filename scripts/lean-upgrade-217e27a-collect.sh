#!/usr/bin/env bash
# Copy the (key-masked) logs of the 217e27a matcher-only upgrade proof into the tracked evidence directory as .txt.
# NEVER copies keypairs; refuses if anything that looks like an RPC key or a secret key slipped in.
#   lean-upgrade-217e27a-collect.sh <mirror OUT_DIR> <dest dir> [<staging dir of the candidate ELFs>]
set -eu
SRC="$1"; DST="$2"; STG="${3:-}"
mkdir -p "$DST"
clean() { sed -E 's/api-key=[^ "&]*/api-key=***/g' "$1" | grep -v -E '^([a-z]+ ){11}[a-z]+$' | sed -E "s#$SRC#<mirror>#g" | cut -c1-700; }
for f in "$SRC"/x217-*.log; do b="$(basename "$f")"; clean "$f" > "$DST/${b%.log}.txt"; done
# how the mirror got into the no-admin mainnet shape
for n in mirror-build.out pre-1-pyth-rotate.log pre-2-amm-params.log e3e-0-inventory.log e3e-p2-mainnet-script-live.log e3e-p2-mainnet-script-ops.log e3e-p3-ammpyth-live.log e3e-p3-ammpyth-pythfills.log e3e-p3-ammpyth-pythstale.log; do
  [ -e "$SRC/$n" ] && clean "$SRC/$n" > "$DST/setup-${n%.*}.txt"
done
# keeper logs: start-up lines, errors and the final totals of every Pyth-only keeper run of the proof
for f in "$SRC"/tight-x217-*-keeper-*.log; do
  [ -e "$f" ] || continue
  b="$(basename "$f")"; { head -n 12 "$f"; echo "…"; grep -E "ALARM|ERROR|failed [1-9]|final:" "$f" || true; } | sed -E 's/api-key=[^ "&]*/api-key=***/g' | cut -c1-500 > "$DST/keeper-${b#tight-x217-}"
  mv "$DST/keeper-${b#tight-x217-}" "$DST/keeper-$(echo "${b#tight-x217-}" | sed 's/\.log$/.txt/')"
done
cp "$SRC/manifest.json" "$DST/manifest.json"
if [ -n "$STG" ]; then
  for f in "$STG"/*.log; do [ -e "$f" ] && { b="$(basename "$f")"; cut -c1-400 "$f" > "$DST/build-${b%.log}.txt"; }; done
  for d in "$STG"/*.diff; do [ -e "$d" ] && cp "$d" "$DST/source-$(basename "$d").txt"; done
  ( cd "$STG" && sha256sum ./*.so && stat -c '%s %n' ./*.so ) > "$DST/build-sha256.txt"
fi
if grep -rIl -E 'api-key=[0-9a-f]{8}|\[[0-9]{1,3}(,[0-9]{1,3}){63}\]' "$DST" >/dev/null 2>&1; then echo "REFUSING: secret-looking content in $DST"; exit 1; fi
echo "evidence -> $DST ($(ls "$DST" | wc -l) files)"
