#!/bin/bash
# all15.sh: EWMA oracle of 439f81a (67f3715) against 0c6c67f, the numbers of the README; at most 8 threads
cd $(dirname $0); . ./env.sh; export H_SAME=1 H_FIRST=1 OLD=$F/frozen-0c6c67f/ewma_oracle.so NEW=$F/frozen-439f81a/ewma_oracle.so TMO=500
SET=e15 THREADS=1 ./run12.sh core 1 1 > j-core.txt; SET=e15 THREADS=3 ./run12.sh first 100000 71 > j-first.txt; ./run12.sh grid 100000 72 > j-grid.txt; THREADS=1 ./run12.sh accts 1 1 > j-accts.txt; THREADS=2 ./run12.sh scale 200000 73 > j-scale.txt
STEPS=400 ./run12.sh hist 400 74 > j-hist.txt; H_ZERO=1 OLD=$NEW STEPS=300 ./run12.sh hist 400 75 > j-zero.txt
