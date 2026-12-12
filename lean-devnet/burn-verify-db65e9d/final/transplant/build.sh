#!/usr/bin/env bash
# TRANSPLANT test (our audit; upstream source untouched): the 4750c04 (HEAD) tree with ONLY Percolator/PercolatorVault.lean
# replaced by the DEPLOYED vault source (f55ecf6 == a361ab7 == d27e579 copy, sha256 5270e189...). Pass 1: the vault ELF
# under lean-svm 413d10e (isolates the compiler delta for the deployed vault source). Pass 2: every Verify module; any
# module that no longer checks shows which HEAD theorems depend on the 9b5196f DepositVault change.
export PATH=$HOME/.elan/bin:$HOME/.cargo/bin:$PATH
D=/home/ubuntu/build-tree/4750c04-deployedvault
cd "$D/percolator-lean"
{
sha256sum Percolator/PercolatorVault.lean
lake build Percolator.PercolatorVault
L=.lake/packages/lean-svm; mkdir -p build-dv
LEAN_PATH="$L/.lake/build/lib/lean:.lake/build/lib/lean" $L/.lake/build/bin/lean-svm build Percolator.PercolatorVault Percolator.PercolatorVault.entrypoint -o build-dv/percolator_vault.so --certify
sha256sum build-dv/percolator_vault.so; ls -l build-dv/percolator_vault.so
} > "$D/elf.log" 2>&1
{
date -u
MODS=$(ls Percolator/Verify/*.lean | sed 's#/#.#g; s#\.lean$##')
time lake build Percolator $MODS
echo PROOF-EXIT=$?
date -u
} > "$D/proofs.log" 2>&1
