#!/bin/bash
# run28.sh <test> [worlds per thread] [steps] [seed] [threads]. Test: land1::histories, or land1::adp28::<grid|timing|...>. S=pair (old and new Core side by side) | alone (new Core in both) | <core>/<adapter>, e.g. new/old
. $(dirname $0)/env.sh || exit 1; cd $D; [ -n "$WAYS" ] && export SBF_TRACE_DIR=/nonexistent
systemd-run --user --scope -q -p MemoryMax=16G env S28=${S:-new/new} L_N=${2:-2} L_STEPS=${3:-300} L_SEED=${4:-1} L_T=${5:-3} CARGO_MANIFEST_DIR=$D/np28/svm-runner nice timeout ${TMO:-170} $D/tests-np28 --exact --test-threads=1 --nocapture $1 2>&1 | grep -aE "^P1|^A |PAIR|panicked|L1|test result"
