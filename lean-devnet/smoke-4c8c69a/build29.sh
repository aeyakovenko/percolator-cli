#!/bin/bash
# build29.sh: puts lb29.rs and lbreal.rs into $KIT/k/svm-runner and builds $KIT/tests
. $(dirname $0)/env.sh || exit 1
cp $Z/lb29.rs $Z/lbreal.rs $D/k/svm-runner/src/
cd $D/k/svm-runner; O=$(CARGO_TARGET_DIR=$D/target CARGO_PROFILE_RELEASE_DEBUG=0 box $HOME/.cargo/bin/cargo test --release --no-run -j5 --offline 2>&1)
echo "$O" | grep -E "^error" -A9 | head -${H:-70}; X=$(echo "$O" | grep -oP 'Executable.*\(\K[^)]+'); [ -n "$X" ] && cp $D/target/release/deps/$(basename $X) $D/tests && echo built || { echo "$O" | tail -5; exit 1; }
