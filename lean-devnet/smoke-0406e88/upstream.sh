#!/usr/bin/env bash
# upstream.sh <test binary> <root with build/ + svm-runner/> <label>: upstream's EWMA + incentives LiteSVM tests (unmodified boring_tests.rs of 0406e88)
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd)
{ sha256sum "$2"/build/ewma_oracle.so "$2"/build/incentives_module.so | sed "s#$2/##"
CARGO_MANIFEST_DIR="$2/svm-runner" nice "$1" --test-threads=2 boring_41_ boring_64_ boring_67_ boring_70_ boring_71_ boring_89_ boring_76_ boring_78_ boring_79_ boring_83_ boring_84_ boring_86_ 2>&1; echo "exit $?"; } > "$D/logs/upstream-$3.txt"
