#!/bin/bash
# plant26.sh <nd | clean>: the new file with the conditional jump n left out. compared: against the old file; alone: the same broken file in both worlds, only the judge looks
cd $(dirname $0); . ./env.sh; I=$1; Z=$(dirname $(readlink -f $0)); mkdir -p np26/build/m; B=np26/build/m/$I.so
[ $I = clean ] && cp np26/build/reward-new.so $B || python3 -I fault8.py np26/build/reward-new.so $B $I > /dev/null
go() { env "$@" L_N=${W:-12} L_STEPS=300 L_SEED=9 L_T=1 CARGO_MANIFEST_DIR=$D/np26/svm-runner nice timeout 300 ./tests-np26 --test-threads=1 --nocapture $T 2>&1; }
see() { grep -aoE "R BAD seed.{0,220}|panicked at.{0,60}" | sed -E 's/R BAD seed [0-9]+ step [0-9]+ //' | cut -c1-110 | head -1; }
T=rew26::histories; a=$(go R_NEW=m/$I.so | see); b=$(go R_NEW=m/$I.so R_OLD=m/$I.so R_SAME=1 | see)
T=rew26::; for t in direct more; do T=rew26::$t; go R_NEW=m/$I.so R_OLD=m/$I.so R_SAME=1 | grep -a "^ROW" | grep -v "of the other version" | sed 's/(old [0-9]*)//'; done > np26/build/m/$I.rows
cat $Z/direct.txt $Z/more.txt | sed 's/(old [0-9]*)//' | grep "^ROW" | grep -v "of the other version" | diff - np26/build/m/$I.rows > np26/build/m/$I.d; c=$(grep -c '^<' np26/build/m/$I.d)
echo "$I | compared: ${a:-nothing} | alone: ${b:-nothing} | rows of direct and more changed: $c"; rm -f $B np26/build/m/$I.rows np26/build/m/$I.d
