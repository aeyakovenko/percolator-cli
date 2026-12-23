#!/bin/bash
# runflow.sh <worlds> <insurance_module.so> [test]: random states of a pool (flow8.rs)
. $(dirname $0)/env.sh; NEW=${NEW:-$F/frozen-8ffe338}
exec env H_FLOW8=$1 H_CORE=$NEW/percolator.so H_INS=$2 CARGO_MANIFEST_DIR=$D/e8/svm-runner nice timeout ${TMO:-600} $D/tests-e8 ${3:-flow8::} --nocapture --test-threads=1
