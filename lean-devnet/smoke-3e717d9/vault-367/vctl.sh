#!/bin/bash
# vctl.sh: does the sequence model notice a broken counter? One hand-made change per copy
. $(dirname $0)/env.sh; cd $D; N=$F/frozen-1ca509f/percolator_vault.so; export CARGO_MANIFEST_DIR=$D/v/svm-runner H_VAULT=1 H_SEQS=${H_SEQS:-100} H_STEPS=150 H_VAULT_ELF=$D/mut/v.so
run() { timeout 300 nice ./tests-v --test-threads=3 vault_random > logs/vc.txt 2>&1; r=$?; echo "$1 | $([ $r = 0 ] && echo NOT caught || echo caught) $(grep -m1 -h '^BREAK\|panicked at' -A1 logs/vc.txt | tr '\n' ' ' | cut -c1-170)"; }
nop() { echo "$1 op 5 $1 reg 0 $1 off 0 $1 imm 0"; }
t() { l=$1; shift; python3 -I patch.py $N mut/v.so "$@"; run "$l"; }
cp $N mut/v.so; run "unchanged file"
t "Op 7 does not bump the epoch" $(nop 3544)
t "Op 7 does not take the snapshot" $(nop 3545)
t "Op 9 does not release" $(nop 2074)
t "Op 6 does not release" $(nop 3980)
t "Op 3 does not release" $(nop 7105)
t "release ignores the stamp (always releases)" 2053 op 5 2053 reg 0
t "release never happens (stamp seen as new)" $(nop 2053)
t "stamp <= epoch instead of <" 2053 op 0xbd
t "Op 5 does not stamp" 4413 op 0xb7 4413 imm 0
t "Op 8 does not look at armed" $(nop 3454)
t "Op 7 re-arms over unpaid requests" $(nop 3672)
t "Op 7 snapshots all shares instead of the queued ones" 3542 off 152
t "Op 2 accepts a top-up of a queued receipt" 7700 op 5 7700 reg 0
rm -f mut/v.so; echo DONE
