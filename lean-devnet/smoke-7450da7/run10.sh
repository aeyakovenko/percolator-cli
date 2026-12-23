#!/bin/bash
# run10.sh <prog.so> <label> <old file> <new file> [filters]: old against new, every op and fault, only the change of the three closes is expected (judge9)
. $(dirname $0)/env.sh; P=$1; L=$2; OLD=$3; NEW=$4; shift 4; rm -f diff-$L.jsonl
systemd-run --user --scope -q -p MemoryMax=16G env H_PROG=$P DIFF_A=$OLD DIFF_B=$NEW DIFF_OUT=$D/diff-$L.jsonl H_9=1 H_EXPECT=0 H_CONTROL=${H_CONTROL:-1} H_LAM=${H_LAM:-3} H_CAP=${H_CAP:-5} H_CAPERR=${H_CAPERR:-3} H_RAND=${H_RAND:-250} H_MATRIX=1 H_INC=${H_INC:-0} H_INSD=0 H_E62=0 H_NEWRULES=1 \
  CARGO_MANIFEST_DIR=$D/f7/svm-runner nice timeout ${TMO:-1800} $D/tests-f7 --test-threads=${THREADS:-3} "$@" > logs/run-$L.txt 2>&1
echo "exit $? : $(tail -1 logs/run-$L.txt)"; python3 -I sum.py diff-$L.jsonl > sum-$L.txt 2>&1; head -1 sum-$L.txt
