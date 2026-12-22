# patch-test.py <root>: add the sequences and the size test (closeseq.rs) to that root's copy of upstream's close_checkpoint_tests.rs. Run after root.sh, before build.sh
import sys,os
f=sys.argv[1]+'/svm-runner/src/close_checkpoint_tests.rs'; s=open(f).read()
for a,b in (("    genesis: u64,\n}","    genesis: u64,\n    receipt: Address,\n    target: Address,\n}"),
    ("World { svm, payer, owner, inc, cfg, mint, mint_auth, pool, chk, genesis }","World { svm, payer, owner, inc, cfg, mint, mint_auth, pool, chk, genesis, receipt, target }"),
    ('std::fs::read(repo_root().join("build/incentives_module.so"))','std::fs::read(std::env::var("H_SEQ_ELF").map(std::path::PathBuf::from).unwrap_or(repo_root().join("build/incentives_module.so")))'),
    ("create_prog_acc_kp(&mut svm, &inc, 208)",'create_prog_acc_kp(&mut svm, &inc, sz("H_CFGLEN", 208))'),("create_prog_acc_at(&mut svm, chk, &inc, 160)",'create_prog_acc_at(&mut svm, chk, &inc, sz("H_CHKLEN", 160))')):
    assert s.count(a)==1,a; s=s.replace(a,b)
open(f,'w').write(s+open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'closeseq.rs')).read())
