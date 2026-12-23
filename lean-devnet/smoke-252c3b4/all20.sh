#!/bin/bash
# all20.sh: the numbers of the README, at most 6 threads
cd $(dirname $0); . ./env.sh; X=$F/frozen-7450da7/governance_module.so; export TMO=1700
(TMO=1700 ./run20.sh 2500 400 31 > g-hist.txt; SET=inc ./run20.sh 2000 300 32 > g-inc.txt) &
(SET=made ./run20.sh 600000 1 33 > g-made.txt; H_OLDER=1 OLD=$X SET=made ./run20.sh 300000 1 34 > g-made-old.txt; H_OLDER=1 OLD=$X ./run20.sh 1000 400 35 > g-hist-old.txt; SET=voters ./run20.sh 1 1 1 > g-voters.txt) &

wait
H_SWEEP=2 H_EDIT=0 ./run20.sh 200 300 71 > g-sweep.txt
H_OLDER=1 OLD=$X H_SWEEP=2 H_EDIT=0 ./run20.sh 80 300 72 > g-sweep-old.txt
echo END > all20.done
