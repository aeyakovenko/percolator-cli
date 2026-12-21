#!/usr/bin/env bash
# row-by-row outcome diff new vs ctl for every suite of smoke-fb14c64 -> compare-all.txt
D=$(cd "$(dirname "$0")" && pwd); cd "$D"
for p in simple ins t22p kpath keeper liq pay wd dep tr w0 ""; do
  n=rows-${p:+$p-}new.json; c=rows-${p:+$p-}ctl.json; [ -f "$n" ] && [ -f "$c" ] || { echo "== skip ${p:-journey}"; continue; }
  echo "== $n vs $c"; node cmp.mjs "$n" "$c"; done > compare-all.txt
cat compare-all.txt
