#!/bin/bash
# plantsame.sh <n | nd>: the checker same.py on the new file with one instruction broken (n) or left out (nd)
cd $(dirname $0); mkdir -p np80/build/m; B=np80/build/m/s$1.so; python3 -I fault8.py np80/build/percolator-new.so $B $1 > /dev/null
echo "$1 | $(python3 -I same.py np80/build/percolator.so $B 3485 3485 6582 6578 2>&1 | tail -1 | cut -c1-120)"; rm -f $B
