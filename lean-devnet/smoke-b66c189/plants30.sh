#!/bin/bash
# plants30.sh: every conditional jump of the NEW file, turned round and left out, and three changes of the limit; 5 at a time
. $(dirname $0)/env.sh || exit 1
L=$(python3 -I $D/fault8.py $D/k/build/ins-new.so list 0 5795 | tr ' ' '\n' | grep '^j' | tr -d j)
TMO=3400 box xargs -P5 -n1 $Z/plant30.sh < <(echo clean; echo 999; echo 1001; echo ge; for i in $L; do echo $i; echo ${i}d; done) | sort -V > $Z/planted.txt
echo finished
