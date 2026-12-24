#!/bin/bash
# plant27.sh <n | nd | clean>: the new file with the jump n turned round (n) or left out (nd). Then: against the old file; the same broken file in both worlds, only the judge looks; the rows of `meant`
cd $(dirname $0); . ./env.sh; I=$1; Z=$(dirname $(readlink -f $0)); mkdir -p np27/build/m; B=np27/build/m/$I.so
[ $I = clean ] && cp np27/build/reward-new.so $B || python3 -I fault8.py np27/build/reward-new.so $B $I > /dev/null
go() { env "$@" L_N=${W:-12} L_STEPS=300 L_SEED=9 L_T=1 CARGO_MANIFEST_DIR=$D/np27/svm-runner nice timeout 300 ./tests-np27 --test-threads=1 --nocapture $T 2>&1; }
see() { grep -aoE "R BAD seed.{0,220}|panicked at.{0,60}" | sed -E 's/R BAD seed [0-9]+ step [0-9]+ //' | cut -c1-110 | head -1; }
T=rew27::histories; a=$(go R_NEW=m/$I.so | see); b=$(go R_NEW=m/$I.so R_OLD=m/$I.so R_SAME=1 | see)
T=rew27::meant; c=$(go R_NEW=m/$I.so R_OLD=reward-old.so | grep -a "^ROW" | diff - <(grep "^ROW" $Z/meant.txt) | grep -c '^>')
echo "$I | compared: ${a:-nothing} | alone: ${b:-nothing} | rows of meant changed: $c"; rm -f $B
