#!/bin/bash
# plant8c.sh: one jump of Core's changed code turned round per copy; old Core against the broken new one, rules of the real run
cd $(dirname $0); . ./env.sh; N=$F/frozen-8ffe338; O=$F/frozen-a7d72f2; out=planted8-core.txt; : > $out
one(){ H_LAM=0 H_TOK=1 H_CAP=2 H_CAPERR=1 H_RAND=10 THREADS=4 TMO=300 H_CONTROL=1 ./run8.sh percolator.so ctlc $O/percolator.so $1 > /dev/null; echo "$2 | $(head -1 sum-ctlc.txt | grep -oE "cases [0-9]+ different [0-9]+") | ops $(python3 -I sum.py diff-ctlc.jsonl -v | grep DIFF | grep -oE "op +[0-9]+" | sort -u | awk '{print $2}' | sort -n | tr '\n' ' ')" >> $out; }
one $N/percolator.so "unchanged file"
for r in $(cat jumpsc.txt); do python3 -I fault8.py $N/percolator.so mut/fc.so $r > /dev/null; one mut/fc.so "$(python3 -I dis.py $N/percolator.so $r-$((r+1)) | tail -2 | head -1) turned round"; done; echo END >> $out
