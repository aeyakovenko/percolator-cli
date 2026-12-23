#!/bin/bash
# runw11.sh <worlds per thread> <transactions> <seed>: random Governance histories (gov11.rs), three threads. H_ALONE=1: only the new file
. $(dirname $0)/env.sh; systemd-run --user --scope -q -p MemoryMax=16G env H_G11=$1 H_G11N=$2 H_G11S=$3 H_ALONE=${H_ALONE:-0} H_OLD=${OLD:-$F/frozen-7450da7/governance_module.so} H_NEW=${NEW:-$F/frozen-56ffa7f/governance_module.so} CARGO_MANIFEST_DIR=$D/g5/svm-runner nice timeout ${TMO:-900} $D/tests-g5 --test-threads=3 --nocapture gov11::world 2>&1 | grep -E "^G11|panicked|test result"
