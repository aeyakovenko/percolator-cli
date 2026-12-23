#!/bin/bash
# plants13.sh: every line of p13list through plant12.sh, four at a time
cd $(dirname $0); . ./env.sh; xargs -P4 -n1 ./plant12.sh < p13list > planted13.txt 2>&1; echo END > plants13.done
