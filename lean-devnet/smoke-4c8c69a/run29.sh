#!/bin/bash
# run29.sh <test> [L_N] [L_STEPS] [L_SEED] [L_T]
. $(dirname $0)/env.sh || exit 1; cd $D
export L_N=${2:-20} L_STEPS=${3:-300} L_SEED=${4:-1} L_T=${5:-3} CARGO_MANIFEST_DIR=$D/k/svm-runner
box $D/tests --exact --test-threads=1 --nocapture $1 2>&1 | grep -aE "^A |panicked|assert|left:|right:|test result"
