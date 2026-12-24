#!/bin/bash
# run26.sh histories <worlds per thread> <steps> <seed> [threads] | direct | gone. WAYS=<file>: which jumps were taken
. $(dirname $0)/env.sh; cd $D; [ -n "$WAYS" ] && export SBF_TRACE_DIR=/nonexistent
systemd-run --user --scope -q -p MemoryMax=16G env L_N=${2:-2} L_STEPS=${3:-300} L_SEED=${4:-1} L_T=${5:-6} R_OLD=${R_OLD:-reward-old.so} R_NEW=${R_NEW:-reward-new.so} CARGO_MANIFEST_DIR=$D/np26/svm-runner nice timeout ${TMO:-900} $D/tests-np26 --test-threads=1 --nocapture rew26::$1 2>&1 | grep -aE "^R |SHOW|^ROW|panicked|test result"
