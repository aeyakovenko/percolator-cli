#!/bin/bash
# build24.sh: upstream's runner at 5b6d71e6 with land1.rs in it, compiled as $D/tests-n24. The .so files must be in n24/build (percolator, propamm, limit_matcher from the build of record; noop; test_matcher from testmatcher.py)
. $(dirname $0)/env.sh; R=$D/n24/svm-runner; [ -d $R ] || { mkdir -p $D/n24; git -C $F/read-bec5e1c archive 5b6d71e6 svm-runner Percolator/Records.lean | tar -x -C $D/n24; }
for f in land1.rs; do cp $D/$f $R/src/; grep -q "^mod ${f%.rs};" $R/src/lib.rs || sed -i "s/^mod new_market;/mod ${f%.rs};\nmod new_market;/" $R/src/lib.rs; done
cd $R; O=$(CARGO_TARGET_DIR=$D/target nice $HOME/.cargo/bin/cargo test --release --no-run -j4 --offline 2>&1); echo "$O" | grep -E "^error|-->" | head -40; cp "$(echo "$O" | grep -oP 'Executable.*\(\K[^)]+')" $D/tests-n24.new && mv $D/tests-n24.new $D/tests-n24 && echo built
