#!/bin/bash
# plant15.sh <n | nd | nt | clean>: one fault (fault8.py) in the EWMA oracle of 439f81a; noticed by the first-price model or by the comparison with 0c6c67f?
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-439f81a/ewma_oracle.so; mkdir -p mut/p15; B=mut/p15/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_STOP=1 H_SAME=1 H_FIRST=1 H_E12S=7 H_CORE=$F/frozen-439f81a/percolator.so H_OLD=$F/frozen-0c6c67f/ewma_oracle.so H_NEW=$D/$B CARGO_MANIFEST_DIR=$D/w6/svm-runner nice timeout 100 $D/tests-w6 --test-threads=1 --nocapture $1 2>&1 | grep -aoE "E12 BAD .{0,110}|panicked at.{0,60}" | head -1; }
a=$(go e15_first0 H_E12=${G:-5000}); w=first; [ -z "$a" ] && { a=$(go e12_grid0 H_E12=${G:-5000}); w=grid; }; [ -z "$a" ] && { a=$(go e12_accts H_E12=1); w=accts; }; [ -z "$a" ] && { a=$(go e12_hist0 H_E12W=4 H_E12N=300); w=hist; }
t=$(python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1); echo "$I | $t | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B
