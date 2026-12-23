#!/bin/bash
# all21.sh: the numbers of the README, 3 threads, one after the other
cd $(dirname $0); . ./env.sh
./run21.sh direct 1 1 1 > i-direct.txt
./run21.sh made 100000 1 21 > i-made.txt
./run21.sh world 700 250 22 > i-hist.txt
H_SWEEP=2 ./run21.sh world 100 250 23 > i-sweep.txt
for v in 3cc2e41 252c3b4; do systemd-run --user --scope -q -p MemoryMax=16G env H_I13R=60 H_I13N=300 H_I13S=1 H_CORE=$F/frozen-252c3b4/percolator.so H_INS=$F/frozen-$v/insurance_module.so H_OLD=$F/frozen-0c6c67f/incentives_module.so H_NEW=$F/frozen-252c3b4/incentives_module.so CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 300 $D/tests-n21 --test-threads=1 --nocapture i13_r_ins 2>&1 | grep -aE "I13|E12T|panicked|test result" > i-inc-$v.txt; done
nice xargs -P 4 -n 1 ./plant21.sh < p21.list > i-planted.txt; ./plant21.sh clean >> i-planted.txt; echo END > all21.done
