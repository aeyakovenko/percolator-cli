#!/usr/bin/env bash
# row-by-row outcome diff new vs ctl for every suite of smoke-e9019d9 -> compare-all.txt
D=$(cd "$(dirname "$0")" && pwd); cd "$D"
for p in t22 rew kpath liq pay wd dep ""; do
  n=rows-${p:+$p-}new.json; c=rows-${p:+$p-}ctl.json; [ -f "$n" ] && [ -f "$c" ] || { echo "== skip ${p:-journey}"; continue; }
  echo "== $n vs $c"; node cmp.mjs "$n" "$c"; done > compare-all.txt
cat compare-all.txt
