#!/bin/bash
# build13.sh: the Incentives tests on upstream's svm-runner of 3cc2e41 (root.sh n13) -> tests-n21
. $(dirname $0)/env.sh; R=$D/n13/svm-runner; for f in diff vault attack flow8 close9 inc13 inc13w inc13a inc13r lim14 lim14b gov20 ins21; do cp $D/$f.rs $R/src/; done
python3 -I $D/open13.py $R/src/flow8.rs $R/src/vault.rs
# pub(super): inc13r.rs drives the pools of flow8.rs and vault.rs
cd $R && CARGO_TARGET_DIR=$D/target nice /home/ubuntu/.cargo/bin/cargo test --release --no-run -j4 --offline > $D/logs/build-n21.log 2>&1; echo "exit $?"; grep -A14 "^error" $D/logs/build-n21.log | cut -c1-400 | head -${1:-80}
cp --remove-destination $D/target/$(sed -n 's/.*(target\/\(.*\))/\1/p;s/.*(.*\/target\/\(.*\))/\1/p' $D/logs/build-n21.log | tail -1) $D/tests-n21
