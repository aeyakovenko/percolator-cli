#!/bin/bash
# plant23.sh <n | nd | clean>: one fault (fault8.py) in Forfeit (318 to 636), Cancel (637 to 784), Request (785 to 1099) or Deposit (2269 to 3084) of the new Insurance; noticed by the direct tests, the made-up accounts or the histories?
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-ab09741/insurance_module.so; mkdir -p mut/p23; B=$D/mut/p23/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_STOP=1 H_I21S=9 H_EXP=$D/expect23.txt H_CORE=$F/frozen-ab09741/percolator.so H_IOLD=$F/frozen-e703a87/insurance_module.so H_ILIVE=$N H_INS=$B CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 100 $D/tests-n23 --test-threads=1 --nocapture ins21::$1 2>&1 | grep -aoE "I21 BAD .{0,110}|panicked at.{0,60}" | head -1; }
a=$(go i23_direct H_I23D=1); w="exact answer"; [ -z "$a" ] && { a=$(go i23_made0 H_I23C=20000); w="made up"; }; [ -z "$a" ] && { a=$(go i23_many0 H_INS23=25 H_I21N=250); w=histories; }
echo "$I | $(sed -n "$((${I%[dt]}+2))p" dn.txt 2>/dev/null) | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B
