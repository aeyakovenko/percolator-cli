#!/bin/bash
# build23.sh: ins23.rs and ins23b.rs in upstream's svm-runner of 3cc2e41 (root.sh n13) -> tests-n23. They use the helpers of ins21.rs
. $(dirname $0)/env.sh; R=$D/n13/svm-runner; for f in diff vault attack flow8 close9 inc13 inc13w inc13a inc13r lim14 lim14b gov20 ins21 ins23 ins23b; do cp $D/$f.rs $R/src/; done
python3 -I $D/open13.py $R/src/flow8.rs $R/src/vault.rs; printf 'include!("ins23.rs");\ninclude!("ins23b.rs");\n' >> $R/src/ins21.rs
cd $R && CARGO_TARGET_DIR=$D/target nice /home/ubuntu/.cargo/bin/cargo test --release --no-run -j4 --offline > $D/logs/build-n23.log 2>&1; echo "exit $?"; grep -A14 "^error" $D/logs/build-n23.log | cut -c1-400 | head -${1:-80}
cp --remove-destination $D/target/$(sed -n 's/.*(target\/\(.*\))/\1/p;s/.*(.*\/target\/\(.*\))/\1/p' $D/logs/build-n23.log | tail -1) $D/tests-n23
