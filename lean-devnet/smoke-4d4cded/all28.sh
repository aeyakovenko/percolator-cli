#!/bin/bash
# all28.sh: the counted runs, at most 6 threads at a time. Results next to this script
. $(dirname $0)/env.sh || exit 1; cd $D; Z=$(dirname $(readlink -f $0)); export TMO=1500
(S=pair WAYS=$Z/ways.txt ./run28.sh land1::histories 150 600 11 3 > $Z/pair.txt) & (S=alone ./run28.sh land1::histories 500 600 12 3 > $Z/alone.txt) & wait
for s in new/new new/old old/new; do (S=$s ./run28.sh land1::histories 600 600 13 2 > $Z/histories-${s/\//-}.txt) & done; wait
(./run28.sh land1::adp28::grid 1 2500000 14 3 > $Z/grid.txt) & (./run28.sh land1::adp28::formats 1500 60 15 3 > $Z/formats.txt) & wait
(./run28.sh land1::adp28::ewma 1500 300 16 3 > $Z/ewma.txt) & (./run28.sh land1::adp28::odd 1 3000000 17 3 > $Z/odd.txt) & wait
for t in timing bound stuck record units; do ./run28.sh land1::adp28::$t 1 1 1 3 > $Z/$t.txt; done; echo finished
