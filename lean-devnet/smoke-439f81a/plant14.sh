#!/bin/bash
# plant14.sh <n | nd | nt | clean>: one fault (fault8.py) in the new limit order book; noticed by the model on any bytes, by the histories, by the attack matrix (its list of accepted cases changes) or by the worlds with real Core?
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-439f81a/limit_matcher.so; mkdir -p mut/p14; B=mut/p14/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_L14S=9 H_L14N=200 H_FWD=$D/fwd.so H_CORE=$F/frozen-3cc2e41/percolator.so H_OLD=$F/frozen-3cc2e41/limit_matcher.so H_NEW=$D/$B CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 100 $D/tests-n13 --test-threads=1 --nocapture $1 2>&1; }
b() { grep -aoE "L14 BAD .{0,110}|panicked at.{0,60}" | head -1; }
a=$(go l14_any0 H_STOP=1 H_L14=${G:-20000} | b); w=any; [ -z "$a" ] && { a=$(go l14_story0 H_STOP=1 H_L14W=100 | b); w=story; }
[ -z "$a" ] && { a=$(go l14b_forged H_STOP=1 H_L14C=1 | b); w=forged; }
[ -z "$a" ] && { go l14b_matrix H_L14C=1 | grep -a "STILL.*new$" | cut -f5 | sort > mut/p14/$I.acc; [ -f p14.ref ] || cp mut/p14/$I.acc p14.ref; a=$(diff p14.ref mut/p14/$I.acc | grep '^[<>]' | head -1); w=matrix; rm -f mut/p14/$I.acc; }; [ -z "$a" ] && { a=$(go l14b_real0 H_STOP=1 H_L14C=8 | b); w=real; }
t=$(python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1); echo "$I | $t | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B
