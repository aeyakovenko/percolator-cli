#!/bin/bash
# build.sh <n|o|p|q>: compile the private copy of upstream's tests (n = 3e717d9, o = b9980849, p, q = 3e717d9 on the Governance and Reward ports) with diff.rs in it -> tests-<n|o>
. $(dirname $0)/env.sh; R=$D/$1/svm-runner; cp $D/diff.rs $R/src/; case $1 in v|w|x) cp $D/vault.rs $R/src/;; y|z|g|h|i|j|k|m|t|a7|o7|e8) cp $D/vault.rs $R/src/; cp $D/${ATT:-attack.rs} $R/src/attack.rs;; esac; [ -d $D/target ] || cp -r --preserve=timestamps $T $D/target
[ -f $D/$1/svm-runner/src/flow8.rs -o $1 = e8 ] && cp $D/flow8.rs $R/src/; cd $R && CARGO_TARGET_DIR=$D/target nice /home/ubuntu/.cargo/bin/cargo test --release --no-run -j3 --offline > $D/logs/build-$1.log 2>&1; echo "exit $?"; grep -A12 "^error" $D/logs/build-$1.log
cp --remove-destination $D/target/$(sed -n 's/.*(target\/\(.*\))/\1/p;s/.*(.*\/target\/\(.*\))/\1/p' $D/logs/build-$1.log | tail -1) $D/tests-$1
