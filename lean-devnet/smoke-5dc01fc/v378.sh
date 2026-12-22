#!/bin/bash
# v378.sh <vault file> [test filter]: the #378 sequences on one vault file
cd $(dirname $0); H_VAULT=1 H_VAULT_ELF=$1 exec nice timeout ${TMO:-160} ./tests-${ROOT:-z} vault::${2:-v378} --nocapture --test-threads=1
