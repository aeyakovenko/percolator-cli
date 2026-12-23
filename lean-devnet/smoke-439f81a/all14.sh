#!/bin/bash
# all14.sh: the numbers of the README, at most 3 threads
cd $(dirname $0); export NEW=${NEW:-/home/ubuntu/build-tree/frozen-439f81a/limit_matcher.so} TMO=1700
./run14.sh l14_any 1000000 0 101 > l-any.txt; ./run14.sh l14_story 0 8000 102 > l-story.txt; C=3000 ./run14.sh l14b_real 0 0 103 > l-real.txt; H_L14X=1 C=100 ./run14.sh l14b_real 0 0 201 > l-swap.txt
C=1 THREADS=1 ./run14.sh l14b_forged 0 0 1 > l-forged.txt; C=1 THREADS=1 ./run14.sh l14b_matrix 0 0 1 > l-attack.txt
