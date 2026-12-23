#!/bin/bash
# plant5.sh <reward_module|oracle_amm_matcher|ewma_oracle> <n>d ...: one changed instruction of the e231396 file left out; does a set notice it against the good file?
cd $(dirname $0); . ./env.sh; P=$1; shift; N=$F/frozen-e231396/$P.so; mkdir -p mut/p5
for I in $@; do B=$D/mut/p5/$P-$I.so; python3 -I fault8.py $N $B $I > /dev/null
if [ $P = ewma_oracle ]; then a=""; for t in "e12_grid0 H_E12=8000" "e12_scale0 H_E12=5000" "e12_hist0 H_E12W=4"; do set -- $t; a=$(env $2 H_STOP=1 H_SAME=1 H_E12S=7 H_E12N=300 H_CORE=$F/frozen-439f81a/percolator.so H_OLD=$N H_NEW=$B CARGO_MANIFEST_DIR=$D/w6/svm-runner nice timeout 100 $D/tests-w6 --test-threads=1 --nocapture $1 2>&1 | grep -aoE "E12 BAD .{0,90}|panicked at.{0,60}" | head -1); [ -n "$a" ] && break; done
else a=$(env H_PROG=$P.so DIFF_A=$N DIFF_B=$B DIFF_OUT=/dev/null H_EXPECT=0 H_CONTROL=1 H_NEWRULES=1 H_TOK=0 H_CAP=2 H_CAPERR=1 H_RAND=20 H_MATRIX=1 H_ORDER=0 H_STOP=1 H_11=0 H_M11=1 CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 170 $D/tests-n13 --test-threads=1 2>&1 | grep -aoE "NOTICED .{0,90}|panicked at.{0,60}" | grep -v "core_tests\|inc13.rs" | head -1); fi
echo "$P $I | $(python3 -I dis.py $N ${I%d}-$((${I%d}+1)) | tail -1) | ${a:-NOT NOTICED}"; rm -f $B; done
