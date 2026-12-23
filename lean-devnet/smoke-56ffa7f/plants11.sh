#!/bin/bash
cd $(dirname $0); while ps -u ubuntu -o args | grep -q "[t]ests-g5 --test-threads=3"; do sleep 3; done
xargs -P 4 -L 1 ./plant11.sh < p11list.txt > planted11.txt 2>&1; echo END >> planted11.txt
