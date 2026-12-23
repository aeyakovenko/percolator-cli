#!/bin/bash
# run8.sh <prog.so> <label> <old file> <new file> [test filters]: comparison with the rules of 8ffe338 (H_8), 0-lamport pass and token-program pass
. $(dirname $0)/env.sh; P=$1; L=$2; OLD=$3; NEW=$4; shift 4; rm -f diff-$L.jsonl
systemd-run --user --scope -q -p MemoryMax=16G env H_PROG=$P DIFF_A=$OLD DIFF_B=$NEW DIFF_OUT=$D/diff-$L.jsonl H_8=1 H_TOK=${H_TOK:-6} \
  H_EXPECT=0 H_LAM=${H_LAM:-3} H_CAP=${H_CAP:-5} H_CAPERR=${H_CAPERR:-3} H_RAND=${H_RAND:-250} H_MATRIX=1 H_INC=0 H_INSD=${H_INSD:-0} H_E62=0 H_NEWRULES=1 \
  CARGO_MANIFEST_DIR=$D/e8/svm-runner nice timeout ${TMO:-1800} $D/tests-e8 --test-threads=${THREADS:-3} "$@" > logs/run-$L.txt 2>&1
echo "exit $? : $(tail -1 logs/run-$L.txt)"; python3 -I sum.py diff-$L.jsonl > sum-$L.txt 2>&1; head -1 sum-$L.txt
