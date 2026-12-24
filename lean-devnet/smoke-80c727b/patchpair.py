"""patchpair.py <land1.rs> <out>: the harness of ../smoke-5b6d71e, but with a second world that runs the new Core file"""
import sys
s=open(sys.argv[1]).read()
def r(a,b,n=1):
    global s
    assert s.count(a)>=1,a
    s=s.replace(a,b) if n==0 else s.replace(a,b,n)
r('use super::*;','use super::*;\nuse crate::pair;')
r('struct L {\n    svm: LiteSVM,','struct L {\n    svm: LiteSVM, tw: LiteSVM, z: G, kind: &\'static str,')
r('let mut svm = mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);','let mk = || mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0); let (mut svm, mut tw) = (mk(), mk());')
r('        set_slot(&mut svm, 1000);\n','''        let new = std::env::var("L_CORE2").unwrap_or("percolator-new.so".into());
        for (k, f) in [(core, new.as_str()), (other, new.as_str()), (noop, "noop.so")] { tw.add_program(k, &elf(f)).unwrap(); }
        svm.set_invocation_inspect_callback(pair::Watch { which: 0, core });
        tw.set_invocation_inspect_callback(pair::Watch { which: 1, core });
        set_slot(&mut svm, 1000); set_slot(&mut tw, 1000);
''')
r('let mut l = L { svm,','let mut l = L { svm, tw, z: G(seed ^ 0x77), kind: "histories",')
r('fn set(&mut self, k: Address, a: Acc) { self.svm.set_account(','fn set(&mut self, k: Address, a: Acc) { self.tw.set_account(k, Account { lamports: a.0, data: a.1.clone(), owner: a.2, executable: false, rent_epoch: 0 }).unwrap(); self.svm.set_account(')
r('self.svm.send_transaction(t).map(|m| m.compute_units_consumed).map_err(|e| format!("{:?}", e.err))','pair::both(&mut self.svm, &mut self.tw, self.core, t, self.kind)')
r('set_slot(&mut self.svm, s); }','set_slot(&mut self.svm, s); set_slot(&mut self.tw, s); }')
r('self.svm.add_program(k, &elf(file)).unwrap(); k }','self.svm.add_program(k, &elf(file)).unwrap(); self.tw.add_program(k, &elf(file)).unwrap(); k }')
r('        let r = self.send(&[ix.clone()]);\n        if let Some(what)','''        if self.z.p(if op == 23 { 80 } else { 1 }) { self.odd(&ix, &pre); }
        let r = self.send(&[ix.clone()]);
        if let Some(what)''')
r('    fn slot(&self) -> u64','''    /// The same call with numbers in the accounts or in the data that no history leaves there. Only the two files are compared; then everything is put back.
    fn odd(&mut self, ix: &Instruction, pre: &HashMap<Address, Acc>) {
        self.kind = "odd numbers";
        let l: Vec<Address> = { let mut v: Vec<Address> = pre.iter().filter(|(k, a)| a.1.len() >= 80 && a.2 != TOKEN_PROGRAM_ID && !self.svm.get_account(k).map_or(false, |x| x.executable)).map(|x| *x.0).collect(); v.sort(); v };
        for _ in 0..if l.is_empty() { 0 } else { 6 } {
            let mut ix = ix.clone();
            let some = |z: &mut G, x: u64| match z.n(14) { 0 => 0, 1 => 1, 2 => u64::MAX, 3 => 1 << 63, 4 => x.wrapping_add(1), 5 => x.wrapping_sub(1), 6 => x << z.n(20), 7 => x >> z.n(20), 8 => 1 << z.n(64), 9 => u64::MAX >> z.n(64), 10 => z.next(), 11 => x.saturating_mul(1000), 12 => x / 1000, _ => x ^ (1 << z.n(64)) };
            for _ in 0..self.z.range(1, 4) {
                if self.z.p(15) && ix.data.len() > 9 { let o = self.z.n(ix.data.len() - 8); let v = some(&mut self.z, w(&ix.data, o)); put(&mut ix.data, o, v); continue; }
                let k = self.z.of(&l);
                let mut a = self.get(&k);
                // mostly the numbers, seldom the head and the keys
                let o = match tag(&a.1) {
                    b"MKTP" if self.z.p(90) => 208 + 8 * self.z.n((a.1.len() - 208) / 8),
                    b"PFLO" if self.z.p(90) => { let r = legs(&a.1); if r.is_empty() || self.z.p(25) { 104 + 8 * self.z.n(4) } else { let t = self.z.n(r.len()); 136 + 96 * r[t].place + self.z.of(&[0, 8, 48, 56, 64, 72, 80, 88]) } }
                    b"MRET" => 8 * self.z.n(54),
                    _ => 8 * self.z.n(a.1.len() / 8),
                };
                if o + 8 > a.1.len() { continue; }
                let v = some(&mut self.z, w(&a.1, o));
                put(&mut a.1, o, v);
                self.set(k, a);
            }
            let _ = self.send(&[ix]);
            for (k, a) in pre { if !self.svm.get_account(k).map_or(false, |x| x.executable) { self.set(*k, a.clone()); } }
        }
        self.kind = "histories";
    }
    fn slot(&self) -> u64''')
r('let choice = self.g.n(1000);','let choice = if self.g.p(40) { 495 + self.g.n(120) } else { self.g.n(1000) };')
r('    for (k, v) in c.iter() { println!("L1 {k}: {v}"); }','    for (k, v) in c.iter() { println!("L1 {k}: {v}"); }\n    pair::report();')
open(sys.argv[2],'w').write(s)
