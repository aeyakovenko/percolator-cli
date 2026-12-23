#!/bin/bash
# run9.sh worlds <n> [first] | sweep <seconds until the summary>: close9.rs. NEW=<folder> and OLD=<folder> can be set
. $(dirname $0)/env.sh; export H_OLD=${OLD:-$F/frozen-8ffe338} H_NEW=${NEW:-$F/frozen-7450da7} CARGO_MANIFEST_DIR=$D/f7/svm-runner; J="systemd-run --user --scope -q -p MemoryMax=16G nice timeout ${TMO:-1500}"
if [ $1 = worlds ]; then H_W9=$2 H_FIRST=${3:-1} exec $J $D/tests-f7 worlds9 --nocapture --test-threads=1; fi
H_CLOSE9=$2 exec $J $D/tests-f7 --nocapture --test-threads=${THREADS:-3} --skip flow8 --skip worlds9
