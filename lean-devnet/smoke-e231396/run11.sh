#!/bin/bash
# run11.sh <prog.so> <label> <old file> <new file> [filters]: old against new, every op and fault; judge11 knows the announced changes and recomputes each (H_J=0: no judge, plain comparison). ROOT = the test copy: g5 (state written by the new file), f7 (tests of 7450da7, state written by the old one)
. $(dirname $0)/env.sh; P=$1; L=$2; OLD=$3; NEW=$4; R=${ROOT:-g5}; shift 4; [ -e diff-$L.jsonl ] && { echo "label $L is used"; exit 1; }
systemd-run --user --scope -q -p MemoryMax=16G env H_PROG=$P DIFF_A=$OLD DIFF_B=$NEW DIFF_OUT=$D/diff-$L.jsonl H_11=${H_J:-1} H_M11=${H_M11:-2} H_EXPECT=0 H_CONTROL=1 H_NEWRULES=1 H_TOK=${H_TOK:-1} H_CAP=${H_CAP:-5} H_CAPERR=${H_CAPERR:-3} H_RAND=${H_RAND:-400} H_MATRIX=${H_MATRIX:-1} H_ORDER=${H_ORDER:-1} ${H_SEQ:+H_SEQ=1} \
  CARGO_MANIFEST_DIR=$D/$R/svm-runner nice timeout ${TMO:-1800} $D/tests-$R --test-threads=${THREADS:-4} "$@" > logs/run-$L.txt 2>&1
echo "exit $? : $(tail -1 logs/run-$L.txt)"; python3 -I sum.py diff-$L.jsonl > sum-$L.txt 2>&1; head -1 sum-$L.txt
