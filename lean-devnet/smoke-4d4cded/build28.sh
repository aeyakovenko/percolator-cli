#!/bin/bash
# build28.sh: the runner of ../smoke-80c727b in np28, with patch28.py, pair28.rs and adp28.rs, as $D/tests-np28. np28/build: core-, adapter-, ewma-old.so (add6949) and -new.so (4d4cded)
. $(dirname $0)/env.sh || exit 1; Z=$(dirname $(readlink -f $0)); R=$D/np28/svm-runner; F=/home/ubuntu/build-tree
[ -d $R ] || { mkdir -p $D/np28; cp -r $D/np80/. $D/np28/; rm -rf $D/np28/build/m $D/np28/build/{ewma_oracle,oracle_adapter,percolator-new}.so; for v in old:add6949 new:4d4cded; do for p in core:percolator adapter:oracle_adapter ewma:ewma_oracle; do cp $F/frozen-${v#*:}/${p#*:}.so $D/np28/build/${p%:*}-${v%:*}.so; done; done; cp $D/np28/build/core-new.so $D/np28/build/percolator.so; }
python3 -I $Z/patch28.py $D/land1.rs $R/src/land1.rs; cp $Z/pair28.rs $R/src/pair.rs; cp $Z/adp28.rs $R/src/
cd $R; O=$(CARGO_TARGET_DIR=$D/target nice $HOME/.cargo/bin/cargo test --release --no-run -j4 --offline 2>&1); echo "$O" | grep -E "^error" -A9 | head -${H:-70}; X=$(echo "$O" | grep -oP 'Executable.*\(\K[^)]+'); [ -n "$X" ] && cp $X $D/tests-np28.new && mv $D/tests-np28.new $D/tests-np28 && echo built
