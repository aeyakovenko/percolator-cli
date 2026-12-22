#!/bin/bash
# att.sh <test filter, e.g. attack:: for all, attack::c1 for one>: the attack sequences on two Core files.
# H_OLD / H_NEW choose the files (default 873ca01 and 4b69e13), ROOT the test root (default y)
cd $(dirname $0); . ./env.sh
export H_ATTACK=1 H_OLD=${H_OLD:-$F/frozen-873ca01/percolator.so} H_NEW=${H_NEW:-$F/frozen-4b69e13/percolator.so}
exec nice timeout ${TMO:-600} ./tests-${ROOT:-y} "$1" --nocapture --test-threads=1
