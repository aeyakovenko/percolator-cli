#!/bin/bash
# build27.sh: rew27.rs in the runner of ../smoke-cc5af0b (LiteSVM with the register trace), as $D/tests-np27. np27/build: reward-old.so, reward-new.so, percolator-new.so, noop.so
. $(dirname $0)/env.sh; Z=$(dirname $(readlink -f $0)); R=$D/np27/svm-runner; F=/home/ubuntu/build-tree
[ -d $R ] || { mkdir -p $D/np27; cp -r $D/np80/. $D/np27/; rm -rf $D/np27/build/m; cp $F/frozen-cc5af0b/reward_module.so $D/np27/build/reward-old.so; cp $F/frozen-add6949/reward_module.so $D/np27/build/reward-new.so; cp $F/frozen-add6949/percolator.so $D/np27/build/percolator-new.so; sed -i 's/^mod land1;/mod rew27;/' $R/src/lib.rs; }
cp $Z/rew27.rs $R/src/; cd $R; O=$(CARGO_TARGET_DIR=$D/target nice $HOME/.cargo/bin/cargo test --release --no-run -j4 --offline 2>&1); echo "$O" | grep -E "^error" -A9 | head -${H:-70}; X=$(echo "$O" | grep -oP 'Executable.*\(\K[^)]+'); [ -n "$X" ] && cp $X $D/tests-np27.new && mv $D/tests-np27.new $D/tests-np27 && echo built
