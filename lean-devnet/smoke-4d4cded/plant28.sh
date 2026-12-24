#!/bin/bash
# plant28.sh <core|adapter|ewma> <n | nd | clean>: the new file with the jump n turned round (n) or left out (nd), then short runs of the tests: which one notices first
. $(dirname $0)/env.sh || exit 1; cd $D; K=$1; I=$2; mkdir -p np28/build/m; B=m/$K-$I.so
[ $I = clean ] && cp np28/build/$K-new.so np28/build/$B || python3 -I fault8.py np28/build/$K-new.so np28/build/$B $I > /dev/null
V=$(echo $K | tr a-z A-Z)_NEW; r=nothing
for t in "adp28::grid 1 15000" "adp28::odd 1 40000" "histories 6 300" "adp28::record 1 1" "adp28::stuck 1 1" "adp28::formats 60 60" "adp28::ewma 6 200"; do
  set -- $t; case $K$1 in coreadp28::odd|ewmaadp28::odd|coreadp28::record|coreadp28::formats|coreadp28::ewma|adapteradp28::grid|adapteradp28::ewma|ewmaadp28::grid|ewmahistories|ewmaadp28::stuck) continue;; esac
  o=$(env $V=$B S28=new/new L_N=$2 L_STEPS=$3 L_SEED=3 L_T=1 CARGO_MANIFEST_DIR=$D/np28/svm-runner nice timeout 120 ./tests-np28 --exact --test-threads=1 land1::$1 2>&1) || { [ $1 = histories ] && echo "$o" | grep -aq "was never accepted" && ! echo "$o" | grep -aq "BAD" && continue; # a short run does not reach every operation
    r="$1: $(echo "$o" | grep -aoE "[A-Z]+ BAD.{0,90}|CRANK.{0,60}|panicked at.{0,40}|DEAD" | head -1)"; break; }
done
echo "$K $I | $r"; rm -f np28/build/$B
