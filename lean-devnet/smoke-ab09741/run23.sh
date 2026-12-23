#!/bin/bash
# run23.sh many <worlds per thread> <steps> <seed> | made <cases per thread> 1 <seed> | direct 1 1 1 | init <cases> 1 <seed>: Insurance Deposit, Request, Cancel, Forfeit (ins23.rs, ins23b.rs). NEW, OLD = files
. $(dirname $0)/env.sh; V=H_INS23; [ $1 = made ] && V=H_I23C; [ $1 = direct ] && V=H_I23D; [ $1 = init ] && V=H_I23I; N=${NEW:-$F/frozen-ab09741/insurance_module.so}
systemd-run --user --scope -q -p MemoryMax=16G env $V=$2 H_I21N=$3 H_I21S=$4 H_EXP=$D/expect23.txt H_CORE=$F/frozen-ab09741/percolator.so H_INS=$N H_IOLD=${OLD:-$F/frozen-e703a87/insurance_module.so} H_ILIVE=$N CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout ${TMO:-900} $D/tests-n23 --test-threads=3 --nocapture ins21::i23_$1 2>&1 | grep -aE -A2 "^G20|I21|panicked|test result" | grep -v "^--"
