#!/bin/bash
# reach13.sh: for every broken copy that was not noticed, an endless loop at the same place: is it reached at all?
cd $(dirname $0); . ./env.sh; while [ ! -f plants13.done ]; do sleep 3; done
grep "NOT NOTICED" planted13.txt | cut -d'|' -f1 | tr -d ' d' | sort -u | sed 's/$/t/' | xargs -P4 -n1 ./plant12.sh > reach13.txt 2>&1; echo END > reach13.done
