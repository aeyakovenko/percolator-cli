//! smoke-0406e88: LiteSVM differential of two builds of one program (A = old, B = new) at the SAME address and on the SAME accounts.
//! Child module of boring_tests.rs (one `mod diff;` line added in a private copy), so it reuses upstream's fixtures.
//! Each case is simulated on both; error, all accounts after a success, logs without CU lines, return data and CU are compared.
//! Env: DIFF_A, DIFF_B (ELF paths), DIFF_BUILD (folder of the other programs), DIFF_OUT (result file).
use super::*;
use solana_account::ReadableAccount;
use std::collections::BTreeMap;
use std::io::Write;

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
#[derive(Default)]
struct Stat { n: u64, cu_lo: i64, cu_hi: i64, cu_sum: i64 }
struct Diff { a: LiteSVM, b: LiteSVM, prog: Address, payer: Address, stats: BTreeMap<String, BTreeMap<String, Stat>>, groups: BTreeMap<String, u64>, bad: Vec<String>, n: u64, nbad: u64, reached: u64, touched: Vec<(Address, Option<Account>)>, op: String, bases: Vec<(String, Option<String>)> }
struct Out { err: Option<String>, logs: Vec<String>, cu: i64, ret: Vec<u8>, post: BTreeMap<Address, (u64, Vec<u8>, Address, bool)> }
impl Diff {
    fn new(svm: LiteSVM, prog: Address, payer: Address) -> Self {
        let a = svm.with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
        let mut a = a; let mut clk: Clock = a.get_sysvar(); let now = clk.slot; clk.slot = 1; a.set_sysvar(&clk);   // deployed at slot 1: a program is invisible before its own slot
        let (mut a, mut b) = (a.clone(), a);
        let rd = |v: &str| std::fs::read(std::env::var(v).unwrap()).unwrap();
        a.add_program(prog, &rd("DIFF_A")).unwrap(); b.add_program(prog, &rd("DIFF_B")).unwrap();
        for s in [&mut a, &mut b] { let mut clk: Clock = s.get_sysvar(); clk.slot = now; s.set_sysvar(&clk); }
        Diff { a, b, prog, payer, stats: Default::default(), groups: Default::default(), bad: vec![], n: 0, nbad: 0, reached: 0, touched: vec![], op: String::new(), bases: vec![] }
    }
    fn sim(svm: &LiteSVM, prog: Address, payer: Address, c: &Case) -> Out {
        let msg = Message::new(&[c.ix.clone()], Some(&payer));
        let tx = Transaction::new_unsigned(msg);
        let (err, meta, post) = match svm.simulate_transaction(tx) {
            Ok(i) => (None, i.meta, i.post_accounts.into_iter().map(|(k, x)| (k, (x.lamports(), x.data().to_vec(), *x.owner(), x.executable()))).collect()),
            Err(e) => (Some(format!("{:?}", e.err)), e.meta, BTreeMap::new()),
        };
        let pre = format!("Program {} consumed ", prog);
        let cu = meta.logs.iter().rev().find_map(|l| l.strip_prefix(&pre)).map(|r| r.split(' ').next().unwrap().parse().unwrap()).unwrap_or(-1);
        let logs = meta.logs.iter().filter(|l| !l.contains(" consumed ")).cloned().collect();
        Out { err, logs, cu, ret: meta.return_data.data, post }
    }
    fn run(&mut self, group: &str, id: &str, c: &Case) -> Option<BTreeMap<Address, (u64, Vec<u8>, Address, bool)>> {
        for (k, _) in &self.touched.clone() { let o = self.touched.iter().find(|x| x.0 == *k).unwrap().1.clone().unwrap_or_default(); self.a.set_account(*k, o.clone()).unwrap(); self.b.set_account(*k, o).unwrap(); }
        self.touched.clear();
        for (k, acc) in &c.accs {
            if !self.touched.iter().any(|x| x.0 == *k) { self.touched.push((*k, self.a.get_account(k))); }
            self.a.set_account(*k, acc.clone()).unwrap(); self.b.set_account(*k, acc.clone()).unwrap();
        }
        for s in [&mut self.a, &mut self.b] { let mut clk: Clock = s.get_sysvar(); clk.slot = c.slot; clk.unix_timestamp = c.ts; s.set_sysvar(&clk); }
        let (x, y) = (Self::sim(&self.a, self.prog, self.payer, c), Self::sim(&self.b, self.prog, self.payer, c));
        self.n += 1; *self.groups.entry(format!("{} {}", self.op, group)).or_default() += 1;
        let tag = x.err.clone().unwrap_or("OK".into());
        if tag.contains("FailedToComplete") { println!("  ABORT on both: {} {group}/{id} {:?}", self.op, x.logs.last()); }
        let mut why = vec![];
        if x.err != y.err { why.push(format!("err {:?} vs {:?}", x.err, y.err)); }
        if x.logs != y.logs { why.push("logs".into()); }
        if x.ret != y.ret { why.push("return data".into()); }
        if x.post != y.post { why.push("account state".into()); }
        if (x.cu < 0) != (y.cu < 0) { why.push("program not reached on one side".into()); }
        if !why.is_empty() { self.nbad += 1; if self.bad.len() < 40 { self.bad.push(format!("{} {group}/{id}: {}", self.op, why.join("; "))); } }
        if x.cu >= 0 && y.cu >= 0 { self.reached += 1; }
        let d = y.cu - x.cu; let s = self.stats.entry(self.op.clone()).or_default().entry(tag).or_default();
        if s.n == 0 { s.cu_lo = d; s.cu_hi = d; } s.n += 1; s.cu_lo = s.cu_lo.min(d); s.cu_hi = s.cu_hi.max(d); s.cu_sum += d;
        if id == "base" { self.bases.push((format!("{} {group}", self.op), x.err.clone())); println!("  base {} {group}: {:?} cu {} -> {}", self.op, x.err, x.cu, y.cu); }
        if x.err.is_none() { Some(y.post) } else { None }
    }
    /// single faults as in _neg.ts, every byte of the instruction data and of the listed accounts changed, sizes, owners
    fn singles(&mut self, g: &str, c: &Case, pool: &[Address]) {
        self.run(g, "base", c);
        let mut v: Vec<F> = vec![F::Extra];
        let n = c.ix.accounts.len();
        for i in 0..n {
            for j in 0..n { if i != j { v.push(F::Key(i, c.ix.accounts[j].pubkey)); } }
            for p in pool { v.push(F::Key(i, *p)); }
            v.extend([F::NoSign(i), F::Sign(i), F::Ro(i), F::Cut(i)]);
        }
        for l in 0..c.ix.data.len() + 9 { v.push(F::IxLen(l)); }
        for l in 0..c.ix.data.len() { for b in [1u8, 0x80, 0xff] { v.push(F::IxPut(l, vec![c.ix.data[l] ^ b])); } }
        for a in 0..c.accs.len() {
            let len = c.accs[a].1.data.len();
            for l in [0, 1, 8, len.saturating_sub(1), len + 1, len + 8] { v.push(F::Len(a, l)); }
            for p in pool { v.push(F::Owner(a, *p)); }
            for o in 0..len { if o > 480 && o < 2256 { continue; } for b in [1u8, 0x80, 0xff] { v.push(F::Xor(a, o, b)); } }
        }
        for f in &v { let mut k = c.clone(); apply(&mut k, f); self.run(g, &format!("{f:?}"), &k); }
    }
    /// every pair (and triple) of the listed faults: a moved check or read shows as another first error
    fn combos(&mut self, g: &str, c: &Case, fs: &[F], triples: bool) {
        for i in 0..fs.len() { let mut k1 = c.clone(); apply(&mut k1, &fs[i]); self.run(g, &format!("{:?}", fs[i]), &k1);
            for j in 0..fs.len() { if i == j { continue; } let mut k2 = k1.clone(); apply(&mut k2, &fs[j]); self.run(g, &format!("{:?}+{:?}", fs[i], fs[j]), &k2);
                if triples && i < j { for l in j + 1..fs.len() { let mut k3 = k2.clone(); apply(&mut k3, &fs[l]); self.run(g, &format!("{:?}+{:?}+{:?}", fs[i], fs[j], fs[l]), &k3); } } } }
    }
    fn report(&self, title: &str) {
        let mut s = format!("== {title}\nA {}\nB {}\ncases {} different {} (program entered on both sides: {})\n", std::env::var("DIFF_A").unwrap(), std::env::var("DIFF_B").unwrap(), self.n, self.nbad, self.reached);
        for (g, n) in &self.groups { s += &format!("  group {g}: {n}\n"); }
        for (op, m) in &self.stats { for (t, x) in m { s += &format!("  {op} {t}: {} cases, CU B-A {}..{} mean {:.1}\n", x.n, x.cu_lo, x.cu_hi, x.cu_sum as f64 / x.n as f64); } }
        for b in &self.bad { s += &format!("  DIFF {b}\n"); }
        std::fs::OpenOptions::new().create(true).append(true).open(std::env::var("DIFF_OUT").unwrap()).unwrap().write_all(s.as_bytes()).unwrap();
        println!("{s}");
    }
}
struct Rng(u64);
impl Rng { fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 } fn pick<'a, T>(&mut self, v: &'a [T]) -> &'a T { let i = self.next() as usize % v.len(); &v[i] } }
fn so(n: &str) -> Vec<u8> { std::fs::read(format!("{}/{n}", std::env::var("DIFF_BUILD").unwrap())).unwrap() }
fn u(v: u64) -> Vec<u8> { v.to_le_bytes().to_vec() }
/// the ORIGINAL account (the last case's edits stay in the SVM until the next run restores them)
fn get(d: &Diff, k: Address) -> (Address, Account) { (k, d.touched.iter().find(|x| x.0 == k).map(|x| x.1.clone().unwrap()).unwrap_or_else(|| d.a.get_account(&k).unwrap())) }

#[test]
fn diff_incentives_op1() {
    let mut svm = mainnet_svm();
    let payer = Keypair::new(); svm.airdrop(&payer.pubkey(), 100_000_000_000).unwrap();
    let inc = Address::new_from_array([42; 32]);
    svm.add_program(inc, &std::fs::read(std::env::var("DIFF_A").unwrap()).unwrap()).unwrap();
    set_slot(&mut svm, 1_000);
    let cfg = create_prog_acc_kp(&mut svm, &inc, 208); let ck = cfg.pubkey();
    let (auth, _) = Address::find_program_address(&[b"incm", ck.as_ref()], &inc);
    let mint = Keypair::new().pubkey();
    svm.set_account(mint, Account { lamports: SPL_TOKEN_RENT_MIN, data: make_spl_mint(6, 0, &auth), owner: TOKEN_PROGRAM_ID, executable: false, rent_epoch: 0 }).unwrap();
    let mut init = vec![0u8; 114 + 2 * 73];
    for (off, v) in [(1, 1_000_000u64), (9, 1_000), (17, 1_010_000), (25, 100), (33, 2), (41, 4)] { init[off..off + 8].copy_from_slice(&v.to_le_bytes()); }
    init[113] = 2;
    let mut metas = vec![AccountMeta::new(ck, true), AccountMeta::new_readonly(mint, false), AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false)];
    let mut tg = vec![];
    for i in 0..2usize { let key = Address::new_from_array([50 + i as u8; 32]); let (t, _) = Address::find_program_address(&[b"inct", ck.as_ref(), key.as_ref()], &inc);
        create_prog_acc_at(&mut svm, t, &inc, 144); let o = 114 + i * 73; init[o + 1..o + 33].copy_from_slice(key.as_ref()); init[o + 33..o + 65].copy_from_slice(&[60; 32]);
        init[o + 65..o + 73].copy_from_slice(&[6_000u64, 4_000][i].to_le_bytes()); metas.push(AccountMeta::new(t, false)); tg.push(t); }
    send_ok(&mut svm, Instruction::new_with_bytes(inc, &init, metas), &payer, &[&payer, &cfg]);
    let genesis = read_u64(&svm, &ck, 136); assert_eq!(genesis, 1_000);
    let pool = |t: usize, e: u64| Address::find_program_address(&[b"incp", tg[t].as_ref(), &e.to_le_bytes()], &inc).0;
    for t in 0..2 { for e in [0, 1, 3, 50] { create_prog_acc_at(&mut svm, pool(t, e), &inc, 104); } }
    let mut d = Diff::new(svm, inc, payer.pubkey());
    let case = |d: &Diff, e: u64, slot: u64, fill: u8| { let mut data = vec![1u8]; data.extend(u(e)); let mut p = get(d, pool(0, e)); p.1.data[4..].fill(fill);
        Case { ix: Instruction::new_with_bytes(inc, &data, vec![AccountMeta::new_readonly(ck, false), AccountMeta::new_readonly(tg[0], false), AccountMeta::new(pool(0, e), false)]), accs: vec![get(d, ck), get(d, tg[0]), p], slot, ts: 1_750_000_000 } };
    let addrs = [SYSTEM_PROGRAM_ID, Address::new_from_array([7; 32]), inc, tg[1], pool(1, 0), pool(0, 1), pool(0, 3), mint, payer.pubkey()];
    d.op = "Op1".into();
    let want = |post: &BTreeMap<Address, (u64, Vec<u8>, Address, bool)>, e: u64, cap: u64, hi: [u8; 4]| { let b = &post[&pool(0, e)].1; let mut w = vec![0u8; 104]; w[0..4].copy_from_slice(b"INCP"); w[4..8].copy_from_slice(&hi);
        w[8..40].copy_from_slice(ck.as_ref()); w[40..48].copy_from_slice(&u(e)); w[48..56].copy_from_slice(&u(cap)); w[72..104].copy_from_slice(tg[0].as_ref()); assert_eq!(b, &w, "pool bytes of epoch {e}"); };
    // the whole expected pool, byte for byte, with bytes 4..7 zero and non-zero
    for (e, slot, cap) in [(0, 1_000, 600_000), (0, 1_099, 600_000), (1, 1_100, 600_600), (3, 1_350, 601_800), (50, 6_000, 606_000)] { for fill in [0u8, 0xA5, 0xFF] {
        let c = case(&d, e, slot, fill); let p = d.run("expected-bytes", &format!("e{e} fill {fill:02x}"), &c).expect("must open"); want(&p, e, cap, [fill; 4]); } }
    let (c0, c0f, c3) = (case(&d, 0, 1_050, 0), case(&d, 0, 1_050, 0xA5), case(&d, 3, 1_350, 0x5A));
    let mut opened = c0f.clone(); opened.accs[2].1.data[0..4].copy_from_slice(b"INCP");
    let mut rolled = opened.clone(); rolled.slot = 1_100;
    let mut early = c0.clone(); early.slot = 999;
    let mut other = c0.clone(); other.ix.accounts[2].pubkey = pool(1, 0);
    let mut wrong_epoch = case(&d, 1, 1_050, 0); wrong_epoch.accs[2].1.data[4] = 9;
    for (g, c) in [("fresh", &c0), ("fresh-filled", &c0f), ("epoch3", &c3), ("already-open", &opened), ("rolled", &rolled), ("before-genesis", &early), ("other-target-pool", &other), ("wrong-epoch", &wrong_epoch)] { d.singles(g, c, &addrs); }
    let fs = vec![
        F::Key(0, tg[1]), F::Key(1, tg[1]), F::Key(1, ck), F::Key(2, ck), F::Key(2, tg[0]), F::Key(2, pool(1, 0)), F::Key(2, pool(0, 1)), F::Key(2, addrs[1]), F::Ro(2), F::Cut(2), F::IxLen(8), F::IxLen(1), F::IxPut(1, u(1)), F::IxPut(1, u(u64::MAX)),
        F::Put(0, 0, vec![0]), F::Owner(0, addrs[1]), F::Len(0, 200), F::Put(1, 0, vec![0]), F::Owner(1, addrs[1]), F::Len(1, 136), F::Put(1, 8, vec![0; 32]), F::Put(2, 0, b"INCP".to_vec()), F::Put(2, 0, vec![1]), F::Owner(2, addrs[1]), F::Len(2, 96), F::Len(2, 112),
        F::Slot(999), F::Slot(1_100), F::Put(0, 128, u(0)), F::Put(0, 136, u(u64::MAX)), F::Put(0, 104, u(u64::MAX)), F::Put(0, 160, u(10_001)), F::Put(1, 104, u(10_001)), F::Put(0, 160, u(0)), F::Put(1, 104, u(0))];
    d.combos("fault-combos", &c0f, &fs, true); d.combos("fault-combos-epoch3", &c3, &fs, false);
    // arithmetic: random edge values in every field Op 1 reads
    let edge = [0u64, 1, 2, 3, 4, 99, 100, 9_999, 10_000, 10_001, 1_000_000, 1 << 32, (1 << 63) - 1, 1 << 63, u64::MAX / 10_000, u64::MAX - 1, u64::MAX];
    let mut r = Rng(0x9E3779B97F4A7C15);
    for i in 0..60_000 { let mut c = if i % 2 == 0 { c0f.clone() } else { c3.clone() };
        for (a, o, bps) in [(0, 104, false), (0, 112, false), (0, 120, false), (0, 160, true), (0, 168, true), (0, 176, false), (1, 104, true), (1, 112, true), (1, 120, false), (0, 128, false), (0, 136, false)] {
            let keep = if o >= 128 && o <= 136 { 12 } else { 2 }; if r.next() % keep != 0 { continue; }
            let v = if bps && r.next() % 3 != 0 { r.next() % 10_002 } else if r.next() % 3 == 0 { r.next() >> (r.next() % 64) } else { *r.pick(&edge) }; apply(&mut c, &F::Put(a, o, u(v))); }
        if r.next() % 16 == 0 { c.slot = *r.pick(&edge); }
        d.run("random-values", &format!("r{i}"), &c); }
    d.report("Incentives Op 1");
    for (g, err) in &d.bases { let want = if g.contains("fresh") || g.contains("epoch3") { None } else if g.contains("open") || g.contains("rolled") { Some("AccountAlreadyInitialized") } else if g.contains("other-target") { Some("Custom(708)") } else { Some("Custom(803)") };
        assert_eq!(err.clone(), want.map(|c| format!("InstructionError(0, {c})")), "base {g}"); }
}

#[test]
fn diff_ewma() {
    let old = std::fs::read(std::env::var("DIFF_A").unwrap()).unwrap();
    let (mut e, m, live, crank) = after_hours_market(&so("percolator.so"), &old);
    let (t1, t2) = (e.create_trader(5_000 * POS_SCALE, 5_000 * POS_SCALE), e.create_trader(5_000 * POS_SCALE, 5_000 * POS_SCALE));
    e.trade_ext(m, &t1, &t2, 0, 100 * POS_SCALE, 1_500_000);
    let (ewo, cfg, pda) = (crank.program_id, crank.accounts[0].pubkey, crank.accounts[3].pubkey);
    let clk: Clock = e.svm.get_sysvar(); let (slot, ts) = (clk.slot + 30, clk.unix_timestamp + 10);
    // one feed of every kind, all with price 1.50, slot-fresh
    let feed_owner = Address::new_from_array([77; 32]);
    let mut feeds = vec![];
    for kind in 0..4usize {
        let k = if kind == 1 { live } else { Address::new_from_array([80 + kind as u8; 32]) };
        let mut data = match kind { 0 => vec![0u8; 32], 1 => e.svm.get_account(&live).unwrap().data, 2 => vec![0u8; 200 + 4 * 48], _ => vec![0u8; 2392] };
        match kind {
            0 => { data[0..4].copy_from_slice(b"FEED"); data[8..16].copy_from_slice(&u(1_500_000)); data[16..24].copy_from_slice(&u(1_000)); data[24..32].copy_from_slice(&u(slot)); }
            1 => { data[93..101].copy_from_slice(&ts.to_le_bytes()); data[125..133].copy_from_slice(&u(slot)); }
            2 => { data[0..8].copy_from_slice(&0x754981804245B360u64.to_le_bytes()); data[8] = 2; data[138] = 8; data[143] = 7; data[148] = 4; data[152] = 1; data[200..208].copy_from_slice(&u(slot)); data[216..224].copy_from_slice(&u(150_000_000)); }
            _ => { data[0..8].copy_from_slice(&0x28DBD70AC46C1BC4u64.to_le_bytes()); data[2264..2272].copy_from_slice(&u(1_500_000_000_000_000_000)); data[2280..2288].copy_from_slice(&u(1_000_000_000_000_000)); data[2360] = 3; data[2368..2376].copy_from_slice(&u(slot)); }
        }
        let owner = if kind == 1 { e.svm.get_account(&live).unwrap().owner } else { feed_owner };
        e.svm.set_account(k, Account { lamports: 50_000_000, data, owner, executable: false, rent_epoch: 0 }).unwrap(); feeds.push((k, owner));
    }
    let cfg2 = Address::new_from_array([90; 32]); let (pda2, bump2) = Address::find_program_address(&[b"ewo", cfg2.as_ref()], &ewo);
    create_prog_acc_at(&mut e.svm, cfg2, &ewo, 376);
    let core = e.prog_id; let payer = e.payer.pubkey();
    let mut d = Diff::new(e.svm, ewo, payer);
    let addrs = [SYSTEM_PROGRAM_ID, Address::new_from_array([7; 32]), ewo, core, feeds[0].0, t1.pfl, payer, cfg2];
    let price_at = |k: usize| [(8usize, 8usize), (73, 8), (216, 8), (2264, 8)][k];
    let mut r = Rng(0xD1B54A32D192ED03);
    let edge = [0u64, 1, 2, 60, 9_999, 10_000, 10_001, 1_000_000, 1_500_000, 2_000_000, 1_000_000_000_000, 1_000_000_000_001, 1 << 62, (1 << 63) - 1, 1 << 63, u64::MAX];
    let rnd = |r: &mut Rng, near: u64| -> u64 { match r.next() % 4 { 0 => *r.pick(&edge), 1 => r.next() >> (r.next() % 64), _ => near.wrapping_add(r.next() % 201).wrapping_sub(100) } };

    // ------------------------------------------------ Op 0
    d.op = "Op0".into();
    let mut bases0 = vec![];
    for kind in 0..4usize { for mode in 0..2u8 { for (six, len) in [(false, 72usize), (true, 104), (false, 136), (true, 136)] {
        let mut data = vec![0u8; len]; data[1] = bump2; data[2] = mode; data[3] = kind as u8; data[4] = ((kind + six as usize) % 4) as u8;
        if len == 104 { data[5..7].copy_from_slice(&500u16.to_le_bytes()); }
        for (o, v) in [(8, 60u64), (16, 500), (24, 500_000), (32, slot + 5), (40, 1_000_000), (48, 2_000_000), (56, 61), (64, 501)] { data[o..o + 8].copy_from_slice(&u(v)); }
        for o in 72..len { data[o] = if o < 104 { 0xBB } else { 0xCC }; }
        let mut metas = vec![AccountMeta::new(cfg2, true), AccountMeta::new_readonly(pda2, false), AccountMeta::new_readonly(core, false), AccountMeta::new_readonly(m, false), AccountMeta::new_readonly(feeds[kind].0, false)];
        if six { metas.push(AccountMeta::new_readonly(feeds[(kind + 1) % 4].0, false)); }
        let mut c = Case { ix: Instruction::new_with_bytes(ewo, &data, metas), accs: vec![get(&d, cfg2), get(&d, m)], slot, ts };
        c.accs[0].1.data[4..].fill(0xA5); c.accs[1].1.data[48..80].copy_from_slice(pda2.as_ref());
        bases0.push((format!("kind{kind}-mode{mode}-{}acc-{len}B", 5 + six as usize), c)); } } }
    for (i, (g, c)) in bases0.iter().enumerate() { if i % 5 == 0 { d.singles(g, c, &addrs); } else { d.run(g, "base", c); } }
    let f0 = vec![F::NoSign(0), F::Ro(0), F::Sign(1), F::Key(1, addrs[1]), F::Key(1, pda), F::Key(2, addrs[1]), F::Key(2, ewo), F::Key(3, addrs[1]), F::Key(4, m), F::Key(5, m), F::Cut(4), F::Cut(5), F::IxLen(71), F::IxPut(1, vec![bump2 ^ 1]), F::IxPut(2, vec![2]), F::IxPut(3, vec![4]), F::IxPut(4, vec![4]),
        F::IxPut(5, vec![0x11, 0x27]), F::IxPut(8, u(9_001)), F::IxPut(8, u(0)), F::IxPut(16, u(10_001)), F::IxPut(24, u(1)), F::IxPut(24, u(10_000_001)), F::IxPut(40, u(9_999)), F::IxPut(48, u(u64::MAX)), F::IxPut(56, u(9_001)), F::IxPut(56, u(0)), F::IxPut(64, u(10_001)), F::IxPut(72, vec![0; 64]),
        F::Owner(0, addrs[1]), F::Len(0, 368), F::Put(0, 0, vec![1]), F::Owner(1, addrs[1]), F::Len(1, 456), F::Put(1, 0, vec![0]), F::Put(1, 4, vec![9]), F::Put(1, 48, vec![0; 32]), F::Put(1, 80, u(9_999)), F::Put(1, 160, u(1)), F::Put(1, 152, u(0)), F::Put(1, 344, u(0))];
    d.combos("fault-combos", &bases0[7].1.clone(), &f0, true);
    for i in 0..20_000 { let (_, b) = r.pick(&bases0).clone(); let mut c = b;
        for o in [8usize, 16, 24, 32, 40, 48, 56, 64] { if r.next() % 5 == 0 { let near = u64::from_le_bytes(c.ix.data[o..o + 8].try_into().unwrap()); apply(&mut c, &F::IxPut(o, u(rnd(&mut r, near)))); } }
        for o in [80usize, 152, 160, 344] { if r.next() % 5 == 0 { let near = u64::from_le_bytes(c.accs[1].1.data[o..o + 8].try_into().unwrap()); apply(&mut c, &F::Put(1, o, u(rnd(&mut r, near)))); } }
        d.run("random-values", &format!("r{i}"), &c); }

    // ------------------------------------------------ Op 1
    d.op = "Op1".into();
    let mk = |d: &Diff, kind: usize| { let mut c = Case { ix: crank.clone(), accs: vec![get(d, cfg), get(d, m), get(d, feeds[kind].0)], slot, ts };
        c.ix.accounts[2].pubkey = feeds[kind].0; let b = &mut c.accs[0].1.data; b[6] = kind as u8; b[7] = kind as u8; b[12..16].copy_from_slice(&[0xD1, 0xD2, 0xD3, 0xD4]);
        for o in [80usize, 176] { b[o..o + 32].copy_from_slice(feeds[kind].0.as_ref()); b[o + 32..o + 64].copy_from_slice(feeds[kind].1.as_ref()); } b[240..272].fill(0xBB); c };
    const PZ: u64 = 1 << 62;
    let mut bases1: Vec<(String, Case)> = vec![];
    for kind in 0..4usize { let (po, _) = price_at(kind); let scale = [1u64, 1, 100, 1_000_000_000_000][kind];
        for (n, p) in [("same", 1_500_000u64), ("up", 1_510_000), ("far-up", 1_900_000), ("far-down", 1_100_000), ("tiny", 5_000)] { let mut c = mk(&d, kind); apply(&mut c, &F::Put(2, po, u(p * scale))); if n == "tiny" { apply(&mut c, &F::Put(2, [16, 81, 224, 2280][kind], u(0))); } bases1.push((format!("live-{n}-kind{kind}"), c)); }
        for (n, prem, band) in [("up", PZ + 40_000, 0u16), ("down", PZ - 40_000, 0), ("flat", PZ, 0), ("up-band", PZ + 40_000, 1), ("down-band", PZ - 40_000, 500), ("up-band-tight", PZ + 60_000, 0xFFFF)] { let mut c = mk(&d, kind); c.slot += 900; c.ts += 900;
            apply(&mut c, &F::Put(1, 352, u(prem))); apply(&mut c, &F::Put(0, 10, band.to_le_bytes().to_vec())); apply(&mut c, &F::Put(0, 288, u(5_000))); bases1.push((format!("stale-{n}-kind{kind}"), c)); }
        let mut c = mk(&d, kind); c.slot += 900; c.ts += 900; apply(&mut c, &F::Put(1, 208, vec![0; 32])); bases1.push((format!("stale-empty-kind{kind}"), c));
        let mut c = mk(&d, kind); apply(&mut c, &F::Put(1, 208, vec![0; 32])); apply(&mut c, &F::Put(2, po, u(1_900_000 * scale))); bases1.push((format!("live-empty-snap-kind{kind}"), c)); }
    for (n, st, tgt) in [("settling-step-up", 1u8, 2_000_000u64), ("settling-step-down", 1, 1_000_000), ("settling-reach", 1, 1_510_000), ("settling-equal", 1, 1_500_000), ("terminated", 2, 1_500_000), ("bad-state", 3, 1_500_000)] {
        let mut c = mk(&d, 1); apply(&mut c, &F::Put(0, 4, vec![st])); apply(&mut c, &F::Put(0, 9, vec![1])); apply(&mut c, &F::Put(0, 344, u(tgt))); bases1.push((n.into(), c)); }
    for (g, c) in &bases1 { if g.contains("kind1") && (g.contains("up-kind") || g.contains("down-band")) || g.starts_with("settling-reach") || g.starts_with("settling-step-up") || g.starts_with("live-up") { d.singles(g, c, &addrs); } else { d.run(g, "base", c); } }
    let f1 = vec![F::Ro(0), F::Ro(1), F::Sign(3), F::Key(0, cfg2), F::Key(1, addrs[1]), F::Key(2, feeds[0].0), F::Key(3, pda2), F::Key(4, addrs[1]), F::Key(4, ewo), F::Key(2, m), F::Cut(4), F::Owner(0, addrs[1]), F::Len(0, 368), F::Put(0, 0, vec![0]), F::Put(0, 4, vec![2]), F::Put(0, 4, vec![1]), F::Put(0, 5, vec![0]), F::Put(0, 6, vec![2]), F::Put(0, 6, vec![9]), F::Put(0, 8, vec![1]), F::Put(0, 16, vec![0]), F::Put(0, 48, vec![0]), F::Put(0, 80, vec![0]), F::Put(0, 144, vec![0]),
        F::Owner(1, addrs[1]), F::Len(1, 456), F::Put(1, 0, vec![0]), F::Put(1, 4, vec![2]), F::Put(1, 48, vec![0]), F::Put(1, 160, u(u64::MAX)), F::Put(1, 80, u(u64::MAX)), F::Owner(2, addrs[1]), F::Len(2, 100), F::Put(2, 0, vec![0]), F::Put(2, 81, u(1_000_000)), F::Put(2, 73, u(0)), F::Slot(slot + 900), F::Ts(ts + 900), F::Slot(slot - 29), F::Put(1, 352, u(PZ + 30_000)), F::Put(1, 208, vec![0; 32])];
    let pick = |v: &Vec<(String, Case)>, n: &str| v.iter().find(|x| x.0 == n).unwrap().1.clone();
    d.combos("fault-combos-live", &pick(&bases1, "live-up-kind1"), &f1, true); d.combos("fault-combos-stale", &pick(&bases1, "stale-up-band-kind1"), &f1, false); d.combos("fault-combos-settling", &pick(&bases1, "settling-reach"), &f1, false);
    for i in 0..40_000 { let (g, b) = r.pick(&bases1).clone(); let mut c = b; let kind = c.accs[0].1.data[6] as usize; let (po, _) = price_at(kind);
        for (a, o) in [(0usize, 272usize), (0, 280), (0, 288), (0, 344), (0, 360), (0, 368), (1, 80), (1, 88), (1, 160), (1, 208), (1, 352), (2, po), (2, [16, 81, 224, 2280][kind]), (2, [24, 125, 200, 2368][kind])] {
            if r.next() % 6 == 0 { let near = u64::from_le_bytes(c.accs[a].1.data[o..o + 8].try_into().unwrap()); apply(&mut c, &F::Put(a, o, u(rnd(&mut r, near)))); } }
        if r.next() % 6 == 0 { let v = r.next() % 10_002; apply(&mut c, &F::Put(0, 10, (v as u16).to_le_bytes().to_vec())); }
        if kind == 1 && r.next() % 6 == 0 { let v = *r.pick(&[0i32, 1, 6, 7, -1, -4, -6, -8, -18, -19, -40, i32::MIN]); apply(&mut c, &F::Put(2, 89, v.to_le_bytes().to_vec())); }
        if r.next() % 6 == 0 { c.slot = rnd(&mut r, slot); } if r.next() % 6 == 0 { c.ts = rnd(&mut r, ts as u64) as i64; }
        d.run("random-values", &format!("r{i} from {g}"), &c); }

    // ------------------------------------------------ Op 2
    d.op = "Op2".into();
    let mut bases2 = vec![];
    for kind in 0..4usize { let (po, _) = price_at(kind); let scale = [1u64, 1, 100, 1_000_000_000_000][kind];
        for (n, p) in [("yes", 2_000_000u64), ("no", 1_000_000), ("equal-mark", 1_500_000), ("out-of-range", 2_000_001)] { let mut c = mk(&d, kind);
            c.ix = Instruction::new_with_bytes(ewo, &[2], vec![AccountMeta::new(cfg, false), AccountMeta::new_readonly(m, false), AccountMeta::new_readonly(feeds[kind].0, false), AccountMeta::new_readonly(core, false)]);
            for f in [F::Put(0, 9, vec![1]), F::Put(0, 8, vec![3]), F::Put(0, 296, u(slot - 9)), F::Put(2, po, u(p * scale))] { apply(&mut c, &f); } bases2.push((format!("settle-{n}-kind{kind}"), c)); } }
    for (g, c) in &bases2 { if g.contains("yes") || g.contains("equal-mark-kind1") { d.singles(g, c, &addrs); } else { d.run(g, "base", c); } }
    let f2 = vec![F::Ro(0), F::Key(0, cfg2), F::Key(1, addrs[1]), F::Key(1, cfg), F::Key(2, feeds[0].0), F::Key(3, addrs[1]), F::Key(3, ewo), F::Cut(3), F::Extra, F::Owner(0, addrs[1]), F::Len(0, 368), F::Put(0, 0, vec![0]), F::Put(0, 9, vec![0]), F::Put(0, 4, vec![1]), F::Put(0, 4, vec![2]), F::Put(0, 16, vec![0]), F::Put(0, 48, vec![0]), F::Put(0, 7, vec![2]), F::Put(0, 7, vec![7]), F::Put(0, 176, vec![0]), F::Put(0, 208, vec![0]), F::Put(0, 240, vec![0]),
        F::Put(0, 296, u(u64::MAX)), F::Put(0, 296, u(slot)), F::Put(0, 304, u(3_000_000)), F::Put(0, 320, u(0)), F::Put(0, 328, u(0)), F::Put(0, 272, u(0)), F::Owner(1, addrs[1]), F::Len(1, 456), F::Put(1, 0, vec![0]), F::Put(1, 4, vec![2]), F::Put(1, 80, u(2_000_000)), F::Owner(2, addrs[1]), F::Len(2, 100), F::Put(2, 0, vec![0]), F::Put(2, 125, u(5)), F::Put(2, 93, u(ts as u64 - 30)), F::Put(2, 81, u(1_900_000)), F::Slot(slot + 900), F::Ts(ts + 900)];
    d.combos("fault-combos", &pick(&bases2, "settle-yes-kind1"), &f2, true); d.combos("fault-combos-chainlink", &pick(&bases2, "settle-yes-kind2"), &f2, false);
    for i in 0..30_000 { let (g, b) = r.pick(&bases2).clone(); let mut c = b; let kind = c.accs[0].1.data[7] as usize; let (po, _) = price_at(kind);
        for (a, o) in [(0usize, 272usize), (0, 296), (0, 304), (0, 312), (0, 320), (0, 328), (1, 80), (2, po), (2, [16, 81, 224, 2280][kind]), (2, [24, 125, 200, 2368][kind])] {
            if r.next() % 7 == 0 { let near = u64::from_le_bytes(c.accs[a].1.data[o..o + 8].try_into().unwrap()); apply(&mut c, &F::Put(a, o, u(rnd(&mut r, near)))); } }
        if r.next() % 8 == 0 { c.slot = rnd(&mut r, slot); } if r.next() % 8 == 0 { c.ts = rnd(&mut r, ts as u64) as i64; }
        d.run("random-values", &format!("r{i} from {g}"), &c); }
    d.report("EWMA oracle Op 0-2");
    // the fixtures must reach what they claim: a success for every base except these
    for (g, err) in &d.bases { let want = if g.contains("terminated") || g.contains("bad-state") { Some(700) } else if g.contains("stale-flat") || g.contains("stale-empty") { Some(300) } else if g.contains("out-of-range") { Some(703) } else { None };
        assert_eq!(err.clone(), want.map(|c| format!("InstructionError(0, Custom({c}))")), "base {g}"); }
}
