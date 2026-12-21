#!/usr/bin/env bash
# step 0: every candidate ELF vs the control tree (size, sha prefix, byte identity). Local files only.
N=/home/ubuntu/build-tree/frozen-97abf93; C=/home/ubuntu/build-tree/frozen-fb14c64
echo "== $(date -u +%FT%TZ) step 0: candidate ($N) vs control ($C)"
for f in "$N"/*.so; do b=$(basename "$f")
  if cmp -s "$f" "$C/$b"; then same=IDENTICAL; else same=DIFFERS; fi
  echo "$b new $(stat -c%s "$f") $(sha256sum "$f" | cut -c1-16) ctl $(stat -c%s "$C/$b") $(sha256sum "$C/$b" | cut -c1-16) $same"
done
