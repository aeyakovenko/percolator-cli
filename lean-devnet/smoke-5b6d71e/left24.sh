#!/bin/bash
# left24.sh: the faults that 150 worlds did not notice, except those that only change the average of the premium: 800 worlds each
cd $(dirname $0); S=$(dirname $(readlink -f plant24.sh)); rm -f left24.done
grep "| not noticed" $S/planted3.txt | grep -av "MKTP@296 [-+0-9]*$" | cut -d' ' -f1 > left.l
sed 's/timeout 200/timeout 900/' $S/third24.sh > third-long.sh; chmod +x third-long.sh; cp $S/planted2.txt planted2.txt
W=800 xargs -a left.l -P 8 -n 1 ./third-long.sh > $S/planted4.txt; echo done > left24.done
