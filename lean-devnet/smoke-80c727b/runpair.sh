#!/bin/bash
# runpair.sh <worlds per thread> <steps> <seed> <file for the jumps> [threads]: both Core files in one world (pair.rs)
. $(dirname $0)/env.sh; cd $D
systemd-run --user --scope -q -p MemoryMax=16G env SBF_TRACE_DIR=/nonexistent WAYS=$4 L_N=$1 L_STEPS=$2 L_SEED=$3 L_T=${5:-4} L_CORE2=${NEW:-percolator-new.so} CARGO_MANIFEST_DIR=$D/np80/svm-runner nice timeout ${TMO:-900} $D/tests-np80 --test-threads=1 --nocapture land1::histories 2>&1 | grep -aE "^P1|PAIR|panicked|L1 BAD|test result|worlds|books"
