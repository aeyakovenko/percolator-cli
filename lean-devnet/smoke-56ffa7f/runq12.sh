#!/bin/bash
# runq12.sh <cases> [old] [new]: PropAMM Quote with every count and length (ewma12b.rs, q12_quote)
. $(dirname $0)/env.sh; systemd-run --user --scope -q -p MemoryMax=16G env H_Q12=$1 H_E12S=${SEED:-1} H_QOLD=${2:-$F/frozen-7450da7/matcher.so} H_QNEW=${3:-$F/frozen-56ffa7f/matcher.so} CARGO_MANIFEST_DIR=$D/w6/svm-runner nice timeout ${TMO:-600} $D/tests-w6 --test-threads=1 --nocapture q12_quote 2>&1 | grep -E "E12|panicked|test result"
