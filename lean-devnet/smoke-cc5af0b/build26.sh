#!/bin/bash
# build26.sh: rew26.rs in the runner of ../smoke-80c727b (LiteSVM with the register trace), as $D/tests-np26. np26/build: reward-old.so, reward-new.so, percolator-new.so, noop.so
. $(dirname $0)/env.sh; Z=$(dirname $(readlink -f $0)); R=$D/np26/svm-runner; F=/home/ubuntu/build-tree
[ -d $R ] || { mkdir -p $D/np26; cp -r $D/np80/. $D/np26/; rm -rf $D/np26/build/m; cp $F/frozen-80c727b/reward_module.so $D/np26/build/reward-old.so; cp $F/frozen-cc5af0b/reward_module.so $D/np26/build/reward-new.so; cp $F/frozen-cc5af0b/percolator.so $D/np26/build/percolator-new.so; sed -i 's/^mod land1;/mod rew26;/' $R/src/lib.rs; }
cp $Z/rew26.rs $R/src/; cd $R; O=$(CARGO_TARGET_DIR=$D/target nice $HOME/.cargo/bin/cargo test --release --no-run -j4 --offline 2>&1); echo "$O" | grep -E "^error" -A9 | head -${H:-70}; X=$(echo "$O" | grep -oP 'Executable.*\(\K[^)]+'); [ -n "$X" ] && cp $X $D/tests-np26.new && mv $D/tests-np26.new $D/tests-np26 && echo built
