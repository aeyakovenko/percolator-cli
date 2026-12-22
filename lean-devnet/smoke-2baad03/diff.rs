//! smoke-f65956b: LiteSVM differential of two builds of one program, driven by upstream's own tests.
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
struct Diff { a: LiteSVM, b: LiteSVM, prog: Address, payer: Address, pre: Vec<Instruction>, touched: Vec<(Address, Option<Account>)>, stats: BTreeMap<String, Stat>, groups: BTreeMap<String, u64>, bad: Vec<String>, aborts: Vec<String>, n: u64, nbad: u64, reached: u64, abort: u64, op0: Option<Option<u8>> }
fn env(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }
fn elf(k: &str) -> Vec<u8> { std::fs::read(std::env::var(k).unwrap()).unwrap() }
fn cb(k: &Address) -> bool { k.to_string().starts_with("ComputeBudget1") }
impl Diff {
    fn new(svm: &LiteSVM, prog: Address, pre: Vec<Instruction>) -> Self {
        let mut a = svm.clone().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
        let payer = Address::new_from_array([0x5a; 32]);
        a.set_account(payer, Account { lamports: 100_000_000_000, ..Default::default() }).unwrap();
        let mut clk: Clock = a.get_sysvar(); let now = clk.slot; clk.slot = 1; a.set_sysvar(&clk);
        let mut b = a.clone();
        a.add_program(prog, &elf("DIFF_A")).unwrap(); b.add_program(prog, &elf("DIFF_B")).unwrap();
        for s in [&mut a, &mut b] { let mut clk: Clock = s.get_sysvar(); clk.slot = now; s.set_sysvar(&clk); }
        Diff { a, b, prog, payer, pre, touched: vec![], stats: Default::default(), groups: Default::default(), bad: vec![], aborts: vec![], n: 0, nbad: 0, reached: 0, abort: 0, op0: None }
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
            self.a.set_account(*k, acc.clone()).unwrap(); self.b.set_account(*k, acc.clone()).unwrap();
        }
        for s in [&mut self.a, &mut self.b] { let mut clk: Clock = s.get_sysvar(); clk.slot = c.slot; clk.unix_timestamp = c.ts; s.set_sysvar(&clk); }
        let (x, y) = (self.sim(&self.a, c, group == "base"), self.sim(&self.b, c, false));
        self.n += 1; *self.groups.entry(group.into()).or_default() += 1;
        let tag = x.err.clone().unwrap_or("OK".into());
        // a changed opcode byte runs another op: its CU must not be counted under this one
        let op = c.ix.data.first().cloned(); let base = *self.op0.get_or_insert(op); let tag = if op == base { tag } else { format!("other op: {tag}") };
        if tag.contains("FailedToComplete") || tag.contains("ComputationalBudget") || tag.contains("AccessViolation") { self.abort += 1; if self.aborts.len() < 3 { self.aborts.push(format!("{group}/{id}: {tag} {:?}", x.logs.iter().rev().take(2).collect::<Vec<_>>())); } }
        let mut why = vec![];
        if x.err != y.err { why.push(format!("err {:?} vs {:?}", x.err, y.err)); }
        if x.cpi != y.cpi { why.push("CPI accounts or data".into()); }
        if x.logs != y.logs { why.push("logs".into()); }
        if x.ret != y.ret { why.push("return data".into()); }
        if x.post != y.post { why.push("account state".into()); }
        if (x.cu < 0) != (y.cu < 0) { why.push("program not reached on one side".into()); }
        if !why.is_empty() { self.nbad += 1; if self.bad.len() < 10 { self.bad.push(format!("{group}/{id}: {}", why.join("; "))); } }
        if x.cu >= 0 && y.cu >= 0 {
            self.reached += 1; let d = y.cu - x.cu; let s = self.stats.entry(tag).or_default();
            if s.n == 0 { s.lo = d; s.hi = d; } s.n += 1; s.lo = s.lo.min(d); s.hi = s.hi.max(d); s.sum += d; s.cua += x.cu;
        }
        (x.err, y.cu, x.calls)
    }
    fn save(&self, label: &str, kind: &str) {
        let q = |s: &str| format!("{s:?}");
        let st: Vec<String> = self.stats.iter().map(|(t, s)| format!("{}:[{},{},{},{},{}]", q(t), s.n, s.lo, s.hi, s.sum, s.cua)).collect();
        let gr: Vec<String> = self.groups.iter().map(|(t, s)| format!("{}:{s}", q(t))).collect();
        let bad: Vec<String> = self.bad.iter().map(|x| q(&x.replace("\\", "/").replace('"', "'"))).collect();
        let ab: Vec<String> = self.aborts.iter().map(|x| q(&x.replace("\\", "/").replace('"', "'"))).collect();
        let l = format!("{{\"label\":{},\"kind\":\"{kind}\",\"test\":{},\"n\":{},\"nbad\":{},\"reached\":{},\"abort\":{},\"stats\":{{{}}},\"groups\":{{{}}},\"bad\":[{}],\"aborts\":[{}]}}\n",
            q(label), q(std::thread::current().name().unwrap_or("?")), self.n, self.nbad, self.reached, self.abort, st.join(","), gr.join(","), bad.join(","), ab.join(","));
        static L: Mutex<()> = Mutex::new(()); let _g = L.lock().unwrap();
        std::fs::OpenOptions::new().create(true).append(true).open(std::env::var("DIFF_OUT").unwrap()).unwrap().write_all(l.as_bytes()).unwrap();
    }
}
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
                // vault: the matured-withdrawal settlement (Op 9) of the same receipt, made from every successful withdrawal (upstream has none on a vault with an open position)
                if err.is_none() && how == "direct" && name == "percolator_vault.so" && c.ix.data.first() == Some(&3) && take(&format!("settle {}", c.ix.accounts.len()), 6).is_some() {
                    for part in [1u64, 3] { let mut x = c.clone(); let burn = (word(&c.ix.data, 1) / part).max(1); x.ix.data = vec![9]; x.ix.accounts[2].is_signer = false;
                        x.accs[0].1.data[296..304].copy_from_slice(&u(burn)); let d = &mut x.accs[1].1.data; d[88..96].copy_from_slice(&u(burn)); d[96..104].copy_from_slice(&u(1)); d[112..120].copy_from_slice(&u(1)); d[120..128].copy_from_slice(&u(u64::MAX)); todo.push(("made up", x)); } }
                if cu < 0 { continue; }  // the program was not entered
                let op = c.ix.data.first().cloned().map(|x| x as i64).unwrap_or(-1);
                let what = if how == "through CPI" { let q = std::fs::read(repo_root().join("build/percolator.so")).unwrap(); let p = st.get_account(&ix.program_id).and_then(|p| st.get_account(&Address::new_from_array(p.data[4..36].try_into().unwrap()))).unwrap(); if p.data.len() >= 45 + q.len() && p.data[45..45 + q.len()] == q[..] { "Core" } else { "Vault/other" } } else { "" };
                let e = err.clone().unwrap_or("OK".into()); let label = format!("{how} {what} op {op}");
                let b = |a: usize, o: usize| c.accs.get(a).and_then(|x| x.1.data.get(o)).cloned().unwrap_or(0); let i = |o: usize| c.ix.data.get(o).cloned().unwrap_or(0);
                let var = match (name.as_str(), op) { ("oracle_adapter.so", 0) => format!("feed {} quote {} size {} ix {}", i(2), i(3), c.accs[0].1.data.len(), c.ix.data.len()),
                    ("oracle_adapter.so", 1) => format!("{}feed {} quote {} flags {} size {}", if c.accs.iter().any(|x| x.0 == Address::new_from_array([0x61; 32]) && x.1.data.len() == 134 && x.1.data[92] == 0) { "quote exp>=0 " } else if b(0, 5) == 1 && b(2, 92) == 0 && b(2, 40) == 1 { "exp>=0 " } else { "" }, b(0, 5), b(0, 6), b(0, 7), c.accs[0].1.data.len()),
                    ("oracle_amm_matcher.so", 2) => format!("feed bytes {} paused {} accounts {}", c.accs.get(1).map(|x| x.1.data.len()).unwrap_or(0), b(0, 168), c.ix.accounts.len()), ("matcher.so", 2) => format!("legs {}", i(1)), ("insurance_module.so", 0) => format!("kind {} tail {} delay {} prefund {}", if c.ix.data.len() > 26 { i(26) } else { 0 }, c.ix.data.len() as i64 - 18, if c.ix.data.len() > 25 { word(&c.ix.data, 18) } else { 0 }, c.accs.iter().find(|x| x.0 == c.ix.accounts[0].pubkey).map(|x| x.1.lamports).unwrap_or(0)),
                    ("insurance_module.so", 1) => format!("kind {} {} receipt {} ix {}", b(0, 5), if c.accs[0].1.data.len() == 168 && word(&c.accs[0].1.data, 16) == 0 { "first" } else { "later" }, if b(1, 0) == 0 { "fresh" } else { "existing" }, c.ix.data.len()),
                    ("limit_matcher.so", 1) => format!("type {} link {}", i(2), if i(5) == 255 { "no" } else { "yes" }),
                    ("matcher.so", 1) => format!("paused {}", i(1)), _ => format!("accounts {}", c.ix.accounts.len()) };
                d.save(&format!("{label}|{e}|{var}"), "base");
                // path key: outcome, shape, and a coarse CU bucket (another branch costs another amount)
                let nk = c.ix.accounts.len(); let key = format!("{label}|{e}|{nk}|{var}|{}|{}", c.ix.data.len(), if err.is_none() { cu / 100 } else { 0 });
                let capped = take(&key, 1).and_then(|_| take(&format!("{label}|{}", err.is_none()), if err.is_none() { env("H_CAP", 12) } else { env("H_CAPERR", 4) }));
                let Some(k) = capped else { continue };
                let full = k == 1 && err.is_none(); let mut d = Diff::new(&st, *t, pre.clone());
                let only: Vec<usize> = (0..c.accs.len()).filter(|i| how != "through CPI" || c.accs[*i].1.owner == *t).collect();
                let (fs, g) = faults(&c, *t, &only, full);
                d.run("base", "base", &c);
                for (gr, f) in &fs { let mut x = c.clone(); apply(&mut x, f); d.run(gr, &format!("{f:?}"), &x); }
                if full { for i in 0..g.len() { for j in i + 1..g.len() { let mut x = c.clone(); apply(&mut x, &g[i]); apply(&mut x, &g[j]); d.run("fault pair", &format!("{:?}+{:?}", g[i], g[j]), &x); } } }
                let mut r = Rng(0x9e37_79b9_7f4a_7c15 ^ (k << 20) ^ op as u64);
                for q in 0..env("H_RAND", 2000) { let mut x = c.clone(); let mut id = String::new();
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
impl HSend for LiteSVM { fn hsend(&mut self, tx: Transaction) -> litesvm::types::TransactionResult { harvest(self, &tx); self.send_transaction(tx) } }
