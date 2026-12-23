#!/bin/bash
# root.sh <name> <commit> <folder with the .so files>: make a test copy <name>/ from the upstream tests of <commit>. READ = a clone of percolator-lean that has the commit. Then: build.sh <name>
. $(dirname $0)/env.sh; : ${READ:?set READ to a clone of percolator-lean}; W=$D/$1; rm -rf $W; mkdir -p $W/build; git -C $READ archive $2 svm-runner | tar x -C $W; ln -sf $3/*.so $W/build/
sed -i 's/\.send_transaction(/.hsend(/' $W/svm-runner/src/*.rs; sed -i 's/^struct BoringEnv/pub struct BoringEnv/; s/^struct Trader/pub struct Trader/' $W/svm-runner/src/boring_tests.rs
sed -i '0,/^use litesvm::LiteSVM;/s//mod diff;\nuse diff::HSend;\nuse litesvm::LiteSVM;/' $W/svm-runner/src/main.rs; sed -i '0,/^use super::\*;/s//use super::*;\n#[cfg(test)] #[path = "vault.rs"] mod vault;\n#[cfg(test)] #[path = "attack.rs"] mod attack;/' $W/svm-runner/src/boring_tests.rs
