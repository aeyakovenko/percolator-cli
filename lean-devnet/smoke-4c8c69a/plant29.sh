#!/bin/bash
# plant29.sh <n | nd | clean>: the NEW book with jump n turned round (n) or left out (nd), then short runs: which test notices first
. $(dirname $0)/env.sh || exit 1; I=$1; mkdir -p $D/k/build/m; B=m/book-$I.so
[ $I = clean ] && cp $D/k/build/book-new.so $D/k/build/$B || python3 -I $D/fault8.py $D/k/build/book-new.so $D/k/build/$B $I > /dev/null
r=nothing; export BOOK_NEW=$B CARGO_MANIFEST_DIR=$D/k/svm-runner L_T=1 L_SEED=3 L_STEPS=300; cd $D
for t in "lb29::lengths_and_counts 1" "lb29::any_bytes 6000" "lb29::histories_alone 8" "lbreal::not_from_core 1" "lbreal::not_used_up_without_a_trade 1" "lbreal::the_boundary 1" "lb29::any_bytes 60000"; do set -- $t
  nice -n 10 timeout 60 env L_N=$2 $D/tests --exact --test-threads=1 $1 > /dev/null 2>&1 || { r=$1; break; }; done
echo "$I | $r"; rm -f $D/k/build/$B
