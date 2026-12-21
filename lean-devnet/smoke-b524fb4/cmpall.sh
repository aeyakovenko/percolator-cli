#!/usr/bin/env bash
# row-by-row outcome diff new vs ctl for every suite -> compare-all.txt
D=$(cd "$(dirname "$0")" && pwd); cd "$D"
for p in simple w4 prem kpath hdr amm liq keeper tr pay wd dep w0 ""; do
  n=rows-${p:+$p-}new.json; c=rows-${p:+$p-}ctl.json; [ -f "$n" ] && [ -f "$c" ] || { echo "== skip ${p:-journey}"; continue; }
  echo "== $n vs $c"; node cmp.mjs "$n" "$c"; done > compare-all.txt
echo "== rows-delta-new2.json vs rows-delta-ctl2.json (delta run, fresh ids)" >> compare-all.txt; node cmp.mjs rows-delta-new2.json rows-delta-ctl2.json >> compare-all.txt
cat compare-all.txt
