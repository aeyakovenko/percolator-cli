#!/bin/bash
# run24.sh histories <worlds per thread> <steps> <seed> [threads] | direct: money rules of the new Core (land1.rs). CORE = another percolator file inside n24/build
. $(dirname $0)/env.sh
systemd-run --user --scope -q -p MemoryMax=16G env L_CORE=${CORE:-percolator.so} L_N=${2:-2} L_STEPS=${3:-400} L_SEED=${4:-1} L_T=${5:-4} L_T0=${T0:-0} CARGO_MANIFEST_DIR=$D/n24/svm-runner nice timeout ${TMO:-900} $D/tests-n24 --test-threads=1 --nocapture land1::$1 2>&1 | grep -aoE "^L1.*|ROW.*|.*panicked.*|test result.*"
