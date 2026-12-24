#!/bin/bash
# run27.sh histories <worlds per thread> <steps> <seed> [threads] | direct | more | meant | cheap. R_SAME=1 with R_OLD=reward-new.so: the new file alone. WAYS=<file>: which jumps were taken
. $(dirname $0)/env.sh; cd $D; [ -n "$WAYS" ] && export SBF_TRACE_DIR=/nonexistent
systemd-run --user --scope -q -p MemoryMax=16G env L_N=${2:-2} L_STEPS=${3:-300} L_SEED=${4:-1} L_T=${5:-6} R_OLD=${R_OLD:-reward-old.so} R_NEW=${R_NEW:-reward-new.so} CARGO_MANIFEST_DIR=$D/np27/svm-runner nice timeout ${TMO:-900} $D/tests-np27 --test-threads=1 --nocapture rew27::$1 2>&1 | grep -aE "^R |SHOW|^ROW|panicked|test result"
