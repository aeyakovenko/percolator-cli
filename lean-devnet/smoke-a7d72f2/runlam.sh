#!/bin/bash
# runlam.sh <prog.so> [filters] : old(frozen-7d294bb) vs new(frozen-a7d72f2) differential with 0-lamport pass
. $(dirname $0)/env.sh; P=$1; shift
OLD=/home/ubuntu/build-tree/frozen-7d294bb/$P; NEW=/home/ubuntu/build-tree/frozen-a7d72f2/$P
L=lam-${P%.so}; rm -f diff-$L.jsonl
systemd-run --user --scope -q -p MemoryMax=16G env H_PROG=$P DIFF_A=$OLD DIFF_B=$NEW DIFF_OUT=$D/diff-$L.jsonl \
  H_EXPECT=0 H_LAM=${H_LAM:-6} H_CAP=${H_CAP:-5} H_CAPERR=${H_CAPERR:-3} H_RAND=${H_RAND:-250} H_MATRIX=1 H_INC=0 H_INSD=0 H_E62=0 \
  CARGO_MANIFEST_DIR=$D/a7/svm-runner nice $D/tests-a7 --test-threads=${THREADS:-3} "$@" > logs/run-$L.txt 2>&1
echo "exit $? : $(tail -1 logs/run-$L.txt)"; python3 -I sum.py diff-$L.jsonl > sum-$L.txt 2>&1; head -1 sum-$L.txt
