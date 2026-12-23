//! smoke-3e717d9: LiteSVM differential of two builds of one program whose behaviour differs on purpose, driven by upstream's own tests.
//! H_EXPECT=1: the new program (B) on a case must equal the OLD program (A) on the case's twin. The twin is the same case, except
//!   Oracle AMM Op 0: HAS_QUOTE set in every EWMA / hybrid adapter it would bind (the old program refuses that flag with 302 at the spot of the new check);
//!   Governance Op 8: a proposal account that the program does not own is replaced by a purged one.
//! So the exact error order is checked too, and nothing else may differ. H_EXPECT=0: plain old against new.
//! `hsend` replaces `send_transaction` in a private copy of the tests. If the transaction uses the program named in H_PROG (top level or CPI),
//! the same pre-state is simulated with A (old) and B (new) at the SAME address. The first cases of each code path also get the fault set.
//! Case/F/apply/sim are those of smoke-0406e88. Env: H_PROG, DIFF_A, DIFF_B, DIFF_OUT (json lines), H_CAP, H_CAPERR, H_RAND. Without H_PROG: plain send.
use super::*;
use solana_account::ReadableAccount;
use std::collections::BTreeMap;
use std::io::Write;
use std::sync::Mutex;
#[derive(Clone)]
struct Case { ix: Instruction, accs: Vec<(Address, Account)>, slot: u64, ts: i64 }
#[derive(Clone, Debug)]
enum F { Key(usize, Address), NoSign(usize), Sign(usize), Ro(usize), Cut(usize), Extra, IxLen(usize), IxPut(usize, Vec<u8>), Put(usize, usize, Vec<u8>), Xor(usize, usize, u8), Len(usize, usize), Owner(usize, Address), Slot(u64), Ts(i64) }
fn apply(c: &mut Case, f: &F) {
    let base = c.ix.accounts.clone();
    match f {
        F::Key(i, k) => if let Some(m) = c.ix.accounts.get_mut(*i) { m.pubkey = *k },
        F::NoSign(i) => if let Some(m) = c.ix.accounts.get_mut(*i) { m.is_signer = false },
        F::Sign(i) => if let Some(m) = c.ix.accounts.get_mut(*i) { m.is_signer = true },
        F::Ro(i) => if let Some(m) = c.ix.accounts.get_mut(*i) { m.is_writable = false },
        F::Cut(n) => c.ix.accounts.truncate(*n),
        F::Extra => if let Some(m) = base.first() { c.ix.accounts.push(m.clone()) },
        F::IxLen(n) => c.ix.data.resize(*n, 0),
        F::IxPut(o, v) => for (j, b) in v.iter().enumerate() { if let Some(x) = c.ix.data.get_mut(o + j) { *x = *b } },
        F::Put(a, o, v) => for (j, b) in v.iter().enumerate() { if let Some(x) = c.accs[*a].1.data.get_mut(o + j) { *x = *b } },
        F::Xor(a, o, b) => if let Some(x) = c.accs[*a].1.data.get_mut(*o) { *x ^= *b },
        F::Len(a, n) => c.accs[*a].1.data.resize(*n, 0),
        F::Owner(a, o) => c.accs[*a].1.owner = *o,
        F::Slot(s) => c.slot = *s,
        F::Ts(t) => c.ts = *t,
    }
}
type Post = BTreeMap<Address, (u64, Vec<u8>, Address, bool)>;
struct Out { err: Option<String>, logs: Vec<String>, cu: i64, ret: Vec<u8>, post: Post, calls: Vec<Instruction>, cpi: Vec<(usize, Address, u32, Vec<(Address, bool, bool)>, Vec<u8>)> }
#[derive(Default)]
struct Stat { n: u64, lo: i64, hi: i64, sum: i64, cua: i64 }
struct Diff { a: LiteSVM, b: LiteSVM, prog: Address, payer: Address, pre: Vec<Instruction>, touched: Vec<(Address, Option<Account>)>, stats: BTreeMap<String, Stat>, groups: BTreeMap<String, u64>, bad: Vec<String>, aborts: Vec<String>, n: u64, nbad: u64, reached: u64, abort: u64, op0: Option<Option<u8>>, ch: BTreeMap<String, u64>, tag: Option<String>, last: (Option<String>, Option<String>), nchg: u64, plain: bool, want: bool, post: Option<Post>, p: Option<LiteSVM> }
fn env(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }
fn elf(k: &str) -> Vec<u8> { std::fs::read(std::env::var(k).unwrap()).unwrap() }
fn cb(k: &Address) -> bool { k.to_string().starts_with("ComputeBudget1") }
fn setz(s: &mut LiteSVM, k: Address, a: &Account) { if a.lamports == 0 && !a.data.is_empty() { s.set_account_no_checks(k, a.clone().into()); } else { s.set_account(k, a.clone()).unwrap(); } }
impl Diff {
    fn new(svm: &LiteSVM, prog: Address, pre: Vec<Instruction>) -> Self {
        let mut a = svm.clone().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
        let payer = Address::new_from_array([0x5a; 32]);
        a.set_account(payer, Account { lamports: 100_000_000_000, ..Default::default() }).unwrap();
        let mut clk: Clock = a.get_sysvar(); let now = clk.slot; clk.slot = 1; a.set_sysvar(&clk);
        let mut b = a.clone();
        let mut p = std::env::var("H_PROBE").ok().map(|f| { let mut p = a.clone(); p.add_program(prog, &std::fs::read(f).unwrap()).unwrap(); let mut clk: Clock = p.get_sysvar(); clk.slot = now; p.set_sysvar(&clk); p }); let _ = &mut p;
        a.add_program(prog, &elf("DIFF_A")).unwrap(); b.add_program(prog, &elf("DIFF_B")).unwrap();
        for s in [&mut a, &mut b] { let mut clk: Clock = s.get_sysvar(); clk.slot = now; s.set_sysvar(&clk); }
        Diff { a, b, prog, payer, pre, touched: vec![], stats: Default::default(), groups: Default::default(), bad: vec![], aborts: vec![], n: 0, nbad: 0, reached: 0, abort: 0, op0: None, ch: Default::default(), tag: None, last: (None, None), nchg: 0, plain: false, want: false, post: None, p }
    }
    fn sim(&self, svm: &LiteSVM, c: &Case, want_calls: bool) -> Out {
        let mut ixs = self.pre.clone(); ixs.push(c.ix.clone());
        let msg = Message::new(&ixs, Some(&self.payer)); let keys = msg.account_keys.clone();
        let wr: Vec<bool> = (0..keys.len()).map(|i| msg.is_maybe_writable(i, None)).collect(); let ns = msg.header.num_required_signatures as usize;
        let (err, meta, post): (_, _, Post) = match svm.simulate_transaction(Transaction::new_unsigned(msg)) {
            Ok(i) => (None, i.meta, i.post_accounts.into_iter().map(|(k, x)| (k, (x.lamports(), x.data().to_vec(), *x.owner(), x.executable()))).collect()),
            Err(e) => (Some(format!("{:?}", e.err)), e.meta, BTreeMap::new()),
        };
        let pre = format!("Program {} consumed ", self.prog);
        let v: Vec<i64> = meta.logs.iter().filter_map(|l| l.strip_prefix(&pre)).map(|r| r.split(' ').next().unwrap().parse().unwrap()).collect();
        let cu = if v.is_empty() { -1 } else { v.iter().sum() };
        let mut calls = vec![];
        if want_calls { for l in meta.inner_instructions.iter().flatten() { let k = &l.instruction;
            if keys[k.program_id_index as usize] == self.prog { calls.push(Instruction { program_id: self.prog, data: k.data.clone(),
                accounts: k.accounts.iter().map(|&i| AccountMeta { pubkey: keys[i as usize], is_signer: (i as usize) < ns, is_writable: wr[i as usize] }).collect() }); } } }
        // every CPI made: depth, program, account list (order, count, message flags) and data
        let cpi = meta.inner_instructions.iter().enumerate().flat_map(|(i, v)| v.iter().map(move |l| (i, l))).map(|(i, l)| { let k = &l.instruction;
            (i, keys[k.program_id_index as usize], l.stack_height as u32, k.accounts.iter().map(|&a| (keys[a as usize], (a as usize) < ns, wr[a as usize])).collect(), k.data.clone()) }).collect();
        let logs = meta.logs.iter().filter(|l| !l.contains(" consumed ")).cloned().collect();
        Out { err, logs, cu, ret: meta.return_data.data, post, calls, cpi }
    }
    /// returns (error of A, CU of B, direct form of every CPI into the program)
    fn run(&mut self, group: &str, id: &str, c: &Case) -> (Option<String>, i64, Vec<Instruction>) {
        for (k, o) in std::mem::take(&mut self.touched) { let o = o.unwrap_or_default(); self.a.set_account(k, o.clone()).unwrap(); self.b.set_account(k, o).unwrap(); }
        for (k, acc) in &c.accs {
            if !self.touched.iter().any(|x| x.0 == *k) { self.touched.push((*k, self.a.get_account(k))); }
            setz(&mut self.a, *k, acc); setz(&mut self.b, *k, acc);
        }
        for s in [&mut self.a, &mut self.b] { let mut clk: Clock = s.get_sysvar(); clk.slot = c.slot; clk.unix_timestamp = c.ts; s.set_sysvar(&clk); }
        // Vault #367: the old file sees the vault without its 16 new bytes (and a wrong size stays a wrong size)
        let vt = if is_vault() && env("H_378", 0) == 0 && !self.plain && env("H_EXPECT", 1) != 0 { Some(vault_twin(c, self.prog)) } else { None };
        let (mut x, mut y) = (match &vt { None => if op6_on(c) && env("H_OP6", 0) == 1 { self.sim(&self.a, &op6_old(c), group == "base") } else { self.sim(&self.a, c, group == "base") }, Some((t, _)) => { for (k, acc) in &t.accs { self.a.set_account(*k, acc.clone()).unwrap(); } self.sim(&self.a, t, false) } }, self.sim(&self.b, c, false));
        let mut why0: Vec<String> = vec![];
        if let Some((t, bad)) = &vt {
            for (k, a) in &c.accs { if a.owner != self.prog { continue; } let same = |p: Option<&(u64, Vec<u8>, Address, bool)>| p.map(|p| (p.0, &p.1, p.2) == (a.lamports, &a.data, a.owner)).unwrap_or(true);
                if a.data.len() == 320 { let op = c.ix.data.first().cloned().unwrap_or(255);
                    if op == 8 { if y.err.is_none() && !same(y.post.get(k)) { why0.push("Op 8 wrote the vault".into()); } x.post.remove(k); y.post.remove(k); }
                    else if let Some(p) = y.post.get_mut(k) { if p.1.len() == 320 && y.err.is_none() { let (e, m) = (word(&p.1, 304), word(&p.1, 312)); let (e0, m0) = (word(&a.data, 304), word(&a.data, 312));
                        match op { 0 if e != 0 || m != 0 => why0.push("Op 0 left the new fields set".into()), 7 if e != e0 + 1 || m != word(&p.1, 296) => why0.push("Op 7 snapshot".into()), 1 | 2 | 4 | 5 if (e, m) != (e0, m0) => why0.push("new fields changed by an op that must not".into()), 3 | 6 | 9 if e != e0 || m > m0 || m0 - m > word(&a.data, 296) - word(&p.1, 296) => why0.push("release".into()), _ => {} }
                        p.1.truncate(304); } } }
                if a.data.len() == 152 { if y.err.is_none() && c.ix.data.first() == Some(&5) { if let (Some(p), Some(v)) = (y.post.get(k), c.accs.iter().find(|v| v.1.data.len() == 320 && v.1.owner == self.prog)) { if p.1.len() == 152 && word(&p.1, 0) >> 32 != word(&v.1.data, 304) & 0xFFFF_FFFF { why0.push("Op 5 stamp".into()); } } }
                    for q in [&mut x.post, &mut y.post] { if let Some(p) = q.get_mut(k) { if p.1.len() == 152 { p.1[4..8].fill(0); } } } } }
            if let Some((b, code)) = bad { for (k, acc) in &t.accs { let _ = acc; if let Some(n) = b.accs.iter().find(|z| z.0 == *k) { self.a.set_account(*k, n.1.clone()).unwrap(); } } for (k, acc) in &b.accs { if !self.touched.iter().any(|z| z.0 == *k) { self.touched.push((*k, self.a.get_account(k))); } self.a.set_account(*k, acc.clone()).unwrap(); }
                let q = self.sim(&self.a, b, false); if q.err != x.err || !x.cpi.is_empty() { let e = Some(format!("InstructionError({}, {code})", self.pre.len())); if y.err != e { why0.push(format!("must be {code} here, is {:?}", y.err)); }
                    *self.ch.entry(format!("Op {} now {code}: before {}", c.ix.data[0], x.err.clone().unwrap_or("OK".into()))).or_default() += 1; let cu = y.cu; let cp = y.cpi.clone(); if y.err.is_some() && !cp.is_empty() { why0.push("refused after a CPI".into()); } y = Out { err: x.err.clone(), logs: x.logs.clone(), cu, ret: x.ret.clone(), post: x.post.clone(), calls: vec![], cpi: x.cpi.clone() }; self.op0.get_or_insert(c.ix.data.first().cloned()); } }
        }
        let op0_ = c.ix.data.first().cloned(); let mut cu342 = None;
        if op6_on(c) && env("H_OP6", 0) == 1 && c.ix.program_id == self.prog && !self.plain { let r = op6_judge(c, &x, &y); let w = match &r { Ok(w) | Err(w) => w.clone() }; let one = if group.contains("pair") || group.contains("again") || group.contains("short +") || group.contains("two") || group.contains("random") { "several checks" } else { "cases" };
            *self.ch.entry(format!("OP6 {w} | {one} | {} -> {}", short0(&x.err), short0(&y.err))).or_default() += 1; match r { Err(e) => why0.push(e), Ok(_) => if x.err.is_some() || y.err.is_some() { if y.err.is_some() && !y.cpi.is_empty() { why0.push("CPI in a refused call".into()); } cu342 = Some((x.cu, x.err.clone())); x = Out { err: y.err.clone(), cu: y.cu, calls: x.calls.clone(), logs: y.logs.clone(), ret: y.ret.clone(), post: y.post.clone(), cpi: y.cpi.clone() }; }  else {
                // closed: empty and marked dead in both. The other bytes of the dead record differ (the old file also zeroes flag and score); the runtime removes the account with the transaction
                let k = c.ix.accounts[1].pubkey; let (p, q) = (x.post.remove(&k), y.post.remove(&k)); match (p, q) { (Some(p), Some(q)) => { if (p.0, q.0) != (0, 0) || p.2 != q.2 || p.1.len() != q.1.len() || &p.1[..4] != b"DEAD" || &q.1[..4] != b"DEAD" { why0.push("the closed record".into()); } if p.1 != q.1 { *self.ch.entry("OP6 closed record keeps claimed flag or score in the new file (until the account is removed)".into()).or_default() += 1; } } _ => why0.push("no closed record".into()) } } } }
        // Vault #378: Op 6 may differ only by success -> 515, and exactly when the request is from before the arm and other armed shares remain
        if is_vault() && env("H_378", 0) != 0 && !self.plain && op0_ == Some(6) && c.ix.program_id == self.prog { let ac = |i: usize| c.ix.accounts.get(i).and_then(|m| c.accs.iter().find(|a| a.0 == m.pubkey)); 
            let held = match (ac(0), ac(1)) { (Some(v), Some(r)) if v.1.data.len() == 320 && r.1.data.len() >= 96 => { let (ep, ar, st, pe) = (word(&v.1.data, 304), word(&v.1.data, 312), word(&r.1.data, 0) >> 32, word(&r.1.data, 88)); st < ep && 0 < pe && pe < ar } _ => false };
            let want = Some(format!("InstructionError({}, Custom(515))", self.pre.len())); if self.pre.iter().all(|i| i.program_id != self.prog) { *self.ch.entry(format!("378 Op 6 held {held}: {} -> {}", short0(&x.err), short0(&y.err))).or_default() += 1; if held && x.err.is_none() && y.err != want { why0.push("held, but not refused".into()); } }
            // a vault whose total is below one receipt's request (no transaction can make one): the new check comes before the subtraction that failed
            let broken = match (ac(0), ac(1)) { (Some(v), Some(r)) if held => word(&v.1.data, 296) < word(&r.1.data, 88) && x.err == Some(format!("InstructionError({}, ArithmeticOverflow)", self.pre.len())), _ => false };
            if held && (x.err.is_none() || broken) && y.err == want { if !y.cpi.is_empty() { why0.push("refused after a CPI".into()); } cu342 = Some((x.cu, x.err.clone())); x = Out { err: y.err.clone(), cu: y.cu, calls: x.calls.clone(), logs: y.logs.clone(), ret: y.ret.clone(), post: y.post.clone(), cpi: y.cpi.clone() }; } }
        if matches!(op0_, Some(11 | 23)) && self.p.is_some() { if x.err != y.err || is107(&x.err) { let mut p = self.p.take().unwrap(); for (k, acc) in &c.accs { p.set_account(*k, acc.clone()).unwrap(); } let mut clk: Clock = p.get_sysvar(); clk.slot = c.slot; clk.unix_timestamp = c.ts; p.set_sysvar(&clk); let z = self.sim(&p, c, false); self.p = Some(p);
            let (kind, w) = judge(c, &x, &y, &z); *self.ch.entry(format!("342 Op {} [{}] {} -> {}: {kind}", op0_.unwrap(), if op0_ == Some(11) { format!("mode {}", c.ix.data.get(1).cloned().unwrap_or(0)) } else { format!("{} offers, first mode {}", c.ix.data.get(1).cloned().unwrap_or(0), c.ix.data.get(2).cloned().unwrap_or(0)) }, short0(&x.err), short0(&y.err))).or_default() += 1; let ok = w.is_empty(); why0.extend(w);
            if ok && x.err != y.err { cu342 = Some((x.cu, x.err.clone())); x = Out { err: y.err.clone(), cu: y.cu, calls: x.calls.clone(), logs: if y.err.is_none() { z.logs } else { y.logs.clone() }, ret: if y.err.is_none() { z.ret } else { y.ret.clone() }, post: if y.err.is_none() { z.post } else { y.post.clone() }, cpi: if y.err.is_none() { z.cpi } else { y.cpi.clone() } }; } } }
        let orig = x.err.clone();
        if env("H_LAM", 0) > 0 && (x.err != y.err || !x.cpi.is_empty()) && y.err.as_ref().map(|e| e.contains("AccountNotRentExempt")).unwrap_or(false) {
            let z: Vec<String> = c.ix.accounts.iter().enumerate().filter(|(_, m)| match c.accs.iter().find(|a| a.0 == m.pubkey) { Some(a) => a.1.lamports == 0, None => self.a.get_account(&m.pubkey).map(|a| a.lamports == 0).unwrap_or(true) }).map(|(i, _)| i.to_string()).collect();
            if z.is_empty() { why0.push("refused as without lamports, but every account has some".into()); } else {
                let g = if group.contains("0 lamports") { "0 lamports" } else { "other cases" };
                *self.ch.entry(format!("LAM {g} | op {} | {} -> {}", op0_.unwrap_or(255), short0(&x.err), short0(&y.err))).or_default() += 1;
                cu342 = Some((x.cu, x.err.clone())); x = Out { err: y.err.clone(), cu: y.cu, calls: x.calls.clone(), logs: y.logs.clone(), ret: y.ret.clone(), post: y.post.clone(), cpi: y.cpi.clone() }; } }
        // Deposit no longer writes the old copy of its slot (slot / 16, u32 at byte 4 of the receipt): exactly that, nothing else
        if env("H_8", 0) > 0 && is_ins() && c.ix.program_id == self.prog && op0_ == Some(1) && x.err.is_none() && y.err.is_none() { if let Some(k) = c.ix.accounts.get(1).map(|m| m.pubkey) { if let (Some(p), Some(q)) = (x.post.get_mut(&k), y.post.get(&k)) { if p.1.len() == 136 { if p.1[4..8] != ((c.slot >> 4) as u32).to_le_bytes() || q.1[4..8] != [0; 4] { why0.push("bytes 4 to 7 of the receipt".into()); } p.1[4..8].fill(0); } } } }
        if env("H_11", 0) > 0 && env("H_NOJ", 0) == 0 && !self.plain { why0.extend(judge11(c, &self.a, self.prog, &mut x, &mut y, &mut self.ch)); }
        if env("H_9", 0) > 0 { why0.extend(judge9(c, self.prog, &mut x, &mut y, &mut self.ch)); }
        if env("H_8", 0) > 0 && !self.plain { let (r, w) = judge8(c, &self.a, self.prog, &x, &y); why0.extend(w); if let Some(r) = r { *self.ch.entry(r).or_default() += 1; cu342 = Some((x.cu, x.err.clone())); x = Out { err: y.err.clone(), cu: y.cu, calls: x.calls.clone(), logs: y.logs.clone(), ret: y.ret.clone(), post: y.post.clone(), cpi: y.cpi.clone() }; } }
        let _ = &cu342;
        let tw = if self.plain || is_vault() || env("H_EXPECT", 1) == 0 { None } else { twin(c, self.prog) };
        let z = match &tw { None => None, Some(t) => { for (k, acc) in &t.accs { self.a.set_account(*k, acc.clone()).unwrap(); } Some(self.sim(&self.a, t, false)) } };
        self.n += 1; *self.groups.entry(group.into()).or_default() += 1;
        let calls = x.calls.clone(); let tag = x.err.clone().unwrap_or("OK".into());
        // a changed opcode byte runs another op: its CU must not be counted under this one
        let op = c.ix.data.first().cloned(); let base = *self.op0.get_or_insert(op); let tag = if op == base { tag } else { format!("other op: {tag}") }; let tag = if let Some((cu, e)) = &cu342 { x.cu = *cu; format!("changed on purpose: {} -> {}", short0(e), short0(&y.err)) } else { tag };
        if tag.contains("FailedToComplete") || tag.contains("ComputationalBudget") || tag.contains("AccessViolation") { self.abort += 1; if self.aborts.len() < 3 { self.aborts.push(format!("{group}/{id}: {tag} {:?}", x.logs.iter().rev().take(2).collect::<Vec<_>>())); } }
        let mut why = why0;
        let chg = x.err != y.err || x.post != y.post || x.cpi != y.cpi || x.ret != y.ret;
        let short = |e: &Option<String>| e.as_ref().map(|e| e.replace("InstructionError(", "").replace("Custom(", "").replace(")", "")).unwrap_or("OK".into());
        self.last = (if env("H_LAM", 0) > 0 { orig } else { x.err.clone() }, y.err.clone()); if self.want { self.post = if x.err.is_none() { Some(x.post.clone()) } else { None }; }
        if chg { self.nchg += 1; }
        if let Some(t) = &self.tag { *self.ch.entry(format!("{t}: {} -> {}", short(&x.err), short(&y.err))).or_default() += 1; }
        else if tw.is_some() { *self.ch.entry(format!("meets the condition [{}]: {} -> {}", if group == "base" { "base" } else { "faults" }, short(&x.err), short(&y.err))).or_default() += 1; }
        if !self.plain && !is_vault() && env("H_EXPECT", 1) != 0 { why.extend(invariants(c, self.prog, &y)); }  // in a sequence the other instructions move lamports too
        let plain = (x.cu, tag.clone()); let same = tw.is_none();
        let mut x = z.unwrap_or(x);
        // the twin differs from the case in the changed accounts themselves: these must be untouched by B
        if let Some(t) = &tw { for (i, (k, acc)) in c.accs.iter().enumerate() { if t.accs[i].1 != *acc { let p = y.post.remove(k); x.post.remove(k);
            if let Some(p) = p { if (p.0, &p.1, p.2, p.3) != (acc.lamports, &acc.data, acc.owner, acc.executable) { why.push("B changed the account that decides the case".into()); } } } } }
        if x.err != y.err { why.push(format!("err {:?} vs {:?}", x.err, y.err)); }
        if x.cpi != y.cpi { why.push("CPI accounts or data".into()); }
        if x.logs != y.logs { why.push("logs".into()); }
        if x.ret != y.ret { why.push("return data".into()); }
        if x.post != y.post { why.push(format!("account state {}", x.post.iter().filter(|(k, v)| y.post.get(k) != Some(v)).map(|(k, v)| format!("{k}: {:?} / {:?}", (v.0, v.1.len(), v.2, v.1.iter().take(8).collect::<Vec<_>>()), y.post.get(k).map(|v| (v.0, v.1.len(), v.2, v.1.iter().take(8).collect::<Vec<_>>())))).collect::<Vec<_>>().join(", "))); }
        if (x.cu < 0) != (y.cu < 0) { why.push("program not reached on one side".into()); }
        if !why.is_empty() && env("H_STOP", 0) > 0 { use std::io::Write; let _ = writeln!(std::io::stderr(), "NOTICED {group}/{id}: {}", why.join("; ")); std::process::exit(7); }
        if !why.is_empty() { self.nbad += 1; if self.bad.len() < 10 { self.bad.push(format!("{group}/{id}: {}", why.join("; "))); } }
        let (xcu, tag) = plain; let tag = if same { tag } else { format!("changed on purpose: {tag} -> {}", short(&y.err)) };
        if xcu >= 0 && y.cu >= 0 {
            self.reached += 1; let d = y.cu - xcu; let s = self.stats.entry(tag).or_default();
            if s.n == 0 { s.lo = d; s.hi = d; } s.n += 1; s.lo = s.lo.min(d); s.hi = s.hi.max(d); s.sum += d; s.cua += xcu;
        }
        (self.last.0.clone(), y.cu, calls)
    }
    fn save(&self, label: &str, kind: &str) {
        let q = |s: &str| format!("{s:?}");
        let st: Vec<String> = self.stats.iter().map(|(t, s)| format!("{}:[{},{},{},{},{}]", q(t), s.n, s.lo, s.hi, s.sum, s.cua)).collect();
        let gr: Vec<String> = self.groups.iter().map(|(t, s)| format!("{}:{s}", q(t))).collect();
        let bad: Vec<String> = self.bad.iter().map(|x| q(&x.replace("\\", "/").replace('"', "'"))).collect();
        let ab: Vec<String> = self.aborts.iter().map(|x| q(&x.replace("\\", "/").replace('"', "'"))).collect();
        let l = format!("{{\"label\":{},\"kind\":\"{kind}\",\"test\":{},\"n\":{},\"nbad\":{},\"reached\":{},\"abort\":{},\"stats\":{{{}}},\"groups\":{{{}}},\"bad\":[{}],\"aborts\":[{}],\"nchg\":{},\"ch\":{{{}}}}}\n",
            q(label), q(std::thread::current().name().unwrap_or("?")), self.n, self.nbad, self.reached, self.abort, st.join(","), gr.join(","), bad.join(","), ab.join(","), self.nchg, self.ch.iter().map(|(t, s)| format!("{}:{s}", q(t))).collect::<Vec<_>>().join(","));
        static L: Mutex<()> = Mutex::new(()); let _g = L.lock().unwrap();
        std::fs::OpenOptions::new().create(true).append(true).open(std::env::var("DIFF_OUT").unwrap()).unwrap().write_all(l.as_bytes()).unwrap();
    }
}
fn put(d: &mut [u8], o: usize, v: &[u8]) { d[o..o + v.len()].copy_from_slice(v) }
fn is_vault() -> bool { std::env::var("H_PROG").map(|x| x == "percolator_vault.so").unwrap_or(false) }
/// the case for the old vault program, and, where a new check applies, a second one that the old program refuses at the spot of the new check, with the new code
fn vault_twin(c: &Case, prog: Address) -> (Case, Option<(Case, &'static str)>) {
    let mut t = c.clone(); let op = c.ix.data.first().cloned().unwrap_or(255);
    for (_, a) in &mut t.accs { if a.owner == prog { if a.data.len() == 320 { if op == 8 { let m = a.data[312..320].to_vec(); a.data[296..304].copy_from_slice(&m); } a.data.truncate(304); } else if a.data.len() == 304 { a.data.resize(320, 0); } } }
    if c.ix.program_id != prog { return (t, None); } let ac = |i: usize| c.ix.accounts.get(i).and_then(|m| c.accs.iter().position(|x| x.0 == m.pubkey)); let mut bad = None;
    if op == 2 { if let (Some(i), Some(m)) = (ac(1), c.ix.accounts.get(2)) { let d = &c.accs[i].1.data; if d.len() == 152 && d[..4] == *b"PVLR" && word(d, 88) != 0 && d[40..72] == *m.pubkey.as_ref() { let mut b = t.clone(); b.accs[i].1.data[40] ^= 1; bad = Some((b, "Custom(515)")); } } }
    if (op == 7 || op == 8) && c.ix.accounts.len() >= 5 { let ctx = c.ix.accounts[4].pubkey; if let (Some(v), Some(p)) = (ac(0), ac(1)) { let (vd, pd) = (&c.accs[v].1.data, &c.accs[p].1.data);
        if pd.len() == 976 && pd[112..144] != *ctx.as_ref() { if c.ix.accounts[..4].iter().all(|m| m.pubkey != ctx) { let mut b = t.clone(); let f = Address::new_from_array([0x77; 32]); b.ix.accounts[4].pubkey = f; b.accs.push((f, Account { lamports: 1_000_000, owner: Address::new_from_array([9; 32]), ..Default::default() })); bad = Some((b, "Custom(507)")); } }
        else if op == 7 && c.ix.accounts[4].is_writable { let mut b = t.clone(); b.ix.accounts[4].is_writable = false; let e = if !c.ix.accounts[0].is_writable { "InvalidAccountData" } else if vd.len() == 320 && word(vd, 312) != 0 { "Custom(515)" } else if vd.len() == 320 && word(vd, 304) >= 0xFFFF_FFFF { "Custom(502)" } else { "" }; if !e.is_empty() { bad = Some((b, e)); } } } }
    (t, bad)
}
fn is_amm() -> bool { std::env::var("H_PROG").map(|x| x == "oracle_amm_matcher.so").unwrap_or(false) }
fn is_gov() -> bool { std::env::var("H_PROG").map(|x| x == "governance_module.so").unwrap_or(false) }
/// positions in c.accs of the adapters an InitOracleAmm would bind
fn adapters(c: &Case) -> Vec<usize> { (0..c.ix.data.get(2).cloned().unwrap_or(0).min(8) as usize).filter_map(|i| c.ix.accounts.get(5 + 3 * i)).filter_map(|m| c.accs.iter().position(|x| x.0 == m.pubkey)).collect() }
fn tainted(d: &[u8]) -> bool { d.len() >= 296 && (word(d, 288) != 0 || d[7] & 8 != 0) }
fn twin(c: &Case, prog: Address) -> Option<Case> {
    if c.ix.program_id != prog { return None; }
    if is_amm() && c.ix.data.first() == Some(&0) {
        let v: Vec<usize> = adapters(c).into_iter().filter(|i| tainted(&c.accs[*i].1.data)).collect(); if v.is_empty() { return None; }
        let mut t = c.clone(); for i in v { t.accs[i].1.data[7] |= 1; } return Some(t);
    }
    if is_gov() && c.ix.data.first() == Some(&8) && c.ix.accounts.len() >= 4 {
        let i = c.accs.iter().position(|x| x.0 == c.ix.accounts[1].pubkey)?; if c.accs[i].1.owner == prog || c.accs[i].1 == Account::default() { return None; }
        let mut t = c.clone(); t.accs[i].1 = Account::default(); return Some(t);
    } None
}
/// what must hold for B alone
fn invariants(c: &Case, prog: Address, y: &Out) -> Vec<String> {
    let mut v = vec![]; if y.err.is_some() || c.ix.program_id != prog { return v; }
    if is_amm() && c.ix.data.first() == Some(&0) && adapters(c).iter().any(|i| tainted(&c.accs[*i].1.data)) { v.push("INVARIANT: B bound an EWMA or hybrid adapter".into()); }
    if is_gov() && c.ix.data.first() == Some(&8) {
        let (r, p, w, t) = (c.ix.accounts[0].pubkey, c.ix.accounts[1].pubkey, &c.ix.accounts[2], c.ix.accounts[3].pubkey);
        let acc = |k: &Address| c.accs.iter().find(|x| x.0 == *k).map(|x| x.1.clone()).unwrap_or_default();
        if !w.is_signer { v.push("INVARIANT: closed without the voter's signature".into()); }
        if acc(&r).data.get(48..80) != Some(w.pubkey.as_ref()) { v.push("INVARIANT: the signer is not the record's voter".into()); }
        let post = |k: &Address| y.post.get(k).map(|x| x.0).unwrap_or(0);
        if post(&r) != 0 || post(&t) != acc(&t).lamports + acc(&r).lamports { v.push("INVARIANT: rent did not go in full to the named destination".into()); }
        for (k, a) in &c.accs { if *k == r || *k == t { continue; } if let Some(q) = y.post.get(k) { if (q.0, &q.1, q.2) != (a.lamports, &a.data, a.owner) { v.push("INVARIANT: another account changed".into()); } } }
        let pa = acc(&p); if pa.owner == prog && pa.data.len() == 144 && pa.data[..4] == *b"GVRP" && pa.data[8..48] == acc(&r).data[8..48] && c.slot < word(&pa.data, 120) { v.push("INVARIANT: closed while the vote is open".into()); }
    } v
}
/// Oracle AMM Init with `n` markets, made from one with a single market
fn more_markets(c: &Case, n: usize) -> Option<Case> {
    let at = |k: &Address| c.accs.iter().position(|x| x.0 == *k); if c.ix.data[2] != 1 || c.ix.accounts.len() != 6 { return None; }
    let (f, m, a) = (at(&c.ix.accounts[3].pubkey)?, at(&c.ix.accounts[4].pubkey)?, at(&c.ix.accounts[5].pubkey)?);
    let mut x = c.clone(); let tail = c.ix.data[144..].to_vec(); x.ix.data.truncate(144); x.ix.data[2] = n as u8;
    for i in 1..n { let k = |b: u8| Address::new_from_array([b + i as u8; 32]); let (fk, mk, ak) = (k(0x20), k(0x30), k(0x40)); let (_, _) = (f, m);
        let owner = c.accs[a].1.owner; let (pda, bump) = Address::find_program_address(&[b"orac", ak.as_ref()], &owner);
        let mut acc = [c.accs[f].1.clone(), c.accs[m].1.clone(), c.accs[a].1.clone()]; let id = word(&acc[1].data, 8) + 1000 * i as u64;
        put(&mut acc[1].data, 8, &u(id)); put(&mut acc[1].data, MKT_ORACLE_AUTH, pda.as_ref()); acc[2].data[4] = bump; put(&mut acc[2].data, 40, mk.as_ref()); put(&mut acc[2].data, 72, fk.as_ref());
        for (k, y) in [fk, mk, ak].into_iter().zip(acc) { x.accs.push((k, y)); x.ix.accounts.push(AccountMeta::new_readonly(k, false)); }
        let mut desc = c.ix.data[64..144].to_vec(); put(&mut desc, 8, &u(id)); x.ix.data.extend(desc); }
    x.ix.data.extend(tail); Some(x)
}
/// Oracle AMM Init: every combination of EWMA alpha, hybrid flag, ewmaMaxDevBps, other flags and size, in every subset of the markets; then every fault on four such cases
fn amm_matrix(d: &mut Diff, c0: &Case, pairs: bool) {
    let mut clean = c0.clone(); let ad = adapters(c0); if ad.is_empty() { return; } for a in &ad { let x = &mut clean.accs[*a].1.data; if x.len() < 312 { return; } x[7] &= 0xf6; x[288..296].fill(0); }
    let n = ad.len();
    for set in 1u32..(1 << n) { for alpha in [0u64, 1, 5000, 0x100, 1 << 32, 1 << 63, u64::MAX] { for fl in (0u8..16).chain([0x10, 0x80, 0xf7, 0xff]) { for dev in [0u64, 1, 300, u64::MAX] { for size in [312usize, 328] { for pin in [false, true] {
        if pin && fl & 2 == 0 { continue; }
        let mut x = clean.clone();
        for (i, a) in ad.iter().enumerate() { if set >> i & 1 == 0 { continue; } let y = &mut x.accs[*a].1.data; y.resize(size, 0); y[7] = fl; put(y, 288, &u(alpha)); put(y, 304, &u(dev));
            let o = 64 + 80 * i; x.ix.data[o + 1] = pin as u8; if pin { let id = y[160..192].to_vec(); put(&mut x.ix.data, o + 48, &id); } }
        d.tag = Some(format!("Init, {} alpha, {} hybrid flag, maxDev {}, flags {}{}", if alpha == 0 { "zero" } else { "nonzero" }, if fl & 8 == 0 { "no" } else { "with" }, if dev == 0 { "zero" } else { "nonzero" }, fl & 7, if pin { " (feed id pinned)" } else { "" }));
        d.run("matrix", &format!("set {set} alpha {alpha} flags {fl} dev {dev} size {size} pin {pin}"), &x);
    } } } } } }
    d.tag = None;
    let taints: Vec<(&str, usize, u64, u8)> = vec![("alpha", 0, 5000, 0), ("hybrid", 0, 0, 8), ("both+quote", 0, 1, 9), ("last market alpha", n - 1, 1, 0), ("last market hybrid", n - 1, 0, 8)];
    for (nm, i, alpha, fl) in taints { let mut x = clean.clone(); let y = &mut x.accs[ad[i]].1.data; y[7] |= fl; put(y, 288, &u(alpha));
        let only: Vec<usize> = (0..x.accs.len()).collect(); let (fs, mut g) = faults(&x, d.prog, &only, false);
        // faults right before and after the new check: adapter magic, bump, program, market, feed fields; market id, magic, oracle authority
        for a in &ad { for o in [0usize, 4, 5, 8, 40, 72, 128] { g.push(F::Xor(*a, o, 1)); } g.push(F::Put(*a, 7, vec![fl | 2])); }
        for j in 0..n { if let Some(m) = x.accs.iter().position(|q| q.0 == x.ix.accounts[4 + 3 * j].pubkey) { for o in [0usize, 8, MKT_ORACLE_AUTH, MKT_ORACLE_AUTH + 31] { g.push(F::Xor(m, o, 1)); } } g.push(F::IxPut(64 + 80 * j, vec![9])); g.push(F::IxPut(64 + 80 * j + 8, u(0))); if j > 0 { g.push(F::IxPut(64 + 80 * j + 8, x.ix.data[72..80].to_vec())); } }
        for (gr, f) in &fs { let mut z = x.clone(); apply(&mut z, f); d.run(&format!("fault on {nm}: {gr}"), &format!("{f:?}"), &z); }
        if pairs { for i in 0..g.len() { for j in i + 1..g.len() { let mut z = x.clone(); apply(&mut z, &g[i]); apply(&mut z, &g[j]); d.run(&format!("fault pair on {nm}"), &format!("{:?}+{:?}", g[i], g[j]), &z); } } } }
}
/// Governance CloseVoteRecord: every state of the proposal account x who signs, who is paid and which accounts are named; then every fault on three states
fn gov_matrix(d: &mut Diff, c0: &Case, pairs: bool) {
    let (rk, pk, vk) = (c0.ix.accounts[0].pubkey, c0.ix.accounts[1].pubkey, c0.ix.accounts[2].pubkey); let prog = d.prog;
    let Some(r) = c0.accs.iter().position(|x| x.0 == rk) else { return }; let rec = c0.accs[r].1.data.clone(); if rec.len() != 80 { return; }
    let mut c = c0.clone(); c.accs.retain(|x| x.0 != pk); c.accs.push((pk, Account::default())); let p = c.accs.len() - 1; let r = c.accs.iter().position(|x| x.0 == rk).unwrap();
    let (other, dest) = (Address::new_from_array([0x77; 32]), Address::new_from_array([0x78; 32])); let s = c.slot;
    c.accs.push((dest, Account { lamports: 1_000_000, ..Default::default() })); c.accs.push((other, Account { lamports: 5_000_000, ..Default::default() })); c.ix.accounts[3] = AccountMeta::new(dest, false); c.ix.accounts[2].is_signer = true;
    let live = |end: u64, id: u64, realm: u8, passed: u8| { let mut x = vec![0u8; 144]; put(&mut x, 0, b"GVRP"); x[4] = passed; put(&mut x, 8, &rec[8..40]); x[8] ^= realm; put(&mut x, 40, &u(word(&rec, 40) + id)); put(&mut x, 120, &u(end)); x };
    let mut dead = live(s + 50, 0, 0, 0); put(&mut dead, 0, &0x4441_4544u32.to_le_bytes()); let cut = |n: usize| { let mut x = live(s + 50, 0, 0, 0); x.resize(n, 0); x };
    let data: Vec<(&str, Vec<u8>)> = vec![("empty", vec![]), ("live, vote open", live(s + 50, 0, 0, 0)), ("live, last open slot", live(s + 1, 0, 0, 0)), ("live, end slot now", live(s, 0, 0, 0)), ("live, vote over", live(s.saturating_sub(1), 0, 0, 0)), ("live, vote open, passed", live(s + 50, 0, 0, 1)), ("live, other id", live(s + 50, 1, 0, 0)), ("live, other realm", live(s + 50, 0, 1, 0)),
        ("closed mark", dead), ("144 zero bytes", vec![0; 144]), ("144 bytes, other magic", vec![0x47; 144]), ("live bytes, size 143", cut(143)), ("live bytes, size 145", cut(145)), ("4 bytes", cut(4)), ("one byte", vec![1])];
    let owners: Vec<(&str, Address)> = vec![("system", Address::default()), ("other program", other), ("token program", TOKEN_PROGRAM_ID), ("governance", prog)];
    let mut st: Vec<(String, Account)> = vec![("purged".into(), Account::default())];
    for (on, o) in &owners { for (dn, x) in &data { for l in [1u64, 890_880, 1_893_120] { st.push((format!("owner {on}, {dn}"), Account { lamports: l, data: x.clone(), owner: *o, ..Default::default() })); } } }
    type M = fn(&mut Case, usize, Address, Address);
    let mods: Vec<(&str, M)> = vec![("as is", |_, _, _, _| {}), ("voter does not sign", |c, _, _, _| c.ix.accounts[2].is_signer = false), ("paid to the voter", |c, _, _, _| { let k = c.ix.accounts[2].pubkey; c.ix.accounts[3].pubkey = k; }),
        ("paid to the voter, all writable", |c, _, _, _| { let k = c.ix.accounts[2].pubkey; c.ix.accounts[3].pubkey = k; c.ix.accounts[2].is_writable = true; }),
        ("paid to the record", |c, _, _, _| { let k = c.ix.accounts[0].pubkey; c.ix.accounts[3].pubkey = k; }), ("paid to the proposal", |c, _, _, _| { let k = c.ix.accounts[1].pubkey; c.ix.accounts[3].pubkey = k; }), ("destination read-only", |c, _, _, _| c.ix.accounts[3].is_writable = false),
        ("another signer as voter", |c, _, o, _| c.ix.accounts[2].pubkey = o), ("another signer as voter, voter present unsigned", |c, _, o, _| { let k = c.ix.accounts[2].pubkey; c.ix.accounts[2].pubkey = o; c.ix.accounts.push(AccountMeta::new_readonly(k, false)); }),
        ("record names another voter", |c, r, o, _| put(&mut c.accs[r].1.data, 48, o.as_ref())), ("another signer, record names him", |c, r, o, _| { c.ix.accounts[2].pubkey = o; put(&mut c.accs[r].1.data, 48, o.as_ref()) }),
        ("another account as proposal", |c, _, o, _| c.ix.accounts[1].pubkey = o), ("the program as proposal", |c, _, _, g| c.ix.accounts[1].pubkey = g), ("record owned by another program", |c, r, o, _| c.accs[r].1.owner = o), ("record already closed", |c, r, _, _| put(&mut c.accs[r].1.data, 0, &0x4441_4544u32.to_le_bytes())),
        ("record read-only", |c, _, _, _| c.ix.accounts[0].is_writable = false), ("proposal writable", |c, _, _, _| c.ix.accounts[1].is_writable = true), ("proposal signs", |c, _, _, _| c.ix.accounts[1].is_signer = true), ("not voted", |c, r, _, _| c.accs[r].1.data[4] = 0), ("three accounts", |c, _, _, _| c.ix.accounts.truncate(3))];
    for (sn, a) in &st { for (mn, m) in &mods { let mut x = c.clone(); x.accs[p].1 = a.clone(); m(&mut x, r, other, prog); d.tag = Some(format!("Close, {mn}, {sn}")); d.run("matrix", &format!("{sn} {} / {mn}", a.lamports), &x); } }
    d.tag = None;
    for (nm, a) in [("purged", Account::default()), ("dusted", Account { lamports: 890_880, ..Default::default() }), ("other program, live bytes", Account { lamports: 1_893_120, data: live(s + 50, 0, 0, 0), owner: other, ..Default::default() }), ("governance, vote open", Account { lamports: 1_893_120, data: live(s + 50, 0, 0, 0), owner: prog, ..Default::default() })] {
        let mut x = c.clone(); x.accs[p].1 = a; let only: Vec<usize> = (0..x.accs.len()).collect(); let (fs, g) = faults(&x, prog, &only, true);
        for (gr, f) in &fs { let mut z = x.clone(); apply(&mut z, f); d.run(&format!("fault on {nm}: {gr}"), &format!("{f:?}"), &z); }
        if pairs { for i in 0..g.len() { for j in i + 1..g.len() { let mut z = x.clone(); apply(&mut z, &g[i]); apply(&mut z, &g[j]); d.run(&format!("fault pair on {nm}"), &format!("{:?}+{:?}", g[i], g[j]), &z); } } } }
    let _ = vk;
}
/// Governance: which error wins. Every pair of faults, among them every duplicate account, a changed byte in every word of every account, owner, size, signer, writable and argument faults
fn gov_order(d: &mut Diff, c0: &Case) {
    let mut v = vec![("as made", c0.clone())]; let op = c0.ix.data[0]; let at = |i: usize| c0.accs.iter().position(|x| x.0 == c0.ix.accounts[i].pubkey);
    if op == 1 { if let Some(e) = at(1) { let mut x = c0.clone(); let y = &mut x.accs[e].1.data; y.fill(0); y[..4].copy_from_slice(&ESC); put(y, 8, c0.ix.accounts[0].pubkey.as_ref()); put(y, 40, c0.ix.accounts[2].pubkey.as_ref()); put(y, 72, &u(7)); put(y, 80, &u(9)); x.ix.accounts[1].is_signer = false; v.push(("escrow in use", x));
        let mut x = c0.clone(); x.accs[e].1.data.fill(0); x.ix.accounts[1].is_signer = true; v.push(("escrow fresh", x)); } }
    if op == 4 { if let (Some(p), Some(e)) = (at(0), at(2)) { let mk = |id: u64, voted: u8| { let mut x = c0.clone(); let prop = c0.accs[p].1.data.clone(); let y = &mut x.accs[e].1.data; y.fill(0); y[..4].copy_from_slice(b"GVVT"); y[4] = voted; put(y, 8, &prop[8..40]); put(y, 40, &u(word(&prop, 40) + id)); put(y, 48, c0.ix.accounts[3].pubkey.as_ref()); x };
        v.push(("record of another proposal", mk(1, 1))); v.push(("record not voted", mk(0, 0))); } }
    for (nm, c) in v {
        let (e, _, _) = d.run("base", nm, &c); assert!(e.is_none(), "order base op {op} {nm}: {e:?}"); let all: Vec<usize> = (0..c.accs.len()).collect(); let (fs, mut g) = faults(&c, d.prog, &all, true); let n = c.ix.accounts.len();
        for i in 0..n { for j in 0..n { if i != j && j != (i + 1) % n { g.push(F::Key(i, c.ix.accounts[j].pubkey)); } } }
        for a in 0..c.accs.len() { for o in (0..c.accs[a].1.data.len()).step_by(4) { let f = F::Xor(a, o, 1); if !g.iter().any(|x| format!("{x:?}") == format!("{f:?}")) { g.push(f); } } g.push(F::Len(a, c.accs[a].1.data.len() + 8)); g.push(F::Owner(a, d.prog)); g.push(F::Owner(a, Address::default())); }
        for q in 1..c.ix.data.len().min(12) { g.push(F::IxPut(q, vec![0])); } g.push(F::Slot(c.slot.saturating_sub(1)));
        for (gr, f) in &fs { let mut z = c.clone(); apply(&mut z, f); d.run(gr, &format!("{nm}: {f:?}"), &z); }
        for i in 0..g.len() { for j in i + 1..g.len() { let mut z = c.clone(); apply(&mut z, &g[i]); apply(&mut z, &g[j]); d.run("fault pair (order)", &format!("{nm}: {:?}+{:?}", g[i], g[j]), &z); } }
    }
}
/// Reward: which error wins. All pairs of: every duplicate placement, foreign / missing accounts, every shorter account list, owner, odd sizes, magic, signer, writable, short data
fn reward_order(d: &mut Diff, c: &Case) {
    let n = c.ix.accounts.len(); let mut g: Vec<F> = vec![]; let pool = [Address::new_from_array([7; 32]), d.prog];
    for i in 0..n { for j in 0..n { if i != j { g.push(F::Key(i, c.ix.accounts[j].pubkey)); } } for p in pool { g.push(F::Key(i, p)); } g.push(F::Cut(i)); if c.ix.accounts[i].is_signer { g.push(F::NoSign(i)); } if c.ix.accounts[i].is_writable { g.push(F::Ro(i)); } }
    for a in 0..c.accs.len() { let l = c.accs[a].1.data.len(); g.push(F::Owner(a, pool[0])); if l > 0 { g.extend([F::Len(a, l - 1), F::Len(a, l + 3), F::Len(a, 0), F::Xor(a, 0, 1)]); } }
    g.extend([F::IxLen(c.ix.data.len() - 1), F::IxLen(1), F::Extra]);
    for i in 0..g.len() { for j in i + 1..g.len() { let mut z = c.clone(); apply(&mut z, &g[i]); apply(&mut z, &g[j]); d.run("fault pair (order)", &format!("{:?}+{:?}", g[i], g[j]), &z); } }
}
/// Core: is `op` one of the ops in H_FOCUS (comma list) that get the deep treatment? All others get a light pass.
fn focus(op: i64) -> bool { std::env::var("H_FOCUS").map(|x| x.split(',').any(|o| o == op.to_string())).unwrap_or(true) }
/// Core, reusable: single faults in every byte of the first `heads` accounts and every pair of header faults: all duplicate placements, foreign accounts, list length, signer, writable, owner, size, magic, and the words `links` (account, offset, values)
fn open_legs(c: &Case, prog: Address) -> String { let mut v: Vec<usize> = c.accs.iter().filter(|x| x.1.owner == prog && x.1.data.len() == 976).map(|x| (0..8).filter(|i| x.1.data[LEG_HEADER + i * LEG_STRIDE] != 0).count()).collect(); v.sort(); format!("{v:?}") }
fn is107(e: &Option<String>) -> bool { e.as_ref().map(|e| e.contains("Custom(107)")).unwrap_or(false) }
fn short0(e: &Option<String>) -> String { e.as_ref().map(|e| e.replace("InstructionError(1, ", "").replace("Custom(", "").replace(")", "")).unwrap_or("OK".into()) }
/// #342 recomputed from the account bytes. Returns per portfolio (short of IM without credit, credit). `get`: the state after the trade
fn im342(d: &[u8], get: &dyn Fn(&[u8]) -> Option<Vec<u8>>, mid: u64, slot: u64) -> Option<(u64, u64, u64)> {
    let (cap, tim, lock) = (word(d, PFL342.0), word(d, PFL342.1), word(d, PFL342.2)); let eq = cap.checked_add(lock)?; if eq >= tim { return Some((eq, tim, 0)); } let mut cr = 0u64;
    for i in 0..8 { let o = 144 + 104 * i; let pnl = word(d, o + 64); if d[o] == 0 || pnl == 0 || word(d, o + 8) == mid { continue; } let m = get(&d[o + 16..o + 48])?; if m.len() != 464 { return None; }
        let (st, last, max) = (m[4], word(&m, 88), word(&m, 112)); let age = slot.saturating_sub(last); if st != 0 || age > max { continue; } let (r, p) = (word(&m, 176) as u128, word(&m, 192) as u128); if p == 0 { continue; } cr = cr.saturating_add(((pnl as u128).min(p) * r.min(p) / p) as u64); }
    Some((eq, tim, cr)) }
const PFL342: (usize, usize, usize) = (88, 104, 16);
/// x old, y new, z the new file with the last check of requireTradeIm switched off (its state is the state that check sees)
fn judge(c: &Case, x: &Out, y: &Out, z: &Out) -> (String, Vec<String>) {
    let (a, b, p) = (is107(&x.err), is107(&y.err), is107(&z.err)); let bad = |s: &str| (format!("NOT ALLOWED {s}"), vec![s.to_string()]);
    if !a { return if x.err != y.err { bad("a difference that does not start from 107") } else { ("same".into(), vec![]) }; }
    if p { return if b { ("107 from another check".into(), vec![]) } else { bad("the probe says 107") }; }
    if z.err.is_some() { return if y.err == z.err { ("sibling market missing or bad".into(), vec![]) } else if b { ("107 before the bad sibling".into(), vec![]) } else { bad("new error, but not the one of the probe") }; }
    // the final state is known: who had to pass, and does the formula cover him
    let acc = |i: usize| c.ix.accounts.get(i).map(|m| m.pubkey); let st = |k: &Address| -> Option<Vec<u8>> { z.post.get(k).map(|v| v.1.clone()).or_else(|| c.accs.iter().find(|a| a.0 == *k).map(|a| a.1.data.clone())) };
    let op = c.ix.data[0]; let mode = c.ix.data.get(if op == 11 { 1 } else { 2 }).cloned().unwrap_or(0); let k = if op == 11 { 1 } else { c.ix.data[1] as usize }; let exact = op == 11 && mode <= 3 || op == 23 && k == 1 && mode == 0;
    let (mkt, who): (_, Vec<usize>) = if op == 11 { (acc(1), if mode == 0 || mode > 3 { vec![2, 4] } else { vec![4] }) } else { (acc(6 + k - 1), vec![1, 3]) }; let Some(mid) = mkt.and_then(|m| st(&m)).map(|m| word(&m, 8)) else { return bad("no market") };
    let mut short = 0; let mut fail = 0; let mut txt = String::new();
    for w in who { let Some(pk) = acc(w) else { continue }; let Some(d) = st(&pk) else { continue }; if op == 23 && !exact { let before = c.accs.iter().find(|a| a.0 == pk).map(|a| word(&a.1.data, PFL342.1)).unwrap_or(0); if word(&d, PFL342.1) <= before { continue; } }
        match im342(&d, &|kk| st(&Address::new_from_array(kk.try_into().unwrap())), mid, c.slot) { None => return bad("the model cannot read the state"), Some((eq, tim, cr)) => { if eq < tim { short += 1; if eq.saturating_add(cr) < tim { fail += 1; } txt += &format!("[eq {eq} im {tim} credit {cr}]"); } } } }
    if y.err.is_none() { return if fail > 0 { bad(&format!("OK, but the formula does not cover {txt}")) } else if short == 0 && exact { bad("OK, but nobody was short") } else { (if exact { "covered".into() } else if short == 0 { "covered in an inner step".into() } else { "covered (final state)".into() }, vec![]) }; }
    if b { return if fail > 0 { ("not covered".into(), vec![]) } else if exact { bad(&format!("107, but the formula covers {txt}")) } else { ("107 in an inner step".into(), vec![]) }; }
    bad("another error than 107 without a bad sibling") }
/// #342: gains pending on other markets, planted around every edge of the formula
fn w32(c: &Case) -> usize { c.ix.accounts.len() }
fn fund378(d: &mut Diff, c: &Case) { let ix = |i: usize| c.ix.accounts.get(i).and_then(|m| c.accs.iter().position(|a| a.0 == m.pubkey)); let (Some(v), Some(r)) = (ix(0), ix(1)) else { return }; if c.accs[v].1.data.len() != 320 || c.accs[r].1.data.len() < 152 { return; }
    let m = u64::MAX; let lo = word(&c.accs[r].1.data, 0) & 0xFFFF_FFFF;
    for ep in [0u64, 1, 2, 7, 0xFFFF_FFFF, 1 << 32, (1 << 32) + 1, m] { for st in [0u64, 1, 2, 6, 7, 8, 0xFFFF_FFFF] { for pe in [0u64, 1, 2, 1000, m / 2, m] { for ar in [0u64, 1, pe.saturating_sub(1), pe, pe.saturating_add(1), pe.saturating_mul(2), m] { for tp in [ar.max(pe), pe, pe.saturating_sub(1)] {
        if (ep > 7 || st > 8) && (tp != ar.max(pe) || pe == 2) { continue; }
        let mut x = c.clone(); let (vd, sh) = (&mut x.accs[v].1.data, pe.max(word(&c.accs[r].1.data, 72))); put(vd, 296, &u(tp)); put(vd, 304, &u(ep)); put(vd, 312, &u(ar)); let rd = &mut x.accs[r].1.data; put(rd, 0, &u(lo | st << 32)); put(rd, 72, &u(sh)); put(rd, 88, &u(pe)); d.run("planted", &format!("ep {ep} st {st} pe {pe} ar {ar} tp {tp}"), &x); } } } } } }
fn fund342(d: &mut Diff, c: &Case) {
    let op = c.ix.data[0]; let slot = c.slot; let pos = |k: &Address| c.accs.iter().position(|x| x.0 == *k); let pfls: Vec<usize> = c.ix.accounts.iter().filter_map(|m| pos(&m.pubkey)).filter(|i| c.accs[*i].1.data.len() == 976 && c.accs[*i].1.owner == d.prog).collect(); let Some(mk) = c.ix.accounts.iter().filter_map(|m| pos(&m.pubkey)).find(|i| c.accs[*i].1.data.len() == 464 && c.accs[*i].1.owner == d.prog) else { return }; let mid = word(&c.accs[mk].1.data, 8);
    let mut seen = vec![]; for pf in pfls { if seen.contains(&pf) { continue; } seen.push(pf);
        // room between MM and IM of this portfolio, from a run with plenty of capital
        let mut rich = c.clone(); let c0 = word(&rich.accs[pf].1.data, PFL342.0); put(&mut rich.accs[pf].1.data, PFL342.0, &u(c0.max(1 << 45))); let pk = c.accs[pf].0; let probe = |d: &mut Diff, x: &Case| -> Option<Vec<u8>> { let mut p = d.p.take()?; for (k, a) in &x.accs { p.set_account(*k, a.clone()).unwrap(); } let mut clk: Clock = p.get_sysvar(); clk.slot = x.slot; clk.unix_timestamp = x.ts; p.set_sysvar(&clk); let o = d.sim(&p, x, false); d.p = Some(p); if o.err.is_some() { return None; } o.post.get(&pk).map(|v| v.1.clone()) };
        let post = probe(d, &rich); let room = post.as_ref().map(|p| word(p, PFL342.1).saturating_sub(word(p, PFL342.2))).unwrap_or(1_000_000).max(10); let r = room; let mx = u64::MAX;
        let tup: Vec<(u64, u64, u64)> = vec![(r, r, r), (r, r - 1, r), (r + 7, r / 2, r + 7), (r.saturating_mul(2), r / 3, r.saturating_mul(3)), (r, r / 2, 0), (r.saturating_mul(5), r / 2, r), (r / 2, r.saturating_mul(10), r / 3), (1, 1, 1), (1, 1, 2), (3, 2, 7), (mx, mx, mx), (mx, r / 2, mx), (r, mx, mx), (r.saturating_mul(3), 0, r), (0, r, r), (r / 2, r / 4 + 1, r)];
        let free: Vec<usize> = (0..8).map(|i| 144 + 104 * i).filter(|o| c.accs[pf].1.data[*o] == 0).collect(); let sib: Vec<usize> = (0..8).map(|i| 144 + 104 * i).filter(|o| { let y = &c.accs[pf].1.data; y[*o] != 0 && word(y, o + 8) != mid }).collect();
        // (group, [(tuple, status, last oracle slot, what is wrong with the market)], order of the trailing accounts reversed)
        let ms = word(&c.accs[mk].1.data, 112); let mut plans: Vec<(String, Vec<((u64, u64, u64), u8, u64, &str)>, bool)> = vec![]; for (i, t) in tup.iter().enumerate() { plans.push((format!("one gain, tuple {i}"), vec![(*t, 0, slot, "")], false)); }
        for t in [0usize, 2, 5] { for st in [1u8, 2, 3, 255] { plans.push((format!("status {st}"), vec![(tup[t], st, slot, "")], false)); } for (n, l) in [("maxStaleness", slot.wrapping_sub(ms)), ("maxStaleness + 1", slot.wrapping_sub(ms).wrapping_sub(1)), ("one slot", slot.wrapping_sub(1)), ("in the future", slot + 5), ("never", 0)] { plans.push((format!("oracle age {n}"), vec![(tup[t], 0, l, "")], false)); } for b in ["missing", "owner", "size", "magic", "key"] { plans.push((format!("bad market: {b}"), vec![(tup[t], 0, slot, b)], false)); for fst in [true, false] { let mut v = vec![(tup[0], 0, slot, ""), (tup[t], 0, slot, b)]; if fst { v.reverse(); } plans.push((format!("covered by one leg, the other bad: {b}, bad first {fst}"), v, false)); } plans.push((format!("bad market without a gain: {b}"), vec![((0, r, r), 0, slot, b)], false)); } }
        for n in [2usize, 3, 4, 7] { for s in 0..4usize { let v: Vec<_> = (0..n).map(|j| (tup[[1, 2, 3, 15, 8, 9, 11][(j + s) % 7]], if s == 3 && j == 1 { 1 } else { 0 }, if s == 2 && j == 0 { slot.wrapping_sub(ms).wrapping_sub(1) } else { slot }, "")).collect(); plans.push((format!("{n} gains"), v.clone(), false)); plans.push((format!("{n} gains, accounts reversed"), v, true)); } } plans.push(("sum above u64".into(), vec![(tup[10], 0, slot, ""), (tup[10], 0, slot, "")], false));
        for own in [false, true] { for spread in [0i64, 1, -1] { if spread != 0 && op != 11 { continue; } for (name, pl, rev) in &plans { if (own || spread != 0) && !(name.contains("tuple 0") || name.contains("tuple 2") || name.contains("missing") || name == "3 gains") { continue; }
            for place in ["new flat legs", "last slots", "legs that are there"] { let slots: Vec<usize> = match place { "new flat legs" => free.iter().skip(if (0..8).any(|i| { let y = &c.accs[pf].1.data; y[144 + 104 * i] != 0 && word(y, 152 + 104 * i) == mid }) { 0 } else { 1 }).cloned().collect(), "last slots" => { let mut f = free.clone(); if !(0..8).any(|i| { let y = &c.accs[pf].1.data; y[144 + 104 * i] != 0 && word(y, 152 + 104 * i) == mid }) && !f.is_empty() { f.remove(0); } f.reverse(); f } _ => sib.clone() }; if slots.len() < pl.len() || (place == "last slots" && pl.len() != 1) { continue; }
                let mut x = c.clone(); let mut tr = vec![]; let mut credit = 0u64;
                for (j, (t, st, last, bad)) in pl.iter().enumerate() { let o = slots[j]; let flat = place != "legs that are there"; let key = if flat { Address::new_from_array([0x90 + j as u8; 32]) } else { Address::new_from_array(c.accs[pf].1.data[o + 16..o + 48].try_into().unwrap()) }; let lid = if flat { mid + 5000 + j as u64 } else { word(&c.accs[pf].1.data, o + 8) };
                    let mut m = if flat { c.accs[mk].1.clone() } else { let Some(i) = pos(&key) else { continue }; c.accs[i].1.clone() }; put(&mut m.data, 8, &u(lid)); put(&mut m.data, 4, &[*st]); put(&mut m.data, 88, &u(*last)); put(&mut m.data, 176, &u(t.1)); put(&mut m.data, 192, &u(t.2)); if *st == 0 && slot.saturating_sub(*last) <= ms && t.2 > 0 { credit = credit.saturating_add((t.0.min(t.2) as u128 * t.1.min(t.2) as u128 / t.2 as u128) as u64); }
                    match *bad { "owner" => m.owner = Address::new_from_array([9; 32]), "size" => m.data.push(0), "magic" => m.data[0] ^= 1, _ => {} }
                    let y = &mut x.accs[pf].1.data; if flat { y[o..o + 104].fill(0); y[o] = 1; put(y, o + 8, &u(lid)); put(y, o + 16, key.as_ref()); } put(y, o + 64, &u(t.0)); if let Some(i) = x.accs.iter().position(|a| a.0 == key) { x.accs[i].1 = m; } else { x.accs.push((key, m)); } let k2 = if *bad == "key" { let k2 = Address::new_from_array([0xE0 + j as u8; 32]); let z = x.accs.iter().find(|a| a.0 == key).unwrap().1.clone(); x.accs.push((k2, z)); k2 } else { key }; if *bad == "missing" { if !flat { x.ix.accounts.retain(|a| a.pubkey != key); } } else if flat || *bad == "key" { if !flat { x.ix.accounts.retain(|a| a.pubkey != key); } tr.push(AccountMeta::new_readonly(k2, false)); } }
                if *rev { tr.reverse(); } x.ix.accounts.extend(tr);
                if own { let y = &mut x.accs[pf].1.data; if let Some(o) = (0..8).map(|i| 144 + 104 * i).find(|o| y[*o] != 0 && word(y, o + 8) == mid) { put(y, o + 64, &u(r)); } else { continue; } put(&mut x.accs[mk].1.data, 176, &u(r / 2)); put(&mut x.accs[mk].1.data, 192, &u(r)); put(&mut x.accs[mk].1.data, 6, &[0, 0]); }
                if spread != 0 { let p = word(&c.accs[mk].1.data, 80); x.ix.data.resize(18, 0); put(&mut x.ix.data, 10, &u((p as i64 + spread * (p / 5000).max(1) as i64) as u64)); }
                let g = format!("342 {}{}{}", name.split(", tuple").next().unwrap().split(": ").next().unwrap(), if own { ", own gain on the traded market" } else { "" }, if spread != 0 { ", with a spread" } else { "" });
                if op == 11 || op == 23 { let mut y = x.clone(); put(&mut y.accs[pf].1.data, PFL342.0, &u(1 << 45)); let caps: Vec<u64> = match probe(d, &y) { None => vec![c0, 0, 1 << 45], Some(p) => { let (cp, im, lk) = (word(&p, PFL342.0) as i128, word(&p, PFL342.1) as i128, word(&p, PFL342.2) as i128); let cost = (1i128 << 45) - cp; let mut v = vec![]; for w in [im - lk - credit as i128, im - lk, 0, (im - lk) / 2] { for e in [-1i128, 0, 1] { v.push((cost + w.max(0) + e).max(0) as u64); } } v.sort(); v.dedup(); v } };
                    for cp in caps { let mut z = x.clone(); put(&mut z.accs[pf].1.data, PFL342.0, &u(cp)); d.run(&g, &format!("{name} pfl {pf} {place} own {own} spread {spread} capital {cp}"), &z); } }
                else { // Ops 7 and 12: find the capital at which the answer changes, then test around it
                    let mut at = |d: &mut Diff, cp: u64| { let mut z = x.clone(); put(&mut z.accs[pf].1.data, PFL342.0, &u(cp)); d.run(&g, &format!("{name} pfl {pf} {place} own {own} capital {cp}"), &z); d.last.0.clone() }; let (mut lo, mut hi) = (0u64, 1u64 << 45); let (e0, e1) = (at(d, lo), at(d, hi)); at(d, c0); if e0 != e1 { while hi - lo > 1 { let m = lo + (hi - lo) / 2; if at(d, m) == e0 { lo = m; } else { hi = m; } } } } } } } } } }
/// Core Op 11 Trade: header checks in depth, then size, price, mode, instruction length, market state and leg positions
fn trade11(d: &mut Diff, c: &Case, pairs: bool) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let (Some(mk), Some(l), Some(s)) = (at(1), at(2), at(4)) else { return }; let q0 = word(&c.ix.data, 2); let p0 = if c.ix.data.len() >= 18 { word(&c.ix.data, 10) } else { word(&c.accs[mk].1.data, MKT_MARK_PRICE) }; let max = 1_000_000_000_000u64;
    let mut n = 0u32; let mut go = |d: &mut Diff, g: &str, id: String, x: &Case| { d.run(g, &id, x); let o = d.last.0.clone().map(|z| z.replace("InstructionError(1, ", "")).unwrap_or("OK".into()); *d.ch.entry(format!("trade {g}: {o}")).or_default() += 1; n += 1; };
    for m in 0..=255u8 { let mut x = c.clone(); x.ix.data[1] = m; go(d, "mode byte", format!("mode {m}"), &x); }
    for len in 0..=30usize { let mut x = c.clone(); x.ix.data.resize(len, 0); go(d, "trade data length", format!("{len}"), &x); }
    for m in [0u8, 1, 2, 3, 4, 5] { for q in [0, 1, 2, q0 / 2, q0.wrapping_sub(1), q0, q0.wrapping_add(1), q0.wrapping_mul(2), q0.wrapping_mul(50), 1 << 62, 1 << 63, u64::MAX, (q0 as i64).wrapping_neg() as u64] { for p in [None, Some(0), Some(1), Some(p0), Some(p0 + 1), Some(p0.saturating_sub(1)), Some(p0 / 2), Some(p0 * 2), Some(max - 1), Some(max), Some(max + 1), Some(u64::MAX)] { for w in 0..5 {
        let mut x = c.clone(); x.ix.data.truncate(1); x.ix.data.push(m); x.ix.data.extend_from_slice(&u(q)); if let Some(p) = p { x.ix.data.extend_from_slice(&u(p)); }
        match w { 0 => {} 1 => { let (a, b) = (x.ix.accounts[2].pubkey, x.ix.accounts[4].pubkey); x.ix.accounts[2].pubkey = b; x.ix.accounts[4].pubkey = a; let (a, b) = (x.ix.accounts[3].pubkey, x.ix.accounts[5].pubkey); x.ix.accounts[3].pubkey = b; x.ix.accounts[5].pubkey = a; } 2 => x.accs[mk].1.data[MKT_STATUS] = 1, 3 => x.accs[mk].1.data[MKT_STATUS] = 2, _ => x.slot += 1 }
        go(d, "trade matrix", format!("mode {m} qty {q} price {p:?} variant {w}"), &x);
    } } } }
    // the leg in each slot of each portfolio, other slots empty or open on another market
    let id = word(&c.accs[mk].1.data, 8); for (who, a) in [("long", l), ("short", s)] { let Some(o0) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| c.accs[a].1.data[*o] != 0 && word(&c.accs[a].1.data, o + 8) == id) else { continue }; let body = c.accs[a].1.data[o0..o0 + LEG_STRIDE].to_vec();
        for k in 0..8usize { for fill in 0..256u32 { let mut x = c.clone(); let y = &mut x.accs[a].1.data; for j in 0..8 { let o = LEG_HEADER + j * LEG_STRIDE; y[o..o + LEG_STRIDE].fill(0); if j == k { put(y, o, &body); } else if fill >> j & 1 == 1 { put(y, o, &body); put(y, o + 8, &u(id + 1)); } } go(d, "trade leg slot", format!("{who} slot {k} others {fill:08b}"), &x); } } }
    // 1 to 3 further legs on other markets, whose accounts are passed behind the six: all, none, reversed, one missing, stale, foreign, closed, duplicate
    for (who, a) in [("long", l), ("short", s)] { let Some(o0) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| c.accs[a].1.data[*o] != 0 && word(&c.accs[a].1.data, o + 8) == id) else { continue }; let mut body = c.accs[a].1.data[o0..o0 + LEG_STRIDE].to_vec(); put(&mut body, 88, &u(c.slot));
        for cnt in 1..=3usize { for how in ["all", "none", "reversed", "first missing", "last missing", "stale", "foreign owner", "closed", "twice", "main market first", "leg stale"] { for m in [0u8, 1, 4] { for q in [1, q0 / 2, q0, q0.wrapping_mul(2)] { for swap in [false, true] {
            let mut x = c.clone(); x.ix.data[1] = m; put(&mut x.ix.data, 2, &u(q)); if swap { let (g, h) = (x.ix.accounts[2].clone(), x.ix.accounts[3].clone()); x.ix.accounts[2] = x.ix.accounts[4].clone(); x.ix.accounts[3] = x.ix.accounts[5].clone(); x.ix.accounts[4] = g; x.ix.accounts[5] = h; } put(&mut x.accs[mk].1.data, 88, &u(c.slot));
            let free: Vec<usize> = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).filter(|o| x.accs[a].1.data[*o] == 0).take(cnt).collect(); let mut tr = vec![]; for (j, o) in free.iter().enumerate() { let key = Address::new_from_array([0x70 + j as u8; 32]); let mut mm = c.accs[mk].1.clone(); put(&mut mm.data, 8, &u(id + 1 + j as u64)); put(&mut mm.data, 88, &u(if how == "stale" { c.slot.wrapping_sub(1) } else { c.slot })); if how == "foreign owner" { mm.owner = Address::default(); } if how == "closed" { mm.data.clear(); mm.owner = Address::default(); }
                let y = &mut x.accs[a].1.data; put(y, *o, &body); put(y, o + 8, &u(id + 1 + j as u64)); put(y, o + 16, key.as_ref()); if how == "leg stale" { put(y, o + 88, &u(c.slot.wrapping_sub(1))); } x.accs.push((key, mm)); tr.push(AccountMeta::new_readonly(key, false)); }
            match how { "none" => tr.clear(), "reversed" => tr.reverse(), "first missing" => { tr.remove(0); } "last missing" => { tr.pop(); } "twice" => { let z = tr.clone(); tr.extend(z); } "main market first" => tr.insert(0, AccountMeta::new_readonly(c.ix.accounts[1].pubkey, false)), _ => {} } x.ix.accounts.truncate(6); x.ix.accounts.extend(tr);
            go(d, &format!("more markets {how}"), format!("{who} {cnt} mode {m} qty {q} swap {swap}"), &x); } } } } } }
    if !pairs { return; } let k = |a: usize, o: usize| { let v = c.accs[a].1.data[o..o + 32].to_vec(); let mut p = v.clone(); p[31] ^= 1; let mut q = v; q[0] ^= 1; vec![p, q, vec![0; 32]] };
    let links = vec![(1usize, 16usize, k(mk, 16)), (2, 24, k(l, 24)), (4, 24, k(s, 24)), (2, 56, k(l, 56)), (4, 56, k(s, 56)), (1, MKT_STATUS, vec![vec![1], vec![2], vec![4]])];
    core_header(d, c, &[0, 1, 2, 4], &links, "trade");
}
/// Limit matcher Op 3 Cancel: every slot, link, back link and active flag
fn limit_cancel(d: &mut Diff, c: &Case, bi: usize) {
    for s in 0..9usize { for la in [0u8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 127, 128, 255] { for lb in [0u8, 1, 2, 3, 4, 5, 6, 7, 8, 255] { for aa in [0u8, 1, 2] { for ab in [0u8, 1, 255] { let mut x = c.clone(); x.ix.data[1] = s as u8; let y = &mut x.accs[bi].1.data; for j in 0..8usize { let o = 256 + 80 * j; y[o] = ab; y[o + 4] = lb; for (z, b) in y[o + 5..o + 80].iter_mut().enumerate() { *b = (z as u8).wrapping_mul(7) ^ j as u8; } }
        if s < 8 { y[256 + 80 * s] = aa; y[260 + 80 * s] = la; } d.run("cancel matrix", &format!("slot {s} link {la} back {lb} active {aa}/{ab}"), &x); let o = d.last.0.clone().unwrap_or("OK".into()); *d.ch.entry(format!("cancel: {o}")).or_default() += 1; } } } } }
}
fn core_header(d: &mut Diff, c: &Case, heads: &[usize], links: &[(usize, usize, Vec<Vec<u8>>)], note: &str) {
    let n = c.ix.accounts.len(); let pool = [Address::new_from_array([7; 32]), Address::default(), d.prog]; let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let mut g: Vec<F> = vec![];
    for i in 0..n { for j in 0..n { if i != j { g.push(F::Key(i, c.ix.accounts[j].pubkey)); } } for p in pool { g.push(F::Key(i, p)); } g.extend([F::Cut(i), F::Ro(i), F::Sign(i)]); if c.ix.accounts[i].is_signer { g.push(F::NoSign(i)); } }
    for &i in heads.iter().filter(|i| **i < n) { let Some(a) = at(i) else { continue }; let l = c.accs[a].1.data.len(); g.extend([F::Owner(a, pool[0]), F::Owner(a, pool[1]), F::Len(a, 0), F::Len(a, l - 1), F::Len(a, l + 1), F::Len(a, l + 8), F::Len(a, 4)]); for o in 0..4 { g.push(F::Xor(a, o, 1)); } }
    for (i, o, vs) in links { if let Some(a) = at(*i) { for v in vs { g.push(F::Put(a, *o, v.clone())); } } }
    g.extend([F::Extra, F::IxLen(0), F::IxLen(c.ix.data.len() + 1), F::Slot(c.slot + 1_000_000), F::Slot(0)]);
    for &i in heads.iter().filter(|i| **i < n) { let Some(a) = at(i) else { continue }; for o in 0..c.accs[a].1.data.len() { for b in [1u8, 0x80] { let mut z = c.clone(); apply(&mut z, &F::Xor(a, o, b)); d.run("account byte", &format!("{note}: {i}/{o}/{b}"), &z); } } }
    for i in 0..g.len() { d.run("header fault", &format!("{note}: {:?}", g[i]), &{ let mut z = c.clone(); apply(&mut z, &g[i]); z }); for j in i + 1..g.len() { let mut z = c.clone(); apply(&mut z, &g[i]); apply(&mut z, &g[j]); d.run("header pair", &format!("{note}: {:?}+{:?}", g[i], g[j]), &z); } }
}
/// Core Op 13: every status byte, capital and mark prices that lead to a clear with and without a shortfall, positive and negative PnL, both sides, stale legs; then the header faults on the most different states
/// Core: one broken check at a time, counted by name
fn alone(d: &mut Diff, c: &Case, op: &str, list: Vec<(String, Vec<F>)>) { for (w, fs) in list { let mut x = c.clone(); for f in &fs { apply(&mut x, f); } d.run("one check broken", &format!("{op}: {w}"), &x); note(d, format!("one check, {op}: {w}")); } }
/// the checks on a portfolio or dex at list position `i`: owner, size, magic, and the 32-byte links (offset, name), every word of a link on its own
fn alone_acc(c: &Case, i: usize, who: &str, links: &[(usize, &str)], v: &mut Vec<(String, Vec<F>)>) {
    let Some(a) = c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey) else { return }; let l = c.accs[a].1.data.len(); let s = |t: String, f: F| (format!("{who} {t}"), vec![f]);
    v.push(s("read-only".into(), F::Ro(i))); for (t, k) in [("other", Address::new_from_array([7; 32])), ("system", Address::default())] { v.push(s(format!("owned by the {t} program"), F::Owner(a, k))); }
    for (t, n) in [("-1", l - 1), ("+1", l + 1), ("+8", l + 8), ("-8", l - 8), ("= 0", 0)] { v.push(s(format!("size {t}"), F::Len(a, n))); } for b in 0..4 { v.push(s("magic".into(), F::Xor(a, b, 1))); }
    for (o, n) in links { for b in 0..32 { v.push(s((*n).into(), F::Xor(a, o + b, 1))); } v.push(s(format!("{n} zero"), F::Put(a, *o, vec![0; 32]))); }
}
/// Op 2: every instruction length 0..=300 with six fillings of the optional part, on a clean and a dirty market account; all header faults at the lengths where a field begins to count
fn op2_lengths(d: &mut Diff, c: &Case) {
    let mk = c.accs.iter().position(|x| x.0 == c.ix.accounts[1].pubkey).unwrap(); let mut r = Rng(0x1234_5678_9abc_def1); let base = c.ix.data.clone();
    for dirty in [false, true] { for fill in 0..6usize { for l in 0..=300usize { let mut x = c.clone(); if dirty { for (i, b) in x.accs[mk].1.data.iter_mut().enumerate().skip(4) { *b = i as u8 | 1; } }
        // 0: the upstream bytes, then zeros; 1: then 0x11; 2: random keys, funding off; 3: all keys zero and no trade fee; 4: only one key zero in turn; 5: random bytes everywhere behind the fixed part
        let mut v = base.clone(); v.resize(300, if fill == 0 { 0 } else { 0x11 }); if fill > 1 { for b in &mut v[81..] { *b = (r.next() >> 9) as u8; } } if fill == 2 || fill == 3 || fill == 4 { v[113..123].fill(0); } if fill == 3 { v[81..113].fill(0); v[123..187].fill(0); v[33..41].fill(0); } if fill == 4 { let o = [81usize, 123, 155][l % 3]; v[o..o + 32].fill(0); v[33..41].fill(0); }
        v.truncate(l); x.ix.data = v; d.run("instruction length", &format!("dirty {dirty} filling {fill} length {l}"), &x); if d.last.0.is_none() { note(d, format!("op 2 length {}", match l { 0..=80 => "< 81", 81..=112 => "81..112", 113..=154 => "113..154", 155..=186 => "155..186", _ => ">= 187" })); } } } }
    for l in [81usize, 112, 113, 114, 122, 123, 125, 154, 155, 156, 186, 187, 188, 190] { let mut x = c.clone(); x.ix.data.resize(187, 0x22); x.ix.data[113..123].fill(0); if l < 113 { x.ix.data[33..41].fill(0); } x.ix.data.resize(l, 0x33); let (fs, g) = faults(&x, d.prog, &[0, 1, 2], false); for (gr, f) in &fs { let mut y = x.clone(); apply(&mut y, f); d.run(gr, &format!("length {l} {f:?}"), &y); } for i in 0..g.len() { for j in i + 1..g.len() { let mut y = x.clone(); apply(&mut y, &g[i]); apply(&mut y, &g[j]); d.run("fault pair", &format!("length {l} {:?}+{:?}", g[i], g[j]), &y); } } }
    let mut v = vec![("no signer flag on the oracle authority".to_string(), vec![F::NoSign(3)])]; alone_acc(c, 1, "market", &[], &mut v); alone_acc(c, 0, "dex", &[], &mut v); alone(d, c, "op 2", v);
}
/// Op 12, both modes, from a successful Mode 1 call: capital, locked margin, price move, amount, the taker's capital
fn op12_mode1(d: &mut Diff, c: &Case, deep: bool) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let (Some(mk), Some(pf), Some(lq)) = (at(1), at(2), at(7)) else { return }; let id = word(&c.accs[mk].1.data, 8);
    let Some(leg) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| c.accs[pf].1.data[*o] != 0 && word(&c.accs[pf].1.data, o + 8) == id) else { return };
    let mut v = vec![("taker's owner does not sign".to_string(), vec![F::NoSign(8)]), ("the same portfolio twice".into(), vec![F::Key(7, c.ix.accounts[2].pubkey)]), ("another owner account".into(), vec![F::Key(8, d.payer)]), ("the liquidated portfolio's owner field".into(), vec![F::Xor(pf, 56, 1)])]; alone_acc(c, 7, "taker portfolio", &[(24, "dex"), (56, "owner field")], &mut v); alone(d, c, "op 12 mode 1", v);
    let (cap, raw, ek, mm) = (word(&c.accs[pf].1.data, 88), word(&c.accs[pf].1.data, leg + 48), word(&c.accs[pf].1.data, leg + 56), word(&c.accs[pf].1.data, leg + 72)); let lc = word(&c.accs[lq].1.data, 88);
    for cp in [0u64, 1, mm / 4, mm / 2, mm - mm / 8, mm, mm + 1, 2 * mm, 20 * mm, cap] { for sh in [0i64, 1_000_000, -1_000_000, 50_000_000, -50_000_000, 1_000_000_000, -1_000_000_000, 20_000_000_000, -20_000_000_000, 1_000_000_000_000, -1_000_000_000_000] { for mode in [0u8, 1] { for q in [0u64, 1, raw / 2, raw - 1, raw] { for tk in [lc, 0, 1, mm, lc.saturating_mul(100)] { for sib in [false, true] { if sib && !deep { continue; }
        let mut x = c.clone(); x.ix.data = vec![12, mode]; x.ix.data.extend(u(q)); { let y = &mut x.accs[pf].1.data; put(y, 88, &u(cp)); put(y, leg + 56, &u(ek.wrapping_add(sh as u64))); if sib { put(y, leg + 96, &u(mm / 3)); put(y, 16, &u(mm / 3)); } } put(&mut x.accs[lq].1.data, 88, &u(tk)); if mode == 0 { x.ix.accounts.truncate(7); }
        d.run("op 12 states", &format!("capital {cp} entryK {sh:+} mode {mode} amount {q} taker {tk} locked {sib}"), &x); note(d, format!("op 12 states, mode {mode}")); } } } } } }
    // a second leg with a gain in a copy of the market (new key and id): the portfolio stays healthy, the taken leg gets worse (#366)
    if let Some(o2) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| c.accs[pf].1.data[*o] == 0) { let key = Address::new_from_array([0x71; 32]); let mut m2 = c.accs[mk].1.clone(); let mut leg2 = c.accs[pf].1.data[leg..leg + LEG_STRIDE].to_vec();
        // the taker's leg and the market as the call leaves them: refreshed, right margin
        { d.want = true; d.run("base", "second leg", c); d.want = false; if let Some(p) = d.post.take() { m2.data = p[&c.accs[mk].0].1.clone(); let y = &p[&c.accs[lq].0].1; if let Some(o) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| y[*o] != 0 && word(y, o + 8) == id) { leg2 = y[o..o + LEG_STRIDE].to_vec(); } } } put(&mut m2.data, 8, &u(5000)); put(&mut m2.data, 176, &u(1 << 40)); put(&mut m2.data, 192, &u(1 << 40)); put(&mut m2.data, 88, &u(c.slot));
        for gain in [0u64, mm / 2, 2 * mm, 100 * mm] { for cp in [0u64, 1, mm / 4, mm, 2 * mm] { for lk in [0u64, mm / 4, mm / 2, mm] { for st in 0..60i64 { for mode in [1u8, 0] { for q in [0u64, raw / 2] { let mut x = c.clone(); x.ix.data = vec![12, mode]; x.ix.data.extend(u(q)); let mut lg = leg2.clone(); put(&mut lg, 8, &u(5000)); put(&mut lg, 16, key.as_ref()); put(&mut lg, 64, &u(gain)); put(&mut lg, 88, &u(c.slot)); put(&mut lg, 96, &u(0));
            { let y = &mut x.accs[pf].1.data; put(y, o2, &lg); y[4] += 1; put(y, 88, &u(cp)); put(y, leg + 96, &u(lk)); put(y, 16, &u(lk)); put(y, leg + 56, &u((ek as i64).wrapping_add((st - 30) * (st - 30).abs() * 20_000_000_000) as u64)); } if mode == 0 { x.ix.accounts.truncate(7); } x.accs.push((key, m2.clone())); x.ix.accounts.push(AccountMeta::new_readonly(key, false));
            d.run("op 12 near-bankrupt leg", &format!("gain {gain} capital {cp} locked {lk} step {st} mode {mode} amount {q}"), &x); note(d, format!("op 12 with a second leg, its gain {} the margin, mode {mode}", if gain == 0 { "0,".into() } else { format!("{}/2 of", 2 * gain / mm) })); } } } } } } }
    if deep { let k = |o: usize| { let v = &c.accs[lq].1.data[o..o + 32]; let mut a = v.to_vec(); a[31] ^= 1; let mut b = v.to_vec(); b[0] ^= 1; vec![a, b, vec![0; 32]] }; core_header(d, c, &[7, 2], &[(7, 24, k(24)), (7, 56, k(56))], "mode 1"); }
}
/// Op 13: in each of the 8 slots, the open-leg check: market key (each word), side, rawBasis, and a good second copy in another slot
fn op13_open(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey).unwrap(); let (mk, pf) = (at(1), at(2)); let id = word(&c.accs[mk].1.data, 8); let Some(leg) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| c.accs[pf].1.data[*o] != 0 && word(&c.accs[pf].1.data, o + 8) == id) else { return }; let body = c.accs[pf].1.data[leg..leg + LEG_STRIDE].to_vec();
    // open interest against the raw total: the close price of the leg, up to its overflow
    let w = [0u64, 1, 4, 1_000_000, 999_983, 1 << 40, 1 << 62, u64::MAX]; for side in [1u8, 2] { for basis in w { for oi in w { for tot in w { for more in [0u64, 1] { let mut x = c.clone(); { let y = &mut x.accs[pf].1.data; y[leg + 1] = side; put(y, leg + 48, &u(basis)); } { let y = &mut x.accs[mk].1.data; for o in [208, 216] { put(y, o, &u(oi)); } for o in [224, 232] { put(y, o, &u(tot)); } let n = word(y, 288); put(y, 288, &u(if more == 1 { 1 } else { n })); }
        d.run("op 13 open interest", &format!("side {side} basis {basis} oi {oi} total {tot} last {more}"), &x); note(d, format!("op 13 basis {} total, {}", if basis > tot { ">" } else if basis == tot { "=" } else { "<" }, if tot > 0 && basis as u128 * oi as u128 / tot as u128 > u64::MAX as u128 { "size above 2^64" } else { "size fits" })); } } } } }
    for q in 0..8usize { for bad in 0..40usize { for side in [body[1], 0, 1, 2, 3, 255] { for raw in [word(&body, 48), 0, 1, u64::MAX] { for two in [None, Some((q + 1) % 8)] { for act in [1u8, 0, 2] { if act != 1 && (bad > 1 || two.is_some()) { continue; }
        let mut x = c.clone(); { let y = &mut x.accs[pf].1.data; for j in 0..8 { let o = LEG_HEADER + j * LEG_STRIDE; y[o..o + LEG_STRIDE].fill(0); if Some(j) == two { put(y, o, &body); } } let o = LEG_HEADER + q * LEG_STRIDE; put(y, o, &body); y[o] = act; y[o + 1] = side; put(y, o + 48, &u(raw)); if bad > 0 && bad <= 32 { y[o + 15 + bad] ^= 1; } if bad == 33 { y[o + 16..o + 48].fill(0); } if bad > 33 { put(y, o + 8, &u(id.wrapping_add([1, u64::MAX, 1 << 32, 1 << 56, 7, 0][bad - 34]))); } }
        d.run("op 13 open leg", &format!("slot {q} bad {bad} side {side} raw {raw} copy {two:?} active {act}"), &x); if two.is_none() && act == 1 { note(d, format!("op 13 slot {q}: {}", if bad > 33 && bad < 39 { "leg has another market id" } else if bad > 0 && bad < 39 { "leg has another market key" } else if side == 0 { "flat side" } else if raw == 0 { "rawBasis 0" } else if side > 2 { "side 3 or 255" } else { "open leg" })); } } } } } } }
}
/// Op 23: the 18 checks of the header one at a time (every byte of a link), k from 0 to 255 with short and exact data, and calls with up to 8 markets
fn op23_header(d: &mut Diff, c: &Case, deep: bool) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let Some(lp) = at(3) else { return }; let zero = Address::default(); let k0 = c.ix.data[1] as usize;
    let mut v = vec![("taker does not sign".to_string(), vec![F::NoSign(2)]), ("matcher context read-only".into(), vec![F::Ro(5)]), ("the same portfolio twice".into(), vec![F::Key(3, c.ix.accounts[1].pubkey)]), ("LP matcherCtx zero".into(), vec![F::Put(lp, 112, vec![0; 32])]), ("LP matcherCtx zero, zero-key account".into(), vec![F::Put(lp, 112, vec![0; 32]), F::Key(5, zero)]), ("zero-key account".into(), vec![F::Key(5, zero)]), ("another context account".into(), vec![F::Key(5, Address::new_from_array([7; 32]))])];
    for w in 0..4 { v.push(("LP matcherCtx with one word left".into(), vec![F::Put(lp, 112, { let mut z = vec![0; 32]; z[w * 8 + 7] = 1; z })])); }
    alone_acc(c, 0, "dex", &[], &mut v); alone_acc(c, 1, "taker portfolio", &[(24, "dex"), (56, "owner field")], &mut v); alone_acc(c, 3, "LP portfolio", &[(24, "dex"), (112, "matcherCtx")], &mut v); alone(d, c, "op 23", v);
    let prop = at(5).map(|a| c.accs[a].1.data.len()) == Some(272); if !deep && !(prop && take("e62 23 made", 1).is_some()) { return; }
    for k in 0..=255usize { for cut in [0usize, 1, 18] { for n in [c.ix.accounts.len(), 6, 6 + k.min(20), 5 + k.min(20)] { let mut x = c.clone(); x.ix.data[1] = k as u8; let one = c.ix.data[2..20].to_vec(); x.ix.data.truncate(2); for _ in 0..k.min(20) { x.ix.data.extend(&one); } let l = x.ix.data.len(); x.ix.data.truncate(l - cut.min(l - 2)); while x.ix.accounts.len() < n { x.ix.accounts.push(c.ix.accounts[6].clone()); } x.ix.accounts.truncate(n); d.run("op 23 k", &format!("k {k} cut {cut} accounts {n}"), &x); note(d, format!("op 23 k {}", match k { 0 => "0".into(), 1..=8 => format!("{k} (one market repeated)"), _ => "> 8".to_string() })); } } }
    // more markets: copies of the first one under new keys and ids
    let Some(m0) = at(6) else { return }; for k in 1..=8usize { let mut x = c.clone(); x.ix.data[1] = k as u8; let one = c.ix.data[2..20].to_vec(); x.ix.data.truncate(2); let tail: Vec<AccountMeta> = c.ix.accounts[6 + k0..].to_vec(); x.ix.accounts.truncate(6);
        for i in 0..k { x.ix.data.extend(&one); if i < k0 { x.ix.accounts.push(c.ix.accounts[6 + i].clone()); continue; } let key = Address::new_from_array([0x70 + i as u8; 32]); let mut a = c.accs[m0].1.clone(); put(&mut a.data, 8, &u(5000 + i as u64)); x.accs.push((key, a)); x.ix.accounts.push(AccountMeta::new(key, false)); } x.ix.accounts.extend(tail);
        if let Some(cx) = x.accs.iter().position(|a| a.0 == c.ix.accounts[5].pubkey) { if x.accs[cx].1.data.len() == 272 { let y = &mut x.accs[cx].1.data; y[201] = k as u8; put(y, 208, &u(word(&c.accs[m0].1.data, 8))); for i in k0..k { put(y, 208 + 8 * i, &u(5000 + i as u64)); } } } for i in 0..k { let o = 2 + 18 * i; let q = word(&x.ix.data, o + 2); put(&mut x.ix.data, o + 2, &u((q / k as u64).max(1))); }
        d.run("op 23 made markets", &format!("k {k}"), &x); if env("H_LOG23", 0) > 0 { let o = d.sim(&d.a, &x, false); eprintln!("L23 k {k} {:?} ix {:?} prop {prop} cpi {:?}\n{}", o.err, x.ix.data, o.cpi.iter().map(|z| z.4.clone()).collect::<Vec<_>>(), o.logs.join("\n")); } note(d, format!("op 23 with {k} different markets")); let mut v = vec![("taker does not sign".to_string(), vec![F::NoSign(2)])]; alone_acc(&x, 0, "dex", &[], &mut v); alone_acc(&x, 1, "taker portfolio", &[(24, "dex"), (56, "owner field")], &mut v); alone_acc(&x, 3, "LP portfolio", &[(24, "dex"), (112, "matcherCtx")], &mut v); alone(d, &x, "op 23", v); }
    let kk = |a: usize, o: usize| { let v = &c.accs[at(a).unwrap()].1.data[o..o + 32]; let mut a = v.to_vec(); a[31] ^= 1; vec![a, vec![0; 32]] }; core_header(d, c, &[0, 1, 3], &[(1, 24, kk(1, 24)), (1, 56, kk(1, 56)), (3, 24, kk(3, 24)), (3, 112, kk(3, 112))], "op 23");
}
/// for Insurance the caps count per pool kind and per "has a delay"
fn ins_sort(name: &str, c: &Case) -> String { if name != "insurance_module.so" || c.ix.data.first() == Some(&0) { return String::new(); } c.accs.iter().find(|a| c.ix.accounts.first().is_some_and(|m| m.pubkey == a.0) && a.1.data.len() == 168).map(|a| format!("{}{}", a.1.data[5], word(&a.1.data, 152) > 0)).unwrap_or_default() }
/// Insurance Ops 0, 1, 2: each requirement broken alone, by name
fn ins_alone(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let op = c.ix.data[0]; let seven = Address::new_from_array([7; 32]); let mut v: Vec<(String, Vec<F>)> = vec![];
    let names: [&str; 10] = if op == 0 { ["pool", "payer", "market", "dex", "mint", "Core", "System program", "8", "9", "10"] } else { ["pool", "receipt", "owner", "dex", "market", "token account", "mint", "vault", "token program", "Core"] };
    for i in 0..c.ix.accounts.len().min(10) { let w = names[i]; v.push((format!("{w} read-only"), vec![F::Ro(i)])); v.push((format!("{w} without signature"), vec![F::NoSign(i)])); v.push((format!("{w} signs"), vec![F::Sign(i)])); v.push((format!("{w}: another key"), vec![F::Key(i, seven)])); if let Some(a) = at(i) { let l = c.accs[a].1.data.len(); v.push((format!("{w}: another owner"), vec![F::Owner(a, seven)])); if l > 0 { for (t, n) in [("-1", l - 1), ("+1", l + 1), ("-8", l.saturating_sub(8)), ("+8", l + 8), ("0", 0)] { v.push((format!("{w}: size {t}"), vec![F::Len(a, n)])); } for b in 0..4 { v.push((format!("{w}: magic"), vec![F::Xor(a, b, 1)])); } } else { v.push((format!("{w}: size 1"), vec![F::Len(a, 1)])); } } }
    if op > 0 { let (p, r, m) = (at(0).unwrap(), at(1).unwrap(), at(4).unwrap()); for (o, n) in [(24usize, "Core"), (56, "dex"), (88, "market"), (120, "mint")] { for b in 0..32 { v.push((format!("pool's {n} key"), vec![F::Xor(p, o + b, 1)])); } } for b in 0..32 { v.push(("receipt's pool key".into(), vec![F::Xor(r, 16 + b, 1)])); v.push(("receipt's owner key".into(), vec![F::Xor(r, 48 + b, 1)])); } for b in 0..8 { v.push(("pool's market id".into(), vec![F::Xor(p, 160 + b, 1)])); v.push(("market's id".into(), vec![F::Xor(m, 8 + b, 1)])); } for s in [1u8, 2, 3, 255] { v.push((format!("market status {s}"), vec![F::Put(m, MKT_STATUS, vec![s])])); } for k in [0u8, 1, 2, 255] { v.push((format!("pool kind byte {k}"), vec![F::Put(p, 5, vec![k])])); }
        v.push(("receipt magic zero, receipt signs".into(), vec![F::Put(r, 0, vec![0; 4]), F::Sign(1)])); v.push(("receipt magic zero, no signature".into(), vec![F::Put(r, 0, vec![0; 4]), F::NoSign(1)])); v.push(("receipt magic zero, other bytes dirty, receipt signs".into(), vec![F::Put(r, 0, vec![0; 4]), F::Put(r, 4, vec![0xab; 132]), F::Put(r, 8, u(5)), F::Sign(1)])); v.push(("receipt closed (DEAD)".into(), vec![F::Put(r, 0, b"DEAD".to_vec()), F::Sign(1)])); }
    else { let m = at(2).unwrap(); for b in 0..32 { v.push(("market's insurance authority".into(), vec![F::Xor(m, 368 + b, 1)])); v.push(("market's buffer authority".into(), vec![F::Xor(m, 408 + b, 1)])); v.push(("market's dex".into(), vec![F::Xor(m, 16 + b, 1)])); } for k in [0u8, 1, 2, 3, 255] { for l in [27usize, 28] { v.push((format!("kind {k}"), vec![F::IxLen(l), F::IxPut(26, vec![k])])); } } for b in [1u8, 2, 128] { v.push(("another bump".into(), vec![F::IxPut(1, vec![c.ix.data[1].wrapping_sub(b)])])); }
        for x in [2_060_159u64, 2_060_160, 2_060_161, 0, u64::MAX] { v.push((format!("rent {x}"), vec![F::IxPut(10, u(x))])); } for x in [1_512_000u64, 1_512_001, u64::MAX] { v.push((format!("cooldown {x}"), vec![F::IxPut(2, u(x))])); v.push((format!("delay {x}"), vec![F::IxLen(26), F::IxPut(18, u(x))])); } }
    for l in 0..=32usize { v.push((format!("data length {l}"), vec![F::IxLen(l)])); let mut w = c.ix.data.clone(); w.resize(l, 0xff); v.push((format!("data length {l}, filled with 255"), vec![F::IxLen(l), F::IxPut(0, w)])); }
    alone(d, c, &format!("op {op}"), v);
}
/// Op 0 for both kinds: the pool's lamports below, at and above the rent, lengths 17 to 28 with a kind and a delay in the tail
fn ins_init(d: &mut Diff, c: &Case) {
    let mkt = c.ix.accounts[2].pubkey; let mi = c.accs.iter().position(|a| a.0 == mkt).unwrap(); let rent = 2_500_000u64;
    for kind in [0u8, 1, 2, 255] { for delay in [0u64, 1, 750, 1_512_000, 1_512_001] { for cd in [0u64, 150, 1_512_000, 1_512_001] { for l in [17usize, 18, 19, 25, 26, 27, 28, 40] { for seed_kind in [0u8, 1] { for fund in [0u64, 1, rent - 1, rent, rent + 1, 5 * rent] { if fund != 0 && cd != 150 { continue; }
        let seen_delay = if l >= 26 { delay } else { 0 }; let (cb, db) = (cd.to_le_bytes(), seen_delay.to_le_bytes()); let tag: &[u8] = if seed_kind == 0 { b"ins_pool" } else { b"buf_pool" }; let mut sd: Vec<&[u8]> = vec![tag, mkt.as_ref(), &cb]; if seen_delay > 0 { sd.push(&db); } let (pool, bump) = Address::find_program_address(&sd, &d.prog);
        for auth in 0..3u8 { if auth > 0 && fund != 0 { continue; } let mut x = c.clone(); x.accs.retain(|a| a.0 != c.ix.accounts[0].pubkey); x.ix.accounts[0].pubkey = pool; let mut b = vec![0u8, bump]; b.extend(cb); b.extend(u(rent)); b.extend(delay.to_le_bytes()); b.push(kind); b.resize(40, 0xaa); b.truncate(l); x.ix.data = b; let mi = x.accs.iter().position(|a| a.0 == mkt).unwrap_or(mi);
            let y = &mut x.accs[mi].1.data; for (o, own) in [(368usize, 0u8), (408, 1)] { put(y, o, if auth == 0 || auth == 1 + own { pool.as_ref() } else { &[9u8; 32] }); } if fund > 0 { x.accs.push((pool, Account { lamports: fund, ..Default::default() })); }
            d.run("op 0 grid", &format!("kind {kind} delay {delay} cooldown {cd} length {l} seeds {seed_kind} fund {fund} authority {auth}"), &x); note(d, format!("op 0 kind {} length {l}", if l >= 27 { kind } else { 0 })); } } } } } } }
}
/// Op 1: shares, NAV, amount, minShares, length, fronted money, receipt state
fn ins_deposit_grid(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey).unwrap(); let (p, r, dx, m, t) = (at(0), at(1), at(3), at(4), at(5)); let kind = c.accs[p].1.data[5]; let big = 1u64 << 62; let mut c = c.clone(); if c.accs[t].1.data.len() >= 72 { put(&mut c.accs[t].1.data, 64, &u(big)); }
    let cash = if kind == 1 { MKT_BUFFER } else { MKT_INSURANCE }; let _ = dx;
    for tot in [0u64, 1, 1000, 1001, 1_000_000, 1 << 63, u64::MAX - 1, u64::MAX] { for nav in [0u64, 1, 7, 1000, 999_983, 5_000_000, 1 << 63, u64::MAX] { for am in [0u64, 1, 2, 999, 1000, 1001, 1002, 1_000_000, big, big + 1, u64::MAX] { let mint: u128 = if tot == 0 { (am as u128).saturating_sub(1000) } else if nav == 0 { 0 } else { am as u128 * tot as u128 / nav as u128 }; let mint = mint.min(u64::MAX as u128) as u64;
        for mn in 0..6 { for fr in [0u64, 1] { for rc in 0..4 { if (fr == 1 || rc > 1) && mn > 1 { continue; } let mut x = c.clone(); { let y = &mut x.accs[p].1.data; put(y, 16, &u(tot)); } { let y = &mut x.accs[m].1.data; put(y, cash, &u(nav)); put(y, MKT_INS_FRONTED, &u(fr)); }
            let mv = match mn { 0 | 1 => 0, 2 => mint.wrapping_sub(1), 3 => mint, 4 => mint.wrapping_add(1), _ => u64::MAX }; x.ix.data = vec![1]; x.ix.data.extend(u(am)); if mn > 0 { x.ix.data.extend(u(mv)); } let y = &mut x.accs[r].1.data; if rc == 1 { y.fill(0); x.ix.accounts[1].is_signer = true; } else { put(y, 0, b"INSR"); put(y, 16, c.ix.accounts[0].pubkey.as_ref()); put(y, 48, c.ix.accounts[2].pubkey.as_ref()); let s = [0, 0, u64::MAX - mint, (u64::MAX - mint).wrapping_add(1)][rc]; put(y, 8, &u(s)); put(y, 128, &u(s / 2)); }
            d.run("op 1 grid", &format!("total {tot} nav {nav} amount {am} min {mv} (len {}) fronted {fr} receipt {rc}", x.ix.data.len()), &x);
            let w = if fr == 1 { format!("kind {kind}, fronted money") } else if am == 0 { format!("kind {kind}, amount 0") } else if tot == 0 { format!("kind {kind}, first deposit{}, amount {}", if nav > 0 { " into a pool with money" } else { "" }, if am <= 1000 { "<= 1000" } else if am == 1001 { "= 1001" } else { "> 1001" }) } else if nav == 0 { format!("kind {kind}, wiped pool") } else if mint == 0 { format!("kind {kind}, mints 0") } else { format!("kind {kind}, later deposit, minShares {}", ["none", "0", "one below", "equal", "one above", "maximum"][mn]) }; note(d, format!("op 1 {w}")); } } } } } }
    for l in 0..=24usize { for fill in [0u8, 1, 255] { for rc in 0..2 { let mut x = c.clone(); let mut b = vec![1u8]; b.extend(u(1_000_000)); b.resize(24.max(l), fill); b.truncate(l); x.ix.data = b; if rc == 1 { x.accs[r].1.data.fill(0); x.ix.accounts[1].is_signer = true; } d.run("op 1 length", &format!("length {l} fill {fill} receipt {rc}"), &x); note(d, format!("op 1 length {l}")); } } }
}
/// Op 2: random picks around every limit, with the payout computed to place minPayout
fn ins_withdraw_grid(d: &mut Diff, c: &Case, n: u64) {
    if c.ix.accounts.iter().take(5).enumerate().any(|(i, m)| i != 2 && i != 3 && !c.accs.iter().any(|x| x.0 == m.pubkey)) { note(d, "op 2 with a closed market".into()); return; }
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey).unwrap(); let (p, r, m) = (at(0), at(1), at(4)); let mut g = Rng(0x7777_1234_9abc_def1 ^ c.slot);
    for q in 0..n { let mut x = c.clone(); let own = q % 4 != 0; let (k0, cd0, dl0) = { let y = &c.accs[p].1.data; (y[5], word(y, 8), word(y, 152)) }; let kind = if own { k0 } else { (q / 4 % 2) as u8 }; let s = c.slot; let cur = *g.pick(&[0u64, 1, 2, 5000, 1_000_000, 1 << 62]); let tot = match g.next() % 8 { 0 => cur, 1 => cur.wrapping_sub(1), 2 => cur.saturating_mul(3), 3 => u64::MAX, _ => cur + 1000 }; let burn = match g.next() % 8 { 0 => 0, 1 => cur.wrapping_add(1), 2 => cur.wrapping_sub(1), 3 => cur / 3, 4 => 1, _ => cur };
        let nav = *g.pick(&[0u64, 1, 999, 1_000_000, 77_777_777, 1 << 62, u64::MAX]); let cd = if own { cd0 } else { *g.pick(&[0u64, 0, 10, u64::MAX]) }; let dep = *g.pick(&[s - 10, s - 9, s, 0, u64::MAX]); let delay = if own { dl0 } else { *g.pick(&[0u64, 0, 20, 20, 20, u64::MAX]) }; let pend = match g.next() % 6 { 0 => 0, 1 => burn.wrapping_sub(1), 2 => burn.wrapping_add(1), 3 => cur, _ => burn }; let unl = *g.pick(&[s, s + 1, s - 1, 0, u64::MAX]);
        let live = if tot == 0 { 0 } else { (burn as u128 * nav as u128 / tot as u128).min(u64::MAX as u128) as u64 }; let cap = *g.pick(&[0u64, 1, live.wrapping_sub(1), live, live.wrapping_add(1), live / 2, u64::MAX, live]); let lim = if delay == 0 || pend == 0 { u64::MAX } else { (burn as u128 * cap as u128 / pend as u128).min(u64::MAX as u128) as u64 }; let pay = live.min(lim); let mn = *g.pick(&[0, pay, pay.wrapping_add(1), pay.wrapping_sub(1), u64::MAX]);
        { let y = &mut x.accs[p].1.data; y[5] = kind; put(y, 8, &u(cd)); put(y, 16, &u(tot)); put(y, 152, &u(delay)); } { let y = &mut x.accs[r].1.data; put(y, 8, &u(cur)); put(y, 80, &u(dep)); put(y, 88, &u(pend)); put(y, 96, &u(unl)); put(y, 112, &u(7)); put(y, 120, &u(cap)); put(y, 128, &u(*g.pick(&[0, cur, cur / 2, 1]))); }
        { let y = &mut x.accs[m].1.data; put(y, if kind == 1 { MKT_BUFFER } else { MKT_INSURANCE }, &u(nav)); } x.ix.data = vec![2]; x.ix.data.extend(u(burn)); let short = g.next() % 3 == 0; if !short { x.ix.data.extend(u(mn)); } let w = g.next() % 12; let ro = match w { 0 => "dex", 1 => "market", 2 => "destination", 3 => "vault", 4 => "token program", 5 => "market id", _ => "" }; match w { 0 => x.ix.accounts[3].is_writable = false, 1 => x.ix.accounts[4].is_writable = false, 2 => x.ix.accounts[5].is_writable = false, 3 => x.ix.accounts[7].is_writable = false, 4 => x.ix.accounts[8].pubkey = Address::new_from_array([7; 32]), 5 => x.accs[m].1.data[8] ^= 1, _ => {} }
        d.run("op 2 grid", &format!("kind {kind} cur {cur} total {tot} burn {burn} nav {nav} cooldown {cd} deposited {dep} delay {delay} pending {pend} unlock {unl} cap {cap} min {mn} {ro} slot {s}"), &x);
        note(d, format!("op 2 {}{}{}", if own { format!("kind {kind} own seeds, ") } else { String::new() }, if delay > 0 { "delay, " } else { "" }, if burn == 0 || burn > cur || cur > tot { "burn 0 or above the shares".into() } else { format!("payout {}{}{}", if w == 5 || pay == 0 { "0" } else { "> 0" }, if burn == cur { ", burn all" } else { "" }, if ro != "" { format!(", {ro} wrong or read-only") } else { String::new() }) })); }
}
fn clear_dead_leg(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey).unwrap(); let (mk, pf) = (at(1), at(2)); let id = word(&c.accs[mk].1.data, 8);
    let Some(leg) = (0..8).map(|i| LEG_HEADER + i * LEG_STRIDE).find(|o| c.accs[pf].1.data[*o] != 0 && word(&c.accs[pf].1.data, o + 8) == id) else { return };
    let mark = word(&c.accs[mk].1.data, MKT_MARK_PRICE); let mut deep: Vec<(String, Case)> = vec![];
    let ek = word(&c.accs[pf].1.data, leg + 56); for st in 0..=255u8 { d.run("status byte", &format!("status {st}"), &{ let mut x = c.clone(); x.accs[mk].1.data[MKT_STATUS] = st; x }); }
    for st in [0u8, 1, 2, 3, 4, 255] { for cap in [None, Some(0u64), Some(1)] { for (m, sh) in [(mark, 0i64), (mark / 2, 0), (0, 0), (mark, 1_000_000), (mark, -1_000_000), (mark, 50_000_000), (mark, -50_000_000), (mark, 1_000_000_000), (mark, -1_000_000_000), (mark, 1_000_000_000_000), (mark, -1_000_000_000_000)] { for flip in [false, true] { for ins in [None, Some(0u64), Some(5_000_000)] { for dt in [0u64, 100_000] { for dead in [false, true] {
        let mut x = c.clone(); x.slot += dt; { let y = &mut x.accs[mk].1.data; y[MKT_STATUS] = st; put(y, MKT_MARK_PRICE, &u(m)); if let Some(i) = ins { put(y, MKT_INSURANCE, &u(i)); put(y, MKT_BUFFER, &u(i)); } if dead { put(y, MKT_OI_LONG, &u(0)); put(y, MKT_OI_SHORT, &u(0)); } } { let y = &mut x.accs[pf].1.data; if let Some(v) = cap { put(y, 88, &u(v)); } put(y, leg + 56, &u(ek.wrapping_add(sh as u64))); if flip { y[leg + 1] ^= 3; } }
        if let (Some(i), Some(dx)) = (ins, c.accs.iter().position(|q| q.0 == c.ix.accounts[0].pubkey)) { let y = &mut x.accs[dx].1.data; for o in [104usize, 128] { put(y, o, &u(i)); } }
        let c0 = word(&x.accs[pf].1.data, 88); d.want = true; let _ = d.run("state matrix", &format!("status {st} capital {cap:?} mark {m} entryK {sh:+} flip {flip} insurance and buffer {ins:?} later {dt} side without OI {dead}"), &x); d.want = false;
        let kind = match &d.post { None => format!("fails {}", d.last.0.clone().unwrap_or("?".into())), Some(p) => { let (q, k) = (&p[&x.accs[pf].0].1, &p[&x.accs[mk].0].1); let old = &x.accs[mk].1.data;
            let ch: Vec<&str> = [(MKT_INSURANCE, "insurance"), (MKT_BUFFER, "buffer"), (MKT_K_LONG, "K long"), (MKT_K_SHORT, "K short"), (MKT_REALIZED_POOL, "realized pool"), (MKT_TOTAL_POS_PNL, "total PnL"), (MKT_CUM_BAD_DEBT_PAID, "bad debt paid")].iter().filter(|(o, _)| word(k, *o) != word(old, *o)).map(|x| x.1).chain((k[MKT_STATUS] != old[MKT_STATUS]).then_some("status")).collect();
            format!("clears, capital {}{}, market changes {ch:?}", if word(q, 88) == 0 && c0 > 0 { "used up" } else if word(q, 88) < c0 { "down" } else if word(q, 88) > c0 { "up" } else { "same" }, if q[leg + 2] != x.accs[pf].1.data[leg + 2] { ", bankrupt mark" } else { "" }) } };
        let kind = format!("status {}: {kind}", if st < 4 { st.to_string() } else { "4 or more".into() }); *d.ch.entry(kind.clone()).or_default() += 1; if st < 4 && !deep.iter().any(|y| y.0 == kind) { deep.push((kind, x)); }
    } } } } } } }
    // the leg in each of the 8 slots, the other slots empty, or open with another market, or a second copy of the same market
    let body = c.accs[pf].1.data[leg..leg + LEG_STRIDE].to_vec(); for q in 0..8usize { for fill in 0..256u32 { for other in [id + 1, id] { for sh in [0i64, -1_000_000_000_000] { if other == id && fill % 17 != 0 { continue; } let mut x = c.clone(); { let y = &mut x.accs[pf].1.data; for j in 0..8 { let o = LEG_HEADER + j * LEG_STRIDE; y[o..o + LEG_STRIDE].fill(0);
        if j == q { put(y, o, &body); put(y, o + 56, &u((ek as i64).wrapping_add(sh) as u64)); } else if fill >> j & 1 == 1 { put(y, o, &body); put(y, o + 8, &u(other)); } } } d.run("leg slot", &format!("slot {q} others {fill:08b} id {other} entryK {sh}"), &x); } } } }
    let k = |v: &[u8]| { let mut a = v.to_vec(); a[31] ^= 1; let mut b = v.to_vec(); b[0] ^= 1; vec![a, b, vec![0; 32]] }; let (dl, pl) = (c.accs[mk].1.data[16..48].to_vec(), c.accs[pf].1.data[24..56].to_vec());
    let links = vec![(1usize, 16usize, k(&dl)), (2, 24, k(&pl)), (1, MKT_STATUS, vec![vec![0], vec![1], vec![2], vec![3], vec![4], vec![255]]), (1, 8, vec![u(id + 1), u(0)]), (2, leg, vec![vec![0]]), (2, leg + 1, vec![vec![0], vec![3]]), (2, leg + 48, vec![u(0)]), (2, leg + 16, vec![vec![0; 32]]), (2, leg + 88, vec![u(0)])];
    for (kind, x) in deep.into_iter().filter(|x| x.0.contains("clears")).take(env("H_DEEP", 4) as usize) { core_header(d, &x, &[0, 1, 2], &links, &kind); }
}
/// Reward calls that upstream's tests lack: settle into a sink (burnMode 1), settle without bids, init with the same mint on both sides, start with an over-cap pot
fn reward_made(c: &Case) -> Vec<Case> {
    let mut v = vec![]; let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let sink = Address::new_from_array([0x51; 32]);
    match c.ix.data[0] {
        0 if c.ix.data[2] == 0 => { let mut x = c.clone(); let q = c.ix.accounts[6].pubkey; x.ix.accounts[9].pubkey = q; x.ix.accounts[11].pubkey = c.ix.accounts[8].pubkey; if let (Some(e), Some(v0)) = (at(10), at(7)) { let mut d = x.accs[v0].1.clone(); d.lamports = x.accs[e].1.lamports; x.accs[e].1 = d; v.push(x.clone());
            x.ix.data[2] = 1; let s = x.accs[e].1.clone(); x.accs.push((sink, s)); x.ix.accounts.push(AccountMeta::new(sink, false)); v.push(x); } }
        3 => { let (cf, ep, es) = (at(0).unwrap(), at(1).unwrap(), at(3).unwrap()); let mut x = c.clone(); x.accs[cf].1.data[R_BURN] = 1; put(&mut x.accs[cf].1.data, R_SINK, sink.as_ref()); let mut a = x.accs[es].1.clone(); put(&mut a.data, 64, &u(0)); x.accs.push((sink, a)); x.ix.accounts.truncate(6); x.ix.accounts.push(AccountMeta::new(sink, false)); v.push(x.clone());
            put(&mut x.accs[ep].1.data, E_BIDS, &u(0)); v.push(x); let mut x = c.clone(); put(&mut x.accs[ep].1.data, E_BIDS, &u(0)); v.push(x); }
        _ => {}
    } v
}
/// Reward InitReward: Token-2022 mints with every extension type, alone, behind another one, and malformed
fn reward_mints(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.ix.accounts.get(i).and_then(|m| c.accs.iter().position(|x| x.0 == m.pubkey));
    for (mint, tok, acc) in [(6usize, 8usize, 7usize), (9, 11, 10)] { let (Some(mi), Some(ai)) = (at(mint), at(acc)) else { continue };
        let mk = |tlv: &[u8]| { let mut x = c.clone(); x.ix.accounts[tok].pubkey = super::TOKEN_2022_PROGRAM_ID; x.accs[ai].1.owner = super::TOKEN_2022_PROGRAM_ID; let m = &mut x.accs[mi].1; m.owner = super::TOKEN_2022_PROGRAM_ID; m.data.truncate(82); m.data.resize(165, 0); m.data.push(1); m.data.extend(tlv); x };
        let e = |t: u16, l: usize, by: u8| { let mut v = t.to_le_bytes().to_vec(); v.extend((l as u16).to_le_bytes()); v.extend(vec![by; l]); v };
        d.run("mint extensions", "none", &mk(&[]));
        for t in 0..64u16 { for l in [0usize, 1, 4, 8, 32, 33, 64, 65, 108, 129, 185] { for by in [0u8, 1, 0xff] { let id = format!("mint {mint} type {t} length {l} fill {by}"); let one = e(t, l, by);
            d.run("mint extensions", &id, &mk(&one)); d.run("mint extensions", &format!("{id}, after a pointer"), &mk(&[e(18, 64, 0), one.clone()].concat())); if by == 0 { d.run("mint extensions", &format!("{id}, before a pointer"), &mk(&[one.clone(), e(18, 64, 0)].concat()));
                for k in [1usize, 3] { if one.len() >= k { d.run("mint extensions", &format!("{id}, cut by {k}"), &mk(&one[..one.len() - k])); } } } } } }
        for t in [255u16, 256, 65534, 65535] { d.run("mint extensions", &format!("type {t}"), &mk(&e(t, 32, 0))); }
        let mut z = e(14, 64, 1); z[2..4].copy_from_slice(&60000u16.to_le_bytes()); d.run("mint extensions", "length beyond the account", &mk(&z));
    }
}
/// Reward StartEpoch: live, resolved, closed and re-created market against pots around every limit
fn reward_start(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let (Some(cf), Some(mk)) = (at(0), at(3)) else { return };
    let min = word(&c.accs[cf].1.data, R_MINBATCH);
    for m in 0..5 { for rate in [None, Some(1u64), Some(1_000_000), Some(1_000_000_000_000), Some(u64::MAX)] { for accrued in [false, true] {
        let rt = rate.unwrap_or(word(&c.accs[cf].1.data, R_RATE)); let cap = if rt == 0 { 0 } else { (((1u128 << 62) - 1) * 1_000_000 / rt as u128).min(u64::MAX as u128) as u64 };
        for roll in [0, 1, 2, min.wrapping_sub(1), min, min + 1, cap.wrapping_sub(1), cap, cap.wrapping_add(1), u64::MAX - 1, u64::MAX] { for id in [None, Some(u64::MAX - 1), Some(u64::MAX)] {
            let mut x = c.clone(); { let y = &mut x.accs[cf].1.data; put(y, R_ROLL, &u(roll)); if let Some(r) = rate { put(y, R_RATE, &u(r)); } if let Some(i) = id { put(y, R_EPOCHID, &u(i)); } }
            let y = &mut x.accs[mk].1; if !accrued && y.data.len() > MKT_REWARD_ACCRUED + 8 { put(&mut y.data, MKT_REWARD_ACCRUED, &u(0)); }
            match m { 0 => {} 1 => { y.owner = Address::default(); y.data.clear(); } 2 => y.data[8] ^= 1, 3 => y.data[0] ^= 1, _ => y.data[MKT_STATUS] = 2 }
            d.run("start matrix", &format!("market {m} rate {rate:?} accrued {accrued} rollover {roll} id {id:?}"), &x);
        } } } } }
}
/// Incentives Op 0 with 0 to 16 genesis targets at their real addresses, and faults in each entry
fn inc_init(d: &mut Diff, c: &Case) {
    let mut b = c.clone(); if b.ix.data.len() < 113 || b.ix.accounts.len() < 3 { return; } b.ix.data.truncate(113); b.ix.accounts.truncate(3); let cf = b.ix.accounts[0].pubkey; put(&mut b.ix.data, 41, &u(20));
    for cnt in 0..=16usize { let mut x = b.clone(); x.ix.data.push(cnt as u8); for j in 0..cnt { let key = Address::new_from_array([0x60 + j as u8; 32]); let (pda, _) = Address::find_program_address(&[b"inct", cf.as_ref(), key.as_ref()], &d.prog); x.ix.data.push((j % 5) as u8); x.ix.data.extend_from_slice(key.as_ref()); x.ix.data.extend_from_slice(&[0x33; 32]); x.ix.data.extend_from_slice(&u(600)); x.ix.accounts.push(AccountMeta::new(pda, false)); x.accs.push((pda, Account { lamports: 2_000_000, data: vec![0; 144], owner: d.prog, ..Default::default() })); }
        let mut vs = vec![("ok".to_string(), x.clone())]; for m in [0u64, 1, cnt as u64, (cnt as u64).wrapping_sub(1), 1024, 1025, u64::MAX] { let mut y = x.clone(); put(&mut y.ix.data, 41, &u(m)); vs.push((format!("max targets {m}"), y)); } for n in [0usize, 1, 72, 73, 74] { let mut y = x.clone(); let l = y.ix.data.len(); y.ix.data.truncate(l.saturating_sub(n)); vs.push((format!("short {n}"), y)); } vs.push(("long".into(), { let mut y = x.clone(); y.ix.data.push(1); y }));
        for j in 0..cnt { let e = 114 + 73 * j; for (o, v) in [(0usize, vec![4u8]), (0, vec![5]), (0, vec![255]), (1, vec![9]), (33, vec![9]), (65, u(0).to_vec()), (65, u(1).to_vec()), (65, u(10_000).to_vec()), (65, u(10_001).to_vec()), (65, u(10_000 - 600 * (cnt as u64 - 1).min(16)).to_vec()), (65, u(10_001 - 600 * (cnt as u64 - 1).min(16)).to_vec()), (65, u(u64::MAX).to_vec())] { let mut y = x.clone(); put(&mut y.ix.data, e + o, &v); vs.push((format!("entry {j} byte {o} = {v:?}"), y)); }
            for f in [F::Cut(3 + j), F::Ro(3 + j)] { let mut y = x.clone(); apply(&mut y, &f); vs.push((format!("target {j} {f:?}"), y)); } for i in 0..x.ix.accounts.len() { if i != 3 + j { let mut y = x.clone(); y.ix.accounts[3 + j].pubkey = x.ix.accounts[i].pubkey; vs.push((format!("target {j} = account {i}"), y)); } }
            let t = x.accs.len() - cnt + j; for (w, l) in [("magic set", 144usize), ("size", 143), ("size", 145)] { let mut y = x.clone(); y.accs[t].1.data.resize(l, 0); if l == 144 { y.accs[t].1.data[0] = 1; } vs.push((format!("target {j} {w} {l}"), y)); } let mut y = x.clone(); y.accs[t].1.owner = Address::default(); vs.push((format!("target {j} owner"), y)); }
        for (n, y) in vs { d.run("genesis targets", &format!("{cnt} targets: {n}"), &y); let o = d.last.0.clone().map(|z| z.replace("InstructionError(1, ", "")).unwrap_or("OK".into()); *d.ch.entry(format!("genesis {cnt} targets: {o}")).or_default() += 1; } }
}
/// Incentives ops that upstream never calls with success: 6 (from a claim) and 7 (from an apply)
fn inc_made(c: &Case) -> Vec<Case> {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey); let dest = Address::new_from_array([0x44; 32]); let ro = |i: usize| AccountMeta::new_readonly(c.ix.accounts[i].pubkey, false); let mut v = vec![];
    let mut x = c.clone(); if !x.accs.iter().any(|q| q.0 == dest) { x.accs.push((dest, Account { lamports: 1_000_000, ..Default::default() })); }
    match c.ix.data[0] {
        3 => if env("H_OP6", 0) > 0 { let k = at(2).unwrap(); let ow = c.ix.accounts[3].pubkey; if !x.accs.iter().any(|q| q.0 == ow) { x.accs.push((ow, Account { lamports: 1_000_000, ..Default::default() })); } x.accs[k].1.data[4] = 1; x.ix = Instruction { program_id: c.ix.program_id, accounts: vec![ro(0), AccountMeta::new(c.ix.accounts[2].pubkey, false), AccountMeta::new(ow, true)], data: vec![6, 0] }; v.push(x.clone()); x.ix.data = vec![6, 1]; x.accs[k].1.data[4] = 0; v.push(x.clone()); x.ix.data = vec![6, 0]; put(&mut x.accs[k].1.data, 152, &u(0)); v.push(x); } else { let k = at(2).unwrap(); x.accs[k].1.data[4] = 1; x.ix = Instruction { program_id: c.ix.program_id, accounts: vec![ro(0), AccountMeta::new(c.ix.accounts[2].pubkey, false), AccountMeta::new_readonly(c.ix.accounts[3].pubkey, true), AccountMeta::new(dest, false)], data: vec![6] }; v.push(x.clone());
            x.ix.data = vec![6, 1]; x.accs[k].1.data[4] = 0; v.push(x.clone()); x.ix.data = vec![6, 0]; put(&mut x.accs[k].1.data, 152, &u(0)); v.push(x); }
        4 => { let (cf, pr, ap) = (at(0).unwrap(), at(1).unwrap(), at(2).unwrap()); let (len, delay, end, id) = (word(&c.accs[cf].1.data, 128), word(&c.accs[cf].1.data, 144), word(&c.accs[pr].1.data, GP_END), word(&c.accs[pr].1.data, GP_ID)); let (ck, pk) = (c.ix.accounts[0].pubkey, c.ix.accounts[1].pubkey);
            { let y = &mut x.accs[ap].1.data; put(y, 0, b"INCA"); y[4] = 1; put(y, 8, ck.as_ref()); put(y, 40, pk.as_ref()); put(y, 72, &u(id)); } x.slot = end + (delay + 2) * len; x.ix = Instruction { program_id: c.ix.program_id, accounts: vec![ro(0), ro(1), AccountMeta::new(c.ix.accounts[2].pubkey, false), AccountMeta::new(dest, false)], data: vec![7] }; v.push(x); }
        _ => {}
    } v
}
/// Incentives, one successful case in depth: every length of every account, the short lengths (-1, -8, empty) together with a second fault, every way to repeat accounts, all pairs of header faults, all words, and the same call again on the state it left
fn inc_deep(d: &mut Diff, c: &Case, tag: &str) {
    let n = c.ix.accounts.len(); let all: Vec<usize> = (0..c.accs.len()).collect(); let (fs, g) = faults(c, d.prog, &all, false); d.run("base", "deep", c); assert!(d.last.0.is_none(), "deep on a failing case {tag}");
    for a in 0..c.accs.len() { let l = c.accs[a].1.data.len(); for k in 0..=(l + 8).min(400) { let mut x = c.clone(); apply(&mut x, &F::Len(a, k)); d.run("every length", &format!("{tag}{a} {k}"), &x); if a < n && k < l { let who = c.ix.accounts.iter().position(|m| m.pubkey == c.accs[a].0).unwrap_or(99); let o = short0(&d.last.0); if k == 0 || k + 1 == l || k + 8 == l { *d.ch.entry(format!("deep op {} {tag}account {who} length {}: {o}", c.ix.data[0], if k == 0 { "0".into() } else { format!("-{}", l - k) })).or_default() += 1; } } }
        for k in [l.wrapping_sub(1), l.wrapping_sub(8), 0] { if k > l { continue; } for f in g.iter() { let mut x = c.clone(); apply(&mut x, &F::Len(a, k)); if !matches!(f, F::Len(b, _) if *b == a) { apply(&mut x, f); } d.run("short + second fault", &format!("{tag}{a} {k} {f:?}"), &x); }
            for b in a + 1..c.accs.len() { let m = c.accs[b].1.data.len(); for q in [m.wrapping_sub(1), m.wrapping_sub(8), 0] { if q > m { continue; } let mut x = c.clone(); apply(&mut x, &F::Len(a, k)); apply(&mut x, &F::Len(b, q)); d.run("two short", &format!("{tag}{a} {k} {b} {q}"), &x); } } } }
    let dup = |d: &mut Diff, p: &[usize]| { let mut x = c.clone(); for i in 0..n { x.ix.accounts[i].pubkey = c.ix.accounts[p[i]].pubkey; } d.run("repeated accounts", &format!("{tag}{p:?}"), &x); *d.ch.entry(format!("deep op {} {tag}repeated: {}", c.ix.data[0], short0(&d.last.0))).or_default() += 1;
        for i in 0..n { let mut y = x.clone(); y.ix.accounts[i].is_writable = false; y.ix.accounts[i].is_signer = false; d.run("repeated accounts", &format!("{tag}{p:?} plain {i}"), &y); } };
    // every assignment position -> position of its first use or of any other account (n <= 5: all n^n; 6 to 8: up to three changed positions)
    if n <= 5 { for q in 0..n.pow(n as u32) { let mut z = q; let p: Vec<usize> = (0..n).map(|_| { let r = z % n; z /= n; r }).collect(); dup(d, &p); } }
    else if n <= 10 { let id: Vec<usize> = (0..n).collect(); for i in 0..n { for a in 0..n { let mut p = id.clone(); p[i] = a; if a != i { dup(d, &p); } for j in i + 1..n { for b in 0..n { if a == i || b == j { continue; } let mut p = p.clone(); p[j] = b; dup(d, &p); } } } } }
    for (gr, f) in &fs { let mut x = c.clone(); apply(&mut x, f); d.run(gr, &format!("{tag}{f:?}"), &x); }
    reward_order(d, c);
    // again on the state it left, also later and with single faults
    d.want = true; d.run("again", "first", c); d.want = false; let Some(p) = d.post.take() else { return }; let mut x = c.clone(); for m in &c.ix.accounts { if let Some(v) = p.get(&m.pubkey) { if v.3 { continue; } let acc = Account { lamports: v.0, data: v.1.clone(), owner: v.2, ..Default::default() }; match x.accs.iter_mut().find(|a| a.0 == m.pubkey) { Some(a) => a.1 = acc, None => x.accs.push((m.pubkey, acc)) } } }
    d.run("again", "second", &x); *d.ch.entry(format!("deep op {} {tag}same call twice: {}", c.ix.data[0], short0(&d.last.0))).or_default() += 1;
    for (_, f) in faults(&x, d.prog, &(0..x.accs.len()).collect::<Vec<_>>(), false).0 { let mut y = x.clone(); apply(&mut y, &f); d.run("again", &format!("{tag}{f:?}"), &y); }
}
fn note(d: &mut Diff, t: String) { let o = short0(&d.last.0); *d.ch.entry(format!("{t}: {o}")).or_default() += 1; }
/// H_OP6=1: old layout for file A, new layout for file B. H_OP6=2: the new layout on both sides, everything must be equal (for planted faults in the new file)
fn op6_on(c: &Case) -> bool { env("H_OP6", 0) > 0 && std::env::var("H_PROG").map(|p| p == "incentives_module.so").unwrap_or(false) && c.ix.data.first() == Some(&6) }
/// Incentives Op 6 (33e4bf38): cases are in the new layout `cfg, chk, owner`. The old file gets the owner's slot once more as the rent's destination
fn op6_old(c: &Case) -> Case { let mut o = c.clone(); if o.ix.accounts.len() >= 3 { let m = o.ix.accounts[2].clone(); o.ix.accounts.insert(3, m); } o }
/// What may differ between the two files on Op 6. Returns the class, or an error text
fn op6_judge(c: &Case, x: &Out, y: &Out) -> Result<String, String> {
    let ac = |i: usize| c.ix.accounts.get(i).and_then(|m| c.accs.iter().find(|a| a.0 == m.pubkey)); let long = |i: usize, n: usize| ac(i).is_some_and(|a| a.1.data.len() > n); let k = |i: usize| c.ix.accounts.get(i).map(|m| m.pubkey);
    match (&x.err, &y.err) { (None, None) => Ok("both succeed".into()), (Some(a), Some(b)) => Ok(if a == b { "both refuse, same code".into() } else { "both refuse, other code".into() }),
        (None, Some(b)) => if c.ix.data.len() == 1 && b.contains("InvalidInstructionData") { Ok("only the old accepts: no forfeit byte".into()) } else { Err(format!("only the old file accepts, the new says {b}")) },
        (Some(a), None) => if long(0, 208) || long(1, 160) { Ok("only the new accepts: a record longer than its size".into()) } else if k(0) == k(2) { Ok("only the new accepts: the config account is the owner itself".into()) } else { Err(format!("only the new file accepts, the old says {a}")) } }
}
/// Op 6 from a successful close: window, flag, score, forfeit byte, data length, owner account, rent
fn op6_grid(d: &mut Diff, c: &Case) {
    let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey).unwrap(); let (cf, ck) = (at(0), at(1)); let ow = c.ix.accounts[2].pubkey; let (len, gen) = (100u64, 1000u64); let mut c = c.clone(); { let y = &mut c.accs[cf].1.data; put(y, 128, &u(len)); put(y, 136, &u(gen)); }
    for last in [0u64, 1, 3, u64::MAX - 1, u64::MAX] { let open = gen.wrapping_add(last.wrapping_add(1).wrapping_mul(len)).wrapping_add(50); for s in [open.wrapping_sub(1), open, open.wrapping_add(1), gen, u64::MAX] { for fl in [0u8, 1, 2, 255] { for sc in [0u64, 1, 1 << 32, u64::MAX] { for data in [vec![6u8], vec![6, 0], vec![6, 1], vec![6, 2], vec![6, 255], vec![6, 1, 0], vec![6, 0, 1], [vec![6, 1], vec![7; 70]].concat()] { let mut x = c.clone(); x.slot = s; { let y = &mut x.accs[ck].1.data; y[4] = fl; put(y, 136, &u(last)); put(y, 152, &u(sc)); } x.ix.data = data;
        d.run("op 6 window", &format!("last {last} slot {s} flag {fl} score {sc} data {:?}", &x.ix.data[..x.ix.data.len().min(3)]), &x); note(d, format!("op 6 {} the claim slot, score {}, claimed {}, data length {}{}", if last > 3 { "overflow of" } else if s < open { "before" } else { "from" }, if sc == 0 { "0" } else { "> 0" }, fl == 1, x.ix.data.len().min(4), if x.ix.data.len() > 1 { format!(" byte {}", x.ix.data[1]) } else { String::new() })); } } } } }
    { let y = &mut c.accs[ck].1.data; y[4] = 1; put(y, 136, &u(3)); } c.slot = 5000; c.ix.data = vec![6, 0]; let rl = c.accs[ck].1.lamports; let z = Address::new_from_array([0x46; 32]);
    // the owner: other keys with and without being named in the record, lamports up to 2^64, data and other programs, flags; the config or the checkpoint itself named as the owner
    let mut who: Vec<(String, Address, Option<Account>)> = vec![("owner".into(), ow, None), ("the config".into(), c.ix.accounts[0].pubkey, None), ("the checkpoint".into(), c.ix.accounts[1].pubkey, None), ("the fee payer".into(), d.payer, None)]; for (w, l, o, dl) in [("absent", 0u64, Address::default(), 0usize), ("one lamport", 1, Address::default(), 0), ("sum = 2^64-1", u64::MAX - rl, Address::default(), 0), ("sum = 2^64", (u64::MAX - rl).wrapping_add(1), Address::default(), 0), ("owned by this program", 5_000_000, d.prog, 160), ("owned by another program", 5_000_000, Address::new_from_array([7; 32]), 33)] { who.push((w.into(), z, Some(Account { lamports: l, data: vec![0; dl], owner: o, ..Default::default() }))); }
    for (w, k, acc) in who { for named in [true, false] { for ro in [false, true] { for sg in [true, false] { for r2 in [rl, 0, 1] { for f in 0..3u8 { let mut x = c.clone(); x.ix.accounts[2] = AccountMeta { pubkey: k, is_signer: sg, is_writable: !ro }; if let Some(a) = &acc { if a.lamports > 0 { x.accs.push((k, a.clone())); } } x.accs[ck].1.lamports = r2; if named { put(&mut x.accs[ck].1.data, 104, k.as_ref()); } x.ix.data[1] = f;
        d.run("op 6 owner", &format!("{w} named {named} ro {ro} signer {sg} rent {r2} byte {f}"), &x); note(d, format!("op 6 owner is {w}, {}named in the record{}{}", if named { "" } else { "not " }, if ro { ", read-only" } else { "" }, if sg { "" } else { ", no signature" })); } } } } } }
    // records that are too long, too short, with other magics
    for (a, n) in [(cf, 208usize), (ck, 160)] { for l in [0, 1, 4, 8, n - 8, n - 1, n, n + 1, n + 8, n + 512, 10_240] { for m in [None, Some(*b"DEAD"), Some([0; 4]), Some(*b"INCP")] { let mut x = c.clone(); x.accs[a].1.data.resize(l, 0); if let (Some(m), true) = (m, l >= 4) { put(&mut x.accs[a].1.data, 0, &m); } d.run("op 6 size", &format!("account {} length {l} magic {m:?}", (a == ck) as u8), &x); note(d, format!("op 6 {} {}, magic {}", if a == ck { "checkpoint" } else { "config" }, if l < n { "short" } else if l == n { "exact" } else { "long" }, if m.is_none() { "right" } else { "wrong" })); } } }
}
/// Incentives, full grids around the limits, from a successful case `c` of `op` (kind = the action kind of Ops 4 and 8)
fn inc_grid(d: &mut Diff, c: &Case) {
    let op = c.ix.data[0]; let at = |i: usize| c.accs.iter().position(|x| x.0 == c.ix.accounts[i].pubkey).unwrap_or(0); let n = c.ix.accounts.len(); let (len, gen, e) = (100u64, 1000u64, 3u64); let st = gen + e * len;
    let sched = |x: &mut Case, a: usize| { put(&mut x.accs[a].1.data, 128, &u(len)); put(&mut x.accs[a].1.data, 136, &u(gen)); };
    match op {
        3 => { for (score, tot) in [(0u64, 9u64), (1, 9), (3, 9), (9, 9), (10, 9), (0, 0), (1, 0)] { for cap in [0u64, 1, 1000] { let pay = if tot == 0 { 0 } else { score * cap / tot }; for minted in [0, cap.saturating_sub(pay), (cap + 1).saturating_sub(pay), cap, u64::MAX] { for term in [cap.wrapping_sub(1), cap, u64::MAX] { for slot in [st + len + 49, st + len + 50, st + 9999] { for flag in [0u8, 1, 2] { for last in [e - 1, e, e + 1] {
                let mut x = c.clone(); sched(&mut x, at(0)); x.slot = slot; put(&mut x.accs[at(0)].1.data, 120, &u(term)); { let y = &mut x.accs[at(1)].1.data; for (o, v) in [(40, e), (48, cap), (56, tot), (64, minted)] { put(y, o, &u(v)); } } { let y = &mut x.accs[at(2)].1.data; y[4] = flag; put(y, 136, &u(last)); put(y, 152, &u(score)); }
                d.run("grid", &format!("op 3 {score}/{tot} cap {cap} minted {minted} terminal {term} slot {slot} flag {flag} last {last}"), &x); note(d, "grid op 3".into()); } } } } } } }
            // another mint: the account alone, the config alone, and both
            let m2 = Address::new_from_array([0x4d; 32]); for (w, a, b) in [("account", true, false), ("config", false, true), ("both", true, true)] { let mut x = c.clone(); let m = x.accs[at(4)].1.clone(); x.accs.push((m2, m)); if a { x.ix.accounts[4].pubkey = m2; } if b { put(&mut x.accs[at(0)].1.data, 8, m2.as_ref()); } d.run("grid", &format!("op 3 other mint {w}"), &x); note(d, format!("grid op 3 other mint {w}")); } }
        4 => { let kind = c.accs[at(1)].1.data[GP_ACTION]; let w = [0u64, 1, 300, 9_999, 10_000]; let w: &[u64] = if n > 0 { &w } else { &[] };
            for act in [0, e - 1, e, e + 1, e + 2] { for off in [0u64, 49, 50, 99] { for &ac in w { for &pe in w { for new in [0u64, 1, 300, 301, 9_999, 10_000, 10_001] {
                let mut x = c.clone(); sched(&mut x, at(0)); x.slot = st + off; put(&mut x.accs[at(0)].1.data, 144, &u(1)); put(&mut x.accs[at(1)].1.data, GP_END, &u(st)); put(&mut x.accs[at(1)].1.data, GP_VALUE, &u(new));
                if kind == 1 { let t = at(3); for (o, v) in [(104, ac), (112, pe), (120, act)] { put(&mut x.accs[t].1.data, o, &u(v)); }
                    let old = if act == 0 { ac } else { ac.max(pe) }; let eff = if act != 0 && act <= e { pe } else { ac }; let nb = new.max(eff); let edge = 10_000u64.saturating_sub(nb) + old;
                    for res in [edge.wrapping_sub(1), edge, edge + 1, old.wrapping_sub(1), old, u64::MAX] { put(&mut x.accs[at(0)].1.data, 200, &u(res)); d.run("grid", &format!("op 4 weight active {ac} pending {pe} activate {act} offset {off} new {new} reserve {res}"), &x);
                        let g = if act == 0 { "none" } else if act < e { "past" } else if act == e { "now" } else { "later" }; note(d, format!("grid op 4 weight, pending {g}, {} the grace window, new {} the effective weight, reserve after {}", if off < 50 { "in" } else { "past" }, if new < eff { "below" } else if new == eff { "equals" } else { "above" }, if res < old { "underflow".into() } else { let t = (res - old).saturating_add(nb); if t <= 10_000 { if t == 10_000 { "= 10000".to_string() } else { "< 10000".into() } } else if t == 10_001 { "= 10001".into() } else { "> 10001".into() } })); } }
                else if kind == 2 { for (o, v) in [(160, ac), (168, pe), (176, act)] { put(&mut x.accs[at(0)].1.data, o, &u(v)); } d.run("grid", &format!("op 4 rate active {ac} pending {pe} activate {act} offset {off} new {new}"), &x); note(d, format!("grid op 4 rate, pending {}, {} the grace window", if act == 0 { "none" } else if act < e { "past" } else if act == e { "now" } else { "later" }, if off < 50 { "in" } else { "past" })); }
                else if kind == 0 && off == 0 && ac < 2 { for (cnt, mx) in [(0u64, 0u64), (0, 1), (1, 1), (1023, 1024), (1024, 1024), (1024, 1025), (0, 1025), (u64::MAX, 5)] { for tk in [0u8, 4, 5] { { let y = &mut x.accs[at(0)].1.data; put(y, 152, &u(mx)); put(y, 184, &u(cnt)); let r = 10_000u64.wrapping_sub(new); put(y, 200, &u(match (act, ac) { (0, _) => 0, (2, 0) => r, (2, _) => r.wrapping_add(1), (3, 0) => u64::MAX, (3, _) => 10_000, _ => r.wrapping_sub(1) })); } x.accs[at(1)].1.data[GP_KIND] = tk; x.accs[at(3)].1.data[0] = (pe == 1) as u8; d.run("grid", &format!("op 4 add {cnt}/{mx} kind {tk} act {act} ac {ac} pe {pe} new {new}"), &x); note(d, "grid op 4 add".into()); } } }
            } } } } }
            for delay in [0u64, 1, 2, u64::MAX - 2, u64::MAX] { for end in [st, st.wrapping_sub((delay.wrapping_add(2)).wrapping_mul(len)), u64::MAX - 300, u64::MAX] { for s in [end.wrapping_add(delay.wrapping_add(2).wrapping_mul(len)), st, gen] { for k in [u64::MAX, 0, 1] { let mut x = c.clone(); sched(&mut x, at(0)); put(&mut x.accs[at(0)].1.data, 144, &u(delay)); put(&mut x.accs[at(1)].1.data, GP_END, &u(end)); x.slot = s.wrapping_add(k); d.run("grid", &format!("op 4 deadline delay {delay} end {end} slot {}", x.slot), &x); note(d, format!("grid op 4 kind {kind} deadline")); } } } } }
        5 => { let pay = c.ix.accounts[0].pubkey; let (k1, k2) = (c.ix.data[10..42].to_vec(), c.ix.data[42..74].to_vec()); let tags: [&[u8]; 4] = [b"incp", b"incc", b"inca", b"inct"]; let rent = word(&c.ix.data, 2);
            for kind in [0u8, 1, 2, 3, 4, 255] { let sd = if kind == 0 { 8 } else { 32 }; let pda = |t: usize, a: &[u8], b: &[u8]| Address::find_program_address(&[tags[t], a, b], &d.prog); let t = (kind as usize).min(3); let (ok, bump) = pda(t, &k1, &k2[..sd]);
                let mut ad: Vec<(String, Address)> = vec![("right".into(), ok), ("swapped seeds".into(), pda(t, &k2, &k1[..sd]).0), ("other seed length".into(), pda(t, &k1, &k2[..40 - sd]).0), ("wrong".into(), Address::new_from_array([9; 32])), ("payer".into(), pay)]; for o in 0..4 { if o != t { ad.push((format!("kind {o}"), pda(o, &k1, &k2[..sd]).0)); ad.push((format!("kind {o} own length"), pda(o, &k1, &k2[..if o == 0 { 8 } else { 32 }]).0)); } }
                let mut low = 0; for b in (0..bump).rev() { if let Ok(a) = Address::create_program_address(&[tags[t], &k1, &k2[..sd], &[b]], &d.prog) { ad.push(("lower bump".into(), a)); low += 1; if low == 3 { break; } } }
                for (w, a) in ad { for fund in [0u64, 1, rent - 1, rent, rent + 1, 1 << 40] { for (what, ow, dl) in [("empty", Address::default(), 0usize), ("data", Address::default(), 10), ("ours", d.prog, 0), ("ours with data", d.prog, 160), ("foreign", Address::new_from_array([7; 32]), 0)] { if fund == 0 && what != "empty" { continue; } for lam in [rent, 0, 1, u64::MAX] { if lam != rent && what != "empty" { continue; }
                    let mut x = c.clone(); x.ix.data[1] = kind; put(&mut x.ix.data, 2, &u(lam)); x.ix.accounts[1].pubkey = a; x.accs.retain(|q| q.0 != c.ix.accounts[1].pubkey); if a != pay && fund > 0 { x.accs.push((a, Account { lamports: fund, data: vec![0; dl], owner: ow, ..Default::default() })); }
                    d.run("grid", &format!("op 5 kind {kind} {w} fund {fund} {what} rent {lam}"), &x); note(d, format!("grid op 5 kind {kind} address {w}, {}{what}", if fund > 0 { "prefunded, " } else { "" })); } } } } } }
        6 if op6_on(c) => op6_grid(d, c),
        6 | 7 => { let (rec, dst) = if op == 6 { (at(1), 3) } else { (at(2), 3) }; let z = Address::new_from_array([0x46; 32]); let rl = c.accs[rec].1.lamports;
            let mut dests: Vec<(String, Address, Option<Account>)> = (0..n).map(|i| (format!("account {i}"), c.ix.accounts[i].pubkey, None)).collect(); for (w, l, o, dl) in [("absent", 0u64, Address::default(), 0usize), ("one lamport", 1, Address::default(), 0), ("sum = 2^64-1", u64::MAX - rl, Address::default(), 0), ("sum = 2^64", (u64::MAX - rl).wrapping_add(1), Address::default(), 0), ("of this program", 5_000_000, d.prog, 160), ("of another program with data", 5_000_000, Address::new_from_array([7; 32]), 33)] { dests.push((w.into(), z, Some(Account { lamports: l, data: vec![0; dl], owner: o, ..Default::default() }))); } dests.push(("other signer".into(), d.payer, None));
            for (w, k, acc) in dests { for ro in [false, true] { for sg in [false, true] { for rl2 in [rl, 0, 1] { for f in [None, Some(0u8), Some(1), Some(2)] { if op == 7 && f.is_some() { continue; } let mut x = c.clone(); x.ix.accounts[dst] = AccountMeta { pubkey: k, is_signer: sg, is_writable: !ro }; if let Some(a) = &acc { if a.lamports > 0 { x.accs.push((k, a.clone())); } } x.accs[rec].1.lamports = rl2; if let Some(f) = f { x.ix.data = vec![6, f]; }
                d.run("grid", &format!("op {op} rent to {w} ro {ro} signer {sg} rent {rl2} byte {f:?}"), &x); note(d, format!("grid op {op} rent to {w}{}", if ro { " (read-only)" } else { "" })); } } } } }
            if op == 6 { for last in [0, e] { let open = gen + (last + 1) * len + 50; for s in [open - 1, open, open + 1] { for fl in [0u8, 1, 2] { for sc in [0u64, 1, u64::MAX] { for f in [None, Some(0u8), Some(1), Some(2)] { let mut x = c.clone(); sched(&mut x, at(0)); x.slot = s; { let y = &mut x.accs[rec].1.data; y[4] = fl; put(y, 136, &u(last)); put(y, 152, &u(sc)); } x.ix.data = f.map(|f| vec![6, f]).unwrap_or(vec![6]); d.run("grid", &format!("op 6 last {last} slot {s} flag {fl} score {sc} byte {f:?}"), &x); note(d, "grid op 6 window".into()); } } } } } }
            else { for delay in [0u64, 1, 5, u64::MAX - 2, u64::MAX] { for end in [0u64, 1, 5000, u64::MAX - 300, u64::MAX] { let dl = end.wrapping_add(delay.wrapping_add(2).wrapping_mul(len)); for s in [dl.wrapping_sub(1), dl, dl.wrapping_add(1), 1, u64::MAX] { for id in [0u64, 1] { let mut x = c.clone(); sched(&mut x, at(0)); put(&mut x.accs[at(0)].1.data, 144, &u(delay)); put(&mut x.accs[at(1)].1.data, GP_END, &u(end)); let i0 = word(&x.accs[at(1)].1.data, GP_ID); put(&mut x.accs[rec].1.data, 72, &u(i0.wrapping_add(id))); x.slot = s; d.run("grid", &format!("op 7 delay {delay} end {end} slot {s} id+{id}"), &x); note(d, "grid op 7 deadline".into()); } } } } } }
        8 => { let kind = c.accs[at(1)].1.data[GP_ACTION]; let id = word(&c.accs[at(1)].1.data, GP_ID); for act in [0u64, 1, 3, 4, u64::MAX] { let start = gen.wrapping_add(act.wrapping_mul(len)); for s in [start.wrapping_sub(1), start, start.wrapping_add(1), gen - 1, gen, u64::MAX] { for own in [id, id.wrapping_add(1), 0] { for (ac, pe) in [(0u64, 0u64), (0, 500), (300, 500), (500, 300), (1, 0)] { for cnt in [0u64, 1, 7] { let old = if act == 0 { ac } else { ac.max(pe) }; for res in [old.wrapping_sub(1), old, 10_000, u64::MAX] {
                let mut x = c.clone(); sched(&mut x, at(0)); x.slot = s; { let y = &mut x.accs[at(0)].1.data; put(y, 184, &u(cnt)); put(y, 200, &u(res)); if kind == 2 { put(y, 168, &u(pe)); put(y, 176, &u(act)); put(y, 192, &u(own)); } } if kind < 2 { let y = &mut x.accs[at(2)].1.data; for (o, v) in [(104, ac), (112, pe), (120, act), (136, own)] { put(y, o, &u(v)); } }
                d.run("grid", &format!("op 8 kind {kind} activate {act} slot {s} id {own} active {ac} pending {pe} count {cnt} reserve {res}"), &x); let v = if s < gen || (s - gen) / len >= act { "too late or before genesis" } else { "in time" }; note(d, format!("grid op 8 kind {kind}, {v}")); } } } } } } }
        _ => {}
    }
}
/// Incentives: Ops 2, 3, 4, 6, 7, 8 on real accounts with random schedules around every limit. Ops 4 and 8 are put into all three action kinds
fn inc_matrix(d: &mut Diff, c: &Case, op: u8, n: u64, deep: bool) { if deep && matches!(op, 0 | 5) { inc_deep(d, c, ""); inc_grid(d, c); } let mut good: BTreeMap<String, Case> = BTreeMap::new();
    let at = |i: usize| c.ix.accounts.get(i).and_then(|m| c.accs.iter().position(|x| x.0 == m.pubkey)); let idx: Vec<usize> = (0..c.ix.accounts.len()).map(|i| at(i).unwrap_or(0)).collect(); let need = match op { 1 => 3, 2 => 5, 3 => 3, 4 => 4, 6 => 2, 7 => 3, 8 => 3, _ => return }; if (0..need).any(|i| at(i).is_none()) { return; } let a = |i: usize| idx[i];
    let mut r = Rng(0x51_7c_c1_b7_27_22_0a_95 ^ ((op as u64) << 32) ^ c.slot); let big = [u64::MAX, u64::MAX - 1, 1 << 63, 1 << 32];
    for q in 0..n { let mut x = c.clone(); let len = *r.pick(&[0u64, 1, 2, 3, 7, 100, 1000, 432_000, u64::MAX / 2, u64::MAX]); let len = if r.next() % 12 != 0 && (len == 0 || len > 1 << 40) { 100 } else { len }; let gen = *r.pick(&[0u64, 1, 50, 1000]); let gen = if r.next() % 40 == 0 { u64::MAX - 5 } else { gen };
        let e = if r.next() % 40 == 0 { *r.pick(&big) } else { r.next() % 6 }; let st = gen.wrapping_add(e.wrapping_mul(len)); let en = st.wrapping_add(len); let open = en.wrapping_add(len >> 1);
        let near = |r: &mut Rng| -> u64 { let b = *r.pick(&[st, en, open, gen, st.wrapping_add(len / 2)]); b.wrapping_add(*r.pick(&[0u64, 0, 1, 2, u64::MAX, u64::MAX - 1])) }; let val = |r: &mut Rng| -> u64 { match r.next() % 12 { 0 => 0, 1 => 1, 2 => *r.pick(&big), 3 => u64::MAX / 3, _ => r.next() % 1_000_000 } }; let ep = |r: &mut Rng| -> u64 { match r.next() % 8 { 0 => 0, 1 => e.wrapping_add(1), 2 => e.wrapping_sub(1), 3 => *r.pick(&big), _ => e } };
        let bps = |r: &mut Rng| -> u64 { match r.next() % 8 { 0 => 0, 1 => 10_000, 2 => 10_001, 3 => *r.pick(&big), _ => r.next() % 10_001 } };
        x.slot = near(&mut r); { let y = &mut x.accs[a(0)].1.data; put(y, 128, &u(len)); put(y, 136, &u(gen)); }
        if op == 3 && r.next() % 3 > 0 { x.slot = open.wrapping_add(r.next() % 50); }
        let mut tag = String::new();
        match op {
            1 => { let e = if q % 5 == 0 { e } else { x.slot.saturating_sub(gen) / len.max(1) }; let tk = c.ix.accounts[1].pubkey; let (pda, _) = Address::find_program_address(&[b"incp", tk.as_ref(), &u(e)], &d.prog); let mut p = x.accs[a(2)].1.clone(); p.data = vec![0; p.data.len()]; x.accs.push((pda, p)); x.ix.accounts[2].pubkey = pda; put(&mut x.ix.data, 1, &u(e));
                { let i = val(&mut r); let t = i.saturating_add(val(&mut r)); let ramp = match r.next() % 5 { 0 => 0, 1 => 1, 2 => (t - i) / 3, 3 => t - i, _ => (t - i) / e.max(1) }; let y = &mut x.accs[a(0)].1.data; put(y, 104, &u(i)); put(y, 112, &u(ramp)); put(y, 120, &u(t)); put(y, 160, &u(bps(&mut r))); put(y, 168, &u(bps(&mut r))); put(y, 176, &u(*r.pick(&[0, e, e.wrapping_add(1), e.wrapping_sub(1)]))); }
                let y = &mut x.accs[a(1)].1.data; put(y, 104, &u(bps(&mut r))); put(y, 112, &u(bps(&mut r))); put(y, 120, &u(*r.pick(&[0, e, e.wrapping_add(1), e.wrapping_sub(1)]))); }
            2 => { let was = x.accs[a(1)].1.data[4]; let kind = match r.next() % 9 { 0..=2 => 0u8, 3..=5 => 1, 6 | 7 => 2, _ => 3 }; tag = format!("receipt kind {kind} ");
                x.accs[a(1)].1.data[4] = kind; { let y = &mut x.accs[a(4)].1.data; let (k0, o0) = if was == 0 { (8, 40) } else { (16, 48) }; let (key, own) = (y[k0..k0 + 32].to_vec(), y[o0..o0 + 32].to_vec()); y.fill(0); if kind == 0 { y.resize(152, 0); put(y, 0, b"PVLR"); put(y, 8, &key); put(y, 40, &own); } else { y.resize(136, 0); put(y, 0, b"INSR"); put(y, 16, &key); put(y, 48, &own); } }
                { let y = &mut x.accs[a(2)].1.data; put(y, 40, &u(e)); put(y, 48, &u(if r.next() % 10 == 0 { 0 } else { val(&mut r) })); let v = val(&mut r); put(y, 56, &u(v)); }
                { let fresh = r.next() % 3; let y = &mut x.accs[a(3)].1.data; if fresh == 0 { y.fill(0); } else if y[0] == 0 { let (cf, tg, rc) = (c.ix.accounts[0].pubkey, c.ix.accounts[1].pubkey, c.ix.accounts[4].pubkey); put(y, 0, b"INCK"); put(y, 8, cf.as_ref()); put(y, 40, tg.as_ref()); put(y, 72, rc.as_ref()); }
                  if fresh == 2 && r.next() % 9 == 0 { let o = *r.pick(&[0usize, 8, 40, 72]); y[o] ^= 1; } y[4] = *r.pick(&[0u8, 0, 1, 2]); put(y, 136, &u(ep(&mut r))); put(y, 144, &u(near(&mut r))); put(y, 152, &u(val(&mut r))); }
                { let sh = val(&mut r); let y = &mut x.accs[a(4)].1.data; put(y, if kind == 0 { 72 } else { 8 }, &u(sh)); put(y, 88, &u(if r.next() % 2 == 0 { 0 } else { val(&mut r) })); put(y, 104, &u(near(&mut r))); put(y, 112, &u(if r.next() % 2 == 0 { 0 } else { near(&mut r) })); }
                if x.ix.data.len() > 1 { x.ix.data[1] = *r.pick(&[0u8, 1, 1, 2]); } }
            3 => { let cap = val(&mut r); let tot = val(&mut r); { let y = &mut x.accs[a(1)].1.data; put(y, 40, &u(e)); put(y, 48, &u(cap)); put(y, 56, &u(tot)); let m = match r.next() % 6 { 0 => cap, 1 => cap.wrapping_sub(1), 2 => u64::MAX, 3 => cap / 2, _ => 0 }; put(y, 64, &u(m)); }
                put(&mut x.accs[a(0)].1.data, 120, &u(match r.next() % 6 { 0 => cap, 1 => cap.wrapping_sub(1), 2 => cap.wrapping_add(1), _ => u64::MAX })); let y = &mut x.accs[a(2)].1.data; y[4] = *r.pick(&[0u8, 0, 0, 1, 2]); put(y, 136, &u(ep(&mut r))); let s = match r.next() % 6 { 0 => tot, 1 => tot.wrapping_add(1), 2 => 0, 3 => val(&mut r), _ => r.next() % tot.max(1) }; put(y, 152, &u(s)); }
            6 => { let y = &mut x.accs[a(1)].1.data; y[4] = *r.pick(&[0u8, 0, 1, 2]); put(y, 136, &u(e)); put(y, 152, &u(if r.next() % 3 == 0 { 0 } else { val(&mut r) })); match r.next() % 3 { 0 => x.ix.data.truncate(1), k => { x.ix.data.resize(2, 0); x.ix.data[1] = (k - 1) as u8; } } }
            _ => { let k = (q % 4) as u8; let kind = if k == 3 { *r.pick(&[0u8, 1, 2, 3, 255]) } else { k }; tag = format!("kind {kind} "); let delay = *r.pick(&[0u64, 1, 1, 1, 2, 5]); let delay = if r.next() % 30 == 0 { *r.pick(&big) } else { delay }; let id = r.next() % 5; let act = |r: &mut Rng| match r.next() % 5 { 0 => 0, 1 => e, 2 => e.wrapping_add(1), 3 => e.wrapping_add(2), _ => e.wrapping_sub(1) };
                let cnt = match r.next() % 6 { 0 => 0, 1 => 1024, _ => r.next() % 10 }; let vote = match r.next() % 4 { 0 => x.slot, 1 => x.slot.wrapping_sub(delay.wrapping_mul(len)), 2 => near(&mut r), _ => x.slot.wrapping_sub(1) };
                { let mx = match r.next() % 5 { 0 => cnt, 1 => 1024, 2 => 1025, _ => cnt + 1 }; let y = &mut x.accs[a(0)].1.data; put(y, 144, &u(delay)); put(y, 152, &u(mx)); put(y, 160, &u(bps(&mut r))); put(y, 168, &u(bps(&mut r))); put(y, 176, &u(act(&mut r))); put(y, 184, &u(cnt)); put(y, 192, &u(if r.next() % 4 == 0 { id + 1 } else { id })); put(y, 200, &u(bps(&mut r))); }
                { let y = &mut x.accs[a(1)].1.data; if r.next() % 12 != 0 { y[GP_PASSED] = if op == 8 { 2 } else { 1 }; } y[GP_ACTION] = kind; y[GP_KIND] = *r.pick(&[0u8, 1, 2, 4, 5]); put(y, GP_VALUE, &u(bps(&mut r))); put(y, GP_ID, &u(id)); put(y, GP_END, &u(vote)); }
                if op == 7 { put(&mut x.accs[a(2)].1.data, 72, &u(if r.next() % 5 == 0 { id + 1 } else { id })); } else { let ti = if op == 4 { 3 } else { 2 }; if op == 4 { x.accs[a(2)].1.data[4] = (r.next() % 9 == 0) as u8; }
                    let cf = c.ix.accounts[0].pubkey; let mut t = x.accs[a(ti)].1.clone(); let old = c.ix.accounts[ti].pubkey; if t.owner != d.prog || t.data.len() != 144 { t = Account { lamports: 2_000_000, data: vec![0; 144], owner: d.prog, ..Default::default() }; }
                    let base = Address::new_from_array([0x3c; 32]); let (pda, _) = Address::find_program_address(&[b"inct", cf.as_ref(), base.as_ref()], &d.prog); let key = if kind == 0 { pda } else { Address::new_from_array([0x3d; 32]) }; let _ = old;
                    if kind == 0 && op == 4 && r.next() % 8 != 0 { t.data.fill(0); } else { put(&mut t.data, 0, b"INCT"); put(&mut t.data, 8, cf.as_ref()); put(&mut t.data, 40, base.as_ref()); let z = if op == 8 && kind == 0 && r.next() % 5 != 0 { 0 } else { bps(&mut r) }; put(&mut t.data, 104, &u(z)); put(&mut t.data, 112, &u(bps(&mut r))); put(&mut t.data, 120, &u(act(&mut r))); put(&mut t.data, 136, &u(if r.next() % 4 == 0 { id + 1 } else { id })); }
                    if kind < 2 { x.ix.accounts[ti].pubkey = key; x.ix.accounts[ti].is_writable = true; x.accs.push((key, t)); put(&mut x.accs[a(1)].1.data, GP_TARGET, if kind == 0 { base.as_ref() } else { key.as_ref() }); } } }
        }
        d.run("schedule matrix", &format!("op {op} {tag}{q}"), &x); let o = d.last.0.clone().map(|z| z.replace("InstructionError(1, ", "")).unwrap_or("OK".into()); *d.ch.entry(format!("matrix op {op} {tag}: {o}")).or_default() += 1;
        if deep && d.last.0.is_none() { let fresh = if op == 2 { if x.accs[a(3)].1.data[0] == 0 { "new checkpoint " } else { "used checkpoint " } } else { "" }; good.entry(format!("{tag}{fresh}")).or_insert_with(|| x.clone()); }
    }
    for (t, x) in &good { inc_deep(d, x, t); inc_grid(d, x); }
}
const GP_PASSED: usize = 4; const GP_ACTION: usize = 5; const GP_KIND: usize = 6; const GP_VALUE: usize = 112; const GP_ID: usize = 40; const GP_END: usize = 120; const GP_TARGET: usize = 48;
const R_BURN: usize = 5; const R_SINK: usize = 264; const R_MINBATCH: usize = 336; const R_RATE: usize = 344; const R_EPOCHID: usize = 352; const R_ROLL: usize = 368; const E_BIDS: usize = 64; const E_CLAIMEDBIDS: usize = 104; const B_AMT: usize = 112;
const ESC: [u8; 4] = *b"GVES";
struct Rng(u64);
impl Rng { fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 } fn pick<'a, T>(&mut self, v: &'a [T]) -> &'a T { let i = self.next() as usize % v.len(); &v[i] } }
fn u(v: u64) -> Vec<u8> { v.to_le_bytes().to_vec() }
fn word(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }

/// every fault class. `only`: accounts whose bytes are changed. `full`: every byte, else words only.
fn faults(c: &Case, prog: Address, only: &[usize], full: bool) -> (Vec<(&'static str, F)>, Vec<F>) {
    let mut v: Vec<(&'static str, F)> = vec![("shape", F::Extra)]; let mut g: Vec<F> = vec![];
    let n = c.ix.accounts.len(); let dl = c.ix.data.len();
    let pool = [Address::new_from_array([7; 32]), Address::default(), prog];
    for i in 0..n {
        for j in 0..n { if i != j { v.push(("duplicate", F::Key(i, c.ix.accounts[j].pubkey))); } }
        for p in pool { v.push(("other key", F::Key(i, p))); }
        v.extend([("signer", F::NoSign(i)), ("signer", F::Sign(i)), ("readonly", F::Ro(i)), ("shape", F::Cut(i))]);
        if c.ix.accounts[i].is_signer { g.push(F::NoSign(i)); }
        if c.ix.accounts[i].is_writable { g.push(F::Ro(i)); }
        g.push(F::Key(i, pool[0])); g.push(F::Key(i, c.ix.accounts[(i + 1) % n].pubkey));
    }
    if n > 0 { g.push(F::Cut(n - 1)); }
    for l in 0..dl + 9 { v.push(("ix length", F::IxLen(l))); }
    if dl > 1 { g.extend([F::IxLen(dl - 1), F::IxLen(1)]); }
    if dl >= 9 { g.push(F::IxPut(1, u(0))); g.push(F::IxPut(1, u(u64::MAX))); }
    for b in 0..=255u8 { v.push(("opcode", F::IxPut(0, vec![b]))); }
    for l in 0..dl { for b in [1u8, 2, 0x80, 0xff] { v.push(("ix byte", F::IxPut(l, vec![c.ix.data[l] ^ b]))); } }
    let vals = |w: u64| [0, 1, w.wrapping_sub(1), w.wrapping_add(1), w.wrapping_mul(2), w / 2, 10_000, 10_001, 1_000_000, 1 << 63, u64::MAX - 1, u64::MAX, c.slot, c.slot + 1, c.slot.wrapping_sub(1), !c.slot, (!c.slot).wrapping_add(1), c.ts as u64];
    for l in 0..(dl.max(8) - 7) { if l + 8 <= dl { for w in vals(word(&c.ix.data, l)) { v.push(("ix word", F::IxPut(l, u(w)))); } } }
    let mut times: Vec<u64> = vec![];
    for a in 0..c.accs.len() {
        let d = &c.accs[a].1.data; let len = d.len();
        for l in [0, 1, 8, len.saturating_sub(1), len + 1, len + 8, len + 16, len.saturating_sub(16)] { v.push(("size", F::Len(a, l))); }
        for p in pool.iter().chain(c.ix.accounts.iter().map(|m| &m.pubkey)) { v.push(("owner", F::Owner(a, *p))); }
        g.push(F::Owner(a, pool[0])); if len > 0 { g.push(F::Len(a, len - 1)); g.push(F::Xor(a, 0, 1)); }
        if !only.contains(&a) { continue; }
        for o in (0..len / 8 * 8).step_by(8) {
            let w = word(d, o); if w > 1 && w < 1 << 40 { times.push(w); }
            if w != 0 && g.len() < 120 { g.push(F::Xor(a, o, 1)); }
            for x in if full { vals(w).to_vec() } else { vec![0, 1, w.wrapping_add(1), w.wrapping_sub(1), u64::MAX] } { if x != w { v.push(("account word", F::Put(a, o, u(x)))); } }
        }
        if full { for o in 0..len { for b in [1u8, 0x80, 0xff] { v.push(("account byte", F::Xor(a, o, b))); } } }
    }
    times.sort(); times.dedup(); let near: Vec<u64> = times.iter().cloned().filter(|w| *w <= c.slot.max(c.ts as u64) * 2).take(60).collect(); let small: Vec<u64> = times.iter().cloned().filter(|w| *w < 100_000).take(20).collect();
    let mut sl: Vec<u64> = vec![1, 2, c.slot + 1, c.slot + 9_000, c.slot + 9_001, u64::MAX / 2, u64::MAX - 1, u64::MAX];
    for w in &near { for d in std::iter::once(&0).chain(&small) { for e in [w + d - 1, w + d, w + d + 1] { sl.push(e); } } }
    sl.sort(); sl.dedup(); if sl.len() > 1500 { let k = sl.len() / 1500 + 1; sl = sl.into_iter().step_by(k).collect(); }
    for s in sl { v.push(("slot", F::Slot(s))); if s < i64::MAX as u64 { v.push(("timestamp", F::Ts(s as i64))); } }
    for t in [-1i64, 0, i64::MIN, i64::MAX, c.ts - 1, c.ts + 1, c.ts + 60, c.ts + 9_000, c.ts + 9_001] { v.push(("timestamp", F::Ts(t))); }
    g.push(F::Slot(c.slot + 1_000_000)); g.push(F::Slot(2));
    (v, g)
}
/// account bytes of the four feed formats (offsets of OracleAdapter.lean) at price `p` (E6)
fn feed(kind: u8, p: u64, slot: u64, ts: i64) -> Vec<u8> {
    let mut d; let mut put = |d: &mut Vec<u8>, o: usize, v: &[u8]| d[o..o + v.len()].copy_from_slice(v);
    match kind {
        0 => { d = vec![0; 32]; put(&mut d, 0, &0x4445_4546u32.to_le_bytes()); put(&mut d, 8, &u(p)); put(&mut d, 24, &u(slot)); }
        1 => { d = vec![0; 134]; put(&mut d, 0, &u(0xCDF4_7E9D_6323_F122)); d[40] = 1; put(&mut d, 73, &u(p * 100)); put(&mut d, 81, &u(100)); put(&mut d, 89, &(-8i32).to_le_bytes()); put(&mut d, 93, &u(ts as u64)); put(&mut d, 125, &u(slot)); }
        2 => { d = vec![0; 200 + 3 * 48]; put(&mut d, 0, &u(0x7549_8180_4245_B360)); d[8] = 2; d[138] = 8; d[143] = 9; d[148] = 3; d[152] = 2; put(&mut d, 248, &u(slot)); put(&mut d, 264, &u(p * 100)); }
        _ => { d = vec![0; 2392]; put(&mut d, 0, &u(0x28DB_D70A_C46C_1BC4)); let v = p as u128 * 1_000_000_000_000; put(&mut d, 2264, &v.to_le_bytes()); put(&mut d, 2280, &1_000_000_000_001u128.to_le_bytes()); d[2360] = 3; put(&mut d, 2368, &u(slot)); }
    } d
}
fn price_of(d: &[u8]) -> Option<u64> { if d.len() == 32 { return Some(word(d, 8)); } if d.len() < 133 || word(d, 0) != 0xCDF4_7E9D_6323_F122 { return None; }
    let (p, e) = (word(d, 73), i32::from_le_bytes(d[89..93].try_into().unwrap())); Some(if e <= -6 { p / 10u64.pow((-6 - e) as u32) } else { p * 10u64.pow((e + 6) as u32) }) }
/// the same call with every feed format (and quote feed, plain and hybrid) in place of the test's feed
fn feed_variants(name: &str, op: i64, c: &Case) -> Vec<Case> {
    let mut v = vec![]; let find = |k: &Address| c.accs.iter().position(|x| x.0 == *k);
    let (fi, ai) = match (name, op) { ("oracle_adapter.so", 1) => (2, 0), ("oracle_amm_matcher.so", 2) => (1, 0), _ => return v };
    let (Some(f), Some(a)) = (find(&c.ix.accounts[fi].pubkey), find(&c.ix.accounts[ai].pubkey)) else { return v }; let Some(p) = price_of(&c.accs[f].1.data) else { return v };
    for k in 0..4u8 {
        let mut x = c.clone(); x.accs[f].1.data = feed(k, p, c.slot, c.ts);
        if fi == 1 { for s in 0..8 { let b = 384 + s * 184; if x.accs[a].1.data[b + 40..b + 72] == c.accs[f].0.to_bytes() { x.accs[a].1.data[b] = k; x.accs[a].1.data[b + 1] = 0; } } v.push(x); continue; }
        if x.accs[a].1.data.len() != 312 { return v; }
        for q in 0..5u8 { for hybrid in [0u8, 8] {
            let mut y = x.clone(); y.ix.accounts.truncate(5); let d = &mut y.accs[a].1.data; d[5] = k; d[6] = 0; d[7] = hybrid; if hybrid != 0 { d.resize(328, 0); d[288..296].copy_from_slice(&u(5000)); y.ix.accounts[0].is_writable = true; }
            if q > 0 { let (qk, qo) = (Address::new_from_array([0x61; 32]), Address::new_from_array([0x62; 32])); d[6] = q - 1; d[7] |= 1; d[192..224].copy_from_slice(&qk.to_bytes()); d[224..256].copy_from_slice(&qo.to_bytes());
                y.ix.accounts.push(AccountMeta::new_readonly(qk, false)); y.accs.retain(|z| z.0 != qk); y.accs.push((qk, Account { lamports: 1 << 30, data: feed(q - 1, 1_000_000, c.slot, c.ts), owner: qo, ..Default::default() })); }
            v.push(y); } }
    }
    // Pyth with exponent 0 and +1: confidence small, zero and overflowing
    for x in v.clone() { if x.accs[f].1.data.len() != 134 { continue; } for (e, div) in [(0i32, 1_000_000u64), (1, 10_000_000)] { for conf in [0u64, 1, u64::MAX / 7] {
        let mut y = x.clone(); let d = &mut y.accs[f].1.data; d[73..81].copy_from_slice(&u((p / div).max(1))); d[81..89].copy_from_slice(&u(conf)); d[89..93].copy_from_slice(&e.to_le_bytes()); v.push(y); } } }
    for x in v.clone() { let Some(q) = x.accs.iter().position(|z| z.0 == Address::new_from_array([0x61; 32]) && z.1.data.len() == 134) else { continue }; for conf in [0u64, 1, u64::MAX / 7] {
        let mut y = x.clone(); let qx = x.accs[a].1.data[112..120].to_vec(); let _ = qx; let d = &mut y.accs[q].1.data; d[73..81].copy_from_slice(&u(1)); d[81..89].copy_from_slice(&u(conf)); d[89..93].fill(0); if conf == 1 { y.accs[a].1.data[112..120].copy_from_slice(&u(10_000)); } v.push(y); } }
    v
}
/// InitPool with every optional tail, both kinds, zero / nonzero delay and a pre-funded address; Deposit first / later, with / without floor, receipt as is / fresh / dirty
fn ins_variants(c: &Case, prog: Address) -> Vec<Case> {
    let mut v = vec![]; let at = |k: &Address| c.accs.iter().position(|x| x.0 == *k);
    if c.ix.data[0] == 0 {
        let mkt = c.ix.accounts[2].pubkey; let m = at(&mkt).unwrap(); let rent = word(&c.ix.data, 10);
        for (kind, tail, delay) in [(0u8, 0usize, 0u64), (0, 8, 0), (0, 8, 750), (0, 9, 0), (0, 9, 750), (0, 12, 1_512_000), (1, 9, 0), (1, 9, 750), (1, 12, 1_512_000)] { for cd in [0u64, 150, 1_512_000] {
            let tag: &[u8] = if kind == 0 { b"ins_pool" } else { b"buf_pool" }; let (cb, db) = (cd.to_le_bytes(), delay.to_le_bytes());
            let mut seeds: Vec<&[u8]> = vec![tag, mkt.as_ref(), &cb]; if delay > 0 { seeds.push(&db); }
            let (pool, bump) = Address::find_program_address(&seeds, &prog);
            for fund in [0u64, 1, rent - 1, rent, rent + 1] { if fund > 1 && cd != 150 { continue; }
                let mut x = c.clone(); x.accs.retain(|a| a.0 != c.ix.accounts[0].pubkey); x.ix.accounts[0].pubkey = pool;
                let mut d = vec![0u8, bump]; d.extend(cb); d.extend(u(rent)); let mut t = db.to_vec(); t.extend([kind, 0xaa, 0xbb, 0xcc]); d.extend(&t[..tail]); x.ix.data = d;
                let o = if kind == 0 { 368 } else { 408 }; let mi = x.accs.iter().position(|a| a.0 == mkt).unwrap(); x.accs[mi].1.data[o..o + 32].copy_from_slice(&pool.to_bytes());
                if fund > 0 { x.accs.push((pool, Account { lamports: fund, ..Default::default() })); }
                v.push(x); } } }
        let _ = m;
    } else if c.ix.data[0] == 1 {
        let (p, r) = (at(&c.ix.accounts[0].pubkey).unwrap(), at(&c.ix.accounts[1].pubkey).unwrap());
        for floor in [None, Some(1u64), Some(u64::MAX)] { for first in [false, true] { for rec in 0..5 {
            let mut x = c.clone(); x.ix.data.truncate(9); if let Some(f) = floor { x.ix.data.extend(u(f)); }
            if first { x.accs[p].1.data[16..24].fill(0); }
            if rec > 2 { let d = &mut x.accs[r].1.data; d.fill(0); d[..4].copy_from_slice(b"INSR"); d[8..16].copy_from_slice(&u(5000)); d[16..48].copy_from_slice(&c.ix.accounts[0].pubkey.to_bytes()); d[48..80].copy_from_slice(&c.ix.accounts[2].pubkey.to_bytes()); d[128..136].copy_from_slice(&u(if rec == 3 { 1 } else { u64::MAX })); }
            else if rec > 0 { x.accs[r].1.data.fill(if rec == 2 { 0xab } else { 0 }); x.accs[r].1.data[..4].fill(0); x.ix.accounts[1].is_signer = true; }
            v.push(x); } } }
    } v
}
/// limit matcher: a random book made from the orders already in it (or in the instruction): all types, flags, links, expiries
fn rand_book(c: &Case, r: &mut Rng, bi: usize) -> Case {
    let mut x = c.clone(); let old = c.accs[bi].1.data.clone(); let own = c.ix.data.first() == Some(&1) && c.ix.data.len() >= 54;
    let mut tpl: Vec<(u64, u64, u64)> = (0..8).map(|s| 256 + s * 80).filter(|o| old[*o] != 0).map(|o| (word(&old, o + 8), if word(&old, o + 16) > 0 { word(&old, o + 16) } else { word(&old, o + 24) }, word(&old, o + 32))).collect();
    if own { tpl.push((word(&c.ix.data, 6), word(&c.ix.data, 14).max(word(&c.ix.data, 22)), word(&c.ix.data, 30))); }
    for a in &c.accs { if a.1.data.len() > 200 && a.0 != c.accs[bi].0 && c.ix.data.first() == Some(&5) { tpl.push((word(&a.1.data, 8), 100_000_000, 1_000_000)); } }
    if tpl.is_empty() { tpl.push((1, 100_000_000, 1_000_000)); }
    let near = |r: &mut Rng, p: u64| -> u64 { let k = [0i64, 0, 1, -1, 10, -10, 50, -50, 100, -100, 200, -200, 500, -500, 2000, -2000]; (p as i128 + p as i128 * *r.pick(&k) as i128 / 10_000 + (r.next() % 3) as i128 - 1).max(1) as u64 };
    let rec = |r: &mut Rng, s: u64| -> Vec<u8> { let t = *r.pick(&tpl); let ty = if r.next() % 40 == 0 { 5 } else { (r.next() % 5) as u8 }; let q = t.2.max(4);
        let mut d = vec![0u8; 80]; d[0] = (r.next() % 6 != 0) as u8; if r.next() % 50 == 0 { d[0] = 7; } d[1] = ty; d[2] = (r.next() % 2) as u8; d[3] = if r.next() % 2 == 0 { 0 } else { (r.next() % 64) as u8 }; d[4] = if r.next() % 2 == 0 { 0xff } else { (r.next() % 10) as u8 };
        d[8..16].copy_from_slice(&u(if r.next() % 12 == 0 { t.0 + 1 } else { t.0 })); d[16..24].copy_from_slice(&u(if ty != 0 && r.next() % 2 == 0 { 0 } else { near(r, t.1) }));
        let qs = [q, q / 2, q / 4, q * 2, 1, q + 1, q - 1, q * 100]; d[24..32].copy_from_slice(&u(if ty == 4 { *r.pick(&qs) } else { near(r, t.1) })); d[32..40].copy_from_slice(&u(if r.next() % 30 == 0 { 0 } else { *r.pick(&qs) }));
        d[40..48].copy_from_slice(&u(*r.pick(&[0, 0, 0, s, s + 1, s.wrapping_sub(1), u64::MAX]))); d[48..56].copy_from_slice(&u(*r.pick(&[0, 1, 10, 50, 100, 500, 5000, 5001, 10_000, u64::MAX]))); d[56..64].copy_from_slice(&u(*r.pick(&[0, 0, 1, s, s.wrapping_sub(1), s.wrapping_sub(10), s + 1])));
        if r.next() % 20 == 0 { let i = 64 + (r.next() % 16) as usize; d[i] = r.next() as u8; } if r.next() % 20 == 0 { d[5] = r.next() as u8; } d };
    for s in 0..8usize { let keep = r.next() % 4 == 0; if !keep { let v = rec(r, c.slot); x.accs[bi].1.data[256 + s * 80..336 + s * 80].copy_from_slice(&v); } }
    for _ in 0..r.next() % 4 { let (i, j) = ((r.next() % 8) as usize, (r.next() % 8) as usize); if i != j { let d = &mut x.accs[bi].1.data; d[256 + i * 80 + 4] = j as u8; d[256 + j * 80 + 4] = i as u8; } }   // reciprocal pairs
    match c.ix.data.first() {
        Some(1) if own => { let v = rec(r, c.slot); let d = &mut x.ix.data; d[1] = (r.next() % 9) as u8; d[2] = v[1]; d[3] = v[2] * (1 + (r.next() % 200) as u8); d[4] = r.next() as u8; if r.next() % 2 == 0 { d[4] &= 0x1f; } d[5] = v[4]; d[6..14].copy_from_slice(&v[8..16]); d[14..22].copy_from_slice(&v[16..24]); d[22..30].copy_from_slice(&v[24..32]); d[30..38].copy_from_slice(&v[32..40]); d[38..46].copy_from_slice(&v[40..48]); d[46..54].copy_from_slice(&v[48..56]); }
        Some(3 | 5) if c.ix.data.len() >= 2 => { let s = (r.next() % 9) as usize; x.ix.data[1] = s as u8; if c.ix.data[0] == 5 && s < 8 && r.next() % 4 != 0 { let d = &mut x.accs[bi].1.data; d[256 + s * 80] = 1; d[257 + s * 80] = 3; if r.next() % 3 != 0 { d[259 + s * 80] &= !32; } } }
        _ => {}
    } x
}
static SEEN: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
fn take(k: &str, cap: u64) -> Option<u64> { let mut s = SEEN.lock().unwrap(); let e = s.entry(k.into()).or_default(); if *e >= cap { None } else { *e += 1; Some(*e) } }

fn harvest(svm: &LiteSVM, tx: &Transaction) {
    let Ok(name) = std::env::var("H_PROG") else { return };
    let ea = elf("DIFF_A"); let eb = elf("DIFF_B"); let old = std::fs::read(repo_root().join("build").join(&name)).unwrap();
    assert!(ea == old || eb == old || std::env::var("H_CONTROL").is_ok(), "the tests must load A or B");
    let m = &tx.message; let ns = m.header.num_required_signatures as usize;
    let is_t = |k: &Address| -> bool { let Some(p) = svm.get_account(k) else { return false }; if !p.executable || p.data.len() != 36 { return false; }
        let pd = Address::new_from_array(p.data[4..36].try_into().unwrap()); svm.get_account(&pd).map(|x| x.data.len() >= 45 + old.len() && x.data[45..45 + old.len()] == old[..]).unwrap_or(false) };
    let targets: Vec<Address> = m.account_keys.iter().cloned().filter(|k| is_t(k)).collect();
    if targets.is_empty() { return; }
    let ixs: Vec<Instruction> = m.instructions.iter().map(|i| Instruction { program_id: m.account_keys[i.program_id_index as usize], data: i.data.clone(),
        accounts: i.accounts.iter().map(|&k| AccountMeta { pubkey: m.account_keys[k as usize], is_signer: (k as usize) < ns, is_writable: m.is_maybe_writable(k as usize, None) }).collect() }).collect();
    let mut limit = vec![2u8]; limit.extend(1_400_000u32.to_le_bytes());
    let mut pre: Vec<Instruction> = vec![Instruction { program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(), accounts: vec![], data: limit }];
    pre.extend(ixs.iter().filter(|i| cb(&i.program_id) && i.data.first() != Some(&2)).cloned());
    let mut st = svm.clone().with_sigverify(false).with_blockhash_check(false);
    for ix in ixs.iter().filter(|i| !cb(&i.program_id)) {
        let clk: Clock = st.get_sysvar();
        for t in &targets {
            if !(ix.program_id == *t || ix.accounts.iter().any(|a| a.pubkey == *t)) { continue; }
            let mk = |ix: &Instruction| { let mut accs: Vec<(Address, Account)> = vec![]; for a in &ix.accounts { if accs.iter().any(|x| x.0 == a.pubkey) { continue; } if let Some(x) = st.get_account(&a.pubkey) { if !x.executable { accs.push((a.pubkey, x)); } } }
                Case { ix: ix.clone(), accs, slot: clk.slot, ts: clk.unix_timestamp } };
            let mut todo: Vec<(&str, Case)> = vec![(if ix.program_id == *t { "direct" } else { "through CPI" }, mk(ix))]; 
            if name == "matcher.so" && ix.program_id == *t && ix.data.first() == Some(&0) && ix.data.len() >= 28 && ix.accounts.len() == 2 {
                let mut n = st.clone(); let msg = Message::new(&[&pre[..], &[ix.clone()]].concat(), Some(&m.account_keys[0]));
                if n.send_transaction(Transaction::new_unsigned(msg)).is_ok() { for paused in [0u8, 1, 0xff] {
                    let mut data = ix.data[..28].to_vec(); data[0] = 1; data[1] = paused; data[2..4].fill(0); data[4] ^= 3;
                    let mut c = mk(&Instruction { program_id: *t, accounts: ix.accounts.clone(), data }); for x in &mut c.accs { x.1 = n.get_account(&x.0).unwrap_or_default(); }
                    todo.push(("made up", c)); } }
            }
            let mut n_top = todo.len();
            while let Some((how, c)) = todo.pop() {
                let mut d = Diff::new(&st, *t, pre.clone());
                let (err, cu, calls) = d.run("base", "base", &c);
                if n_top > 0 { n_top = 0; for k in &calls { let mut k = k.clone(); if name == "oracle_amm_matcher.so" && k.data.first().map(|o| *o == 3 || *o == 4).unwrap_or(false) { k.accounts[2].is_signer = true; } todo.push(("inner as direct", mk(&k))); } }
                if err.is_none() && (how == "direct" || how.starts_with("inner")) && c.ix.data.first().map(|o| (*o == 1 && name == "oracle_adapter.so") || (*o == 2 && name == "oracle_amm_matcher.so")).unwrap_or(false) && take("feeds", env("H_FEEDS", 6)).is_some() {
                    for y in feed_variants(&name, c.ix.data[0] as i64, &c) { todo.push(("made feed", y)); } }
                if err.is_none() && how == "direct" && name == "insurance_module.so" && matches!(c.ix.data.first(), Some(0 | 1)) {
                    let kd = if c.ix.data[0] == 1 { c.accs[0].1.data[5] } else { 0 };
                    if take(&format!("ins {} {kd} {}", c.ix.data[0], c.ix.data[0] == 1 && word(&c.accs[0].1.data, 16) == 0), 3).is_some() { for y in ins_variants(&c, *t) { todo.push(("made up", y)); } } }
                if err.is_none() && how == "direct" && name == "incentives_module.so" && matches!(c.ix.data.first(), Some(3 | 4)) && take(&format!("inc made {}", c.ix.data[0]), 3).is_some() { for y in inc_made(&c) { todo.push(("made up", y)); } }
                if err.is_none() && how == "direct" && name == "reward_module.so" && matches!(c.ix.data.first(), Some(0 | 3)) && take(&format!("rew made {}", c.ix.data[0]), 2).is_some() { for y in reward_made(&c) { todo.push(("made up", y)); } }
                // vault: the matured-withdrawal settlement (Op 9) of the same receipt, made from every successful withdrawal (upstream has none on a vault with an open position)
                if err.is_none() && how == "direct" && name == "percolator_vault.so" && c.ix.data.first() == Some(&3) && take(&format!("settle {}", c.ix.accounts.len()), 6).is_some() {
                    for part in [1u64, 3] { let mut x = c.clone(); let burn = (word(&c.ix.data, 1) / part).max(1); x.ix.data = vec![9]; x.ix.accounts[2].is_signer = false;
                        x.accs[0].1.data[296..304].copy_from_slice(&u(burn)); let d = &mut x.accs[1].1.data; d[88..96].copy_from_slice(&u(burn)); d[96..104].copy_from_slice(&u(1)); d[112..120].copy_from_slice(&u(1)); d[120..128].copy_from_slice(&u(u64::MAX)); todo.push(("made up", x)); } }
                if cu < 0 { continue; }  // the program was not entered
                if std::env::var("H_OPS").map(|o| !o.split(',').any(|o| o.parse().ok() == c.ix.data.first().cloned())).unwrap_or(false) { continue; }
                if name == "percolator.so" && how == "direct" && c.ix.data.first() == Some(&23) && env("H_E62", 0) > 0 { *d.ch.entry(format!("op 23 test calls with k = {}: {}", c.ix.data[1], short0(&err))).or_default() += 1; }
                let op = c.ix.data.first().cloned().map(|x| x as i64).unwrap_or(-1);
                let what = if how == "through CPI" { let q = std::fs::read(repo_root().join("build/percolator.so")).unwrap(); let p = st.get_account(&ix.program_id).and_then(|p| st.get_account(&Address::new_from_array(p.data[4..36].try_into().unwrap()))).unwrap(); if p.data.len() >= 45 + q.len() && p.data[45..45 + q.len()] == q[..] { "Core" } else { "Vault/other" } } else { "" };
                let e = err.clone().unwrap_or("OK".into()); let label = format!("{how} {what} op {op}");
                let b = |a: usize, o: usize| c.accs.get(a).and_then(|x| x.1.data.get(o)).cloned().unwrap_or(0); let i = |o: usize| c.ix.data.get(o).cloned().unwrap_or(0);
                let var = match (name.as_str(), op) { ("oracle_adapter.so", 0) => format!("feed {} quote {} size {} ix {}", i(2), i(3), c.accs[0].1.data.len(), c.ix.data.len()),
                    ("oracle_adapter.so", 1) => format!("{}feed {} quote {} flags {} size {}", if c.accs.iter().any(|x| x.0 == Address::new_from_array([0x61; 32]) && x.1.data.len() == 134 && x.1.data[92] == 0) { "quote exp>=0 " } else if b(0, 5) == 1 && b(2, 92) == 0 && b(2, 40) == 1 { "exp>=0 " } else { "" }, b(0, 5), b(0, 6), b(0, 7), c.accs[0].1.data.len()),
                    ("oracle_amm_matcher.so", 2) => format!("feed bytes {} paused {} accounts {}", c.accs.get(1).map(|x| x.1.data.len()).unwrap_or(0), b(0, 168), c.ix.accounts.len()), ("matcher.so", 2) => format!("legs {}", i(1)), ("insurance_module.so", 0) => format!("kind {} tail {} delay {} prefund {}", if c.ix.data.len() > 26 { i(26) } else { 0 }, c.ix.data.len() as i64 - 18, if c.ix.data.len() > 25 { word(&c.ix.data, 18) } else { 0 }, c.accs.iter().find(|x| x.0 == c.ix.accounts[0].pubkey).map(|x| x.1.lamports).unwrap_or(0)),
                    ("insurance_module.so", 1) => format!("kind {} {} receipt {} ix {}", b(0, 5), if c.accs[0].1.data.len() == 168 && word(&c.accs[0].1.data, 16) == 0 { "first" } else { "later" }, if b(1, 0) == 0 { "fresh" } else { "existing" }, c.ix.data.len()),
                    ("reward_module.so", _) => { let ac = |k: usize| c.ix.accounts.get(k).and_then(|m| c.accs.iter().find(|x| x.0 == m.pubkey)).map(|x| x.1.data.clone()).unwrap_or_default(); let by = |k: usize, o: usize| ac(k).get(o).cloned().unwrap_or(0); let wd = |k: usize, o: usize| { let d = ac(k); if d.len() >= o + 8 { word(&d, o) } else { 0 } };
                        match op { 0 => format!("burnMode {} accounts {} target mint {} quote mint {}", i(2), c.ix.accounts.len(), ac(9).len(), ac(6).len()), 1 => format!("market {} accrued {}", if ac(3).len() == 0 { "closed" } else { "open" }, wd(3, MKT_REWARD_ACCRUED) > 0),
                            2 => format!("receipt {}", if by(2, 0) == 0 { "fresh" } else { "used" }), 3 => format!("burnMode {} bids {}", by(0, R_BURN), wd(1, E_BIDS) > 0), 4 => format!("bids {} last {}", wd(1, E_BIDS) > 0, wd(1, E_BIDS) == wd(1, E_CLAIMEDBIDS) + wd(2, B_AMT)), _ => String::new() } }
                    ("limit_matcher.so", 1) => format!("type {} link {}", i(2), if i(5) == 255 { "no" } else { "yes" }),
                    ("matcher.so", 1) => format!("paused {}", i(1)), _ => format!("accounts {}", c.ix.accounts.len()) };
                d.save(&format!("{label}|{e}|{var}"), "base");
                // path key: outcome, shape, and a coarse CU bucket (another branch costs another amount)
                if name == "incentives_module.so" && std::env::var("H_STAMP").is_ok() { for i in 0..c.accs.len() { if c.accs[i].1.data.len() == 152 && c.accs[i].1.data[..4] == *b"PVLR" { let k0 = c.accs[i].0; for s in [1u32, 2, 77, 1 << 31, u32::MAX] { let mut z = c.clone(); z.accs[i].1.data[4..8].copy_from_slice(&s.to_le_bytes());
                    let mut e = Diff::new(&st, *t, pre.clone()); e.want = true; e.run("base", "base", &c); let (l0, mut p0) = (e.last.clone(), e.post.take()); e.run("base", "stamp", &z); let mut p1 = e.post.take(); for p in [&mut p0, &mut p1] { if let Some(p) = p { p.remove(&k0); } }
                    println!("STAMP {label} {} stamp {s}: {}", l0.1.clone().unwrap_or("OK".into()), if l0 == e.last && p0 == p1 { "same" } else { "DIFFERENT" }); } } } }
                if name == "percolator.so" && env("H_FUND", 0) > 0 && matches!(op, 7 | 11 | 12 | 23) && focus(op) { let sp = if op == 11 && c.ix.data.len() >= 18 { (word(&c.ix.data, 10) != 0) as u8 } else { 0 }; let ol = open_legs(&c, *t); if (err.is_none() || is107(&err)) && take(&format!("fund {op} {} {} {} {sp} {ol}", i(1), if op == 23 { i(2) } else { 0 }, err.is_none()), env("H_FUND", 0)).is_some() { let mut d = Diff::new(&st, *t, pre.clone()); d.op0 = Some(c.ix.data.first().cloned()); d.ch.insert(format!("342 base Op {op} byte1 {} {} legs {ol}", i(1), if err.is_none() { "OK" } else { "107" }), 1); fund342(&mut d, &c); d.save(&format!("{label}|{e}|planted"), "planted"); } }
                if name == "percolator_vault.so" && env("H_378", 0) > 0 && op == 6 && err.is_none() && take(&format!("fund378 {}", w32(&c)), 3).is_some() { let mut d = Diff::new(&st, *t, pre.clone()); d.op0 = Some(Some(6)); fund378(&mut d, &c); d.save(&format!("{label}|{e}|planted"), "planted"); }
                if env("H_TOK", 0) > 0 && take(&format!("tok {label}|{}|{}|{}", c.ix.accounts.len(), i(1) * (op != 7) as u8, err.is_none()), if err.is_none() { env("H_TOK", 0) } else { 1 }).is_some() { let mut d = Diff::new(&st, *t, pre.clone()); d.op0 = Some(c.ix.data.first().cloned()); tokpass(&mut d, &c); if d.n > 0 { d.save(&format!("{label}|{e}|token program"), "token"); } }
                if env("H_LAM", 0) > 0 && err.is_none() && take(&format!("lam {label}|{}|{}|{}", c.ix.accounts.len(), i(1), ins_sort(&name, &c)), env("H_LAM", 0)).is_some() { let mut d = Diff::new(&st, *t, pre.clone()); d.op0 = Some(c.ix.data.first().cloned()); lamports(&mut d, &c, &st, *t, &label); d.save(&format!("{label}|{e}|lamports"), "lamports"); }
                let nk = c.ix.accounts.len(); let key = format!("{label}|{e}|{nk}|{var}{}|{}|{}", ins_sort(&name, &c), c.ix.data.len(), if err.is_none() { cu / 100 } else { 0 });
                let capped = take(&key, 1).and_then(|_| take(&format!("{label}|{}|{}", err.is_none(), ins_sort(&name, &c)), if err.is_none() { env("H_CAP", 12) } else { env("H_CAPERR", 4) }));
                let Some(k) = capped else { continue };
                let light = name == "percolator.so" && !focus(op); let full = k == 1 && err.is_none() && !light; if light && k > env("H_LIGHTCAP", 2) { continue; } let mut d = Diff::new(&st, *t, pre.clone());
                let only: Vec<usize> = (0..c.accs.len()).filter(|i| how != "through CPI" || c.accs[*i].1.owner == *t).collect();
                let only = if light { vec![] } else { only }; let (fs, g) = faults(&c, *t, &only, full);
                d.run("base", "base", &c);
                for (gr, f) in &fs { let mut x = c.clone(); apply(&mut x, f); d.run(gr, &format!("{f:?}"), &x); }
                if full { for i in 0..g.len() { for j in i + 1..g.len() { let mut x = c.clone(); apply(&mut x, &g[i]); apply(&mut x, &g[j]); d.run("fault pair", &format!("{:?}+{:?}", g[i], g[j]), &x); } } }
                if how == "direct" && err.is_none() && name == "oracle_amm_matcher.so" && op == 0 { if let Some(q) = take(&format!("amm matrix {}", i(2)), env("H_MATRIX", 3)) {
                    amm_matrix(&mut d, &c, q == 1); for n in [2usize, 3] { if let Some(x) = more_markets(&c, n) { let (e, _, _) = d.run("base", "made markets", &x); assert!(e.is_none() || adapters(&c).iter().any(|i| tainted(&c.accs[*i].1.data)), "made Init with {n} markets: {e:?}"); amm_matrix(&mut d, &x, q == 1 && n == 2); } } } }
                if how != "through CPI" && err.is_none() && env("H_11", 0) > 0 && take(&format!("made11 {op}"), env("H_M11", 2)).is_some() { let mut d = Diff::new(&st, *t, pre.clone()); d.op0 = Some(c.ix.data.first().cloned()); d.run("base", "base", &c); made11(&mut d, &c, *t); d.save(&format!("{label}|{e}|made11"), "made"); }
                if how == "direct" && name == "governance_module.so" && op == 8 { if let Some(q) = take("gov matrix", env("H_MATRIX", 3)) { gov_matrix(&mut d, &c, q == 1); } }
                if how == "direct" && err.is_none() && name == "governance_module.so" && env("H_ORDER", 0) > 0 && take(&format!("order {op}"), env("H_ORDER", 0)).is_some() { gov_order(&mut d, &c); }
                if how == "direct" && name == "percolator.so" && matches!(op, 7 | 11 | 12 | 23) { *d.ch.entry(format!("op {op} {} open legs before {}", if err.is_none() { "OK" } else { "fails" }, open_legs(&c, *t))).or_default() += 1; }
                if how == "direct" && err.is_none() && name == "percolator.so" && op == 11 && focus(11) && c.ix.accounts.len() >= 6 { let q = take(&format!("op11 {} {} {}", c.ix.accounts.len(), i(1), c.ix.accounts[3].pubkey == c.ix.accounts[5].pubkey), 1).is_some(); if q || take(&format!("op11 cu {} {}", i(1), cu / 500), 1).is_some() { trade11(&mut d, &c, q); } }
                if how == "direct" && err.is_none() && name == "limit_matcher.so" && op == 3 && take("cancel", 2).is_some() { if let Some(bi) = c.accs.iter().position(|x| x.1.owner == *t && x.1.data.len() == 896) { limit_cancel(&mut d, &c, bi); } }
                if how == "direct" && err.is_none() && name == "percolator.so" && op == 13 && focus(13) && take(&format!("op13 {} {}", c.ix.accounts.len(), cu / 100), 1).is_some() { clear_dead_leg(&mut d, &c); }
                if how != "through CPI" && err.is_none() && name == "reward_module.so" && op == 0 && take(&format!("mints {var}"), 1).is_some() { reward_mints(&mut d, &c); }
                if how != "through CPI" && err.is_none() && name == "reward_module.so" && take(&format!("order {op} {var}"), 1).is_some() { reward_order(&mut d, &c); }
                if how != "through CPI" && err.is_none() && name == "incentives_module.so" && env("H_INC", 0) > 0 && { let q = take(&format!("inc {op}"), 3); if let Some(q) = q { inc_matrix(&mut d, &c, op as u8, env("H_INC", 0), q == 1 && env("H_DEEPINC", 1) != 0); } q.is_some() } { if op == 0 { inc_init(&mut d, &c); } }
                if how != "through CPI" && err.is_none() && name == "incentives_module.so" && take(&format!("order {op} {var}"), 1).is_some() { reward_order(&mut d, &c); }
                if how == "direct" && err.is_none() && name == "reward_module.so" && op == 1 && take(&format!("start {var}"), 1).is_some() { reward_start(&mut d, &c); }
                if how == "direct" && err.is_none() && name == "percolator.so" && focus(op) && env("H_E62", 0) > 0 { match op {
                    2 => if take(&format!("e62 2 {}", c.ix.data.len()), 1).is_some() { op2_lengths(&mut d, &c); },
                    12 if i(1) == 1 && c.ix.accounts.len() >= 9 => if let Some(q) = take("e62 12", 4) { op12_mode1(&mut d, &c, q == 1); },
                    13 => if take(&format!("e62 13 {}", c.ix.accounts.len()), 1).is_some() { op13_open(&mut d, &c); },
                    23 => if let Some(q) = take(&format!("e62 23 {}", i(1)), 2) { op23_header(&mut d, &c, q == 1); },
                    _ => {} } }
                if how != "through CPI" && err.is_none() && name == "insurance_module.so" && env("H_INSD", 0) > 0 {
                    let kd = if op == 0 { if c.ix.data.len() > 26 { c.ix.data[26] } else { 0 } } else { c.accs.iter().find(|a| a.0 == c.ix.accounts[0].pubkey).map(|a| a.1.data[5]).unwrap_or(0) }; let more = if op == 2 { let (p, r) = (&c.accs[0].1.data, 0); let _ = r; format!("delay {}", word(p, 152) > 0) } else if op == 1 { var.clone() } else { format!("{}", c.ix.data.len()) };
                    let more = if env("H_INSD", 0) == 2 { String::new() } else { more }; if (!matches!(op, 1 | 2) || [0usize, 1, 4].iter().all(|i| c.accs.iter().any(|x| x.0 == c.ix.accounts[*i].pubkey))) && take(&format!("insdeep {op} {kd} {more}"), 1).is_some() { inc_deep(&mut d, &c, &format!("kind {kd} {more} ")); if op <= 2 { ins_alone(&mut d, &c); } }
                    if op == 0 && take("ins grid 0", 1).is_some() { ins_init(&mut d, &c); } if op == 1 && take(&format!("ins grid 1 {kd}"), 1).is_some() { ins_deposit_grid(&mut d, &c); } if op == 2 && [0usize, 1, 4].iter().all(|i| c.accs.iter().any(|x| x.0 == c.ix.accounts[*i].pubkey)) && take(&format!("ins grid 2 {}", ins_sort(&name, &c)), 1).is_some() { ins_withdraw_grid(&mut d, &c, env("H_INSW", 60000)); } }
                let mut r = Rng(0x9e37_79b9_7f4a_7c15 ^ (k << 20) ^ op as u64);
                for q in 0..if light { env("H_RAND", 2000) / 10 } else { env("H_RAND", 2000) } { let mut x = c.clone(); let mut id = String::new();
                    for _ in 0..2 + r.next() % 3 { let f = if r.next() % 4 == 0 { r.pick(&g).clone() } else { r.pick(&fs).1.clone() }; id += &format!("{f:?}+"); apply(&mut x, &f); }
                    d.run("random mix", &format!("{q}:{id}"), &x); }
                if name == "limit_matcher.so" && err.is_none() { if let Some(bi) = c.accs.iter().position(|x| x.1.owner == *t && x.1.data.len() == 896) {
                    for q in 0..env("H_BOOKS", 6000) { let x = rand_book(&c, &mut r, bi); d.run("random book", &format!("{q}"), &x); } } }
                d.save(&format!("{label}|{e}|{var}"), if full { "full" } else { "words" });
            }
        }
        // state for the next instruction of this transaction
        let msg = Message::new(&[&pre[..], &[ix.clone()]].concat(), Some(&m.account_keys[0]));
        if st.send_transaction(Transaction::new_unsigned(msg)).is_err() { break; }
    }
}
pub trait HSend { fn hsend(&mut self, tx: Transaction) -> litesvm::types::TransactionResult; }
impl HSend for LiteSVM { fn hsend(&mut self, tx: Transaction) -> litesvm::types::TransactionResult { if std::env::var("H_WIN").is_ok() { return wins(self, tx); } #[cfg(test)] if std::env::var("H_CLOSE9").is_ok() { super::boring_tests::close9::sweep(self, &tx); return self.send_transaction(tx); } harvest(self, &tx); self.send_transaction(tx) } }
/// Governance: Op 8 after other instructions of the same transaction (states that cannot exist between transactions)
#[test]
fn gov_sequences() {
    if !is_gov() || std::env::var("H_SEQ").is_err() { return; }
    let k = |b: u8| Address::new_from_array([b; 32]); let (gov, prop, voter, dest, realm, other) = (k(0x11), k(0x22), k(0x33), k(0x44), k(0x55), k(0x66)); let sys = Address::default();
    let (rec, _) = Address::find_program_address(&[b"govr", prop.as_ref(), voter.as_ref()], &gov);
    let mut rl = vec![0u8; 88]; put(&mut rl, 0, b"GVRL"); put(&mut rl, 40, &u(100)); put(&mut rl, 48, &u(8));
    let mut pr = vec![0u8; 144]; put(&mut pr, 0, b"GVRP"); put(&mut pr, 8, realm.as_ref()); put(&mut pr, 40, &u(7)); put(&mut pr, 120, &u(1000));
    let mut rc = vec![0u8; 80]; put(&mut rc, 0, b"GVVT"); rc[4] = 1; put(&mut rc, 8, realm.as_ref()); put(&mut rc, 40, &u(7)); put(&mut rc, 48, voter.as_ref());
    let acc = |l: u64, d: &Vec<u8>, o: Address| Account { lamports: l, data: d.clone(), owner: o, ..Default::default() }; let none = Account::default();
    let m = |k: Address, s: bool| AccountMeta::new(k, s); let r = |k: Address, s: bool| AccountMeta::new_readonly(k, s);
    let sysix = |tag: u32, parts: &[&[u8]], a: Vec<AccountMeta>| Instruction { program_id: sys, accounts: a, data: [&tag.to_le_bytes()[..], &parts.concat()].concat() };
    let close9 = Instruction { program_id: gov, accounts: vec![m(prop, false), r(realm, false), m(dest, false)], data: vec![9] };
    let op8 = Instruction { program_id: gov, accounts: vec![m(rec, false), r(prop, false), r(voter, true), m(dest, false)], data: vec![8] };
    let dust = |l: u64| sysix(2, &[&u(l)], vec![m(k(0x5a), true), m(prop, false)]);
    let assign = |o: Address| sysix(1, &[o.as_ref()], vec![m(prop, true)]);
    let create = |l: u64, n: u64, o: Address| sysix(0, &[&u(l), &u(n), o.as_ref()], vec![m(k(0x5a), true), m(prop, true)]);
    let alloc = |n: u64| sysix(8, &[&u(n)], vec![m(prop, true)]);
    let live = acc(1_893_120, &pr, gov);
    let cases: Vec<(&str, Account, Vec<Instruction>)> = vec![
        ("vote over: CloseVoteRecord alone", live.clone(), vec![]),
        ("CloseProposal, CloseVoteRecord", live.clone(), vec![close9.clone()]),
        ("CloseProposal, dust, CloseVoteRecord", live.clone(), vec![close9.clone(), dust(1_893_120)]),
        ("purged: CloseVoteRecord alone", none.clone(), vec![]),
        ("purged: dust, CloseVoteRecord", none.clone(), vec![dust(890_880)]),
        ("purged: proposal key assigns itself to governance (0 lamports, 0 bytes), CloseVoteRecord", none.clone(), vec![assign(gov)]),
        ("purged: create_account with 0 lamports, 0 bytes, owner governance, CloseVoteRecord", none.clone(), vec![create(0, 0, gov)]),
        ("purged: the same, then assigned to another program? (refused by the System program)", none.clone(), vec![create(0, 0, gov), assign(other)]),
        ("purged: allocate 144 bytes with 0 lamports, owner governance, CloseVoteRecord", none.clone(), vec![alloc(144), assign(gov)]),
        ("purged: create_account 890,880 lamports, 0 bytes, owner governance, CloseVoteRecord", none.clone(), vec![create(890_880, 0, gov)]),
        ("purged: create_account 144 zero bytes, owner governance, CloseVoteRecord", none.clone(), vec![create(1_893_120, 144, gov)]),
        ("purged: create_account 144 bytes, owner other program, CloseVoteRecord", none.clone(), vec![create(1_893_120, 144, other)]),
        ("dusted: proposal key assigns itself to another program, CloseVoteRecord", acc(890_880, &vec![], sys), vec![assign(other)]),
    ];
    let mut svm = super::mainnet_svm(); super::set_slot(&mut svm, 5000);
    let mut limit = vec![2u8]; limit.extend(1_400_000u32.to_le_bytes()); let cu = Instruction { program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(), accounts: vec![], data: limit };
    for (nm, p, pre) in cases {
        let mut all = vec![cu.clone()]; all.extend(pre); let mut d = Diff::new(&svm, gov, all); d.plain = true;
        let c = Case { ix: op8.clone(), accs: vec![(rec, acc(1_447_680, &rc, gov)), (prop, p), (voter, acc(1_000_000, &vec![], sys)), (dest, acc(1_000_000, &vec![], sys)), (realm, acc(1_503_360, &rl, gov))], slot: 5000, ts: 1_700_000_000 };
        d.run("seq", nm, &c); println!("SEQ {} | old {} | new {} | {}", if d.nbad == 0 { "same     " } else { "DIFFERENT" }, d.last.0.clone().unwrap_or("OK".into()), d.last.1.clone().unwrap_or("OK".into()), nm);
        for b in &d.bad { println!("SEQ       {b}"); }
    }
}
/// Governance ops that upstream's tests never call (2 Unlock, 6 AllocVoteRecord, 7 CloseVoteEscrow), and the life of a vote record around a purged proposal, as real transactions through hsend
#[test]
fn gov_made() {
    if !is_gov() { return; }
    let mut svm = super::mainnet_svm(); super::set_slot(&mut svm, 100); let gov = Keypair::new().pubkey(); let elf_b = std::fs::read(repo_root().join("build/governance_module.so")).unwrap(); svm.add_program(gov, &elf_b).unwrap();
    let new_rules = std::env::var("H_NEWRULES").is_ok();
    let payer = Keypair::new(); svm.airdrop(&payer.pubkey(), 100_000_000_000).unwrap(); let voter = Keypair::new(); svm.airdrop(&voter.pubkey(), 1_000_000_000).unwrap();
    let mint = Keypair::new().pubkey(); svm.set_account(mint, Account { lamports: 10_000_000, data: super::make_spl_mint(6, 1_000_000, &payer.pubkey()), owner: TOKEN_PROGRAM_ID, ..Default::default() }).unwrap();
    let realm = super::create_prog_acc_kp(&mut svm, &gov, 88); let (auth, _) = Address::find_program_address(&[b"govv", realm.pubkey().as_ref()], &gov);
    let vault = super::create_tok_acc(&mut svm, &mint, &auth, 0); let tok = super::create_tok_acc(&mut svm, &mint, &voter.pubkey(), 1_000); let esc = super::create_prog_acc_kp(&mut svm, &gov, 88);
    let sys = Address::default(); let m = |k: Address, s: bool| AccountMeta::new(k, s); let r = |k: Address, s: bool| AccountMeta::new_readonly(k, s); let (rk, vk, ek) = (realm.pubkey(), voter.pubkey(), esc.pubkey());
    fn go(svm: &mut LiteSVM, p: &Keypair, ks: &[&Keypair], ix: Instruction, want: Option<u32>, what: &str) {
        svm.expire_blockhash(); let mut all = vec![p]; all.extend(ks); let tx = Transaction::new(&all, Message::new(&[ix], Some(&p.pubkey())), svm.latest_blockhash()); let e = svm.hsend(tx).err().map(|e| format!("{:?}", e.err));
        println!("MADE {what}: {}", e.clone().unwrap_or("OK".into())); assert_eq!(e, want.map(|c| format!("InstructionError(0, Custom({c}))")), "{what}");
    }
    let g = |data: Vec<u8>, accounts: Vec<AccountMeta>| Instruction { program_id: gov, accounts, data }; let n = |op: u8, v: u64| [vec![op], u(v)].concat();
    go(&mut svm, &payer, &[&realm], g(n(0, 100), vec![m(rk, true), r(mint, false), r(vault, false), r(TOKEN_PROGRAM_ID, false)]), None, "op 0 init realm");
    go(&mut svm, &payer, &[&voter, &esc], g(n(1, 600), vec![r(rk, false), m(ek, true), r(vk, true), m(tok, false), r(mint, false), m(vault, false), r(TOKEN_PROGRAM_ID, false)]), None, "op 1 lock");
    let mut props = vec![];
    for round in 0..3u8 {
        let prop = super::create_prog_acc_kp(&mut svm, &gov, 144); let pk = prop.pubkey(); let mut d = vec![0u8; 75]; d[0] = 3; d[1] = 2; d[3] = 9;
        go(&mut svm, &payer, &[&prop], g(d, vec![m(rk, false), m(pk, true), r(mint, false)]), None, "op 3 create proposal");
        let (rec, _) = Address::find_program_address(&[b"govr", pk.as_ref(), vk.as_ref()], &gov);
        if round == 1 { svm.airdrop(&rec, 890_880).unwrap(); } // someone pre-funded the record address
        let rent = [1_447_680u64, 1_447_680 - 890_880, 1_447_680][round as usize]; let data = [n(6, rent), pk.to_bytes().to_vec(), vk.to_bytes().to_vec()].concat();
        go(&mut svm, &payer, &[], g(data, vec![m(payer.pubkey(), true), m(rec, false), r(sys, false)]), None, "op 6 allocate vote record");
        go(&mut svm, &payer, &[&voter], g(vec![4], vec![m(pk, false), m(ek, false), m(rec, false), r(vk, true)]), None, "op 4 vote");
        props.push((prop, rec));
    }
    let dest = Keypair::new().pubkey(); svm.airdrop(&dest, 1_000_000).unwrap();
    let unlock = |v: u64| g(n(2, v), vec![r(rk, false), m(ek, false), r(vk, true), m(tok, false), r(mint, false), m(vault, false), r(auth, false), r(TOKEN_PROGRAM_ID, false)]);
    let close8 = |i: usize, props: &Vec<(Keypair, Address)>| g(vec![8], vec![m(props[i].1, false), r(props[i].0.pubkey(), false), r(vk, true), m(dest, false)]);
    go(&mut svm, &payer, &[&voter], unlock(100), Some(712), "op 2 unlock while the vote is open");
    go(&mut svm, &payer, &[&voter], close8(0, &props), Some(709), "op 8 while the vote is open");
    super::set_slot(&mut svm, 100_000);
    go(&mut svm, &payer, &[&voter], unlock(100), None, "op 2 unlock a part"); go(&mut svm, &payer, &[&voter], g(vec![7], vec![m(ek, false), r(vk, true), m(dest, false)]), Some(713), "op 7 close escrow that holds coins");
    go(&mut svm, &payer, &[&voter], unlock(500), None, "op 2 unlock the rest");
    go(&mut svm, &payer, &[&voter], g(vec![7], vec![m(ek, false), r(vk, true), m(dest, false)]), None, "op 7 close escrow");
    for i in 0..3 { go(&mut svm, &payer, &[], g(vec![9], vec![m(props[i].0.pubkey(), false), r(rk, false), m(dest, false)]), None, "op 9 purge proposal"); }
    go(&mut svm, &payer, &[&voter], close8(0, &props), None, "op 8 after the purge");
    let k1 = props[1].0.insecure_clone(); svm.airdrop(&k1.pubkey(), 890_880).unwrap();
    go(&mut svm, &payer, &[&voter], close8(1, &props), if new_rules { None } else { Some(709) }, "op 8 after the purge and a stranger's dust");
    // the holder of the proposal key makes the purged address a governance account again, in a transaction of his own
    let k2 = props[2].0.insecure_clone(); let mk = Instruction { program_id: sys, accounts: vec![m(payer.pubkey(), true), m(k2.pubkey(), true)], data: [&0u32.to_le_bytes()[..], &890_880u64.to_le_bytes(), &0u64.to_le_bytes(), gov.as_ref()].concat() };
    go(&mut svm, &payer, &[&k2], mk, None, "System create_account(purged proposal key, 890880 lamports, 0 bytes, owner governance)");
    go(&mut svm, &payer, &[&voter], close8(2, &props), Some(709), "op 8 after the purge and that account");
    println!("MADE record rent still locked: {} lamports", svm.get_account(&props[2].1).unwrap().lamports);
}

/// a successful call again with 0 lamports on each account in turn (data kept), then 1 lamport, on two at once, and together with each other fault
fn lamports(d: &mut Diff, c: &Case, st: &LiteSVM, t: Address, label: &str) {
    let who = |k: &Address| match c.accs.iter().find(|a| a.0 == *k) { None => match st.get_account(k) { None => "absent".to_string(), Some(_) => "program".into() },
        Some(a) => { let g = a.1.data.get(..4).map(|m| if m.iter().all(|b| (32..127).contains(b)) { String::from_utf8_lossy(m).chars().rev().collect::<String>() } else if a.1.data.iter().all(|b| *b == 0) { "blank".into() } else { String::new() }).unwrap_or_default(); let o = if a.1.owner == t { "own".into() } else if a.1.owner == Address::default() { "system".into() } else if a.1.owner == TOKEN_PROGRAM_ID { "token".into() } else { prog_file(st, &a.1.owner).unwrap_or("other owner".into()) }; format!("{o} {g} {}B", a.1.data.len()) } };
    let n = c.ix.accounts.len(); let mut ks: Vec<(usize, Address)> = vec![]; for (i, m) in c.ix.accounts.iter().enumerate() { if !ks.iter().any(|x| x.1 == m.pubkey) { ks.push((i, m.pubkey)); } }
    let z = |c: &Case, i: usize, l: u64| { let mut x = c.clone(); let k = c.ix.accounts[i].pubkey; let mut hit = false; for a in &mut x.accs { if a.0 == k { a.1.lamports = l; hit = true; } } if hit { Some(x) } else { None } };
    d.run("base", "base", c); let (fs, g) = faults(c, t, &[], false); let _ = fs;
    for (i, k) in &ks { let w = who(k); let Some(x) = z(c, *i, 0) else { *d.ch.entry(format!("ZERO {label} | {n} accounts, sub {} | {i} | {w} | not tried", c.ix.data.get(1).cloned().unwrap_or(0))).or_default() += 1; continue };
        d.run("0 lamports", &format!("{i}"), &x); let (a, b) = (short0(&d.last.0), short0(&d.last.1)); *d.ch.entry(format!("ZERO {label} | {n} accounts, sub {} | {i} | {w} | {a} -> {b}", c.ix.data.get(1).cloned().unwrap_or(0))).or_default() += 1;
        d.run("1 lamport", &format!("{i}"), &z(c, *i, 1).unwrap());
        for f in &g { let mut y = x.clone(); apply(&mut y, f); d.run("0 lamports + fault", &format!("{i} {f:?}"), &y); }
        for (j, _) in &ks { if j > i { if let Some(y) = z(&x, *j, 0) { d.run("0 lamports twice", &format!("{i} {j}"), &y); } } } }
    // extra accounts at the end: 1 to 3 repeated ones, the last one again and again, strangers with and without lamports
    let strange = Address::new_from_array([0x71; 32]); for m in 1..=3usize { for j in 0..=n { let mut x = c.clone(); let a = if j == n { x.accs.push((strange, Account { lamports: 5, data: vec![0; 40], ..Default::default() })); AccountMeta::new(strange, false) } else { c.ix.accounts[j].clone() }; for _ in 0..m { x.ix.accounts.push(a.clone()); } d.run("extra at the end", &format!("{m} of {j}"), &x); if j == n { x.accs.last_mut().unwrap().1.lamports = 0; d.run("extra at the end, 0 lamports", &format!("{m}"), &x); } } }
}
// ---- whole transactions: the old set of programs against the new set. H_WIN=1, H_SETA, H_SETB = folders with the 12 files. One line per comparison in DIFF_OUT
/// (1) 2 to 4 consecutive transactions of a test merged into one; (2) a transaction that closes a record, followed in the same transaction by every earlier instruction that names the record, with and
/// without new lamports in between; (3) a blank record made in the same transaction: CreateAccount, or Allocate + Assign without lamports, or the lamports only after the instruction.
struct Step { ixs: Vec<Instruction>, pre: BTreeMap<Address, Account>, post: BTreeMap<Address, Account>, slot: u64, ts: i64, ok: bool }
struct Win { d: Diff, progs: Vec<(Address, String)> }
thread_local! { static HIST: std::cell::RefCell<Vec<Step>> = Default::default(); static WIN: std::cell::RefCell<Option<Win>> = Default::default(); }
fn set_files() -> &'static Vec<(String, Vec<u8>)> { static S: std::sync::OnceLock<Vec<(String, Vec<u8>)>> = std::sync::OnceLock::new(); S.get_or_init(|| std::fs::read_dir(repo_root().join("build")).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().map(|x| x == "so").unwrap_or(false)).map(|p| (p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read(p).unwrap())).collect()) }
fn prog_file(svm: &LiteSVM, k: &Address) -> Option<String> { let p = svm.get_account(k)?; if !p.executable || p.data.len() != 36 { return None; } let d = svm.get_account(&Address::new_from_array(p.data[4..36].try_into().unwrap()))?.data; if d.len() < 45 { return None; } set_files().iter().find(|(_, f)| d[45..].starts_with(f)).map(|x| x.0.clone()) }
fn sys(op: u32, rest: &[&[u8]], metas: Vec<AccountMeta>) -> Instruction { let mut d = op.to_le_bytes().to_vec(); for r in rest { d.extend_from_slice(r); } Instruction::new_with_bytes(Address::default(), &d, metas) }
impl Win {
    fn new(svm: &LiteSVM, progs: Vec<(Address, String)>) -> Self {
        let mut a = svm.clone().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0); let payer = Address::new_from_array([0x5a; 32]);
        a.set_account(payer, Account { lamports: 100_000_000_000, ..Default::default() }).unwrap(); let mut clk: Clock = a.get_sysvar(); clk.slot = 1; a.set_sysvar(&clk); let mut b = a.clone();
        for (k, f) in &progs { for (s, e) in [(&mut a, "H_SETA"), (&mut b, "H_SETB")] { s.add_program(*k, &std::fs::read(format!("{}/{f}", std::env::var(e).unwrap())).unwrap()).unwrap(); } }
        Win { d: Diff { a, b, prog: Address::default(), payer, pre: vec![], touched: vec![], stats: Default::default(), groups: Default::default(), bad: vec![], aborts: vec![], n: 0, nbad: 0, reached: 0, abort: 0, op0: None, ch: Default::default(), tag: None, last: (None, None), nchg: 0, plain: false, want: false, post: None, p: None }, progs }
    }
    fn name(&self, i: &Instruction) -> String { match self.progs.iter().find(|p| p.0 == i.program_id) { Some(p) => format!("{}.{}/{}", p.1.replace(".so", "").replace("_module", "").replace("percolator_vault", "vault").replace("percolator", "core"), i.data.first().cloned().unwrap_or(255), i.accounts.len()), None if i.program_id == Address::default() => format!("sys.{}", i.data.first().cloned().unwrap_or(255)), None if i.program_id == TOKEN_PROGRAM_ID => format!("tok.{}", i.data.first().cloned().unwrap_or(255)), None => "other".into() } }
    fn cmp(&mut self, kind: &str, ixs: &[Instruction], st: &BTreeMap<Address, Account>, slot: u64, ts: i64) {
        if ixs.is_empty() { return; } let names = ixs.iter().map(|i| self.name(i)).collect::<Vec<_>>(); let key = format!("{kind}|{}", names.join(" "));
        if take(&format!("w {key}"), env("H_WCAP", 40)).is_none() { return; }
        let mut limit = vec![2u8]; limit.extend(1_400_000u32.to_le_bytes()); let mut all = vec![Instruction { program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(), accounts: vec![], data: limit }]; all.extend(ixs.iter().cloned());
        let last = all.pop().unwrap(); self.d.pre = all;
        for s in [&mut self.d.a, &mut self.d.b] { for (k, a) in st { if s.get_account(k).map(|x| x.executable).unwrap_or(false) || k.to_string().starts_with("Sysvar") { continue; } s.set_account(*k, a.clone()).unwrap(); } let mut clk: Clock = s.get_sysvar(); clk.slot = slot; clk.unix_timestamp = ts; s.set_sysvar(&clk); }
        let c = Case { ix: last, accs: vec![], slot, ts }; let (x, y) = (self.d.sim(&self.d.a, &c, false), self.d.sim(&self.d.b, &c, false));
        let same = x.err == y.err && x.post == y.post && x.cpi == y.cpi && x.logs == y.logs && x.ret == y.ret;
        // records that end the transaction without lamports in the old run: the runtime removes them
        let mine: Vec<Address> = self.progs.iter().map(|p| p.0).collect(); let gone = x.post.values().filter(|p| p.0 == 0 && !p.1.is_empty() && mine.contains(&p.2)).count();
        let sh = |e: &Option<String>| e.as_ref().map(|e| e.replace("InstructionError", "").replace("Custom", "")).unwrap_or("OK".into());
        let l = format!("{}|{key}|{} -> {}|gone {gone}\n", if same { "same" } else if y.err.as_ref().map(|e| e.contains("AccountNotRentExempt")).unwrap_or(false) { "RENT" } else { "DIFF" }, sh(&x.err), sh(&y.err));
        std::fs::OpenOptions::new().create(true).append(true).open(std::env::var("DIFF_OUT").unwrap()).unwrap().write_all(l.as_bytes()).unwrap();
    }
}
fn snap(svm: &LiteSVM, ks: &[Address]) -> BTreeMap<Address, Account> { ks.iter().map(|k| (*k, svm.get_account(k).unwrap_or_default())).filter(|x| !x.1.executable).collect() }
fn wins(svm: &mut LiteSVM, tx: Transaction) -> litesvm::types::TransactionResult {
    let m = tx.message.clone(); let ns = m.header.num_required_signatures as usize; let clk: Clock = svm.get_sysvar();
    let ixs: Vec<Instruction> = m.instructions.iter().map(|i| Instruction { program_id: m.account_keys[i.program_id_index as usize], data: i.data.clone(), accounts: i.accounts.iter().map(|&k| AccountMeta { pubkey: m.account_keys[k as usize], is_signer: (k as usize) < ns, is_writable: m.is_maybe_writable(k as usize, None) }).collect() }).filter(|i| !cb(&i.program_id)).collect();
    let pre = snap(svm, &m.account_keys);
    let progs: Vec<(Address, String)> = m.account_keys.iter().filter_map(|k| prog_file(svm, k).map(|f| (*k, f))).collect();
    let r = svm.send_transaction(tx); let post = snap(svm, &m.account_keys);
    WIN.with(|w| { let mut w = w.borrow_mut(); let have = w.as_ref().map(|w| w.progs.clone()).unwrap_or_default(); if w.is_none() || progs.iter().any(|p| !have.contains(p)) { let mut all: Vec<_> = have.into_iter().filter(|h| !progs.iter().any(|p| p.0 == h.0)).collect(); all.extend(progs.clone()); *w = Some(Win::new(svm, all)); } });
    HIST.with(|h| WIN.with(|w| { let mut h = h.borrow_mut(); let mut w = w.borrow_mut(); let w = w.as_mut().unwrap();
        h.push(Step { ixs: ixs.clone(), pre: pre.clone(), post: post.clone(), slot: clk.slot, ts: clk.unix_timestamp, ok: r.is_ok() });
        for k in 2..=4usize { if h.len() < k { break; } let s = &h[h.len() - k..]; if s.iter().any(|x| x.ixs.is_empty()) || s[..k - 1].iter().any(|x| !x.ok) { continue; }
            let mut st: BTreeMap<Address, Account> = BTreeMap::new(); let mut cur: BTreeMap<Address, Account> = BTreeMap::new(); let mut wrote: Vec<Address> = vec![]; let mut bad = false;
            for x in s { for (a, v) in &x.pre { match cur.get(a) { None => { st.insert(*a, v.clone()); } Some(c) if c != v => if wrote.contains(a) { bad = true } else { st.insert(*a, v.clone()); }, _ => {} } } for (a, v) in &x.post { if x.pre.get(a) != Some(v) { wrote.push(*a); } cur.insert(*a, v.clone()); } }
            // a fee payer's balance moves with every transaction of the test, that is no outside change that matters: outside changes of written accounts are left out
            if bad { continue; } let all: Vec<Instruction> = s.iter().flat_map(|x| x.ixs.clone()).collect(); let (f, l) = (&s[0], &s[k - 1]); w.cmp(&format!("{k} merged"), &all, &st, l.slot, l.ts); if f.slot != l.slot || f.ts != l.ts { w.cmp(&format!("{k} merged, first clock"), &all, &st, f.slot, f.ts); } }
        if r.is_err() { return; } let mine: Vec<Address> = w.progs.iter().map(|p| p.0).collect(); let payer = w.d.payer;
        for (k, v) in &pre { if v.data.is_empty() || !mine.contains(&v.owner) || v.lamports == 0 { continue; } let lam = v.lamports;
            let give = |l: u64| sys(2, &[&l.to_le_bytes()], vec![AccountMeta::new(payer, true), AccountMeta::new(*k, false)]);
            if post.get(k).map(|p| p.lamports == 0).unwrap_or(false) { let mut c: Vec<Instruction> = vec![]; for x in h.iter().rev() { for i in &x.ixs { if mine.contains(&i.program_id) && i.accounts.iter().any(|a| a.pubkey == *k) && !c.iter().any(|j| j.program_id == i.program_id && j.data.first() == i.data.first() && j.accounts.len() == i.accounts.len()) { c.push(i.clone()); } } }
                for i in c { let mut st = snap(svm, &i.accounts.iter().map(|a| a.pubkey).collect::<Vec<_>>()); for (a, v) in &pre { st.insert(*a, v.clone()); } let mut v1 = ixs.clone(); v1.push(i.clone()); w.cmp("close then", &v1, &st, clk.slot, clk.unix_timestamp); for (l, n) in [(lam, "close, refill, then"), (1, "close, 1 lamport, then")] { let mut v2 = ixs.clone(); v2.push(give(l)); v2.push(i.clone()); w.cmp(n, &v2, &st, clk.slot, clk.unix_timestamp); }
                    let mut v3 = ixs.clone(); v3.push(i.clone()); v3.push(give(lam)); w.cmp("close then, refill last", &v3, &st, clk.slot, clk.unix_timestamp); } }
            if v.data.iter().all(|b| *b == 0) && post.get(k).map(|p| p.data.iter().any(|b| *b != 0)).unwrap_or(false) { let mut st = pre.clone(); st.insert(*k, Account::default()); let sz = (v.data.len() as u64).to_le_bytes(); let one = || vec![AccountMeta::new(*k, true)];
                let mk = [sys(8, &[&sz], one()), sys(1, &[v.owner.as_ref()], one())]; let cr = sys(0, &[&lam.to_le_bytes(), &sz, v.owner.as_ref()], vec![AccountMeta::new(payer, true), AccountMeta::new(*k, true)]);
                let mut v1 = vec![cr]; v1.extend(ixs.clone()); w.cmp("create in it", &v1, &st, clk.slot, clk.unix_timestamp); let mut v2 = mk.to_vec(); v2.extend(ixs.clone()); w.cmp("allocate without lamports", &v2, &st, clk.slot, clk.unix_timestamp); let mut v3 = v2.clone(); v3.push(give(lam)); w.cmp("allocate, use, lamports last", &v3, &st, clk.slot, clk.unix_timestamp); let mut v4 = mk.to_vec(); v4.insert(0, give(lam)); v4.extend(ixs.clone()); w.cmp("lamports, allocate, use", &v4, &st, clk.slot, clk.unix_timestamp); } }
    })); r
}

// ---- 8ffe338: what may differ, spelled out (H_8=1). Returns the fold line when the difference is an expected one, and the reasons when it is not
const T22: Address = Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
fn is_ins() -> bool { std::env::var("H_PROG").map(|x| x == "insurance_module.so").unwrap_or(false) }
/// the module's own words for a request or a forfeit: (money behind the pool or None when the market is gone or another one, shares, total, pending)
fn pool_state(c: &Case, svm: &LiteSVM) -> Option<(Option<u64>, u64, u64, u64)> {
    let g = |i: usize| c.ix.accounts.get(i).and_then(|m| match c.accs.iter().find(|a| a.0 == m.pubkey) { Some(a) => Some(a.1.clone()), None => svm.get_account(&m.pubkey) });
    let (p, r) = (g(0)?, g(1)?); if p.data.len() < 168 || r.data.len() != 136 { return None; } let m = g(3).unwrap_or_default();
    let live = m.owner.as_ref() == &p.data[24..56] && m.data.len() >= 464 && m.data[..4] == *b"MKTP" && word(&m.data, 8) == word(&p.data, 160);
    let money = if !live { None } else if p.data[5] == 0 { Some(word(&m.data, 184).saturating_add(word(&m.data, 360))) } else { Some(word(&m.data, 400)) };
    Some((money, word(&r.data, 8), word(&p.data, 16), word(&r.data, 88)))
}
fn part(sh: u64, money: u64, total: u64) -> u128 { if total == 0 { 0 } else { sh as u128 * money as u128 / total as u128 } }
fn judge8(c: &Case, svm: &LiteSVM, prog: Address, x: &Out, y: &Out) -> (Option<String>, Vec<String>) {
    let mut w = vec![]; let op = c.ix.data.first().cloned().unwrap_or(255); let (n, l) = (c.ix.accounts.len(), c.ix.data.len());
    let g = |i: usize| c.ix.accounts.get(i).and_then(|m| match c.accs.iter().find(|a| a.0 == m.pubkey) { Some(a) => Some(a.1.clone()), None => svm.get_account(&m.pubkey) });
    let same = x.err == y.err && x.post == y.post && x.cpi == y.cpi && x.ret == y.ret && x.logs == y.logs;
    let line = |k: &str| Some(format!("8 op {op} | {k} | {} -> {}", short0(&x.err), short0(&y.err)));
    // who may call the module with this in front (earlier instructions of the transaction) is not judged here
    if is_ins() && c.ix.program_id == prog {
        let e = |s: &str| y.err.as_ref().map(|e| e.contains(s)).unwrap_or(false);
        let mut must: Vec<(&str, &str)> = vec![];
        match op { 1 => { if n != 10 { must.push(("not ten accounts", "InvalidArgument")); } if l < 17 { must.push(("shorter than 17 bytes", "InvalidInstructionData")); }
                if let Some(r) = g(1) { if r.data.len() == 136 && r.data[..4] == [0; 4] && [8, 88, 96, 112, 120].iter().any(|o| word(&r.data, *o) != 0) { must.push(("unused receipt with leftover numbers", "InvalidAccountData")); } } }
            4 => { if n != 4 { must.push(("not four accounts", "InvalidArgument")); } if l >= 9 { if let Some((m, _, t, _)) = pool_state(c, svm) { match m { None => must.push(("market gone or another one", "")), Some(m) => if part(word(&c.ix.data, 1), m, t) == 0 { must.push(("requested shares worth 0", "Custom(508)")); } } } } }
            5 => { if n != 2 { must.push(("not two accounts", "InvalidArgument")); } if let Some(r) = g(0) { if r.data.len() == 136 && word(&r.data, 88) == 0 { must.push(("nothing requested", "Custom(511)")); } } }
            6 => { // the whole rule, both ways
                let st = pool_state(c, svm); let keys: Vec<Address> = c.ix.accounts.iter().map(|a| a.pubkey).collect(); let dup = (0..n).any(|i| (0..i).any(|j| keys[i] == keys[j]));
                let ok = n == 4 && !dup && { let a = &c.ix.accounts; let (p, r) = (g(0).unwrap_or_default(), g(1).unwrap_or_default()); a[0].is_writable && a[1].is_writable && a[2].is_signer && p.owner == prog && r.owner == prog && p.lamports > 0 && r.lamports > 0
                    && p.data.len() >= 168 && r.data.len() == 136 && p.data[..4] == *b"INSP" && r.data[..4] == *b"INSR" && r.data[16..48] == *keys[0].as_ref() && r.data[48..80] == *keys[2].as_ref() && p.data[88..120] == *keys[3].as_ref() }
                    && match st { Some((m, sh, t, _)) => sh > 0 && sh <= t && part(sh, m.unwrap_or(0), t) == 0, None => false };
                if ok != y.err.is_none() { w.push(format!("Op 6: the rule says {}, the program {:?}", if ok { "yes" } else { "no" }, y.err)); }
                if y.err.is_none() { let (_, sh, t, _) = st.unwrap(); if !y.cpi.is_empty() { w.push("Op 6 made a call".into()); } let ev = format!("Program log: 0x39, {sh:#x}, {:#x}, {:#x}, 0x0", t - sh, c.slot); if y.logs.iter().filter(|l| l.starts_with("Program log:") || l.starts_with("Program data:")).cloned().collect::<Vec<_>>() != vec![ev.clone()] { w.push(format!("Op 6 event is not {ev}: {:?}", y.logs)); } for (k, a) in &c.accs { if let Some(q) = y.post.get(k) { let mut d = a.data.clone(); if *k == keys[0] { d[16..24].copy_from_slice(&(t - sh).to_le_bytes()); } if *k == keys[1] { for o in [8, 88, 96, 112, 120, 128] { d[o..o + 8].fill(0); } } if (q.0, &q.1, q.2) != (a.lamports, &d, a.owner) { w.push("Op 6 changed something else".into()); } } } }
                return (line(if y.err.is_none() { "accepted" } else { "refused" }), w); }
            _ => {} }
        if y.err.is_none() { for (k, _) in &must { w.push(format!("Op {op} accepted: {k}")); } }
        else if x.err.is_none() { match must.iter().find(|(_, code)| e(code)) { Some((k, _)) => { if !y.cpi.is_empty() { w.push("refused after a call".into()); } return (line(&format!("refused: {k}")), w); } None => if !e("AccountNotRentExempt") { w.push(format!("Op {op} refused without a reason I know")); } } }
    }
    if !same && x.err.is_some() && y.err.is_some() { return (line(if x.err == y.err { "refused in both, at another moment" } else { "refused in both, other code" }), w); }
    (None, w)
}
/// every call that names a token program: another program there, Token-2022 there, mint and token accounts of the other program (one, all), repeated and extra accounts, two faults at once
fn tokpass(d: &mut Diff, c: &Case) {
    let Some(ti) = c.ix.accounts.iter().position(|m| m.pubkey == TOKEN_PROGRAM_ID || m.pubkey == T22) else { return }; let cur = c.ix.accounts[ti].pubkey; let oth = if cur == T22 { TOKEN_PROGRAM_ID } else { T22 }; let n = c.ix.accounts.len();
    let own: Vec<usize> = c.accs.iter().enumerate().filter(|(_, a)| a.1.owner == cur).map(|(i, _)| i).collect(); let stranger = Address::new_from_array([0x72; 32]);
    d.run("base", "base", c);
    // addresses that agree with a token program in some of the four words only; a working token program stands there and owns the mint and the token accounts, or they stay as they are
    let elf_ = d.a.get_account(&cur).map(|p| if p.data.len() == 36 { d.a.get_account(&Address::new_from_array(p.data[4..36].try_into().unwrap())).map(|q| q.data[45..].to_vec()).unwrap_or_default() } else { p.data }).unwrap_or_default(); assert!(elf_.len() > 1000);
    for base in [TOKEN_PROGRAM_ID, T22] { for m in 1..15u8 { let mut b = base.to_bytes(); for w in 0..4 { if m >> w & 1 == 1 { b[w * 8 + (m as usize + w) % 8] ^= 1; } } let near = Address::new_from_array(b); let _ = d.a.add_program(near, &elf_); let _ = d.b.add_program(near, &elf_);
        for all in [true, false] { let mut x = c.clone(); if all { for i in &own { x.accs[*i].1.owner = near; } } x.ix.accounts[ti].pubkey = near; d.run("almost a token program", &format!("{base} words {m:04b} {all}"), &x); let (e, e2) = (short0(&d.last.0), short0(&d.last.1)); *d.ch.entry(format!("TOK op {} | almost a token program | {e} -> {e2}", c.ix.data.first().cloned().unwrap_or(255))).or_default() += 1; } } }
    // Core: any authority in the market that signs (insurance, buffer, reward): one with only one word that is not 0, or all 0, and the same key signs
    if !is_ins() && std::env::var("H_PROG").map(|p| p == "percolator.so").unwrap_or(false) { for off in (0..=432usize).step_by(8) { for (mi, ma) in c.accs.iter().enumerate() { if ma.1.data.len() != 464 { continue; } let old = Address::new_from_array(ma.1.data[off..off + 32].try_into().unwrap()); if !c.ix.accounts.iter().any(|q| q.pubkey == old && q.is_signer) { continue; }
        for w in 0..5usize { let mut b = [0u8; 32]; if w < 4 { b[w * 8 + 3] = 7; } let k = Address::new_from_array(b); let mut x = c.clone(); x.accs[mi].1.data[off..off + 32].copy_from_slice(&b); for q in x.ix.accounts.iter_mut() { if q.pubkey == old { q.pubkey = k; } } for q in x.accs.iter_mut() { if q.0 == old { q.0 = k; } if q.1.data.len() >= 72 && q.1.data[32..64] == *old.as_ref() { q.1.data[32..64].copy_from_slice(&b); } } d.run("authority with one word", &format!("{off} {w}"), &x); let (e, e2) = (short0(&d.last.0), short0(&d.last.1)); *d.ch.entry(format!("TOK op {} | authority with only word {w} | {e} -> {e2}", c.ix.data.first().cloned().unwrap_or(255))).or_default() += 1; } } } }
    let mut sets: Vec<(String, Vec<usize>)> = vec![("accounts as they are".into(), vec![]), ("all token accounts and the mint of the other program".into(), own.clone())]; for i in &own { sets.push((format!("one of the other program"), vec![*i])); sets.push((format!("all but one"), own.iter().filter(|j| *j != i).cloned().collect())); }
    let mut progs: Vec<(String, Address)> = vec![("right".into(), cur), ("the other token program".into(), oth), ("no program".into(), stranger), ("System".into(), Address::default()), ("this program".into(), c.ix.program_id)]; for (j, m) in c.ix.accounts.iter().enumerate() { if j != ti { progs.push((format!("a repeated account"), m.pubkey)); } }
    let (_, g) = faults(c, c.ix.program_id, &[], false);
    for (sn, s) in &sets { for (pn, p) in &progs { let mut x = c.clone(); for i in s { x.accs[*i].1.owner = oth; } x.ix.accounts[ti].pubkey = *p; let gn = format!("token program: {pn}; {sn}"); d.run(&gn, "", &x);
        let e = short0(&d.last.0); let e2 = short0(&d.last.1); *d.ch.entry(format!("TOK op {} | {gn} | {e} -> {e2}", c.ix.data.first().cloned().unwrap_or(255))).or_default() += 1;
        for m in 1..=2usize { for a in [c.ix.accounts[ti].clone(), c.ix.accounts[0].clone(), c.ix.accounts[n - 1].clone(), AccountMeta::new_readonly(oth, false), AccountMeta::new(stranger, false)] { let mut z = x.clone(); for _ in 0..m { z.ix.accounts.push(a.clone()); } d.run("token program + extra accounts", &format!("{gn} {m}"), &z); } }
        if s.is_empty() || s.len() == own.len() { for f in &g { let mut z = x.clone(); apply(&mut z, f); d.run("token program + fault", &format!("{gn} {f:?}"), &z); } } } }
}

/// 7450da7: Core Op 19, Insurance Op 3, Incentives Op 6. The old files leave the closed record with 0 lamports, "DEAD" in the first word (Core and Insurance: the rest zeroed, Incentives: the rest as it was); the new ones leave
/// 0 lamports, no data, System as owner. The lamports go to the receiver of the op in both. Exactly that is folded, everything else is a difference. Also when the op runs inside another program's call.
fn judge9(c: &Case, prog: Address, x: &mut Out, y: &mut Out, ch: &mut BTreeMap<String, u64>) -> Vec<String> {
    let mut w = vec![]; if x.err.is_some() || y.err.is_some() { if x.err != y.err { let k = format!("9 op {} | {} -> {}", c.ix.data.first().cloned().unwrap_or(255), short0(&x.err), short0(&y.err)); *ch.entry(k).or_default() += 1; } return w; }
    let name = std::env::var("H_PROG").unwrap(); let (op, t, r, sizes): (u8, usize, usize, &[usize]) = match name.as_str() { "percolator.so" => (19, 0, 2, &[976, 464]), "insurance_module.so" => (3, 0, 1, &[136]), "incentives_module.so" => (6, 1, 2, &[160]), _ => return w };
    let direct = c.ix.program_id == prog; if !direct || c.ix.data.first() != Some(&op) { return w; }
    let (k, q) = (c.ix.accounts[t].pubkey, c.ix.accounts[r].pubkey); let pre = |k: &Address| c.accs.iter().find(|a| a.0 == *k).map(|a| a.1.clone()).unwrap_or_default(); let old = pre(&k); let _ = sizes;
    let (Some(p), Some(n)) = (x.post.get(&k).cloned(), y.post.get(&k).cloned()) else { return vec!["no closed account".into()] };
    let mut want = if name == "incentives_module.so" { old.data.clone() } else { vec![0; old.data.len()] }; if want.len() >= 8 { want[..8].copy_from_slice(if name == "incentives_module.so" { b"DEAD\0\0\0\0" } else { b"DAED\0\0\0\0" }); }
    if (p.0, p.2) != (0, prog) || p.1 != want { w.push(format!("the old file does not leave DEAD: {:?}", (p.0, p.2, &p.1[..p.1.len().min(12)]))); }
    if n != (0, vec![], Address::default(), false) { w.push(format!("the new file leaves something: {:?}", (n.0, n.2, n.1.len()))); }
    if c.ix.accounts[t].is_writable == false || k == q { w.push("closed a read-only account, or into itself".into()); }
    if y.post.get(&q).map(|a| a.0) != Some(pre(&q).lamports + old.lamports) { w.push("the receiver did not get exactly the lamports".into()); }
    if !y.cpi.is_empty() { w.push("the close made a call".into()); }
    *ch.entry(format!("9 op {op} closed, {} bytes, nothing left", old.data.len())).or_default() += 1; x.post.insert(k, n); w
}

/// 56ffa7f: Governance Ops 1 to 3 and PropAMM Op 0 are declared handlers. What may differ, with the rule recomputed from the input here:
///  both accept: the new file logs one event line more (its five numbers are checked); bytes 4 to 7 of an escrow and byte 7 of a proposal are zeroed, the old file kept them
///  old accepts, new refuses: Op 3 kind > 3 (709); PropAMM Init data < 92 bytes (InvalidInstructionData), paused > 1, impact > 10,000, a slot after the list that is not 0 (103)
///  old refuses, new accepts: Op 1 only with a mint or vault that the old file checked again; Init only with accounts after the two
///  both refuse with other codes: counted by pair. Everything else is a difference.
fn judge11(c: &Case, svm: &LiteSVM, prog: Address, x: &mut Out, y: &mut Out, ch: &mut BTreeMap<String, u64>) -> Vec<String> {
    let mut w: Vec<String> = vec![]; let Some(op) = c.ix.data.first().cloned() else { if x.err != y.err { *ch.entry(format!("11 empty data | {} -> {}", short0(&x.err), short0(&y.err))).or_default() += 1; } return w; };
    if c.ix.program_id != prog { return w; } let name = std::env::var("H_PROG").unwrap(); let gov = name == "governance_module.so"; if !(gov && (1..=3).contains(&op) || name == "matcher.so" && op == 0) { return w; }
    let ac = |i: usize| -> Account { c.ix.accounts.get(i).and_then(|m| c.accs.iter().find(|a| a.0 == m.pubkey).map(|a| a.1.clone()).or_else(|| svm.get_account(&m.pubkey))).unwrap_or_default() }; let k = |i: usize| c.ix.accounts.get(i).map(|m| m.pubkey).unwrap_or_default();
    let d = &c.ix.data; let by = |o: usize| d.get(o).cloned().unwrap_or(0); let wd = |o: usize| if d.len() >= o + 8 { word(d, o) } else { 0 };
    let ixn = x_index(x, y); let code = |n: &str| Some(format!("InstructionError({ixn}, {n})")); let copy = |y: &Out| Out { err: y.err.clone(), cu: y.cu, calls: vec![], logs: y.logs.clone(), ret: y.ret.clone(), post: y.post.clone(), cpi: y.cpi.clone() };
    let tok = |a: &Account, o: usize| a.data.get(o..o + 8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).unwrap_or(0);
    // what a success of the new file must have done, from the input alone
    if y.err.is_none() {
        let ev: [u64; 5] = if !gov { [10, by(2) as u64, wd(4), wd(12), wd(20)] } else { match op { 1 => [1, wd(1), if tok(&ac(1), 0) as u32 == 0 { 0 } else { tok(&ac(1), 72) }.wrapping_add(wd(1)), 0, 0], 2 => [2, wd(1), tok(&ac(1), 72).wrapping_sub(wd(1)), 0, 0], _ => [3, tok(&ac(0), 48), c.slot.wrapping_add(tok(&ac(0), 40)), tok(&ac(2), 36), 0] } };
        let line = format!("Program log: {}", ev.iter().map(|v| format!("{v:#x}")).collect::<Vec<_>>().join(", "));
        match y.logs.iter().rposition(|l| *l == line) { Some(p) => { y.logs.remove(p); } None => w.push(format!("no event {line}")) }
        let post = |i: usize| y.post.get(&k(i)).cloned().unwrap_or_default();
        if !gov { let mut e = vec![0u8; 272]; e[..4].copy_from_slice(b"MRET"); e[144..176].copy_from_slice(k(1).as_ref()); e[176..200].copy_from_slice(&d[4..28]); e[200] = by(1); e[201] = by(2); e[208..272].copy_from_slice(&d[28..92]); if post(0).1 != e || post(0).0 != ac(0).lamports { w.push("the new context is not what the data says".into()); }
            let n = by(2) as usize; if by(1) > 1 || !(1..=8).contains(&n) || wd(4) > 10_000 || wd(12) > 10_000 || wd(20) == 0 || (0..8).any(|i| (wd(28 + 8 * i) != 0) != (i < n)) { w.push("Init accepted what it must refuse".into()); } }
        else if op == 3 { let (r, p) = (post(0), post(1)); let mut e = vec![0u8; 144]; e[..4].copy_from_slice(b"GVRP"); e[5] = by(1); e[6] = by(2); e[8..40].copy_from_slice(k(0).as_ref()); e[40..48].copy_from_slice(&u(ev[1])); e[48..112].copy_from_slice(&d[11..75]); e[112..120].copy_from_slice(&d[3..11]); e[120..128].copy_from_slice(&u(ev[2])); e[128..136].copy_from_slice(&u(ev[3])); let mut rr = ac(0).data; if rr.len() == 88 { rr[48..56].copy_from_slice(&u(ev[1].wrapping_add(1))); } if p.1 != e || r.1 != rr || by(1) > 3 { w.push("the proposal or the realm is not what the data says".into()); } }
        else { let (coins, vault, e0) = (ac(3), ac(5), ac(1)); let a = wd(1) as i128; let g = |i: usize, q: &Account| post(i).1.get(64..72).map(|b| u64::from_le_bytes(b.try_into().unwrap()) as i128).unwrap_or(0) - tok(q, 64) as i128; let s = if op == 1 { a } else { -a }; let m = |v: i128| v.rem_euclid(1 << 64); if m(g(5, &vault)) != m(s) || m(g(3, &coins)) != m(-s) { w.push(format!("moved {} / {} for {a}", g(5, &vault), g(3, &coins))); }
            let mut e = e0.data.clone(); if e.len() != 88 { w.push("escrow size".into()); } else { if op == 1 { let fresh = e[..4] == [0; 4]; e[..8].copy_from_slice(b"GVES\0\0\0\0"); e[8..40].copy_from_slice(k(0).as_ref()); e[40..72].copy_from_slice(k(2).as_ref()); if fresh { e[80..88].fill(0); } } e[72..80].copy_from_slice(&u(ev[2])); if post(1).1 != e { w.push("the escrow is not what the data says".into()); }
                if op == 2 && c.slot < word(&e, 80) { w.push("UNLOCKED TOO EARLY".into()); } if op == 2 && word(&e0.data, 72) < wd(1) { w.push("PAID MORE THAN HELD".into()); } } }
        // no other account
        for (q, a) in &c.accs { let t: &[usize] = if !gov { &[0] } else if op == 3 { &[0, 1] } else { &[1, 3, 5] }; if t.iter().any(|i| k(*i) == *q) { continue; } if let Some(p) = y.post.get(q) { if (p.0, &p.1, p.2) != (a.lamports, &a.data, a.owner) { w.push(format!("another account changed: {q}")); } } }
    }
    match (x.err.is_none(), y.err.is_none()) {
        (true, true) => { let i = if gov { 1 } else { 9 }; let o: &[usize] = if op == 1 { &[4, 5, 6, 7] } else if op == 3 { &[7] } else { &[] };
            if let (Some(p), Some(q)) = (x.post.get_mut(&k(i)), y.post.get(&k(i))) { for b in o { if p.1.len() > *b && p.1[*b] != q.1[*b] { if p.1[*b] == ac(i).data[*b] && q.1[*b] == 0 { p.1[*b] = 0; *ch.entry(format!("11 op {op} byte {b} of the record kept by old, zeroed by new")).or_default() += 1; } } } } }
        (true, false) => { let n = by(2) as usize; let want = if gov { if op == 3 && by(1) > 3 { Some(("kind above 3", "Custom(709)")) } else { None } } else if d.len() < 92 { Some(("data shorter than 92", "InvalidInstructionData")) } else if by(1) > 1 { Some(("paused above 1", "Custom(103)")) } else if wd(12) > 10_000 { Some(("impact above 10000", "Custom(103)")) } else if (n..8).any(|i| wd(28 + 8 * i) != 0) { Some(("a slot after the list is not 0", "Custom(103)")) } else { None };
            match want { Some((why, e)) if y.err == code(e) && y.cpi.is_empty() => { *ch.entry(format!("11 op {op} OLD ACCEPTS, NEW REFUSES | {why} | {}", short0(&y.err))).or_default() += 1; *x = copy(y); } _ => w.push(format!("op {op}: old accepts, new refuses with {} and no rule says so", short0(&y.err))) } }
        (false, true) => { let why = if gov { if op == 1 { let (m, v) = (ac(4), ac(5)); let (auth, _) = Address::find_program_address(&[b"govv", k(0).as_ref()], &prog); let t = |a: &Account, o: usize| tok(a, o) as u32; let mut r = vec![];
                    if m.owner != TOKEN_PROGRAM_ID || m.data.len() != 82 { r.push("mint owner or size"); } else { if m.data[45] != 1 { r.push("mint not initialized"); } if t(&m, 46) != 0 { r.push("mint has a freeze authority"); } }
                    if v.owner != TOKEN_PROGRAM_ID || v.data.len() != 165 { r.push("vault owner or size"); } else { if v.data[32..64] != *auth.as_ref() { r.push("vault of another owner"); } if v.data[108] != 1 { r.push("vault state"); } if t(&v, 72) != 0 { r.push("vault has a delegate"); } if t(&v, 129) != 0 { r.push("vault has a close authority"); } if v.data[..32] != *k(4).as_ref() { r.push("vault of another mint"); } } r } else { vec![] } } else if c.ix.accounts.len() > 2 { vec!["accounts after the two"] } else { vec![] };
            if why.is_empty() { w.push(format!("op {op}: old refuses with {}, new accepts and no rule says so", short0(&x.err))); } else { for r in &why { *ch.entry(format!("11 op {op} OLD REFUSES, NEW ACCEPTS | {r} | {}", short0(&x.err))).or_default() += 1; } *x = copy(y); } }
        (false, false) => { let q = |o: &Out| if o.cpi.is_empty() { "" } else { " in the call" }; if x.err != y.err || x.logs != y.logs || x.cpi != y.cpi { *ch.entry(format!("11 op {op} both refuse | {}{} -> {}{}", short0(&x.err), q(x), short0(&y.err), q(y))).or_default() += 1; *x = copy(y); } }
    } w
}
/// the instruction index in the error of either file
fn x_index(x: &Out, y: &Out) -> usize { [&x.err, &y.err].iter().filter_map(|e| e.as_ref()).filter_map(|e| e.strip_prefix("InstructionError(").and_then(|r| r.split(',').next().and_then(|n| n.parse().ok()))).next().unwrap_or(1) }
/// cases around the four changed ops (and extra accounts for every op of both programs)
fn made11(d: &mut Diff, c: &Case, prog: Address) {
    let op = c.ix.data[0]; let n = c.ix.accounts.len(); let f = |b: u8| Address::new_from_array([b; 32]); let gov = is_gov(); let at = |i: usize| c.accs.iter().position(|a| a.0 == c.ix.accounts[i].pubkey);
    // accounts after the declared ones: new ones of every kind, every declared one again, many
    let big = Account { lamports: 1 << 30, data: vec![7; 10_000], owner: f(9), ..Default::default() }; let mut t: Vec<(String, Vec<AccountMeta>)> = vec![];
    for (nm, m) in [("empty", AccountMeta::new_readonly(f(0x71), false)), ("empty writable", AccountMeta::new(f(0x71), false)), ("signer", AccountMeta::new(f(0x71), true)), ("large", AccountMeta::new_readonly(f(0x72), false)), ("large writable", AccountMeta::new(f(0x72), false)), ("of this program", AccountMeta::new(f(0x73), false)), ("token program", AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false)), ("this program", AccountMeta::new_readonly(prog, false)), ("clock", AccountMeta::new_readonly("SysvarC1ock11111111111111111111111111111111".parse().unwrap(), false))] { for q in [1usize, 2, 9] { t.push((format!("{nm} x{q}"), vec![m.clone(); q])); } }
    for i in 0..n { for w in [false, true] { let mut m = c.ix.accounts[i].clone(); m.is_writable |= w; t.push((format!("account {i} again"), vec![m.clone()])); t.push((format!("new, account {i} again"), vec![AccountMeta::new_readonly(f(0x71), false), m])); } }
    t.push(("all again".into(), c.ix.accounts.clone())); t.push(("30 new".into(), (0..30).map(|i| AccountMeta::new_readonly(f(0x80 + i), false)).collect()));
    let (_, g) = faults(c, prog, &[], false);
    for (nm, l) in t { let mut x = c.clone(); x.accs.push((f(0x72), big.clone())); x.accs.push((f(0x73), Account { lamports: 1 << 30, data: vec![0; 88], owner: prog, ..Default::default() })); x.ix.accounts.extend(l); d.run("extra accounts", &nm, &x); let e = (short0(&d.last.0), short0(&d.last.1)); *d.ch.entry(format!("XTRA op {op}: {} -> {}", e.0, e.1)).or_default() += 1; for y in &g { let mut z = x.clone(); apply(&mut z, y); d.run("extra accounts + fault", &format!("{nm} {y:?}"), &z); } }
    // no lamports in one or several accounts
    for m in 1u32..1 << c.accs.len().min(8) { let mut x = c.clone(); for i in 0..c.accs.len().min(8) { if m >> i & 1 == 1 { x.accs[i].1.lamports = 0; } } d.run("0 lamports", &format!("{m:b}"), &x); }
    // every account of another program, every two of them too (faults have the single ones)
    if name_is("matcher.so") && op == 0 { let mk = |len: usize, n: u8, paused: u8, half: u64, imp: u64, max: u64, slots: &[u64]| { let mut v = vec![0u8, paused, n, 0]; v.extend(u(half)); v.extend(u(imp)); v.extend(u(max)); for i in 0..12 { v.extend(u(slots.get(i).cloned().unwrap_or(0))); } v.truncate(len); v };
        let pats: Vec<Vec<u64>> = { let mut p = vec![]; for m in 0u32..256 { p.push((0..8).map(|i| if m >> i & 1 == 1 { 100 + i } else { 0 }).collect()); } p.push(vec![7; 8]); p.push(vec![u64::MAX; 8]); p.push(vec![1 << 63; 8]); p.push(vec![1 << 32, 0]); p.push((1..=12).collect()); p };
        for p in &pats { for n in 0..=10u8 { for len in [92usize, 28 + 8 * (n as usize).min(8), 100] { let mut x = c.clone(); x.ix.data = mk(len, n, 0, 5, 6, 7, p); d.run("Init grid", &format!("{n} {len} {p:?}"), &x); } } }
        for len in 0..=124 { for n in [0u8, 1, 2, 7, 8, 9, 255] { let mut x = c.clone(); x.ix.data = mk(len, n, 1, 5, 6, 7, &(1..=(n as u64).min(8)).collect::<Vec<_>>()); d.run("Init grid", &format!("length {len} n {n}"), &x); } }
        for paused in 0..=255u8 { for n in [1u8, 8] { let mut x = c.clone(); x.ix.data = mk(92, n, paused, 5, 6, 7, &(1..=n as u64).collect::<Vec<_>>()); d.run("Init grid", &format!("paused {paused}"), &x); } }
        let v = [0u64, 1, 9_999, 10_000, 10_001, 1 << 32, 1 << 63, u64::MAX]; for a in v { for b in v { for m in v { for q in [0u8, 1, 2] { let mut x = c.clone(); x.ix.data = mk(92, 1, q, a, b, m, &[5]); x.ix.data[3] = q * 77; x.accs[at(0).unwrap()].1.data[4..].fill(q * 0x55); d.run("Init grid", &format!("{q} {a} {b} {m}"), &x); } } } } }
    if name_is("matcher.so") && op != 0 { if let Some(b) = at(0) { if c.accs[b].1.data.len() == 272 { for paused in [0u8, 1, 2, 128, 255] { for imp in [0u64, 1, 10_000, 10_001, 1 << 32, 1 << 63, u64::MAX] { for half in [0u64, 1, 10_000] { for max in [1u64, 1_000_000, u64::MAX] { for cnt in [1u8, 2, 8] { let mut x = c.clone(); let y = &mut x.accs[b].1.data; let first = word(y, 208); put(y, 176, &u(half)); put(y, 184, &u(imp)); put(y, 192, &u(max)); y[200] = paused; y[201] = cnt; for i in 0..8usize { put(y, 208 + 8 * i, &u(if i + 1 == cnt as usize { first } else if i < cnt as usize { 900 + i as u64 } else { 0 })); } d.run("books of the old Init", &format!("{paused} {imp} {half} {max} {cnt}"), &x); let e = (short0(&d.last.0), short0(&d.last.1)); *d.ch.entry(format!("XTRA op {op} book of the old Init, paused {} impact {}: {} -> {}", if paused > 1 { "above 1" } else { "0 or 1" }, if imp > 10_000 { "above 10000" } else { "up to 10000" }, e.0, e.1)).or_default() += 1; } } } } } } } }
    if gov && op == 1 { let (e, m, v, co) = (at(1).unwrap(), at(4).unwrap(), at(5).unwrap(), at(3).unwrap()); let bal = word(&c.accs[co].1.data, 64);
        let used = |held: u64, un: u64| { let mut x = c.clone(); let y = &mut x.accs[e].1.data; y.fill(0); y[..4].copy_from_slice(b"GVES"); y[4..8].fill(0x33); put(y, 8, c.ix.accounts[0].pubkey.as_ref()); put(y, 40, c.ix.accounts[2].pubkey.as_ref()); put(y, 72, &u(held)); put(y, 80, &u(un)); x.ix.accounts[1].is_signer = false; x };
        let fresh = |b: u8, s: bool| { let mut x = c.clone(); x.accs[e].1.data.fill(b); x.accs[e].1.data[..4].fill(0); x.ix.accounts[1].is_signer = s; x };
        let mut bs = vec![fresh(0, true), fresh(0xff, true), fresh(0x55, false)]; for h in [0u64, 1, bal, u64::MAX - bal, u64::MAX - 1, u64::MAX] { for un in [0u64, 1, c.slot, c.slot + 1, u64::MAX] { bs.push(used(h, un)); } }
        for b in &bs { for a in [0u64, 1, 2, bal.wrapping_sub(1), bal, bal + 1, 1 << 63, u64::MAX] { let mut x = b.clone(); x.ix.data = [&[1u8][..], &u(a)].concat(); d.run("Lock grid", &format!("{a}"), &x); } }
        // a mint and a vault that no history makes: what each of the dropped checks refused
        type M = Vec<(usize, usize, Vec<u8>)>; let o = f(0x44); let mut mods: Vec<(&str, M)> = vec![("mint not initialized", vec![(m, 45, vec![0])]), ("mint freeze authority", vec![(m, 46, vec![1, 0, 0, 0])]), ("other mint decimals", vec![(m, 44, vec![9])]), ("vault of another owner", vec![(v, 32, o.to_bytes().to_vec())]), ("vault owned by the voter", vec![(v, 32, c.ix.accounts[2].pubkey.to_bytes().to_vec())]), ("vault of another mint", vec![(v, 0, o.to_bytes().to_vec())]), ("vault frozen", vec![(v, 108, vec![2])]), ("vault not initialized", vec![(v, 108, vec![0])]), ("vault close authority", vec![(v, 129, vec![1, 0, 0, 0]), (v, 133, o.to_bytes().to_vec())]), ("vault native", vec![(v, 109, vec![1, 0, 0, 0])]), ("coins frozen", vec![(co, 108, vec![2])]), ("coins of another owner", vec![(co, 32, o.to_bytes().to_vec())]), ("coins delegated to the voter", vec![(co, 32, o.to_bytes().to_vec()), (co, 72, vec![1, 0, 0, 0]), (co, 76, c.ix.accounts[2].pubkey.to_bytes().to_vec()), (co, 121, u(1000))]), ("vault full", vec![(v, 64, u(u64::MAX))])];
        mods.push(("vault delegate: the voter", vec![(v, 72, vec![1, 0, 0, 0]), (v, 76, c.ix.accounts[2].pubkey.to_bytes().to_vec()), (v, 121, u(u64::MAX))])); let ap = |x: &mut Case, q: &M| for (a, o, b) in q { put(&mut x.accs[*a].1.data, *o, b); };
        for b in &bs[..4] { for i in 0..mods.len() { let mut x = b.clone(); ap(&mut x, &mods[i].1); d.run("tampered mint, vault or coins", mods[i].0, &x); for j in i + 1..mods.len() { let mut z = x.clone(); ap(&mut z, &mods[j].1); d.run("tampered mint, vault or coins", &format!("{} + {}", mods[i].0, mods[j].0), &z); } for y in &g { let mut z = x.clone(); apply(&mut z, y); d.run("tampered + fault", &format!("{} {y:?}", mods[i].0), &z); } } }
        // coins = vault, with the voter as owner or delegate of the vault: must be refused in both
        for q in [None, Some(3usize), Some(12), Some(14)] { let mut x = c.clone(); x.ix.accounts[3].pubkey = c.ix.accounts[5].pubkey; if let Some(q) = q { ap(&mut x, &mods[q.min(mods.len() - 1)].1); } d.run("coins are the vault", "", &x); if d.last.1.is_none() { d.nbad += 1; d.bad.push("Lock accepted the vault as the voter's coins".into()); } } }
    if gov && op == 2 { let (r, e, m, v, co) = (at(0).unwrap(), at(1).unwrap(), at(4).unwrap(), at(5).unwrap(), at(3).unwrap()); let _ = (r, m); let vb = word(&c.accs[v].1.data, 64); let o = f(0x44);
        for h in [0u64, 1, vb.wrapping_sub(1), vb, vb + 1, u64::MAX] { for un in [0u64, c.slot - 1, c.slot, c.slot + 1, u64::MAX] { for a in [0u64, 1, vb.wrapping_sub(1), vb, vb + 1, u64::MAX] { let mut x = c.clone(); let y = &mut x.accs[e].1.data; put(y, 72, &u(h)); put(y, 80, &u(un)); x.ix.data = [&[2u8][..], &u(a)].concat(); d.run("Unlock grid", &format!("held {h} until {un} amount {a}"), &x); } } }
        let ds: Vec<(&str, Vec<(usize, Vec<u8>)>)> = vec![("frozen", vec![(108, vec![2])]), ("not initialized", vec![(108, vec![0])]), ("another mint", vec![(0, o.to_bytes().to_vec())]), ("another owner", vec![(32, o.to_bytes().to_vec())]), ("delegate", vec![(72, vec![1, 0, 0, 0])]), ("close authority", vec![(129, vec![1, 0, 0, 0])]), ("full", vec![(64, u(u64::MAX))])];
        for i in 0..ds.len() { for j in i..ds.len() { for a in [co, v] { let mut x = c.clone(); for (o, b) in ds[i].1.iter().chain(&ds[j].1) { put(&mut x.accs[a].1.data, *o, b); } d.run("Unlock to or from a tampered account", &format!("{} {} {}", ds[i].0, ds[j].0, a == v), &x); } } }
        for k in [0usize, 1, 2, 4, 5, 6] { let mut x = c.clone(); x.ix.accounts[3].pubkey = c.ix.accounts[k].pubkey; d.run("paid to one of the other accounts", &format!("{k}"), &x); if d.last.1.is_none() { d.nbad += 1; d.bad.push(format!("Unlock paid to account {k}")); } } }
    if gov && op == 3 { let (r, p, m) = (at(0).unwrap(), at(1).unwrap(), at(2).unwrap());
        for k in 0..=255u8 { for t in [0u8, 1, 255] { for dirty in [0u8, 0xff] { let mut x = c.clone(); x.ix.data[1] = k; x.ix.data[2] = t; x.accs[p].1.data.fill(dirty); x.accs[p].1.data[..4].fill(0); d.run("Propose grid", &format!("kind {k} target {t}"), &x); } } }
        for id in [0u64, 1, u64::MAX - 1, u64::MAX] { for per in [0u64, 1, u64::MAX - c.slot, u64::MAX - c.slot + 1, u64::MAX] { for su in [0u64, 1, u64::MAX] { for k in [2u8, 3, 4] { let mut x = c.clone(); put(&mut x.accs[r].1.data, 40, &u(per)); put(&mut x.accs[r].1.data, 48, &u(id)); put(&mut x.accs[m].1.data, 36, &u(su)); x.ix.data[1] = k; d.run("Propose grid", &format!("id {id} period {per} supply {su}"), &x); } } } } }
}
fn name_is(n: &str) -> bool { std::env::var("H_PROG").map(|x| x == n).unwrap_or(false) }
