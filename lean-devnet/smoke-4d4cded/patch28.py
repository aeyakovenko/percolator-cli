"""patch28.py <land1.rs> <out>: the harness of ../smoke-5b6d71e with (1) a second world for the second Core file, Op 4 funding there times 10,000, (2) markets whose prices come from the oracle adapter"""
import sys
s=open(sys.argv[1]).read()
def r(a,b,n=1):
    global s
    assert s.count(a)>=1,a
    s=s.replace(a,b,n) if n else s.replace(a,b)
r('use super::*;','use super::*;\nuse crate::pair;\n#[path = "adp28.rs"] mod adp28;')
r('struct L {\n    svm: LiteSVM,','struct L {\n    svm: LiteSVM, tw: LiteSVM, z: G, kind: &\'static str, set: adp28::Setup, fu: u64, orac: HashMap<Address, adp28::Ad>,')
r('''        let name = std::env::var("L_CORE").unwrap_or("percolator.so".into());''','''        let setup = adp28::setup(); let name = setup.core.clone();''')
r('let mut svm = mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);','let mk = || mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0); let (mut svm, mut tw) = (mk(), mk());')
r('        set_slot(&mut svm, 1000);\n','''        if setup.pair { for (k, f) in [(core, setup.core2.as_str()), (other, setup.core2.as_str()), (noop, "noop.so")] { tw.add_program(k, &elf(f)).unwrap(); } }
        if setup.pair && std::env::var("SBF_TRACE_DIR").is_ok() { svm.set_invocation_inspect_callback(pair::Watch { which: 0, core }); tw.set_invocation_inspect_callback(pair::Watch { which: 1, core }); }
        set_slot(&mut svm, 1000); set_slot(&mut tw, 1000);
''')
r('let mut l = L { svm,','let mut l = L { svm, tw, z: G(seed ^ 0x77), kind: "histories", fu: setup.fu, set: setup, orac: HashMap::new(),')
r('fn set(&mut self, k: Address, a: Acc) { self.svm.set_account(','fn set(&mut self, k: Address, a: Acc) { if self.set.pair { self.tw.set_account(k, Account { lamports: a.0, data: a.1.clone(), owner: a.2, executable: false, rent_epoch: 0 }).unwrap(); } self.svm.set_account(')
r('self.svm.send_transaction(t).map(|m| m.compute_units_consumed).map_err(|e| format!("{:?}", e.err))','if self.set.pair { return pair::both(&mut self.svm, &mut self.tw, self.core, self.other, self.set.scale, t, self.kind); } self.svm.send_transaction(t).map(|m| m.compute_units_consumed).map_err(|e| format!("{:?}", e.err))')
r('set_slot(&mut self.svm, s); }','set_slot(&mut self.svm, s); set_slot(&mut self.tw, s); }')
r('self.svm.add_program(k, &elf(file)).unwrap(); k }','self.svm.add_program(k, &elf(file)).unwrap(); if self.set.pair { self.tw.add_program(k, &elf(file)).unwrap(); } k }')
r('        let r = self.send(&[ix.clone()]);\n        if let Some(what)','''        if self.set.pair && self.z.p(if op == 4 { 60 } else { 1 }) { self.odd(&ix, &pre); }
        let r = self.send(&[ix.clone()]);
        if let Some(what)''')
o=open('/home/ubuntu/percolator-cli/lean-devnet/smoke-80c727b/patchpair.py').read()
o=o[o.index("    /// The same call with numbers in the accounts"):o.index("    fn slot(&self) -> u64''')")]
r('    fn slot(&self) -> u64',o+'    fn slot(&self) -> u64')
# the judge: funding units of this Core file
r("let gain = p1 - p0 + if d[9] != 0 { w(d, 10) as i128 } else { -(w(d, 10) as i128) };","let fu = self.fu as i128; let gain = (p1 - p0) * 10_000 + fu * if d[9] != 0 { w(d, 10) as i128 } else { -(w(d, 10) as i128) };")
r("let step = gain.unsigned_abs() * 10_000 * l;","let step = gain.unsigned_abs() * l;")
r('p0 as u128 * rate * 100 * counted / (1_000_000 * 72_000) && d[9] <= 1','p0 as u128 * rate * 100 * counted * (10_000 / self.fu as u128) / (1_000_000 * 72_000) && d[9] <= 1')
r("(p1 - p0).abs() + w(d, 10) as i128 <= p0 * bps / 10_000","(p1 - p0).abs() * 10_000 + w(d, 10) as i128 * fu <= p0 * bps / 10_000 * 10_000")
# prices
r("        let (old, step, last) = (w(&x, M_MARK)","        if self.orac.contains_key(&m) { return self.ad_tick(m, dir); }\n        let (old, step, last) = (w(&x, M_MARK)")
r("let cap = old as u128 * (((w(&x, 272) >> 32) & 0xFFFF) as u128 * 100 * dt as u128) / (1_000_000 * 72_000); self.g.range(0, (cap as u64).min(left)) }","let n = 10_000 / self.fu; let cap = old as u128 * (((w(&x, 272) >> 32) & 0xFFFF) as u128 * 100 * dt.min(720_000) as u128 * n as u128) / (1_000_000 * 72_000); let top = (cap as u64).min(left * n); if self.g.p(30) { top } else { self.g.range(0, top) } }")
r("                let (last, step) = (w(&x, M_LAST), w(&x, 240));","                if self.orac.contains_key(&m) { return; }\n                let (last, step) = (w(&x, M_LAST), w(&x, 240)); let n = 10_000 / self.fu as u128;")
r("* 100 * (self.slot() - last) as u128) / (1_000_000 * 72_000);\n                let left = most.saturating_sub(mark.abs_diff(price) as u128)","* 100 * ((self.slot() - last) as u128).min(720_000) * n) / (1_000_000 * 72_000);\n                let left = (most.saturating_sub(mark.abs_diff(price) as u128) * n)")
r("    fn new_market(&mut self, i: usize) {\n","    fn new_market(&mut self, i: usize) {\n        if self.set.adapter.is_some() && self.g.p(65) { self.ad_market(i); return; }\n")
r("for (k, v) in c.iter() { println!(\"L1 {k}: {v}\"); }","for (k, v) in c.iter() { println!(\"L1 {k}: {v}\"); }\n    pair::report();")
r("            if x[M_STATUS] == 0 { self.must(w(x, M_OI) == w(x, M_OI + 8)","            self.must((0..2).all(|s| w(x, M_OI + 8 * s) <= w(x, M_RAW + 8 * s)), || \"more contracts than units on a side\".into());\n            if x[M_STATUS] == 0 { self.must(w(x, M_OI) == w(x, M_OI + 8)")
open(sys.argv[2],'w').write(s)
