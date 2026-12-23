#!/bin/bash
# plant20.sh <n | nd | nt | clean>: one fault (fault8.py) in the new Governance; noticed by the made-up states, the histories (with edited accounts) or beside Incentives?
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-252c3b4/governance_module.so; mkdir -p mut/p20; B=$D/mut/p20/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_STOP=1 H_G20S=${SEED:-7} H_OLD=$F/frozen-439f81a/governance_module.so H_INC=$F/frozen-439f81a/incentives_module.so H_NEW=$B CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 100 $D/tests-n13 --test-threads=1 --nocapture gov20::$1 2>&1 | grep -aoE "G20 BAD .{0,110}|panicked at.{0,60}" | head -1; }
a=$(go g20_world0 H_G20=${W1:-10} H_G20N=300 H_EDIT=60); w=histories; [ -z "$a" ] && { a=$(go g20_made0 H_G20C=${C1:-20000}); w="made up"; }; [ -z "$a" ] && { a=$(go g20_world1 H_G20=${W2:-60} H_G20N=300 H_EDIT=60); w="histories, more"; }
[ -z "$a" ] && { a=$(go g20_world0 H_G20=${W3:-12} H_G20N=300 H_EDIT=0 H_SWEEP=3); w="one thing wrong"; }
echo "$I | $(python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1) | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B
