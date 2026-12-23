#!/bin/bash
# plant22.sh <n | nd | clean>: one fault (fault8.py) in Init of the EwmaOracle of cf9940c (instructions 7297..9074); do the tests of ewma22 see it?
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-cf9940c/ewma_oracle.so; mkdir -p mut/p22; B=mut/p22/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_STOP=1 H_SAME=1 H_FMT=1 H_E12S=7 H_CORE=$F/frozen-252c3b4/percolator.so H_OLD=$F/frozen-252c3b4/ewma_oracle.so H_NEW=$D/$B CARGO_MANIFEST_DIR=$D/w6/svm-runner nice timeout 60 $D/tests-w22 --test-threads=1 --nocapture $1 2>&1 | grep -aoE "E12 BAD .{0,110}|panicked at.{0,60}" | head -1; }
a=$(go e22_direct H_E12=1); w=direct; [ -z "$a" ] && { a=$(go e22_made0 H_E12=${G:-6000}); w=made; }; [ -z "$a" ] && { a=$(go e22_edges0 H_E12=12); w=edges; }; [ -z "$a" ] && { a=$(go e22_settle H_E12=1); w=settle; }; [ -z "$a" ] && { a=$(go e12_hist0 H_E12W=2 H_E12N=100); w=hist; }
t=$(python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1); echo "$I | $t | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B
