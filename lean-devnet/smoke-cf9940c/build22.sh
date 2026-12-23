#!/bin/bash
# build22.sh: the EWMA tests (root.sh w6 made the copy of upstream's svm-runner) with ewma22.rs -> tests-w22
. $(dirname $0)/env.sh; R=$D/w6/svm-runner; cp $D/{diff,vault,flow8,close9,ewma12,ewma12b,ewma15,ewma22,ewma22b}.rs $R/src/
cd $R && CARGO_TARGET_DIR=$D/target nice /home/ubuntu/.cargo/bin/cargo test --release --no-run -j4 --offline > $D/logs/build-w22.log 2>&1; echo "exit $?"; grep -A14 "^error" $D/logs/build-w22.log | cut -c1-400 | head -${1:-80}
cp --remove-destination $D/target/$(sed -n 's/.*(target\/\(.*\))/\1/p;s/.*(.*\/target\/\(.*\))/\1/p' $D/logs/build-w22.log | tail -1) $D/tests-w22
