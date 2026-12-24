#!/bin/bash
# plant30.sh <n | nd | clean | 999 | 1001 | ge>: the NEW file with jump n turned round (n) or left out (nd), or with
# another constant or comparison in the new check; then short runs: which test notices first
. $(dirname $0)/env.sh || exit 1; I=$1; mkdir -p $D/k/build/m; B=m/ins-$I.so
case $I in clean) cp $D/k/build/ins-new.so $D/k/build/$B;; 999|1001|ge) python3 -I $Z/limit30.py $D/k/build/ins-new.so $D/k/build/$B $I;; *) python3 -I $D/fault8.py $D/k/build/ins-new.so $D/k/build/$B $I > /dev/null;; esac
r=nothing; export INS_NEW=$B CARGO_MANIFEST_DIR=$D/k/svm-runner L_T=1 L_SEED=3; cd $D
for t in "units 1 1" "written_numbers 400 1" "issue_431 1 1" "exact_limit 1 1" "histories 25 120"; do set -- $t
  L_N=$2 L_STEPS=$3 nice -n 10 timeout 90 $D/tests --exact --test-threads=1 ins30::$1 > /dev/null 2>&1 || { r=$1; break; }; done
echo "$I | $r"; rm -f $D/k/build/$B
