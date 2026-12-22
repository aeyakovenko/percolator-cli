#!/bin/bash
# up.sh: upstream's own tests, without the comparison, with one program swapped
. $(dirname $0)/env.sh; cd $D
one() { rm -rf x; mkdir -p x/build x/svm-runner; for f in $2/build/*.so; do ln -s $(readlink $f) x/build/; done; [ -n "$3" ] && ln -sf $3 x/build/
  systemd-run --user --scope -q -p MemoryMax=16G env CARGO_MANIFEST_DIR=$D/x/svm-runner nice $D/tests-$2 --test-threads=3 --skip diff:: > logs/up.txt 2>&1; echo "$1: $(grep 'test result' logs/up.txt) $(grep '^test .*FAILED' logs/up.txt | tr '\n' ' ')"; grep -A1 "panicked at" logs/up.txt | grep -v "^--" | cut -c1-220; rm -rf x; }
one "tests of 3e717d9, all programs of 3e717d9" n ""
one "tests of 3e717d9, OLD Governance" n $GO
one "tests of 3e717d9, OLD Oracle AMM" n $AO
one "tests of 3e717d9, Governance port dbdabd26" n $F/frozen-dbdabd2/governance_module.so
one "tests of b9980849, programs of then" o ""
one "tests of b9980849, NEW Governance" o $GN
one "tests of b9980849, NEW Oracle AMM" o $AN
