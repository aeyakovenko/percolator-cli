#!/bin/bash
# all24.sh: every conditional jump of the new Core left out, one at a time; then what the unnoticed ones change; then 150 worlds for those that let something through or change a result. Longest part: about 40 minutes with 8 threads
cd $(dirname $0); S=$(dirname $(readlink -f plant24.sh))
xargs -a p24.list -P 8 -n 1 ./plant24.sh > $S/planted.txt
grep "NOT NOTICED" $S/planted.txt | cut -d' ' -f1 > s24.list
xargs -a s24.list -P 8 -n 1 ./second24.sh > $S/planted2.txt
grep -E "now ok" $S/planted2.txt | cut -d' ' -f1 > s24b.list
xargs -a s24b.list -P 8 -n 1 ./third24.sh > $S/planted3.txt
echo done > all24.done
