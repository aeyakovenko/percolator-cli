#!/bin/bash
# plant12.sh <n | nd | clean>: one copy of the new EWMA oracle with a jump turned round (n) or an instruction left out (nd) or an endless loop in its place (nt: does a test get there at all?), compared with the good new file (both have the new format). Stops at the first difference
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-f932590/ewma_oracle.so; mkdir -p mut/p12; B=mut/p12/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_STOP=1 H_SAME=1 H_E12S=7 H_CORE=$F/frozen-f932590/percolator.so H_OLD=$N H_NEW=$D/$B CARGO_MANIFEST_DIR=$D/w6/svm-runner nice timeout 100 $D/tests-w6 --test-threads=1 --nocapture $1 2>&1 | grep -aoE "E12 BAD .{0,120}|panicked at.{0,60}" | head -1; }
a=$(go e12_grid0 H_E12=${G:-10000}); w=grid; [ -z "$a" ] && { a=$(go e12_scale0 H_E12=20000); w=scale; }; [ -z "$a" ] && { a=$(go e12_accts H_E12=1); w=accts; }; [ -z "$a" ] && { a=$(go e12_hist0 H_E12W=6 H_E12N=300); w=hist; }
t=$(python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1); echo "$I | $t | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"
