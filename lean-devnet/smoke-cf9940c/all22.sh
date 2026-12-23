#!/bin/bash
# all22.sh: the numbers of the README, three threads at a time
cd $(dirname $0); . ./env.sh; O=${O:-r22}; mkdir -p $O; ./run22.sh e22_direct 1 1 > $O/direct.txt; ./run22.sh e22_settle 1 1 > $O/settle.txt
./run22.sh e22_made 60000 81 > $O/made.txt; ./run22.sh e22_edges 300 82 > $O/edges.txt; STEPS=300 ./run22.sh e22_again 400 83 > $O/again.txt
./run22.sh e12_grid 30000 84 > $O/grid.txt; STEPS=400 ./run22.sh e12_hist 200 85 > $O/hist.txt; THREADS=1 ./run22.sh e12_accts 1 1 > $O/accts.txt; ./run22.sh e12_scale 200000 86 > $O/scale.txt
