#!/bin/bash
# plant9.sh: one instruction of the new close code left out ("d") or one jump turned round per copy; noticed by the comparison with the old file, by the random worlds, by the sweep over the upstream tests?
cd $(dirname $0); . ./env.sh; O=$F/frozen-8ffe338; N=$F/frozen-7450da7; mkdir -p mut/set; ln -sf $N/*.so mut/set/; out=planted9.txt; : > $out
one(){ rm -f mut/set/$1.so; cp $2 mut/set/$1.so; H_LAM=1 H_CAP=2 H_CAPERR=1 H_RAND=20 THREADS=2 ./run10.sh $1.so pl $O/$1.so mut/set/$1.so > /dev/null; a=$(head -1 sum-pl.txt | grep -oE "cases [0-9]+ different [0-9]+")
 w=$(NEW=$D/mut/set TMO=200 ./run9.sh worlds 60 2>&1 | grep -E "C9 +[0-9]+ BAD" | sed 's/^C9 *//' | tr '\n' ';'); s=$(NEW=$D/mut/set TMO=100 THREADS=2 H_C9CAP=1 ./run9.sh sweep 15 2>&1 | grep -E "C9 +[0-9]+ BAD" | sed 's/^C9 *//' | tr '\n' ';')
 echo "$1 $3 | $a | worlds: $w | sweep: $s" >> $out; ln -sf $N/$1.so mut/set/$1.so; }
one insurance_module $N/insurance_module.so "unchanged file"
f(){ for r in $2; do python3 -I fault8.py $N/$1.so mut/f9.so $r > /dev/null; one $1 mut/f9.so "$(python3 -I dis.py $N/$1.so ${r%d}-$((${r%d}+1)) | tail -1) $([ $r = ${r%d} ] && echo "turned round" || echo "LEFT OUT")"; done; }
f insurance_module "$(seq -s' ' -f %gd 1148 1154)"; f incentives_module "$(seq -s' ' -f %gd 913 919)"; f percolator "$(seq -s' ' -f %gd 7456 7462) 7347 7371 7405 7410 7416 7450"
cp $O/percolator.so mut/f9.so; one percolator mut/f9.so "the old file as the new one"; echo END >> $out
