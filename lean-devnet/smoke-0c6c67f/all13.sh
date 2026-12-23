#!/bin/bash
# all13.sh: EWMA oracle 0c6c67f against f932590, same format (H_SAME=1), five parts at the same time, at most 8 threads
cd $(dirname $0); . ./env.sh; export H_SAME=1 OLD=$F/frozen-f932590/ewma_oracle.so NEW=$F/frozen-0c6c67f/ewma_oracle.so TMO=1700
THREADS=1 ./run12.sh accts 1 1 > e-accts.txt &
THREADS=3 ./run12.sh grid ${N:-300000} 41 > e-grid.txt &
THREADS=3 ./run12.sh scale 300000 45 > e-scale.txt &
wait; THREADS=3 STEPS=400 ./run12.sh hist ${W:-1500} 42 > e-hist.txt; echo END > all13.done
