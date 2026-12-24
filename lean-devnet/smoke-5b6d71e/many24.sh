#!/bin/bash
# many24.sh: the counted runs of step 1: four of 8 x 1000 worlds of 600 steps, one of 8 x 25 worlds of 8000 steps
cd $(dirname $0); S=$(dirname $(readlink -f many24.sh)); rm -f many24.done
for s in 101 102 103 104; do TMO=900 ./run24.sh histories 1000 600 $s 8 > $S/histories-$s.txt; done
TMO=900 ./run24.sh histories 25 8000 105 8 > $S/histories-105.txt; echo done > many24.done
