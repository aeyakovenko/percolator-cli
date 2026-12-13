#!/usr/bin/env bash
# fresh clones of percolator-lean at d8dee78 (src = the build tree, fresh-clone = the diff reference); .lake from bc2a0c6
set -e
D=/home/ubuntu/build-tree/d8dee78; cd $D
[ -d src ] || git clone -q https://github.com/aeyakovenko/percolator-lean.git src
[ -d fresh-clone ] || git clone -q https://github.com/aeyakovenko/percolator-lean.git fresh-clone
(cd src && git checkout -q d8dee78 && git log --oneline -1)
(cd fresh-clone && git checkout -q d8dee78 && git log --oneline -1)
(cd src && git log --oneline bc2a0c6..d8dee78)
(cd src && echo "--- program-source diff bc2a0c6..d8dee78 (non-Verify):" && git diff --stat bc2a0c6 d8dee78 -- Percolator ':!Percolator/Verify' lakefile.toml lake-manifest.json lean-toolchain)
(cd src && echo "--- non-comment diff check:" && git diff bc2a0c6 d8dee78 -- Percolator ':!Percolator/Verify' lakefile.toml lake-manifest.json lean-toolchain | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-]\s*(--|/-|-/|$)' | head -60)
[ -d src/.lake ] || cp -a /home/ubuntu/build-tree/bc2a0c6/src/.lake src/.lake
echo SETUP-DONE
