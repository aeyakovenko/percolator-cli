#!/bin/bash
# plants29.sh: every conditional jump of the NEW book, turned round and left out, 5 at a time
. $(dirname $0)/env.sh || exit 1
L=$(python3 -I $D/fault8.py $D/k/build/book-new.so list 0 3195 | tr ' ' '\n' | grep '^j' | tr -d j)
TMO=3000 box xargs -P5 -n1 $Z/plant29.sh < <(echo clean; for i in $L; do echo $i; echo ${i}d; done) | sort -V > $Z/planted.txt
