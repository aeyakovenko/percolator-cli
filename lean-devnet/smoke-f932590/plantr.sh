#!/bin/bash
# plantr.sh <nd>...: reward_module with one of the moved instructions left out, against the good file
cd $(dirname $0); . ./env.sh; N=$F/frozen-f932590/reward_module.so; for I in $@; do python3 -I fault8.py $N mut/r$I.so $I > /dev/null
a=$(env H_PROG=reward_module.so DIFF_A=$N DIFF_B=$D/mut/r$I.so DIFF_OUT=/dev/null H_EXPECT=0 H_CONTROL=1 H_NEWRULES=1 H_TOK=0 H_CAP=1 H_CAPERR=0 H_RAND=0 H_MATRIX=0 H_ORDER=0 H_STOP=1 H_11=1 H_NOJ=1 H_M11=1 CARGO_MANIFEST_DIR=$D/g5/svm-runner nice timeout 170 $D/tests-g5 --test-threads=1 2>&1 | grep -aoE "NOTICED .{0,110}|panicked at.{0,60}" | head -1); echo "$(python3 -I dis.py $N ${I%d}-$((${I%d}+1)) | tail -1) | ${a:-NOT NOTICED}"; done
