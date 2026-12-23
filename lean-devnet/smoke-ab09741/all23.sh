#!/bin/bash
# all23.sh: the numbers of the README, 3 threads for the runs and 4 for the planted faults, one after the other
cd $(dirname $0); . ./env.sh; mkdir -p r23
./run23.sh direct 1 1 1 > r23/direct.txt
./run23.sh init 2000 1 4 > r23/init.txt
./run23.sh made 150000 1 5 > r23/made.txt
./run23.sh many 1500 250 6 > r23/hist.txt
for v in e703a87 ab09741; do systemd-run --user --scope -q -p MemoryMax=16G env H_I13R=60 H_I13N=300 H_I13S=1 H_CORE=$F/frozen-ab09741/percolator.so H_INS=$F/frozen-$v/insurance_module.so H_OLD=$F/frozen-0c6c67f/incentives_module.so H_NEW=$F/frozen-ab09741/incentives_module.so CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 300 $D/tests-n23 --test-threads=1 --nocapture i13_r_ins 2>&1 | grep -aE "I13|E12T|panicked|test result" > r23/inc-$v.txt; done
echo RUNS > all23.done
[ "$1" = runs ] || { nice xargs -P 4 -n 1 ./plant23.sh < p23.list > r23/planted.txt; ./plant23.sh clean >> r23/planted.txt; }; echo END >> all23.done
