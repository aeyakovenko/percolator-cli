#!/bin/bash
# all12.sh: old against new, then the two builds of the new source against each other (both have the new format)
cd $(dirname $0); . ./env.sh
./run12.sh accts 1 1 > e-accts.txt; TMO=1700 ./run12.sh grid ${N:-600000} 21 > e-grid.txt; TMO=1700 STEPS=400 ./run12.sh hist ${W:-1500} 22 > e-hist.txt
TMO=600 ./run12.sh scale 300000 5 > e-scale.txt
export H_SAME=1 OLD=$F/frozen-86d5cfb/ewma_oracle.so; ./run12.sh accts 1 1 > s-accts.txt; ./run12.sh grid 60000 23 > s-grid.txt; STEPS=300 ./run12.sh hist 150 24 > s-hist.txt; ./run12.sh scale 30000 25 > s-scale.txt; echo END > all12.done
