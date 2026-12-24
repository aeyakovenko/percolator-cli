//! Step 1: money rules of the new Core over long random histories. Written from Audit/{Headline,Never,Exit}, not from the handlers.
//! Three DEXes (two on one mint), real PropAmm and LimitBook, a matcher that answers anything, all 23 operations, spoiled accounts.
//! Every accepted call is judged; on copies of the world everybody must get out alone.
use super::*;
use crate::new_market::{ix_new_market, Terms, MARKET_SIZE, NOBODY};
use crate::world::{elf, U};
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;

// ---- offsets of Records.lean (checked against the file by `offsets`) ----
const M_STATUS: usize = 4;
const M_FRONT: usize = 6;
const M_ID: usize = 8;
const M_DEX: usize = 16;
const M_ORACLE: usize = 48;
const M_REWARD_KEY: usize = 80;
const M_INS_KEY: usize = 112;
const M_BUF_KEY: usize = 144;
const M_RENT: usize = 176;
const M_IM: usize = 208;
const M_MM: usize = 216;
const M_LIQ: usize = 224;
const M_FEE: usize = 232;
const M_MAX_OI: usize = 248;
const M_MIN_MM: usize = 256;
const M_STALE: usize = 264;
const M_MARK: usize = 280;
const M_LAST: usize = 288;
const M_PREM: usize = 296;
const M_K: usize = 304;
const M_OI: usize = 320;
const M_RAW: usize = 336;
const M_LEGS: usize = 352;
const M_POOL: usize = 360;
const M_INS: usize = 368;
const M_OWED: usize = 376;
const M_LENT: usize = 384;
const M_BUF: usize = 392;
const M_REW: usize = 400;
const M_NUM: usize = 408;
const M_DEN: usize = 416;
const P_DEX: usize = 8;
const P_OWNER: usize = 40;
const P_CTX: usize = 72;
const P_CAP: usize = 104;
const P_LOCK: usize = 112;
const P_MM: usize = 120;
const P_IM: usize = 128;
const P_SIZE: usize = 904;

#[test]
fn offsets() {
    let mut d = vec![0u8; 1000];
    for i in 0..500 { d[2 * i..2 * i + 2].copy_from_slice(&(i as u16).to_le_bytes()); }
    let same = |o: usize, r: &str, n: &str| {
        let want = crate::world::number(&d, 0, r, n) & 0xFFFF;
        assert_eq!(want as usize, o / 2, "{r}.{n}");
    };
    for (o, n) in [(M_FRONT, "maxFrontBps"), (M_ID, "marketId"), (M_IM, "imBps"), (M_MM, "mmBps"), (M_LIQ, "liqFeeBps"), (M_FEE, "tradeFeeBps"), (M_MAX_OI, "maxOi"),
        (M_MIN_MM, "minMm"), (M_STALE, "maxStaleness"), (M_MARK, "markPrice"), (M_LAST, "lastOracleSlot"), (M_K, "kLong"), (M_K + 8, "kShort"),
        (M_OI, "oiLong"), (M_OI + 8, "oiShort"), (M_RAW, "rawBasisLong"), (M_RAW + 8, "rawBasisShort"), (M_LEGS, "activeLegs"), (M_POOL, "realizedPool"),
        (M_INS, "insurance"), (M_OWED, "totalPosPnl"), (M_LENT, "insFronted"), (M_BUF, "buffer"), (M_REW, "rewardAccrued"), (M_NUM, "resolvedNum"), (M_DEN, "resolvedDen")] { same(o, "Market", n); }
    for (o, n) in [(P_CAP, "capital"), (P_LOCK, "totalLockedMm"), (P_MM, "totalMm"), (P_IM, "totalIm")] { same(o, "Portfolio", n); }
    for (o, n) in [(8, "marketId"), (48, "rawBasis"), (56, "entryK"), (64, "posPnl"), (72, "cachedMm"), (80, "cachedIm"), (88, "lockedMm")] { same(o, "Leg", n); }
}

// ---- small things ----
#[derive(Clone)]
struct G(u64);
impl G {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    fn n(&mut self, n: usize) -> usize { (self.next() % n.max(1) as u64) as usize }
    fn p(&mut self, percent: usize) -> bool { self.n(100) < percent }
    fn of<T: Copy>(&mut self, l: &[T]) -> T { l[self.n(l.len())] }
    fn range(&mut self, a: u64, b: u64) -> u64 { a + self.next() % (b.max(a) - a + 1) }
    fn key(&mut self) -> Address {
        let mut b = [0u8; 32];
        for c in b.chunks_mut(8) { c.copy_from_slice(&self.next().to_le_bytes()); }
        b[0] |= 1;
        Address::new_from_array(b)
    }
}
fn w(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }
fn put(d: &mut [u8], o: usize, v: u64) { d[o..o + 8].copy_from_slice(&v.to_le_bytes()) }
fn ad(d: &[u8], o: usize) -> Address { Address::new_from_array(d[o..o + 32].try_into().unwrap()) }
fn meta(k: Address, writable: bool, signer: bool) -> AccountMeta { AccountMeta { pubkey: k, is_signer: signer, is_writable: writable } }
fn cdiv(a: u128, b: u128) -> u128 { (a + b - 1) / b }
fn tag(d: &[u8]) -> &[u8] { if d.len() < 4 { b"" } else { &d[..4] } }

static COUNT: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
fn count(k: String, n: u64) { *COUNT.lock().unwrap().entry(k).or_default() += n; }
fn most(k: String, n: u64) { let mut c = COUNT.lock().unwrap(); let e = c.entry(k).or_default(); *e = (*e).max(n); }

#[derive(Clone, Debug)]
struct Leg { place: usize, side: u8, mkt: Address, raw: u64, entry: u64, gain: u64, mm: u64, im: u64, lock: u64 }
fn legs(d: &[u8]) -> Vec<Leg> {
    (0..8).filter_map(|place| {
        let l = &d[136 + 96 * place..232 + 96 * place];
        (l[0] != 0).then(|| Leg { place, side: l[1], mkt: ad(l, 16), raw: w(l, 48), entry: w(l, 56), gain: w(l, 64), mm: w(l, 72), im: w(l, 80), lock: w(l, 88) })
    }).collect()
}
fn money(d: &[u8]) -> u64 { w(d, P_CAP) + w(d, P_LOCK) }
fn at(l: &Leg) -> usize { if l.side == 1 { 0 } else { 8 } }
/// The position's gain or loss that is not booked yet.
fn pending(l: &Leg, m: &[u8]) -> i128 {
    if l.side == 0 { return 0; }
    let x = l.raw as i128 * (w(m, M_K + at(l)) as i128 - l.entry as i128);
    x.div_euclid(10_000_000_000)
}
/// Contracts and margin (at `bps`) of a position at the mark, rounded up.
fn margin(l: &Leg, m: &[u8], bps: usize) -> (u128, u128) {
    if l.side == 0 { return (0, 0); }
    let (oi, raw) = (w(m, M_OI + at(l)) as u128, w(m, M_RAW + at(l)) as u128);
    let contracts = if raw == 0 { 0 } else if oi >= raw { l.raw as u128 } else { cdiv(l.raw as u128 * oi, raw) };
    let value = cdiv(contracts * w(m, M_MARK) as u128, 1_000_000);
    let extra = if raw <= oi || contracts == 0 { 0 } else { (contracts - 1) / 2_000_000 + 1 };
    (contracts, (cdiv(value * w(m, bps) as u128, 10_000) + extra).max(w(m, M_MIN_MM) as u128))
}

/// What an active market can pay winners now: its pool, and insurance up to the limit.
fn funds(m: &[u8]) -> u128 {
    if m[M_STATUS] != 0 { return 0; }
    let (ins, lent) = (w(m, M_INS) as u128, w(m, M_LENT) as u128);
    let limit = (ins + lent) * u16::from_le_bytes([m[M_FRONT], m[M_FRONT + 1]]) as u128 / 10_000;
    w(m, M_POOL) as u128 + ins.min(limit.saturating_sub(lent))
}
fn credit(l: &Leg, m: &[u8]) -> u128 { let owed = w(m, M_OWED) as u128; if owed == 0 { 0 } else { l.gain as u128 * funds(m).min(owed) / owed } }
/// Whole contracts (millionths) that the units still stand for.
fn whole(l: &Leg, m: &[u8]) -> u128 { let (oi, raw) = (w(m, M_OI + at(l)) as u128, w(m, M_RAW + at(l)) as u128); if raw == 0 { 0 } else if oi >= raw { l.raw as u128 } else { l.raw as u128 * oi / raw } }

type Acc = (u64, Vec<u8>, Address);
type Sent1 = Result<u64, String>;

#[derive(Clone)]
struct Dx { dex: Address, vault: Address, mint: usize, mk: Vec<Address>, pf: Vec<Address>, gift: u64, trend: HashMap<Address, i64> }
#[derive(Clone, Copy, PartialEq)]
enum Kind { Prop, Book, Test }
#[derive(Clone)]
struct Mat { d: usize, pfl: Address, kind: Kind, prog: Address, ctx: Address }

#[derive(Clone)]
struct L {
    svm: LiteSVM, g: G, core: Address, other: Address, noop: Address, pay: Address,
    u: Vec<Address>, tok: Vec<[Address; 2]>, mint: [Address; 2], d: Vec<Dx>, mats: Vec<Mat>, st: HashMap<Address, Vec<u8>>,
    last_data: Vec<u8>, log: Vec<String>, seed: u64, step: usize, quiet: bool,
}

const OPS: [u8; 23] = [0, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 19, 21, 22, 23, 24, 25, 26];
const SYSVAR: &str = "Sysvar1nstructions1111111111111111111111111";
const T22: &str = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

impl L {
    fn new(seed: u64) -> L {
        let mut g = G(seed.wrapping_mul(0x5851F42D4C957F2D) ^ 0xA5A5);
        let mut svm = mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
        let (core, other, noop, pay) = (g.key(), g.key(), g.key(), g.key());
        let name = std::env::var("L_CORE").unwrap_or("percolator.so".into());
        svm.add_program(core, &elf(&name)).unwrap();
        svm.add_program(other, &elf(&name)).unwrap(); // the same program at another address
        svm.add_program(noop, &elf("noop.so")).unwrap();
        set_slot(&mut svm, 1000);
        let mut l = L { svm, core, other, noop, pay, u: vec![], tok: vec![], mint: [g.key(), g.key()], d: vec![], mats: vec![], st: HashMap::new(), last_data: vec![], log: vec![], seed, step: 0, quiet: false, g };
        l.set(pay, (1 << 50, vec![], SYSTEM_PROGRAM_ID));
        for i in 0..2 { let m = l.mint[i]; l.set(m, (10_000_000, make_spl_mint(6, 1 << 62, &pay), TOKEN_PROGRAM_ID)); }
        for _ in 0..8 {
            let k = l.g.key();
            l.set(k, (1 << 40, vec![], SYSTEM_PROGRAM_ID));
            let t = [l.g.key(), l.g.key()];
            for i in 0..2 { let m = l.mint[i]; l.set(t[i], (10_000_000, make_spl_token_account(&m, &k, 1 << 46), TOKEN_PROGRAM_ID)); }
            l.u.push(k);
            l.tok.push(t);
        }
        let big = l.g.n(3);
        for i in 0..3 {
            let dex = l.g.key();
            l.set(dex, (10_000_000, vec![0; 80], core));
            let vault = derive_dex_vault(&core, &dex).0;
            l.d.push(Dx { dex, vault, mint: if i == 2 { 1 } else { 0 }, mk: vec![], pf: vec![], gift: 0, trend: HashMap::new() });
            let ix = l.init_dex(i);
            l.go(0, ix, "").unwrap();
            for _ in 0..if i == big { 9 } else { l.g.range(1, 4) as usize } { l.new_market(i); }
            for u in 0..8 { if u < 5 || l.g.p(40) { l.new_portfolio(i, u); } }
            for p in l.d[i].pf.clone() { l.fund(i, p); }
            l.matchers(i);
        }
        l
    }

    // ---- the machine ----
    fn set(&mut self, k: Address, a: Acc) { self.svm.set_account(k, Account { lamports: a.0, data: a.1, owner: a.2, executable: false, rent_epoch: 0 }).unwrap(); }
    fn get(&self, k: &Address) -> Acc { self.svm.get_account(k).map_or((0, vec![], SYSTEM_PROGRAM_ID), |a| (a.lamports, a.data, a.owner)) }
    fn data(&self, k: &Address) -> Vec<u8> { self.st.get(k).cloned().unwrap_or_else(|| self.get(k).1) }
    fn send(&mut self, ixs: &[Instruction]) -> Sent1 {
        let t = Transaction::new_unsigned(Message::new(ixs, Some(&self.pay)));
        let bytes = legacy_tx_wire_bytes(&t);
        if bytes > 1232 { return Err("TOO LONG".into()); }
        self.svm.send_transaction(t).map(|m| m.compute_units_consumed).map_err(|e| format!("{:?}", e.err))
    }
    fn slot(&self) -> u64 { get_slot(&self.svm) }
    fn wait(&mut self, n: u64) { let s = self.slot() + n; set_slot(&mut self.svm, s); }
    fn bad(&self, what: &str) -> ! {
        eprintln!("L1 BAD seed {} step {}: {what}", self.seed, self.step);
        for x in self.log.iter().rev().take(12).rev() { eprintln!("L1   {x}"); }
        panic!("L1 {what}")
    }
    fn must(&self, ok: bool, what: impl Fn() -> String) { if !ok { self.bad(&what()); } }

    /// Send one call and judge what it did. `class` is what was spoiled.
    fn go(&mut self, op: u8, ix: Instruction, class: &str) -> Sent1 {
        let keys: Vec<Address> = { let mut k: Vec<Address> = ix.accounts.iter().map(|a| a.pubkey).collect(); k.sort(); k.dedup(); k };
        let pre: HashMap<Address, Acc> = keys.iter().map(|k| (*k, self.get(k))).collect();
        let r = self.send(&[ix.clone()]);
        if let Some(what) = self.trace(op, class, &r, &keys) {
            // the same call with the unbroken file: which fields differ?
            let mut c = self.clone();
            for (k, a) in &pre { if !c.svm.get_account(k).map_or(false, |x| x.executable) { c.set(*k, a.clone()); } }
            c.svm.add_program(c.core, &elf("percolator.so")).unwrap();
            let _ = c.send(&[ix.clone()]);
            let mut f = vec![];
            for k in &keys {
                let (x, y) = (c.get(k).1, self.get(k).1);
                if x == y || x.len() < 8 { continue; }
                let kind = String::from_utf8_lossy(tag(&x)).to_string();
                for o in (0..x.len() / 8).filter(|o| x[8 * o..8 * o + 8] != y[8 * o..8 * o + 8]) { let n = if kind == "PFLO" && o * 8 >= 136 { format!("place+{}", (o * 8 - 136) % 96) } else { format!("{}", o * 8) }; f.push(format!("{kind}@{n} {:+}", w(&y, 8 * o) as i128 - w(&x, 8 * o) as i128)); }
            }
            self.bad(&format!("{what} FIELDS {}", f.join(", ")));
        }
        let kind = if class.is_empty() { "op" } else { "spoiled" };
        if !self.quiet { count(format!("{kind} {op:02} {}", if r.is_ok() { "yes" } else { "no" }), 1); if !class.is_empty() { count(format!("class {class} {}", if r.is_ok() { "yes" } else { "no" }), 1); } }
        if let Err(e) = &r {
            if class.is_empty() && !self.quiet { count(format!("why {op:02} {e}"), 1); }
            for k in ["Memory", "ProgramFailed", "Access", "Panicked", "Budget", "Unbalanced", "ExternalAccount", "ReadonlyData", "ReadonlyLamport", "Exceeded"] { if e.contains(k) { count(format!("crash {op:02} {class} {e}"), 1); } }
            return r;
        }
        most(format!("CU {op:02}"), *r.as_ref().unwrap());
        if op == 7 {
            // a withdrawal needs the real market of every open position; that of a closed one with an unpaid gain may be missing
            let l = legs(&pre[&ix.accounts[1].pubkey].1);
            let there = |k: &Address| ix.accounts[7..].iter().any(|a| a.pubkey == *k) && self.get(k).2 == self.core;
            self.must(l.iter().all(|l| l.side == 0 || there(&l.mkt)), || "op 7 without the market of an open position".into());
            if !class.is_empty() { count(format!("op 7 accepted, {class}: market missing for {} closed positions, for 0 open ones", l.iter().filter(|l| !there(&l.mkt)).count()), 1); }
        }
        if class == "a forged copy" || class == "an account twice" { let at: Vec<String> = ix.accounts.iter().enumerate().filter(|(n, a)| if class == "an account twice" { ix.accounts.iter().enumerate().any(|(o, b)| o != *n && b.pubkey == a.pubkey) } else { [self.other, self.noop].contains(&self.get(&a.pubkey).2) }).map(|(n, a)| format!("{n}{}", if self.u.contains(&a.pubkey) { " a person" } else { "" })).collect(); count(format!("accepted, {class}: op {op:02} places {at:?} of {}", ix.accounts.len()), 1); }
        self.log.push(format!("{} op {op} {class} slot {} {:?} data {:?}", self.step, self.slot(), ix.accounts.iter().map(|a| format!("{}{}{}", &a.pubkey.to_string()[..5], if a.is_signer { "S" } else { "" }, if a.is_writable { "W" } else { "" })).collect::<Vec<_>>(), ix.data));
        if self.log.len() > 60 { self.log.drain(..30); }
        self.last_data = ix.data.clone();
        self.judge(op, &ix, &pre);
        r
    }

    /// L_WRITE: write every answer and result to a file. L_READ: stop at the first one that is not as in that file.
    fn trace(&self, op: u8, class: &str, r: &Sent1, keys: &[Address]) -> Option<String> {
        use std::hash::{Hash, Hasher};
        use std::io::Write;
        static OUT: Mutex<Option<std::io::BufWriter<std::fs::File>>> = Mutex::new(None);
        static REF: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
        static AT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let line = || { let mut h = std::collections::hash_map::DefaultHasher::new(); if r.is_ok() { for k in keys { self.get(k).1.hash(&mut h); } } format!("{op:02} {class}|{}|{:x}", r.as_ref().map(|_| "ok").unwrap_or_else(|e| e), h.finish()) };
        if let Ok(f) = std::env::var("L_WRITE") { let mut o = OUT.lock().unwrap(); writeln!(o.get_or_insert_with(|| std::io::BufWriter::new(std::fs::File::create(f).unwrap())), "{}", line()).unwrap(); if op == 26 { o.as_mut().unwrap().flush().unwrap(); } }
        if let Ok(f) = std::env::var("L_READ") {
            let l = REF.get_or_init(|| std::fs::read_to_string(f).unwrap().lines().map(String::from).collect());
            let n = AT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let x = line();
            if n < l.len() && l[n] != x { let (a, b): (Vec<&str>, Vec<&str>) = (l[n].split('|').collect(), x.split('|').collect()); return Some(format!("DIFF {}: was {}, now {}", a[0], a[1], if a[1] == b[1] { "ok with another result" } else { b[1] })); }
        }
        None
    }

    // ---- the judge ----
    /// Positions at their own index: paid money, booked and unbooked results.
    fn equity(&self, p: &[u8], m: &dyn Fn(&Address) -> Vec<u8>) -> i128 {
        money(p) as i128 + legs(p).iter().map(|l| l.gain as i128 + pending(l, &m(&l.mkt))).sum::<i128>()
    }

    fn judge(&mut self, op: u8, ix: &Instruction, pre: &HashMap<Address, Acc>) {
        let old_st = self.st.clone();
        let old = |k: &Address| -> Vec<u8> { pre.get(k).map(|a| a.1.clone()).or_else(|| old_st.get(k).cloned()).unwrap_or_default() };
        let post: HashMap<Address, Acc> = pre.keys().map(|k| (*k, self.get(k))).collect();
        let new = |k: &Address| -> Vec<u8> { post.get(k).map(|a| a.1.clone()).or_else(|| old_st.get(k).cloned()).unwrap_or_default() };
        let signs = |k: &Address| ix.accounts.iter().any(|a| a.is_signer && a.pubkey == *k);
        let acc = |i: usize| ix.accounts.get(i).map(|a| a.pubkey).unwrap_or(NOBODY);
        let slot = self.slot();
        // new records go to their DEX
        for (k, a) in &post {
            let was = tag(&pre[k].1);
            if a.2 != self.core { continue; }
            if tag(&a.1) == b"PFLO" && was != b"PFLO" {
                self.must(op == 5 && signs(&ad(&a.1, P_OWNER)) && signs(k) && was == [0; 4], || "a portfolio without consent".into());
                self.must(money(&a.1) == 0 && legs(&a.1).is_empty(), || "a new portfolio is not empty".into());
                let dex = ad(&a.1, P_DEX);
                let d = self.d.iter().position(|d| d.dex == dex);
                self.must(d.is_some(), || "a portfolio of no DEX".into());
                self.d[d.unwrap()].pf.push(*k);
            }
            if tag(&a.1) == b"MKTP" && was != b"MKTP" {
                self.must(op == 2 && signs(k) && was == [0; 4], || "a market without its signature".into());
                self.must([M_POOL, M_INS, M_OWED, M_LENT, M_BUF, M_REW, M_LEGS, M_OI, M_OI + 8, M_RAW, M_RAW + 8, M_MARK].iter().all(|o| w(&a.1, *o) == 0), || "a new market is not empty".into());
                let dex = ad(&a.1, M_DEX);
                let d = self.d.iter().position(|d| d.dex == dex);
                self.must(d.is_some(), || "a market of no DEX".into());
                self.must(w(&a.1, M_ID) == w(&old(&dex), 72), || "the number of a new market".into());
                self.d[d.unwrap()].mk.push(*k);
            }
            if tag(&a.1) == b"PDEX" && was != b"PDEX" { self.must(op == 0 && signs(k), || "a DEX without its signature".into()); }
        }
        let mut touched: Vec<usize> = vec![];
        for (k, a) in &post {
            let b = &pre[k];
            if a == b { continue; }
            if let Some(i) = self.d.iter().position(|d| d.dex == *k || d.vault == *k || d.mk.contains(k) || d.pf.contains(k)) { if !touched.contains(&i) { touched.push(i); } }
            // tokens
            if b.2 == TOKEN_PROGRAM_ID && b.1.len() == 165 {
                self.must(a.1.len() == 165 && a.1[..64] == b.1[..64] && a.1[72..] == b.1[72..], || "a token account changed its owner or rights".into());
                let (x, y) = (w(&b.1, 64), w(&a.1, 64));
                let vault = self.d.iter().position(|d| d.vault == *k);
                if y < x && vault.is_none() { self.must(signs(&ad(&b.1, 32)), || "tokens left an account without its owner".into()); }
                if let (true, Some(i)) = (y < x, vault) {
                    let (key, field) = match op { 7 => (P_OWNER, P_CAP), 9 => (M_INS_KEY, M_INS), 21 => (M_REWARD_KEY, M_REW), 25 => (M_BUF_KEY, M_BUF), _ => self.bad("the vault paid in another operation") };
                    let place = acc(1);
                    self.must(if op == 7 { self.d[i].pf.contains(&place) } else { self.d[i].mk.contains(&place) }, || "the vault paid for a record of another DEX".into());
                    let r = old(&place);
                    self.must(ad(&r, key) != NOBODY && signs(&ad(&r, key)), || "the vault paid without the right signature".into());
                    self.must(w(&r, field) - w(&new(&place), field) == x - y, || "the vault paid more than the record gave up".into());
                }
                if let (true, Some(i)) = (y > x, vault) { if [7, 9, 21, 25].contains(&op) { self.d[i].gift += y - x; count(format!("op {op} paid into another vault"), 1); } else { self.must([6, 8, 24].contains(&op), || "the vault received in another operation".into()); } }
            }
            // SOL
            if b.2 == self.core && a.0 < b.0 {
                let to = match op { 19 => ad(&b.1, P_OWNER), 26 => ad(&b.1, M_RENT), _ => self.bad("SOL left a record") };
                self.must(op == 26 || signs(&to), || "a portfolio closed without its owner".into());
                self.must(a.0 == 0 && acc(1) == to, || "SOL of a closed record went elsewhere".into());
                let gone = if op == 19 { money(&b.1) == 0 && legs(&b.1).is_empty() } else { [M_POOL, M_INS, M_OWED, M_BUF, M_REW, M_LEGS].iter().all(|o| w(&b.1, *o) == 0) && b.1[M_STATUS] == 2 };
                self.must(gone, || "a record with money in it was closed".into());
                for d in &mut self.d { d.pf.retain(|p| p != k); d.mk.retain(|p| p != k); }
                self.st.remove(k);
                self.mats.retain(|m| m.pfl != *k);
                continue;
            }
            // the owner of a closed portfolio may be any key, also that of a record: it got SOL
            if b.2 == self.core && a.1 == b.1 { self.must(a.0 > b.0 && [19, 26].contains(&op), || "SOL came from nowhere".into()); continue; }
            if b.2 == self.core && tag(&b.1) == b"PDEX" { let mut c = b.1.clone(); put(&mut c, 72, w(&b.1, 72) + 1); self.must(op == 2 && a.1 == c, || "the record of a DEX changed".into()); }
            if b.2 == self.core && tag(&b.1) == b"MKTP" { self.judge_market(op, k, &b.1, &a.1, &signs, slot); }
        }
        for (k, a) in &post { if a.2 == self.core && a.1.len() >= 80 && tag(&a.1) != [0; 4] { self.st.insert(*k, a.1.clone()); } }
        // portfolios
        let mut sum = 0i128;
        let mut tol = 0i128;
        for (k, b) in pre {
            if b.2 != self.core || tag(&b.1) != b"PFLO" || tag(&post[k].1) != b"PFLO" { continue; }
            let a = &post[k].1;
            let b = &b.1;
            self.must(a[..P_CTX] == b[..P_CTX], || "the owner or DEX of a portfolio changed".into());
            let owner = signs(&ad(b, P_OWNER));
            self.must(a[P_CTX..P_CAP] == b[P_CTX..P_CAP] || (op == 22 && owner), || "a matcher changed without the owner".into());
            let maker = op == 23 && acc(3) == *k && ad(b, P_CTX) != NOBODY && ad(b, P_CTX) == acc(5);
            let (lb, la) = (legs(b), legs(a));
            let of = |l: &[Leg], m: &Address| l.iter().find(|x| x.mkt == *m && x.side != 0).map_or((0u8, 0u64), |x| (x.side, x.raw));
            let mut grew = false;
            for l in &la {
                let ((s0, r0), (s1, r1)) = (of(&lb, &l.mkt), of(&la, &l.mkt));
                if r1 > r0 || (s1 != s0 && r1 > 0) { grew = true; self.must(owner || maker, || "a position grew without consent".into()); }
            }
            for l in lb.iter().filter(|l| l.side != 0) {
                let (_, r1) = of(&la, &l.mkt);
                if r1 != l.raw { self.must([11, 12, 13, 15, 23].contains(&op) && (owner || maker || [12, 13, 15].contains(&op)), || format!("op {op} changed the units of a position")); }
            }
            // 1a: who is covered keeps every live position
            let worth = money(b) as i128 + lb.iter().map(|l| (l.gain as i128 + pending(l, &old(&l.mkt))).min(0)).sum::<i128>();
            let need: u128 = lb.iter().map(|l| margin(l, &old(&l.mkt), M_MM).1).sum();
            if !owner && !maker && worth >= need as i128 {
                for l in lb.iter().filter(|l| l.side != 0) {
                    let m = old(&l.mkt);
                    if m[M_STATUS] == 0 && whole(l, &m) > 0 { self.must(of(&la, &l.mkt) == (l.side, l.raw), || format!("op {op} took a covered position")); }
                }
                if op == 15 || op == 12 { count(format!("covered portfolios seen in op {op}"), 1); }
            }
            // 4a: a buffer pays no more than what the position lost beyond its own gain and lock. 4c: a lock shrinks only by the loss, or with the units
            for l in lb.iter().filter(|l| l.side != 0) {
                let (m0, m1) = (old(&l.mkt), new(&l.mkt));
                let lost = (-(l.gain as i128 + pending(l, &m0))).max(0);
                if op == 12 {
                    let gone = w(&m0, M_BUF).saturating_sub(w(&m1, M_BUF)) as i128;
                    self.must(gone <= (lost - l.lock as i128).max(0) + 2, || format!("the buffer paid {gone} for a loss of {lost}"));
                    if of(&la, &l.mkt).1 == 0 { self.must(m0[M_STATUS] == 1 || (w(&m0, M_MARK) != 0 && slot - w(&m0, M_LAST) <= w(&m0, M_STALE)), || "closed as broke with an old price".into()); self.must(lost > l.lock as i128, || "closed a position whose lock covers its loss".into()); }
                }
                if let Some(n) = la.iter().find(|n| n.mkt == l.mkt && n.side == l.side) { let keep = ((l.lock as i128 - lost).max(0) as u128 * n.raw as u128 / l.raw as u128).min(n.mm as u128); self.must(n.lock as u128 + 3 >= keep, || format!("op {op}: a lock fell to {} and not to {keep}", n.lock)); }
            }
            // when a closing ends the market: the buffer is empty, or a side is cut to less than a thousandth
            if op == 12 { for l in lb.iter().filter(|l| l.side != 0 && of(&la, &l.mkt).1 == 0) {
                let (m0, m1) = (old(&l.mkt), new(&l.mkt));
                if m0[M_STATUS] != 0 { continue; }
                let (s, o) = (at(l), 8 - at(l));
                let far = |c: u64, u: u64| if c == 0 { u != 0 } else { (c as u128) * 1000 < u as u128 };
                let had = w(&m0, M_OI + s);
                let c = had - whole(l, &m0) as u64;
                let stays = w(&m1, M_BUF) != 0 && (had == 0 || (!far(c, w(&m1, M_RAW + s)) && (c == 0 || !far(c, w(&m1, M_RAW + o)))));
                self.must(stays == (m1[M_STATUS] == 0), || format!("after a closing the market has state {}, buffer {}, contracts {c} for {} and {}", m1[M_STATUS], w(&m1, M_BUF), w(&m1, M_RAW + s), w(&m1, M_RAW + o)));
                self.must(w(&m1, M_OI + s) == c && w(&m1, M_OI + o) == if stays { w(&m0, M_OI + o) - whole(l, &m0) as u64 } else { w(&m0, M_OI + o) }, || "a closing left the wrong contracts".into());
            } }
            // a takeover takes no more than what fills the lock again, unless the rest would be too small
            if op == 15 && acc(1) == *k { if let Some(l) = lb.iter().find(|l| l.side != 0 && of(&la, &l.mkt).1 != l.raw) {
                let m = old(&l.mkt);
                let (held, after) = (whole(l, &m), la.iter().find(|x| x.mkt == l.mkt && x.side != 0).map_or(0, |x| whole(x, &new(&l.mkt))));
                let (mark, mm, fee) = (w(&m, M_MARK) as u128, w(&m, M_MM) as u128, w(&m, M_LIQ) as u128);
                let cut = w(&m, M_OI + at(l)) < w(&m, M_RAW + at(l));
                let round = 6 + if cut { 2 * (mark / 1_000_000) } else { 0 };
                let coins = |usd: u128| cdiv(usd * 1_000_000, mark);
                let enough = |short: u128| if mm > fee { coins(cdiv((short + round) * 10_000, mm - fee)) } else { u128::MAX / 4 };
                let small = coins(cdiv(w(&m, M_MIN_MM) as u128 * 10_000, mm)).max(enough(0)).max(1);
                let need = enough((l.mm - l.lock) as u128).max(small);
                let need = if held.saturating_sub(need) <= small { held } else { need };
                self.must(held - after <= need + 2, || format!("a takeover of {} of {held} contracts where {need} were enough", held - after));
                if held - after + 2 < need { self.must(held - after + 2 >= small && (after + 4) / 2 + 2 >= small, || "a takeover of too small a piece".into()); }
            } }
            // who may be closed as broke, and whose position may be taken (Headline 1b)
            if op == 12 {
                let debt: i128 = lb.iter().map(|l| (-(l.gain as i128 + pending(l, &old(&l.mkt))) - l.lock as i128).max(0)).sum();
                self.must(debt > w(b, P_CAP) as i128 - 8, || format!("closed as broke with {} free money and {debt} to pay", w(b, P_CAP)));
            }
            if op == 15 && acc(1) == *k {
                let young = |m: &[u8]| m[M_STATUS] == 0 && w(m, M_MARK) != 0 && slot - w(m, M_LAST) <= w(m, M_STALE);
                let gains: u64 = lb.iter().filter(|l| young(&old(&l.mkt))).map(|l| l.gain).sum();
                let l = lb.iter().find(|l| of(&la, &l.mkt).1 != l.raw && l.side != 0);
                self.must(l.is_some(), || "a takeover of nothing".into());
                let l = l.unwrap();
                self.must(l.lock < l.mm && (((money(b) + gains) as u128) < need || (w(b, P_CAP) + l.lock + l.gain) as u128 * 5 < l.mm as u128 * 3 + 5), || format!("taken over: money {}, gains {gains}, needs {need}, lock {} of {}", money(b), l.lock, l.mm));
            }
            // what it is worth
            let (e0, e1) = (self.equity(b, &old), self.equity(a, &new));
            let cut = lb.iter().chain(&la).any(|l| { let m = new(&l.mkt); (0..2).any(|s| w(&m, M_OI + 8 * s) < w(&m, M_RAW + 8 * s)) });
            let t = (lb.len() + la.len()) as i128 + 2 + if cut && [11, 15, 23, 12, 13].contains(&op) { lb.iter().chain(&la).map(|l| 6 * (w(&new(&l.mkt), M_MARK) as i128 / 1_000_000 + 1)).sum() } else { 0 };
            sum += e1 - e0;
            tol += t;
            let same = |what: &str, low: i128, high: i128| self.must(low <= e1 - e0 && e1 - e0 <= high, || format!("op {op}: worth of {what} went from {e0} to {e1}, allowed {t}; before {lb:?} after {la:?} markets {:?}", la.iter().map(|l| { let (o, n) = (old(&l.mkt), new(&l.mkt)); (w(&o, M_MARK), [w(&o, M_OI), w(&o, M_OI + 8), w(&o, M_RAW), w(&o, M_RAW + 8)], [w(&n, M_OI), w(&n, M_OI + 8), w(&n, M_RAW), w(&n, M_RAW + 8)], w(&o, M_LIQ)) }).collect::<Vec<_>>()));
            match op {
                6 | 7 | 11 | 23 => {}
                10 | 13 | 19 | 22 | 14 | 16 | 4 | 5 => same("a portfolio", -t, t),
                12 => same("a closed portfolio", -t, i128::MAX),
                15 if acc(2) == *k => same("a taker", -t, i128::MAX),
                15 => { let fee: i128 = lb.iter().map(|l| { let gone = l.raw - of(&la, &l.mkt).1; (gone as u128 * w(&old(&l.mkt), M_MARK) as u128 / 1_000_000 * w(&old(&l.mkt), M_LIQ) as u128 / 10_000) as i128 }).sum(); same("a loser", -t - fee, t) }
                17 => {
                    let m = old(&acc(0));
                    let g = lb.iter().find(|l| l.mkt == acc(0)).map_or(0, |l| l.gain);
                    let pays = if w(&m, M_DEN) == 0 { 0 } else { (g as u128 * w(&m, M_NUM) as u128 / w(&m, M_DEN) as u128) as i128 };
                    self.must(money(a) as i128 - money(b) as i128 == pays, || "a claim paid something else".into());
                }
                _ => self.must(a == b, || format!("op {op} changed a portfolio")),
            }
            if !owner && !maker && ![15].contains(&op) { self.must(op == 6 || money(a) as i128 >= money(b) as i128 + lb.iter().map(|l| (l.gain as i128 + pending(l, &old(&l.mkt))).min(0)).sum::<i128>() - t, || format!("op {op} took money of somebody who did not sign")); }
            if [7, 10, 11, 15, 23].contains(&op) && a != b {
                for l in la.iter().filter(|l| l.side != 0) {
                    let m = new(&l.mkt);
                    self.must(l.entry == w(&m, M_K + at(l)), || format!("op {op} left a position unsettled"));
                    self.must((l.mm as u128, l.im as u128) == (margin(l, &m, M_MM).1, margin(l, &m, M_IM).1), || format!("op {op} left other margins than the market's rules: {} {} and not {:?} {:?}", l.mm, l.im, margin(l, &m, M_MM), margin(l, &m, M_IM)));
                    let traded = [11, 15, 23].contains(&op) && of(&lb, &l.mkt) != (l.side, l.raw);
                    if traded { self.must(l.lock == l.mm || w(a, P_CAP) == 0, || format!("op {op} left free money beside the lock of its position")); }
                    if traded && l.gain > 0 { self.must(m[M_STATUS] != 0 || w(&m, M_OWED) as u128 > funds(&m), || format!("op {op}: a gain was not paid although the market can")); }
                    self.must(l.lock == l.mm || (l.lock < l.mm && (w(a, P_CAP) == 0 || ![7, 10].contains(&op))), || format!("op {op} left free money beside a lock that is not full"));
                }
                if op == 10 { for l in la.iter().filter(|l| l.gain > 0) { let m = new(&l.mkt); self.must(m[M_STATUS] != 0 || w(&m, M_OWED) as u128 > funds(&m), || "a gain was not paid although the market can".into()); } }
                if grew { self.must(w(a, P_LOCK) == w(a, P_MM), || format!("op {op}: a position grew beside a lock that is not full")); }
                if grew || op == 7 { for l in la.iter().filter(|l| l.side != 0) { let m = new(&l.mkt); self.must(m[M_STATUS] != 0 || (w(&m, M_MARK) != 0 && slot - w(&m, M_LAST) <= w(&m, M_STALE)), || format!("op {op} with an old price")); } }
            }
            if op == 11 || op == 23 { self.judge_fill(op, ix, *k, b, a, e1 - e0, &old, &new); }
            // margins after a withdrawal and after a position grew
            let im: u128 = la.iter().map(|l| margin(l, &new(&l.mkt), M_IM).1).sum();
            if op == 7 && a != b { self.must(money(a) as u128 >= im && la.iter().all(|l| pending(l, &new(&l.mkt)) == 0), || format!("a withdrawal left less than the initial margin: money {}, needs {im}, says {}, {:?}", money(a), w(a, P_IM), la.iter().map(|l| (l.clone(), pending(l, &new(&l.mkt)), margin(l, &new(&l.mkt), M_IM), new(&l.mkt)[M_STATUS])).collect::<Vec<_>>())); }
            if grew { let c: u128 = la.iter().map(|l| credit(l, &new(&l.mkt))).sum(); self.must(money(a) as u128 + c >= im, || "a position grew without its margin".into()); }
        }
        if op == 11 || op == 23 || op == 15 {
            let fees: i128 = post.iter().filter(|(k, a)| a.2 == self.core && tag(&a.1) == b"MKTP" && pre[*k].1.len() == MARKET_SIZE).map(|(k, a)| w(&a.1, M_REW) as i128 - w(&pre[k].1, M_REW) as i128).sum();
            self.must((sum + fees).abs() <= tol, || format!("op {op}: the two sides together went by {sum}, with fees {fees}"));
        }
        for i in touched { self.books(i); }
    }

    /// Both sides of a trade get what the data and the matcher say: the units, the price against the mark, and the fee of who opens.
    fn judge_fill(&self, op: u8, ix: &Instruction, k: Address, b: &[u8], a: &[u8], got: i128, old: &dyn Fn(&Address) -> Vec<u8>, new: &dyn Fn(&Address) -> Vec<u8>) {
        let (first, me, you) = if op == 11 { (5, 1, 2) } else { (7, 1, 3) };
        let mine = ix.accounts[me].pubkey == k;
        if !mine && ix.accounts[you].pubkey != k { return; }
        let (lb, la) = (legs(b), legs(a));
        let sum = |l: &[Leg], x: &Address, m: &[u8]| l.iter().filter(|l| l.mkt == *x && l.side != 0).map(|l| if l.side == 1 { whole(l, m) as i128 } else { -(whole(l, m) as i128) }).sum::<i128>();
        let (mut want, mut tol, mut n) = (0i128, 4 + 4 * (lb.len() + la.len()) as i128, 0);
        for (i, x) in ix.accounts[first..].iter().enumerate() {
            let o = &ix.data[1 + 18 * i..19 + 18 * i];
            let (m0, m1) = (old(&x.pubkey), new(&x.pubkey));
            let mark = w(&m0, M_MARK) as i128;
            let cut = (0..2).any(|s| w(&m0, M_OI + 8 * s) < w(&m0, M_RAW + 8 * s) || w(&m1, M_OI + 8 * s) < w(&m1, M_RAW + 8 * s));
            let one = if cut { 4 + 4 * mark / 1_000_000 } else { 3 };
            tol += one;
            let (h0, h1) = (sum(&lb, &x.pubkey, &m0), sum(&la, &x.pubkey, &m1));
            let slack = if cut { 4 } else { 0 };
            if w(o, 2) == 0 { self.must((h0 - h1).abs() <= slack, || "a trade changed another position".into()); continue; }
            let (buys, qty, price, only) = if op == 11 { (mine, w(o, 2) as i128, if w(o, 10) == 0 { mark } else { w(o, 10) as i128 }, o[if mine { 0 } else { 1 }] != 0) } else {
                let c = self.get(&ix.accounts[5].pubkey).1;
                let (price, qty) = (w(&c, 16 + 16 * n) as i128, w(&c, 24 + 16 * n) as i128);
                let taker_buys = o[1] != 0;
                self.must(0 < qty && qty <= w(o, 2) as i128, || "filled more than asked".into());
                self.must(price > 0 && if taker_buys { price <= w(o, 10) as i128 } else { price >= w(o, 10) as i128 }, || "a price beyond the taker's limit".into());
                (taker_buys == mine, qty, price, mine && o[0] != 0)
            };
            n += 1;
            let s = if buys { 1 } else { -1 };
            self.must((h1 - h0 - s * qty).abs() <= slack, || format!("op {op}: the position went from {h0} to {h1} for {}", s * qty));
            let closes = if h0 * s < 0 { h0.abs().min(qty) } else { 0 };
            let opens = qty - closes;
            self.must(!only || opens <= slack, || "a trade that may only reduce opened".into());
            // (in a market that winds down a position can be handed over, not opened: judge_market looks at the contracts)
            if opens > slack { self.must((price - mark).abs() * 10_000 <= mark * (w(&m0, M_IM) - w(&m0, M_MM)) as i128, || format!("op {op}: opened {opens} far from the mark or in a closed market: price {price}, mark {mark}, im {} mm {}, status {}, cut {cut}, {h0} to {h1}, qty {qty}, i {i}", w(&m0, M_IM), w(&m0, M_MM), m0[M_STATUS])); }
            want += s * (mark - price) * qty / 1_000_000 - opens * mark / 1_000_000 * w(&m0, M_FEE) as i128 / 10_000;
            tol += 1 + one * w(&m0, M_FEE) as i128 / 10_000;
        }
        self.must((got - want).abs() <= tol, || format!("op {op}: a trader's worth went by {got} and not by {want}"));
        count(format!("fills held against the data, op {op}"), 1);
    }

    fn judge_market(&self, op: u8, k: &Address, b: &[u8], a: &[u8], signs: &dyn Fn(&Address) -> bool, slot: u64) {
        self.must(a[..4] == b[..4] && a[5..M_MARK] == b[5..M_MARK], || "the rules of a market changed".into());
        // the average premium (byte 296) is no price: trades write it
        if a[M_PREM..M_K] != b[M_PREM..M_K] { self.must([4, 11, 23].contains(&op), || format!("op {op} changed the premium")); }
        if a[M_MARK..M_PREM] != b[M_MARK..M_PREM] || a[M_K..M_OI] != b[M_K..M_OI] { self.must(op == 4 && signs(&ad(b, M_ORACLE)) && b[M_STATUS] == 0, || "a price moved without its oracle".into()); }
        if op == 4 {
            // what a long wins per coin, and what each side's counter then does; a cut side moves in proportion
            let (d, l) = (&self.last_data, 1u128);
            let (p0, p1) = (w(b, M_MARK) as i128, w(d, 1) as i128);
            let gain = p1 - p0 + if d[9] != 0 { w(d, 10) as i128 } else { -(w(d, 10) as i128) };
            let step = gain.unsigned_abs() * 10_000 * l;
            for s in 0..2 {
                let (oi, raw) = (w(b, M_OI + 8 * s) as u128, w(b, M_RAW + 8 * s) as u128);
                let up = if raw == 0 || oi >= raw { step } else { oi * step / raw };
                let down = if raw == 0 { step } else { cdiv(oi * step, raw) };
                let (k0, k1) = (w(b, M_K + 8 * s) as i128, w(a, M_K + 8 * s) as i128);
                let want = if (gain > 0) == (s == 0) { up as i128 } else { -(down as i128) };
                self.must(k1 - k0 == want || gain == 0 && k0 == k1, || format!("a price moved counter {s} by {} and not by {want}", k1 - k0));
            }
            self.must(w(a, M_MARK) as i128 == p1 && w(a, M_LAST) == slot && slot > w(b, M_LAST), || "a price other than the oracle's".into());
            self.must(p1 > 0 && p1 <= 1_000_000 * U as i128, || "a price out of range".into());
            let rate = (w(b, 272) >> 32 & 0xFFFF) as u128;
            let counted = ((slot - w(b, M_LAST)) as u128).min(720_000);
            self.must(w(d, 10) as u128 <= p0 as u128 * rate * 100 * counted / (1_000_000 * 72_000) && d[9] <= 1, || "more funding than the market allows".into());
            let empty = w(b, M_RAW) == 0 && w(b, M_RAW + 8) == 0;
            let bps = w(b, 240) as i128;
            let bps = if slot == w(b, M_LAST) + 1 && bps > 1 { bps / 2 } else { bps };
            if !empty { self.must((p1 - p0).abs() + w(d, 10) as i128 <= p0 * bps / 10_000, || "a price moved further than its step".into()); } else { self.must(w(d, 10) == 0, || "funding without positions".into()); }
        }
        if op == 4 { self.must(a[M_OI..] == b[M_OI..] && a[M_STATUS] == b[M_STATUS], || "a price moved money".into()); }
        let key = |o: usize| ad(b, o) != NOBODY && signs(&ad(b, o));
        let f = |o: usize| (w(b, o), w(a, o));
        match (b[M_STATUS], a[M_STATUS]) {
            (x, y) if x == y => {}
            (0, 1) => { self.must(op == 12 || (op == 14 && w(b, M_LAST) + w(b, M_STALE) < slot), || "a market winds down without a reason".into()); count(format!("wind-downs by op {op}"), 1); }
            (1, 2) => self.must(op == 16 && w(b, M_LEGS) == 0 && w(b, M_OI) + w(b, M_OI + 8) + w(b, M_RAW) + w(b, M_RAW + 8) == 0, || "resolved too early".into()),
            _ => self.bad("the state of a market went back"),
        }
        let end = a[M_STATUS] == 2;
        let ((i0, i1), (l0, l1)) = (f(M_INS), f(M_LENT));
        if !key(M_INS_KEY) { self.must(if end { ad(b, M_INS_KEY) == NOBODY || i1 >= i0 } else { i1 + l1 >= i0 + l0 }, || format!("op {op}: insurance fell from {i0}+{l0} to {i1}+{l1}")); }
        if l1 > l0 { self.must(l1 as u128 * 10_000 <= (i1 as u128 + l1 as u128) * u16::from_le_bytes([b[M_FRONT], b[M_FRONT + 1]]) as u128, || "more lent than allowed".into()); count("insurance lent".into(), 1); }
        let (b0, b1) = f(M_BUF);
        if b1 < b0 { self.must(key(M_BUF_KEY) && op == 25 || op == 12 || (end && ad(b, M_BUF_KEY) == NOBODY), || "a buffer fell".into()); if op == 12 { count("buffer paid".into(), 1); } }
        let (r0, r1) = f(M_REW);
        if r1 < r0 { self.must(key(M_REWARD_KEY) && op == 21, || "rewards fell".into()); }
        let all = |d: &[u8]| w(d, M_POOL) + w(d, M_INS) + w(d, M_BUF) + w(d, M_REW);
        if all(a) < all(b) { self.must([9, 10, 11, 12, 15, 17, 21, 23, 25].contains(&op), || format!("op {op}: the money of market {k} fell")); }
        for o in [M_OI, M_OI + 8] { let (x, y) = f(o); if y > x { self.must(y <= w(b, M_MAX_OI) && [11, 23, 15].contains(&op) && b[M_STATUS] == 0, || "more contracts than allowed".into()); } }
    }

    /// The whole books of one DEX: vault, sums of the portfolios, counters of the markets.
    fn books(&mut self, i: usize) {
        let d = &self.d[i];
        let mut owed = d.gift as u128;
        let mut by: HashMap<Address, [u128; 4]> = HashMap::new();
        for p in &d.pf {
            let x = &self.st[p];
            owed += money(x) as u128;
            let l = legs(x);
            if l.iter().filter(|l| l.side != 0).count() == 8 { count("seen: a portfolio with eight positions".into(), 1); }
            let s = |f: &dyn Fn(&Leg) -> u64| l.iter().map(f).sum::<u64>();
            self.must((s(&|l| l.lock), s(&|l| l.mm), s(&|l| l.im)) == (w(x, P_LOCK), w(x, P_MM), w(x, P_IM)), || "the sums of a portfolio".into());
            self.must(l.iter().all(|l| l.side != 0 || (l.gain > 0 && l.lock == 0 && l.raw == 0)), || "a place that holds nothing is not free".into());
            for l in &l {
                let e = by.entry(l.mkt).or_default();
                if l.side != 0 { e[at(l) / 8] += l.raw as u128; e[2] += 1; self.must(l.raw > 0, || "a position without units".into()); }
                e[3] += l.gain as u128;
            }
        }
        for m in &d.mk {
            let x = &self.st[m];
            owed += [M_POOL, M_INS, M_BUF, M_REW].iter().map(|o| w(x, *o) as u128).sum::<u128>();
            let e = by.remove(m).unwrap_or_default();
            let is = [w(x, M_RAW), w(x, M_RAW + 8), w(x, M_LEGS), w(x, M_OWED)].map(|v| v as u128);
            self.must(e == is, || format!("counters of a market: portfolios {e:?}, market {is:?}"));
            if (0..2).any(|s| w(x, M_OI + 8 * s) < w(x, M_RAW + 8 * s)) { count("seen: a side that was cut".into(), 1); if (0..2).any(|s| w(x, M_OI + 8 * s) == 0 && w(x, M_RAW + 8 * s) > 0) { count("seen: a side worth nothing".into(), 1); } }
            if x[M_STATUS] == 2 && w(x, M_NUM) < w(x, M_DEN) && w(x, M_OWED) > 0 { count("seen: resolved with a shortfall".into(), 1); }
            if x[M_STATUS] == 0 { self.must(w(x, M_OI) == w(x, M_OI + 8), || "not as many longs as shorts".into()); }
        }
        self.must(by.is_empty(), || "a position in a market that is gone".into());
        let has = w(&self.get(&d.vault).1, 64) as u128;
        self.must(has >= owed, || format!("the vault has {has}, the records say {owed}"));
        self.must(has == owed, || format!("nobody's money: the vault has {has}, the records say {owed}"));
        count("books checked".into(), 1);
    }

    // ---- the calls ----
    fn ix(&self, data: Vec<u8>, accounts: Vec<AccountMeta>) -> Instruction { Instruction { program_id: self.core, accounts, data } }
    fn init_dex(&self, i: usize) -> Instruction {
        let d = &self.d[i];
        self.ix(vec![0, 0], vec![meta(d.dex, true, true), meta(self.pay, true, true), meta(self.mint[d.mint], false, false), meta(d.vault, true, false), meta(TOKEN_PROGRAM_ID, false, false), meta(SYSTEM_PROGRAM_ID, false, false)])
    }
    fn terms(&mut self) -> Terms {
        let g = &mut self.g;
        let step = g.of(&[1u64, 75, 75, 200, 300, 500, 800]);
        let up = |x: u64| (x + 9999) / 10_000;
        let five = 5 * step + up(12 * step * step);
        let liq = g.of(&[0u64, 10, 50, 100]);
        let mm = five + liq + up(liq * five) + g.of(&[0u64, 1, 100, 500]);
        let im = (mm + step + g.of(&[0u64, 1, 300, 2000])).min(10_000).max(mm + step);
        let nobody = |g: &mut G, u: &[Address]| if g.p(40) { NOBODY } else { g.of(u) };
        let u = self.u.clone();
        let mut t = Terms {
            im_bps: im, mm_bps: mm, liq_fee_bps: liq, trade_fee_bps: g.of(&[0u64, 0, 5, 100]), max_move_bps: step,
            max_oi: g.of(&[1_000 * U, 100_000 * U, 10_000_000 * U, 10_000_000 * U]), max_staleness: g.of(&[4u64, 20, 60, 200]), min_mm: g.of(&[1u64, 1, U, 5 * U]),
            funding_cfg: if g.p(40) { pack_funding_cfg(10, 5, g.of(&[1u16, 100, 1000]), g.of(&[0u16, 50])) } else { 0 }, max_front_bps: g.of(&[0u64, 3000, 5000, 10_000]),
            reward_recipient: g.of(&u), insurance_auth: nobody(g, &u), buffer_auth: nobody(g, &u), rent_to: g.of(&u),
        };
        if t.trade_fee_bps == 0 && t.insurance_auth != NOBODY && g.p(30) { t.reward_recipient = NOBODY; }
        t
    }
    fn market_ix(&mut self, i: usize) -> Instruction {
        let (k, t, o) = (self.g.key(), self.terms(), self.g.n(8));
        self.set(k, (20_000_000, vec![0; MARKET_SIZE], self.core));
        ix_new_market(self.core, self.d[i].dex, k, self.mint[self.d[i].mint], self.u[o], &t)
    }
    fn new_market(&mut self, i: usize) {
        let ix = self.market_ix(i);
        let k = ix.accounts[1].pubkey;
        if let Err(e) = self.go(2, ix, "") { self.bad(&format!("a sound market was refused: {e}")); }
        self.wait(1);
        let price = self.g.of(&[1u64, 50, 5_000, U, 100 * U, 100 * U, 100 * U, 3_000 * U, 90_000 * U]);
        let ix = self.price_ix(k, price, 0, 0);
        self.go(4, ix, "").unwrap();
        self.set_trend(i, k);
    }
    fn set_trend(&mut self, i: usize, k: Address) { let t = self.g.of(&[-1i64, 0, 1]); self.d[i].trend.insert(k, t); }
    fn price_ix(&self, m: Address, price: u64, side: u8, fund: u64) -> Instruction { ix_update_oracle(self.core, m, ad(&self.data(&m), M_ORACLE), price, side, fund) }
    fn portfolio_ix(&mut self, i: usize, u: usize) -> Instruction {
        let k = self.g.key();
        self.set(k, (30_000_000, vec![0; P_SIZE], self.core));
        self.ix(vec![5], vec![meta(self.d[i].dex, false, false), meta(k, true, true), meta(self.u[u], false, true)])
    }
    fn new_portfolio(&mut self, i: usize, u: usize) -> Address { let ix = self.portfolio_ix(i, u); let k = ix.accounts[1].pubkey; self.go(5, ix, "").unwrap(); k }
    fn fund(&mut self, i: usize, p: Address) { let a = self.g.of(&[20u64, 100, 1_000, 1_000, 10_000]) * U; let ix = self.pay_ix(6, i, p, a); if let Err(e) = self.go(6, ix, "") { self.bad(&format!("a deposit was refused: {e}")); } }
    fn holder(&self, k: &Address) -> usize { self.u.iter().position(|u| u == k).unwrap_or(0) }
    /// Ops 6, 7, 8, 9, 24, 25 and 21, each with the key that the record names.
    fn pay_ix(&mut self, op: u8, i: usize, place: Address, amount: u64) -> Instruction {
        let r = self.data(&place);
        let who = match op { 6 | 7 => ad(&r, P_OWNER), 9 => ad(&r, M_INS_KEY), 25 => ad(&r, M_BUF_KEY), 21 => ad(&r, M_REWARD_KEY), _ => { let u = self.u.clone(); self.g.of(&u) } };
        let d = &self.d[i];
        let (mint, tok) = (self.mint[d.mint], self.tok[self.holder(&who)][d.mint]);
        let data = [&[op][..], &amount.to_le_bytes()].concat();
        if op == 21 { return self.ix(data, vec![meta(d.dex, false, false), meta(place, true, false), meta(who, false, true), meta(mint, false, false), meta(d.vault, true, false), meta(tok, true, false), meta(TOKEN_PROGRAM_ID, false, false)]); }
        let mut a = vec![meta(d.dex, false, false), meta(place, true, false), meta(who, false, true), meta(tok, true, false), meta(mint, false, false), meta(d.vault, true, false), meta(TOKEN_PROGRAM_ID, false, false)];
        if op == 7 { a.extend(self.sorted(legs(&r).iter().map(|l| l.mkt).collect()).into_iter().map(|m| meta(m, false, false))); }
        self.ix(data, a)
    }
    fn sorted(&self, mut m: Vec<Address>) -> Vec<Address> { m.sort_by_key(|m| w(&self.data(m), M_ID)); m.dedup(); m }
    fn held(&self, p: &Address) -> Vec<Address> { legs(&self.data(p)).iter().map(|l| l.mkt).collect() }
    fn whole_ix(&self, op: u8, i: usize, p: Address) -> Instruction {
        let mut a = vec![meta(self.d[i].dex, false, false), meta(p, true, false)];
        a.extend(self.sorted(self.held(&p)).into_iter().map(|m| meta(m, true, false)));
        self.ix(vec![op], a)
    }
    fn trade_ix(&self, i: usize, b: Address, s: Address, orders: &[(Address, u64, u64, u8, u8)]) -> Instruction {
        let mut a = vec![meta(self.d[i].dex, false, false), meta(b, true, false), meta(s, true, false), meta(ad(&self.data(&b), P_OWNER), false, true), meta(ad(&self.data(&s), P_OWNER), false, true)];
        let all = self.sorted([self.held(&b), self.held(&s), orders.iter().map(|o| o.0).collect()].concat());
        let mut data = vec![11];
        for m in all { let o = orders.iter().find(|o| o.0 == m).copied().unwrap_or((m, 0, 0, 0, 0)); data.extend([o.3, o.4]); data.extend(o.1.to_le_bytes()); data.extend(o.2.to_le_bytes()); a.push(meta(m, true, false)); }
        self.ix(data, a)
    }
    fn fill_ix(&self, t: Address, m: &Mat, asks: &[(Address, u64, u64, u8, u8)]) -> Instruction {
        let mut a = vec![meta(self.d[m.d].dex, false, false), meta(t, true, false), meta(ad(&self.data(&t), P_OWNER), false, true), meta(m.pfl, true, false), meta(m.prog, false, false), meta(m.ctx, true, false), meta(SYSVAR.parse().unwrap(), false, false)];
        let all = self.sorted([self.held(&t), self.held(&m.pfl), asks.iter().map(|o| o.0).collect()].concat());
        let mut data = vec![23];
        for x in all { let o = asks.iter().find(|o| o.0 == x).copied().unwrap_or((x, 0, 1, 0, 0)); data.extend([o.3, o.4]); data.extend(o.1.to_le_bytes()); data.extend(o.2.to_le_bytes()); a.push(meta(x, true, false)); }
        self.ix(data, a)
    }
    fn takeover_ix(&self, i: usize, loser: Address, taker: Address, m: Address, n: u64) -> Instruction {
        let mut a = vec![meta(self.d[i].dex, false, false), meta(loser, true, false), meta(taker, true, false), meta(ad(&self.data(&taker), P_OWNER), false, true)];
        let mut data = vec![15];
        for x in self.sorted([self.held(&loser), self.held(&taker)].concat()) { data.extend((if x == m { n } else { 0 }).to_le_bytes()); a.push(meta(x, true, false)); }
        self.ix(data, a)
    }
    fn two(&self, data: Vec<u8>, m: Address, p: Address) -> Instruction { self.ix(data, vec![meta(m, true, false), meta(p, true, false)]) }

    /// Three portfolios of a DEX get a matcher: a PropAmm, a limit book, and a program that answers anything.
    fn matchers(&mut self, i: usize) {
        for (n, kind) in [Kind::Prop, Kind::Book, Kind::Test].into_iter().enumerate() {
            let pfl = self.d[i].pf[n];
            let owner = ad(&self.data(&pfl), P_OWNER);
            let (file, size) = match kind { Kind::Prop => ("propamm.so", PROP_AMM_SIZE), Kind::Book => ("limit_matcher.so", crate::amm::BOOK_SIZE), Kind::Test => ("test_matcher.so", PROP_AMM_SIZE) };
            let prog = match self.mats.iter().find(|m| m.kind == kind) { Some(m) => m.prog, None => { let k = self.g.key(); self.svm.add_program(k, &elf(file)).unwrap(); k } };
            let ctx = self.g.key();
            self.set(ctx, (20_000_000, vec![0; size], prog));
            let m = Mat { d: i, pfl, kind, prog, ctx };
            let ids: Vec<u64> = self.d[i].mk.iter().take(8).map(|m| w(&self.data(m), M_ID)).collect();
            let ix = match kind {
                Kind::Prop => Some(ix_init_prop_amm(prog, ctx, owner, 0, 20, 1, 1 << 50, &ids)),
                Kind::Book => Some(Instruction { program_id: prog, accounts: vec![meta(ctx, true, true), meta(owner, false, true), meta(self.core, false, false), meta(self.d[i].dex, false, false)], data: vec![0] }),
                Kind::Test => None,
            };
            if let Some(ix) = ix { if let Err(e) = self.send(&[ix]) { self.bad(&format!("a matcher: {e}")); } }
            self.mats.push(m);
            let ix = ix_set_portfolio_matcher(self.core, pfl, owner, Some(ctx));
            self.go(22, ix, "").unwrap();
        }
    }
    fn rest(&mut self, m: &Mat, mkt: Address, buys: bool, units: u64, price: u64) {
        let mut data = vec![1, self.g.n(8) as u8, 0, buys as u8, 0, 0xFF];
        for x in [w(&self.data(&mkt), M_ID), price, 0, units, 0, 0] { data.extend(x.to_le_bytes()); }
        let owner = ad(&self.data(&m.pfl), P_OWNER);
        let r = self.send(&[Instruction { program_id: m.prog, accounts: vec![meta(m.ctx, true, false), meta(owner, false, true)], data }]);
        count(format!("orders left in a book {}", r.is_ok()), 1);
    }

    // ---- what happens next ----
    fn size(&mut self, p: Address, m: Address) -> u64 {
        let (x, r) = (self.data(&m), self.data(&p));
        let room = (money(&r) as u128).saturating_sub(w(&r, P_IM) as u128) + U as u128;
        let all = room * 10_000 / w(&x, M_IM).max(1) as u128 * 1_000_000 / w(&x, M_MARK).max(1) as u128;
        let part = self.g.range(1, 110) as u128;
        ((all * part / 100) as u64).clamp(1, 10_000_000 * U)
    }
    /// Mostly a portfolio of somebody else, and mostly markets that are open with a young price; sometimes any.
    fn other_owner(&mut self, p: Address, pf: &[Address]) -> Address { let o = self.data(&p)[P_OWNER..P_CTX].to_vec(); for _ in 0..if self.g.p(95) { 20 } else { 1 } { let q = self.g.of(pf); if self.data(&q)[P_OWNER..P_CTX] != o[..] { return q; } } self.g.of(pf) }
    fn live(&mut self, mk: &[Address]) -> Vec<Address> {
        let l: Vec<Address> = mk.iter().copied().filter(|m| { let x = self.data(m); x[M_STATUS] == 0 && w(&x, M_MARK) != 0 && self.slot() - w(&x, M_LAST) <= w(&x, M_STALE) }).collect();
        if l.is_empty() || self.g.p(5) { mk.to_vec() } else { l }
    }
    fn tick(&mut self, i: usize, m: Address, dir: i64) -> bool {
        let x = self.data(&m);
        if x[M_STATUS] != 0 { return false; }
        let (old, step, last) = (w(&x, M_MARK), w(&x, 232 + 8), w(&x, M_LAST));
        let empty = w(&x, M_RAW) + w(&x, M_RAW + 8) == 0;
        let most = old as u128 * if self.slot() == last + 1 && step > 1 { step / 2 } else { step } as u128 / 10_000;
        let by = if self.g.p(60) { most as u64 } else { self.g.range(0, most as u64) };
        let new = if dir > 0 { old + by } else if dir < 0 { old - by } else { old }.clamp(1, 1_000_000 * U);
        let left = most as u64 - old.abs_diff(new).min(most as u64);
        let fund = if w(&x, 272) != 0 && !empty && old != 0 { let dt = self.slot() - last; let cap = old as u128 * (((w(&x, 272) >> 32) & 0xFFFF) as u128 * 100 * dt as u128) / (1_000_000 * 72_000); self.g.range(0, (cap as u64).min(left)) } else { 0 };
        let side = if fund > 0 { self.g.n(2) as u8 } else { 0 };
        let ix = self.price_ix(m, new, side, fund);
        let r = self.go(4, ix, "");
        let _ = i;
        r.is_ok()
    }
    fn young(&self, p: &Address) -> bool { self.held(p).iter().all(|m| { let x = self.data(m); x[M_STATUS] != 0 || (w(&x, M_MARK) != 0 && self.slot() - w(&x, M_LAST) <= w(&x, M_STALE)) }) }
    /// 10, or 12 if the portfolio is broke. One of the two must work when all prices are young.
    fn settle(&mut self, i: usize, p: Address) {
        let ix = self.whole_ix(10, i, p);
        if let Err(a) = self.go(10, ix, "") {
            let ix = self.whole_ix(12, i, p);
            if let Err(b) = self.go(12, ix, "") { if self.young(&p) { self.bad(&format!("neither a refresh nor a closing works: {a}, {b}")); } }
        }
    }

    fn act(&mut self) {
        let i = self.g.n(3);
        let (mk, pf) = (self.d[i].mk.clone(), self.d[i].pf.clone());
        if mk.is_empty() { self.new_market(i); return; }
        if pf.len() < 4 { let u = self.g.n(8); let p = self.new_portfolio(i, u); self.fund(i, p); return; }
        let (m, p) = (self.g.of(&mk), self.g.of(&pf));
        let x = self.data(&m);
        let mark = w(&x, M_MARK);
        let choice = self.g.n(1000);
        let (op, ix): (u8, Instruction) = match choice {
            0..=169 => {
                let n = self.g.of(&[1u64, 2, 2, 2, 3]);
                self.wait(n);
                for j in 0..3 { for m in self.d[j].mk.clone() { if self.g.p(85) { if self.g.p(4) { self.set_trend(j, m); } let t = self.d[j].trend.get(&m).copied().unwrap_or(0); let dir = if self.g.p(70) { t } else { self.g.of(&[-1, 1]) }; self.tick(j, m, dir); } } }
                return;
            }
            170..=189 => { let dir = self.g.of(&[-1, 1]); for _ in 0..self.g.range(5, 16) { self.wait(2); for o in mk.clone() { self.tick(i, o, if o == m { dir } else { 0 }); } } return; }
            190..=193 => { let n = self.g.of(&[30u64, 100, 500]); self.wait(n); return; }
            194..=299 => { self.settle(i, p); return; }
            300..=314 => { for p in pf { self.settle(i, p); } return; }
            315..=344 => (12, self.whole_ix(12, i, p)),
            345..=494 => {
                let s = self.other_owner(p, &pf);
                let live = self.live(&mk);
                if self.g.p(80) { self.settle(i, p); self.settle(i, s); }
                let mut o = vec![];
                for _ in 0..self.g.of(&[1usize, 1, 1, 2, 3, 6]) { let m = self.g.of(&live); if o.iter().any(|x: &(Address, u64, u64, u8, u8)| x.0 == m) { continue; } let (a, b) = (self.size(p, m), self.size(s, m)); let mut n = a.min(b); if self.g.p(25) { if let Some(l) = legs(&self.data(&p)).iter().find(|l| l.mkt == m) { n = l.raw.max(1); } } let mk = w(&self.data(&m), M_MARK); let price = match self.g.n(6) { 0 => mk + mk / 200, 1 => mk - mk / 200, 2 => mk + mk / 20, _ => 0 }; o.push((m, n, price, self.g.p(10) as u8, self.g.p(10) as u8)); }
                (11, self.trade_ix(i, p, s, &o))
            }
            495..=614 => {
                let l: Vec<Mat> = self.mats.iter().filter(|m| m.d == i).cloned().collect();
                if l.is_empty() { self.matchers(i); return; }
                let a = l[self.g.n(l.len())].clone();
                let p = self.other_owner(a.pfl, &pf);
                let live = self.live(&mk);
                let m = self.g.of(&live);
                let mark = w(&self.data(&m), M_MARK);
                if self.g.p(85) { self.settle(i, p); self.settle(i, a.pfl); }
                let n = self.size(p, m).min(self.size(a.pfl, m));
                let buys = self.g.p(50);
                let mut o = vec![(m, n, if buys { if self.g.p(80) { mark.saturating_mul(2).max(1) } else { u64::MAX } } else { 1 }, self.g.p(8) as u8, buys as u8)];
                match a.kind {
                    Kind::Prop => { let m2 = self.g.of(&live); if m2 != m && self.g.p(30) { let n = self.size(p, m2) / 3 + 1; o.push((m2, n, 1, 0, 0)); } }
                    Kind::Book => { let price = (mark as u128 * self.g.range(9_900, 10_100) as u128 / 10_000).max(1) as u64; self.rest(&a, m, !buys, n, price); }
                    Kind::Test => {
                        let q = self.g.of(&[n, n, n, n / 2, n + 1, 0, u64::MAX]);
                        let price = match self.g.n(12) { 0 => 0, 1 => u64::MAX, 2 => 1, 3 => mark.saturating_mul(2), 4 => mark / 2, 5 => mark.saturating_mul(100), _ => mark + self.g.range(0, mark / 50) };
                        let mut c = self.get(&a.ctx);
                        c.1[..8].copy_from_slice(b"MRET\0\0\0\0");
                        put(&mut c.1, 200, price); put(&mut c.1, 208, q); let add = self.g.of(&[1u64, 1, 1, 1, 1, 0, 2]); put(&mut c.1, 216, add);
                        if self.g.p(4) { let j = self.g.n(8); c.1[j] ^= 1; }
                        self.set(a.ctx, c);
                    }
                }
                (23, self.fill_ix(p, &a, &o))
            }
            615..=699 => {
                // look for somebody weak
                let weak = pf.iter().copied().find(|p| { let d = self.data(p); !legs(&d).is_empty() && self.equity(&d, &|k| self.data(k)) < 2 * w(&d, P_MM) as i128 });
                let loser = if self.g.p(85) { weak.unwrap_or(p) } else { p };
                let h = self.held(&loser);
                if h.is_empty() { return; }
                let taker = self.other_owner(loser, &pf);
                if self.g.p(90) { self.settle(i, loser); self.settle(i, taker); }
                let m = self.g.of(&h);
                let n = if self.g.p(60) { u64::MAX } else { self.size(taker, m) };
                (15, self.takeover_ix(i, loser, taker, m, n))
            }
            700..=739 => { let a = self.amount(1_000 * U); (6, self.pay_ix(6, i, p, a)) }
            740..=799 => { if self.g.p(80) { self.settle(i, p); } let d = self.data(&p); let free = if legs(&d).is_empty() { w(&d, P_CAP) } else { (money(&d)).saturating_sub(w(&d, P_IM)).min(w(&d, P_CAP)) }; let a = if self.g.p(60) { free } else { self.amount(free) }; (7, self.pay_ix(7, i, p, a)) }
            800..=814 => { let a = self.amount(500 * U); (8, self.pay_ix(8, i, m, a)) }
            815..=824 => { let a = self.amount(w(&x, M_INS)); (9, self.pay_ix(9, i, m, a)) }
            825..=844 => { let a = self.amount(500 * U); (24, self.pay_ix(24, i, m, a)) }
            845..=852 => { let a = self.amount(w(&x, M_BUF)); (25, self.pay_ix(25, i, m, a)) }
            853..=867 => { let a = if self.g.p(40) { 0 } else { self.amount(w(&x, M_REW)) }; (21, self.pay_ix(21, i, m, a)) }
            868..=892 => { let l = legs(&self.data(&p)); if l.is_empty() { return; } let k = l[self.g.n(l.len())].mkt; if self.g.p(70) { self.settle(i, p); } (13, self.two(vec![13], k, p)) }
            893..=897 => (14, self.ix(vec![14], vec![meta(m, true, false)])),
            898..=907 => {
                // prices that the oracle should not get through, in any state of the market
                let (last, step) = (w(&x, M_LAST), w(&x, 240));
                if self.g.p(60) && last == self.slot() { let n = self.g.range(1, 2); self.wait(n); }
                let most = mark as u128 * if self.slot() == last + 1 && step > 1 { step / 2 } else { step } as u128 / 10_000;
                let by = match self.g.n(6) { 0 => most, 1 | 2 => most + 1, 3 => 0, _ => self.g.range(0, 2 * most as u64) as u128 } as u64;
                let price = match self.g.n(12) { 0 => 0, 1 => 1_000_000 * U + 1, 2 => 1_000_000 * U, 3 => u64::MAX, 4 => mark.saturating_mul(2), n => if n % 2 == 0 { mark.saturating_add(by) } else { mark.saturating_sub(by) } };
                let cap = mark as u128 * (((w(&x, 272) >> 32) & 0xFFFF) as u128 * 100 * (self.slot() - last) as u128) / (1_000_000 * 72_000);
                let left = most.saturating_sub(mark.abs_diff(price) as u128).min(cap).min(1 << 60) as u64;
                let fund = match self.g.n(5) { 0 => left, 1 => left + 1, 2 => u64::MAX, _ => 0 };
                let side = self.g.of(&[0u8, 1, 1, 2, 255]);
                (4, self.price_ix(m, price, side, fund))
            }
            908..=922 => (16, self.ix(vec![16], vec![meta(m, true, false)])),
            923..=940 => { let l = legs(&self.data(&p)); if l.is_empty() { return; } let l = &l[self.g.n(l.len())]; (17, self.two(vec![17, l.place as u8], l.mkt, p)) }
            941..=948 => (19, self.ix(vec![19], vec![meta(p, true, false), meta(ad(&self.data(&p), P_OWNER), true, true)])),
            949..=958 => (26, self.ix(vec![26], vec![meta(m, true, false), meta(ad(&x, M_RENT), true, false)])),
            959..=964 => { let c = self.g.p(50).then(|| self.mats.iter().find(|m| m.pfl == p).map(|m| m.ctx)).flatten(); let k = if let Some(c) = c { c } else if self.g.p(50) { SYSTEM_PROGRAM_ID } else { self.g.key() }; (22, ix_set_portfolio_matcher(self.core, p, ad(&self.data(&p), P_OWNER), Some(k))) }
            965..=969 => { if mk.len() >= 10 { return; } (2, self.market_ix(i)) }
            970..=975 => { if pf.len() >= 12 { return; } let u = self.g.n(8); (5, self.portfolio_ix(i, u)) }
            976..=979 => (0, self.init_dex(i)),
            980..=987 => { let n = self.wind(i, m); count(format!("a market driven through its end {n}"), 1); return; }
            988..=990 => { let a = self.g.range(1, 1000); let d = &self.d[i]; let mut data = vec![3u8]; data.extend(a.to_le_bytes()); let t = Instruction { program_id: TOKEN_PROGRAM_ID, accounts: vec![meta(self.tok[0][d.mint], true, false), meta(d.vault, true, false), meta(self.u[0], false, true)], data }; if self.send(&[t]).is_ok() { self.d[i].gift += a; } return; }
            _ => { self.batch(i); return; }
        };
        self.play(i, op, ix);
    }
    fn amount(&mut self, about: u64) -> u64 { match self.g.n(10) { 0 => 1, 1 => about + 1, 2 => u64::MAX, 3 => 0, 4 | 5 => about, _ => self.g.range(1, about.max(1)) } }
    fn play(&mut self, i: usize, op: u8, ix: Instruction) {
        if self.g.p(30) { for _ in 0..self.g.range(1, 4) { let mut x = ix.clone(); if let Some(c) = self.spoil(i, &mut x) { let _ = self.go(op, x, c); } } }
        let flat = op == 7 && ix.accounts.len() == 7 && { let d = self.data(&ix.accounts[1].pubkey); let a = w(&ix.data, 1); a > 0 && a <= w(&d, P_CAP) };
        let r = self.go(op, ix, "");
        if flat { if let Err(e) = r { self.bad(&format!("somebody without a position cannot take money out: {e}")); } count("free money out".into(), 1); }
    }

    /// Drives a market to its end in the running world: no price, wind-down, and everybody without a signature.
    fn wind(&mut self, i: usize, m: Address) -> bool {
        let x = self.data(&m);
        if x[M_STATUS] == 0 { let n = w(&x, M_STALE) + 1; self.wait(n); for o in self.d[i].mk.clone() { if o != m { self.tick(i, o, 0); } } let ix = self.ix(vec![14], vec![meta(m, true, false)]); if let Err(e) = self.go(14, ix, "") { println!("\nL1 WIND seed {} step {}: op 14: {e}", self.seed, self.step); return false; } }
        let before = self.clone();
        match self.end_market(i, m) {
            Ok(_) => true,
            Err(e) => {
                // the audit page's warning: a holder's other market has an old price. Then its own wind-down, which anybody may start in the same slot, must be all that is missing
                let mut c = before;
                c.quiet = true;
                let holders: Vec<Address> = c.d[i].pf.iter().copied().filter(|p| c.held(p).contains(&m)).collect();
                let others: Vec<Address> = c.d[i].mk.iter().copied().filter(|o| *o != m && c.data(o)[M_STATUS] == 0 && holders.iter().any(|p| c.held(p).contains(o))).collect();
                let old: Vec<Address> = others.iter().copied().filter(|o| { let x = c.data(o); c.slot() > w(&x, M_LAST) + w(&x, M_STALE) }).collect();
                if old.is_empty() { self.bad(&format!("STUCK, a wind-down does not end although every other market is young: {e}")); }
                let ages: Vec<String> = old.iter().map(|o| { let x = c.data(o); format!("{} of {}", c.slot() - w(&x, M_LAST), w(&x, M_STALE)) }).collect();
                for o in &old { let ix = c.ix(vec![14], vec![meta(*o, true, false)]); if let Err(e) = c.go(14, ix, "") { self.bad(&format!("STUCK, the old market does not wind down: {e}")); } }
                let r = c.end_market(i, m);
                println!("\nL1 WIND seed {} step {}: {e}; age of the holders' other markets: {ages:?}; after winding these down, same slot, no signature: {r:?}", self.seed, self.step);
                if let Err(e) = r { self.bad(&format!("STUCK even so: {e}")); }
                false
            }
        }
    }

    /// After a wind-down: calls without a signature until nobody has a position in the market. Returns how many.
    fn end_market(&mut self, i: usize, m: Address) -> Result<usize, String> {
        let mut calls = 0;
        let holders: Vec<Address> = self.d[i].pf.iter().copied().filter(|p| self.held(p).contains(&m)).collect();
        for p in &holders {
            let open = legs(&self.data(p)).iter().any(|l| l.mkt == m && l.side != 0);
            if open {
                let ix = self.whole_ix(10, i, *p);
                if let Err(a) = self.go(10, ix, "") { let ix = self.whole_ix(12, i, *p); self.go(12, ix, "").map_err(|b| format!("10: {a}; 12: {b}"))?; }
                calls += 1;
            }
            if legs(&self.data(p)).iter().any(|l| l.mkt == m && l.side != 0) { let ix = self.two(vec![13], m, *p); self.go(13, ix, "").map_err(|e| format!("13: {e}"))?; calls += 1; }
        }
        if self.data(&m)[M_STATUS] == 1 { let ix = self.ix(vec![16], vec![meta(m, true, false)]); self.go(16, ix, "").map_err(|e| format!("16: {e}"))?; calls += 1; }
        for p in &holders { if let Some(l) = legs(&self.data(p)).iter().find(|l| l.mkt == m) { let ix = self.two(vec![17, l.place as u8], m, *p); self.go(17, ix, "").map_err(|e| format!("17: {e}"))?; calls += 1; } }
        if self.d[i].pf.iter().any(|p| self.held(p).contains(&m)) { return Err("somebody still has a position".into()); }
        if calls > 1 + 3 * holders.len() { return Err(format!("{calls} calls for {} holders", holders.len())); }
        Ok(calls)
    }

    /// Several calls in one transaction do what they do one after the other.
    fn batch(&mut self, i: usize) {
        let pf = self.d[i].pf.clone();
        let mut ixs: Vec<(u8, Instruction)> = vec![];
        for _ in 0..self.g.range(2, 4) {
            let p = self.g.of(&pf);
            let a = self.amount(50 * U);
            let x = match self.g.n(6) { 0 => (10, self.whole_ix(10, i, p)), 1 => (6, self.pay_ix(6, i, p, a.min(U))), 2 | 3 => (7, self.pay_ix(7, i, p, a)), 4 => (12, self.whole_ix(12, i, p)), _ => { let q = self.g.of(&pf); let m = { let l = self.d[i].mk.clone(); self.g.of(&l) }; let n = self.size(p, m) / 4 + 1; (11, self.trade_ix(i, p, q, &[(m, n, 0, 0, 0)])) } };
            ixs.push(x);
        }
        let mut one = self.clone();
        one.quiet = true;
        let r = one.send(&ixs.iter().map(|x| x.1.clone()).collect::<Vec<_>>());
        if r == Err("TOO LONG".into()) { return; }
        let mut last = Ok(0);
        for (op, ix) in ixs { last = self.go(op, ix, ""); if last.is_err() { break; } }
        self.must(r.is_ok() == last.is_ok(), || format!("together {r:?}, one by one {last:?}"));
        count(format!("batches {}", r.is_ok()), 1);
        if r.is_ok() { for d in &self.d { for k in d.pf.iter().chain(&d.mk).chain([&d.vault]) { self.must(one.get(k).1 == self.get(k).1, || "together and one by one differ".into()); } } }
    }

    // ---- wrong accounts ----
    fn any(&mut self) -> Address {
        let d = self.g.n(3);
        let l: Vec<Address> = match self.g.n(9) {
            0 | 1 => self.d[d].mk.clone(), 2 | 3 => self.d[d].pf.clone(), 4 => vec![self.d[d].dex], 5 => vec![self.d[d].vault], 6 => { let u = self.g.n(8); self.tok[u].to_vec() }
            7 => vec![self.mint[0], self.mint[1], self.noop, self.core, self.other, TOKEN_PROGRAM_ID, T22.parse().unwrap(), SYSTEM_PROGRAM_ID, NOBODY], _ => self.u.clone(),
        };
        if l.is_empty() { self.pay } else { self.g.of(&l) }
    }
    fn spoil(&mut self, i: usize, ix: &mut Instruction) -> Option<&'static str> {
        let n = ix.accounts.len();
        let j = self.g.n(n);
        Some(match self.g.n(15) {
            0 => { ix.accounts[j].pubkey = self.any(); "another account" }
            1 => { let k = self.g.n(n); if ix.accounts[k].pubkey == ix.accounts[j].pubkey { return None; } ix.accounts[j].pubkey = ix.accounts[k].pubkey; "an account twice" }
            2 => { let s: Vec<usize> = (0..n).filter(|j| ix.accounts[*j].is_signer).collect(); if s.is_empty() { return None; } let j = self.g.of(&s); let k = ix.accounts[j].pubkey; for a in &mut ix.accounts { if a.pubkey == k { a.is_signer = false; } } "no signature" }
            3 => { let s: Vec<usize> = (0..n).filter(|j| ix.accounts[*j].is_signer).collect(); if s.is_empty() { return None; } let j = self.g.of(&s); let u = self.u.clone(); let k = self.g.of(&u); if ix.accounts[j].pubkey == k { return None; } ix.accounts[j].pubkey = k; "somebody else signs" }
            4 => {
                // a copy of the account with better numbers, owned by another program
                let (k, a) = (ix.accounts[j].pubkey, self.get(&ix.accounts[j].pubkey));
                if a.2 != self.core && a.2 != TOKEN_PROGRAM_ID { return None; }
                let mut c = a.clone();
                let thief = { let u = self.u.clone(); self.g.of(&u) };
                match tag(&c.1) { b"PFLO" => { c.1[P_OWNER..P_OWNER + 32].copy_from_slice(thief.as_ref()); put(&mut c.1, P_CAP, 1 << 45); } b"MKTP" => { for o in [M_ORACLE, M_REWARD_KEY, M_INS_KEY, M_BUF_KEY] { c.1[o..o + 32].copy_from_slice(thief.as_ref()); } for o in [M_POOL, M_INS, M_REW, M_BUF] { put(&mut c.1, o, 1 << 45); } } _ => {} }
                c.2 = if self.g.p(50) { self.other } else { self.noop };
                let f = self.g.key();
                self.set(f, c);
                for a in &mut ix.accounts { if a.pubkey == k { a.pubkey = f; } }
                "a forged copy"
            }
            5 => { ix.accounts.remove(j); "an account missing" }
            6 => { let k = self.any(); let j = self.g.n(n + 1); ix.accounts.insert(j, meta(k, true, false)); "an account too many" }
            7 => { let k = self.g.n(n); if j == k { return None; } ix.accounts.swap(j, k); "two accounts swapped" }
            8 => { ix.accounts[j].is_writable ^= true; "writable or not" }
            9 => { let k = self.g.n(ix.data.len() + 3); ix.data.resize(k, 0); if k == 0 || ix.data[0] != 0 || ix.data.len() < 2 { "data cut or longer" } else { "data cut or longer" } }
            10 => { let k = self.g.n(ix.data.len()); if k == 0 { return None; } ix.data[k] ^= 1 << self.g.n(8); "a bit of the data" }
            11 => { if ix.data.len() < 9 { return None; } let o = 1 + 8 * self.g.n((ix.data.len() - 1) / 8); let v = match self.g.n(5) { 0 => 0, 1 => 1, 2 => u64::MAX, 3 => 1 << 63, _ => 1 << self.g.n(64) }; put(&mut ix.data, o, v); "an extreme number" }
            12 => { let e = (i + 1 + self.g.n(2)) % 3; let (a, b) = (self.d[i].clone(), self.d[e].clone()); let (mk, pf) = (self.g.n(b.mk.len()), self.g.n(b.pf.len())); let all = self.g.p(30); let k0 = ix.accounts[j].pubkey; let mut did = false; for x in &mut ix.accounts { if !all && x.pubkey != k0 { continue; } let k = x.pubkey; let y = if k == a.dex { Some(b.dex) } else if k == a.vault { Some(b.vault) } else if let Some(n) = a.mk.iter().position(|m| *m == k) { b.mk.get(if all { n } else { mk }).copied() } else if let Some(n) = a.pf.iter().position(|m| *m == k) { b.pf.get(if all { n } else { pf }).copied() } else { None }; if let Some(y) = y { x.pubkey = y; did = true; } } if !did { return None; } "of another DEX" }
            13 => { if let Some(a) = ix.accounts.iter_mut().rev().find(|a| a.pubkey == TOKEN_PROGRAM_ID) { a.pubkey = if self.g.p(50) { self.noop } else { T22.parse().unwrap() }; "another token program" } else { ix.program_id = self.other; "the same program elsewhere" } }
            _ => { let mut l: Vec<usize> = (0..n).collect(); for k in (1..n).rev() { let r = self.g.n(k + 1); l.swap(k, r); } let from = n.saturating_sub(4); let tail: Vec<AccountMeta> = l.iter().filter(|x| **x >= from).map(|x| ix.accounts[*x].clone()).collect(); ix.accounts.truncate(from); ix.accounts.extend(tail); "the last accounts in another order" }
        })
    }

    // ---- everybody gets out ----
    /// On a copy: every price is old. Nobody signs until each owner takes his own money and closes his portfolio.
    fn exit_all(&self) {
        let mut c = self.clone();
        c.quiet = true;
        c.wait(1_600_000); // longer than any market may allow
        for i in 0..3 {
            for m in c.d[i].mk.clone() { if c.data(&m)[M_STATUS] == 0 { let ix = c.ix(vec![14], vec![meta(m, true, false)]); if let Err(e) = c.go(14, ix, "") { c.bad(&format!("STUCK, no wind-down: {e}")); } } }
            let mut l = c.d[i].mk.clone();
            for k in (1..l.len()).rev() { let r = c.g.n(k + 1); l.swap(k, r); }
            for m in l { match c.end_market(i, m) { Ok(n) => { count("exit: markets ended".into(), 1); most("exit: calls for one market".into(), n as u64); } Err(e) => c.bad(&format!("STUCK, a market does not end: {e}")) } }
            c.leave(i);
        }
        count("exit: worlds left empty".into(), 1);
    }
    fn leave(&mut self, i: usize) {
        for p in self.d[i].pf.clone() {
            let d = self.data(&p);
            self.must(legs(&d).is_empty() && w(&d, P_LOCK) == 0, || "STUCK, locked money without a position".into());
            if w(&d, P_CAP) > 0 { let ix = self.pay_ix(7, i, p, w(&d, P_CAP)); if let Err(e) = self.go(7, ix, "") { self.bad(&format!("STUCK, no withdrawal: {e}")); } count("exit: withdrawals".into(), 1); }
            let ix = self.ix(vec![19], vec![meta(p, true, false), meta(ad(&d, P_OWNER), true, true)]);
            // a program's own address cannot take SOL, and cannot sign on the real chain
            if self.svm.get_account(&ad(&d, P_OWNER)).map_or(false, |a| a.executable) { count("exit: owned by a program, skipped".into(), 1); continue; }
            if let Err(e) = self.go(19, ix, "") { self.bad(&format!("STUCK, a portfolio does not close: {e} {p} owner {} {:?}", ad(&d, P_OWNER), (self.get(&p).1.len(), self.get(&ad(&d, P_OWNER)).2, self.get(&ad(&d, P_OWNER)).1.len(), self.u.contains(&ad(&d, P_OWNER))))); }
        }
        for m in self.d[i].mk.clone() { self.sweep(i, m); }
        let left = w(&self.get(&self.d[i].vault).1, 64) - self.d[i].gift;
        self.must(left == 0, || format!("STUCK, {left} left in the vault"));
    }
    /// The keys take the pots, then anybody closes the market.
    fn sweep(&mut self, i: usize, m: Address) {
        for (op, pot, key) in [(9, M_INS, M_INS_KEY), (25, M_BUF, M_BUF_KEY), (21, M_REW, M_REWARD_KEY)] {
            let x = self.data(&m);
            if w(&x, pot) == 0 { continue; }
            self.must(ad(&x, key) != NOBODY, || format!("STUCK, {} in a pot without a key (op {op})", w(&x, pot)));
            let ix = self.pay_ix(op, i, m, w(&x, pot));
            if let Err(e) = self.go(op, ix, "") { self.bad(&format!("STUCK, pot of op {op}: {e}")); }
        }
        let ix = self.ix(vec![26], vec![meta(m, true, false), meta(ad(&self.data(&m), M_RENT), true, false)]);
        if let Err(e) = self.go(26, ix, "") { self.bad(&format!("STUCK, a market does not close: {e}")); }
        count("exit: markets closed".into(), 1);
    }
    /// On a copy: one market is old, all others have a young price. At most 2 + 3 x holders calls.
    fn exit_one(&self) {
        let mut c = self.clone();
        c.quiet = true;
        let i = c.g.n(3);
        if c.d[i].mk.is_empty() { return; }
        let l = c.d[i].mk.clone();
        let m = c.g.of(&l);
        let n = w(&c.data(&m), M_STALE) + 1;
        c.wait(n);
        for o in l { if o != m && c.data(&o)[M_STATUS] == 0 { let ix = c.price_ix(o, w(&c.data(&o), M_MARK).max(1), 0, 0); if let Err(e) = c.go(4, ix, "") { count(format!("exit one: no price, {e}"), 1); return; } } }
        if c.data(&m)[M_STATUS] == 0 { let ix = c.ix(vec![14], vec![meta(m, true, false)]); if let Err(e) = c.go(14, ix, "") { c.bad(&format!("STUCK, no wind-down: {e}")); } }
        match c.end_market(i, m) { Ok(_) => { c.sweep(i, m); count("exit one: ended".into(), 1); } Err(e) => c.bad(&format!("STUCK, one market does not end: {e}")) }
        for p in c.d[i].pf.clone() { let d = c.data(&p); if legs(&d).is_empty() && w(&d, P_CAP) > 0 { let ix = c.pay_ix(7, i, p, w(&d, P_CAP)); if let Err(e) = c.go(7, ix, "") { c.bad(&format!("STUCK, no withdrawal: {e}")); } } }
    }
}

fn env(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }

#[test]
fn histories() {
    let (worlds, steps, seed, threads) = (env("L_N", 2), env("L_STEPS", 400), env("L_SEED", 1), env("L_T", 2));
    std::thread::scope(|s| {
        for t in env("L_T0", 0)..env("L_T0", 0) + threads {
            s.spawn(move || for n in 0..worlds {
                let mut l = L::new(env("L_ONE", seed * 1_000_000 + t * 10_000 + n));
                for step in 0..steps as usize {
                    l.step = step;
                    l.act();
                    if step % 100 == 99 { l.exit_one(); l.exit_all(); }
                }
                count("worlds".into(), 1);
            });
        }
    });
    let c = COUNT.lock().unwrap();
    for (k, v) in c.iter() { println!("L1 {k}: {v}"); }
    for op in OPS { let n = c.get(&format!("op {op:02} yes")).copied().unwrap_or(0); if op != 0 { assert!(n > 0, "op {op} was never accepted"); } }
}

// ---- one direct test for every record that an operation writes or trusts ----
impl L {
    /// Every operation in a state in which it works; then each account of it replaced, one at a time. Prints one row per case.
    fn table(&self, name: &str, op: u8, ix: &Instruction, rows: &mut Vec<String>) {
        let mut ok = self.clone();
        ok.quiet = true;
        let r = ok.go(op, ix.clone(), "");
        rows.push(format!("{op:02} {name} | as it is | {}", r.as_ref().map(|_| "ok".to_string()).unwrap_or_else(|e| format!("REFUSED {e}"))));
        assert!(r.is_ok(), "op {op} {name}: {r:?}");
        let short = |e: String| e.replace("InstructionError(0, ", "").replace("))", ")");
        for j in 0..ix.accounts.len() {
            let k = ix.accounts[j].pubkey;
            let a = self.get(&k);
            let mut cases: Vec<(&str, L, Instruction)> = vec![];
            let mut swap = |what: &'static str, new: Option<Acc>, at: Option<Address>| {
                let mut c = self.clone();
                let f = at.unwrap_or_else(|| c.g.key());
                if let Some(n) = new { c.set(f, n); }
                let mut x = ix.clone();
                x.accounts[j].pubkey = f;
                if x.accounts[j].is_signer && ix.accounts.iter().filter(|b| b.pubkey == k).count() == 1 { x.accounts[j].is_signer = true; }
                cases.push((what, c, x));
            };
            if a.2 == self.core {
                swap("a copy that another program owns", Some((a.0, a.1.clone(), self.other)), None);
                swap("a copy owned by the System program", Some((a.0, a.1.clone(), SYSTEM_PROGRAM_ID)), None);
                swap("an empty record of Core", Some((a.0, vec![0; a.1.len()], self.core)), None);
                let e = self.d.iter().position(|d| d.dex != ad(&ix_dex(self, &a.1, k), 0)).unwrap();
                let d = &self.d[e];
                let there = match tag(&a.1) { b"PDEX" => Some(d.dex), b"MKTP" => d.mk.first().copied(), b"PFLO" => d.pf.first().copied(), _ => None };
                if let Some(t) = there { swap("the same kind in another DEX", None, Some(t)); }
                let other = match tag(&a.1) { b"MKTP" => Some(self.d[0].pf[0]), b"PFLO" => Some(self.d[0].mk[0]), b"PDEX" => Some(self.d[0].mk[0]), _ => None };
                if let Some(t) = other { swap("a record of another kind", None, Some(t)); }
                let near = match tag(&a.1) { b"MKTP" => self.d[0].mk.iter().find(|m| !ix.accounts.iter().any(|a| a.pubkey == **m)).copied(), b"PFLO" => self.d[0].pf.iter().find(|m| !ix.accounts.iter().any(|a| a.pubkey == **m)).copied(), _ => None };
                if let Some(t) = near { swap("another one of this DEX", None, Some(t)); }
            } else if a.2 == TOKEN_PROGRAM_ID && a.1.len() == 165 {
                swap("a copy of the token account", Some((a.0, a.1.clone(), TOKEN_PROGRAM_ID)), None);
                swap("an account of another token", None, Some(self.tok[7][1]));
                swap("a copy that another program owns", Some((a.0, a.1.clone(), self.noop)), None);
                let v = self.d[0].vault;
                if k != v { swap("the vault itself", None, Some(v)); } else { swap("the vault of the second DEX", None, Some(self.d[1].vault)); swap("somebody's own token account", None, Some(self.tok[6][0])); }
            } else if a.2 == TOKEN_PROGRAM_ID {
                swap("another mint", None, Some(self.mint[1]));
            } else if k == TOKEN_PROGRAM_ID || k == SYSTEM_PROGRAM_ID {
                swap("a program that does nothing", None, Some(self.noop));
                swap("Token-2022", None, Some(T22.parse().unwrap()));
            } else if ix.accounts[j].is_signer {
                swap("somebody else, who signs", None, Some(self.u[7]));
            }
            for (what, c, x) in cases.drain(..) {
                let mut c = c;
                c.quiet = true;
                let r = c.go(op, x, "");
                rows.push(format!("{op:02} {name} | account {j}: {what} | {}", r.map(|_| "ok".to_string()).unwrap_or_else(short)));
            }
            if ix.accounts[j].is_signer { let mut c = self.clone(); c.quiet = true; let mut x = ix.clone(); for a in &mut x.accounts { if a.pubkey == k { a.is_signer = false; } } let r = c.go(op, x, ""); rows.push(format!("{op:02} {name} | account {j}: no signature | {}", r.map(|_| "ok".to_string()).unwrap_or_else(short))); }
            for i in 0..j { if ix.accounts[i].pubkey == k { continue; } let mut c = self.clone(); c.quiet = true; let mut x = ix.clone(); x.accounts[j].pubkey = ix.accounts[i].pubkey; let r = c.go(op, x, ""); rows.push(format!("{op:02} {name} | account {j} is account {i} | {}", r.map(|_| "ok".to_string()).unwrap_or_else(short))); }
        }
    }
}
fn ix_dex(l: &L, d: &[u8], k: Address) -> Vec<u8> { match tag(d) { b"MKTP" => d[16..48].to_vec(), b"PFLO" => d[8..40].to_vec(), b"PDEX" => k.as_ref().to_vec(), _ => l.d[0].dex.as_ref().to_vec() } }

/// A world whose first DEX is quiet: four plain markets at 100 dollars and six portfolios with 1,000 dollars.
fn plain() -> (L, Vec<Address>, Vec<Address>) {
    let mut l = L::new(424_242);
    l.quiet = true;
    let mut mk = vec![];
    for n in 0..4 {
        let t = Terms { im_bps: 1000, mm_bps: 500, liq_fee_bps: 50, trade_fee_bps: 10, max_move_bps: 75, max_staleness: 200, insurance_auth: l.u[5], buffer_auth: l.u[5], reward_recipient: l.u[5], rent_to: l.u[5], ..Terms::of(l.u[5]) };
        let k = l.g.key();
        l.set(k, (20_000_000, vec![0; MARKET_SIZE], l.core));
        let ix = ix_new_market(l.core, l.d[0].dex, k, l.mint[0], l.u[4], &t);
        l.go(2, ix, "").unwrap();
        l.wait(1);
        let ix = l.price_ix(k, 100 * U, 0, 0);
        l.go(4, ix, "").unwrap();
        mk.push(k);
        let _ = n;
    }
    // the plain markets come first, so that "another one of this DEX" is a plain one
    let rest: Vec<Address> = l.d[0].mk.iter().copied().filter(|m| !mk.contains(m)).collect();
    l.d[0].mk = mk.iter().copied().chain(rest).collect();
    let mut pf = vec![];
    for u in 0..6 { let p = l.new_portfolio(0, u); let ix = l.pay_ix(6, 0, p, 1_000 * U); l.go(6, ix, "").unwrap(); pf.push(p); }
    let rest: Vec<Address> = l.d[0].pf.iter().copied().filter(|m| !pf.contains(m)).collect();
    l.d[0].pf = pf.iter().copied().chain(rest).collect();
    (l, mk, pf)
}
fn run(l: &mut L, m: Address, dir: i64, n: usize) { for _ in 0..n { l.wait(2); let x = w(&l.data(&m), M_MARK) as i64; for o in l.d[0].mk.clone() { if o != m && l.data(&o)[M_STATUS] == 0 { let ix = l.price_ix(o, w(&l.data(&o), M_MARK), 0, 0); l.go(4, ix, "").unwrap(); } } let ix = l.price_ix(m, (x + dir * (x * 75 / 10_000)) as u64, 0, 0); l.go(4, ix, "").unwrap(); } }

#[test]
fn direct() {
    let mut rows = vec![];
    let (mut l, mk, pf) = plain();
    let amount = 5 * U;
    // creation
    { let mut c = l.clone(); let k = c.g.key(); c.set(k, (10_000_000, vec![0; 80], c.core)); let v = derive_dex_vault(&c.core, &k).0; c.d.push(Dx { dex: k, vault: v, mint: 0, mk: vec![], pf: vec![], gift: 0, trend: HashMap::new() }); let ix = c.init_dex(3); c.table("a new DEX", 0, &ix, &mut rows); }
    { let mut c = l.clone(); let ix = c.market_ix(0); c.table("a new market", 2, &ix, &mut rows); }
    { let mut c = l.clone(); let ix = c.portfolio_ix(0, 1); c.table("a new portfolio", 5, &ix, &mut rows); }
    { let mut c = l.clone(); c.wait(2); let ix = c.price_ix(mk[0], 100 * U + 1, 0, 0); c.table("a price", 4, &ix, &mut rows); }
    // pots and positions
    for op in [8, 24] { let ix = l.pay_ix(op, 0, mk[0], 50 * U); l.table("into a pot", op, &ix, &mut rows); l.go(op, ix, "").unwrap(); }
    let ix = l.trade_ix(0, pf[0], pf[1], &[(mk[0], 5 * U, 0, 0, 0), (mk[1], U, 0, 0, 0)]);
    l.table("a trade in two markets", 11, &ix, &mut rows);
    l.go(11, ix, "").unwrap();
    let ix = l.pay_ix(6, 0, pf[0], amount); l.table("a deposit", 6, &ix, &mut rows);
    let ix = l.pay_ix(7, 0, pf[0], amount); l.table("a withdrawal with two positions", 7, &ix, &mut rows);
    let ix = l.pay_ix(7, 0, pf[2], amount); l.table("a withdrawal without a position", 7, &ix, &mut rows);
    let ix = l.pay_ix(9, 0, mk[0], amount); l.table("insurance out", 9, &ix, &mut rows);
    let ix = l.pay_ix(25, 0, mk[0], amount); l.table("buffer out", 25, &ix, &mut rows);
    let ix = l.pay_ix(21, 0, mk[0], 0); l.table("rewards out", 21, &ix, &mut rows);
    // a matcher
    let m = Mat { d: 0, pfl: pf[2], kind: Kind::Test, prog: l.mats.iter().find(|m| m.kind == Kind::Test).unwrap().prog, ctx: l.g.key() };
    let mut c = vec![0u8; PROP_AMM_SIZE]; c[..4].copy_from_slice(b"MRET"); put(&mut c, 200, 100 * U); put(&mut c, 208, U); put(&mut c, 216, 1);
    l.set(m.ctx, (20_000_000, c, m.prog));
    let ix = ix_set_portfolio_matcher(l.core, pf[2], l.u[2], Some(m.ctx)); l.table("a matcher is chosen", 22, &ix, &mut rows); l.go(22, ix, "").unwrap();
    let ix = l.fill_ix(pf[0], &m, &[(mk[0], U, 101 * U, 0, 1)]); l.table("a trade with a matcher", 23, &ix, &mut rows);
    run(&mut l, mk[0], 1, 1);
    let ix = l.whole_ix(10, 0, pf[0]); l.table("a refresh with two positions", 10, &ix, &mut rows);
    // somebody weak, and somebody broke
    let ix = l.pay_ix(6, 0, pf[4], 1); l.go(6, ix, "").unwrap();
    let mut b = l.clone();
    let d = b.data(&pf[3]); let ix = b.pay_ix(7, 0, pf[3], w(&d, P_CAP) - 55 * U); b.go(7, ix, "").unwrap();
    let ix = b.trade_ix(0, pf[3], pf[4], &[(mk[2], 5 * U, 0, 0, 0)]); b.go(11, ix, "").unwrap();
    run(&mut b, mk[2], -1, 9);
    b.settle(0, pf[3]); b.settle(0, pf[4]);
    let ix = b.takeover_ix(0, pf[3], pf[5], mk[2], u64::MAX); b.table("a takeover", 15, &ix, &mut rows);
    run(&mut b, mk[2], -1, 9);
    let ix = b.whole_ix(12, 0, pf[3]); b.table("a closing of a broke portfolio", 12, &ix, &mut rows);
    b.go(12, ix, "").unwrap(); // no buffer: the market winds down
    assert_eq!(b.data(&mk[2])[M_STATUS], 1);
    let ix = b.whole_ix(10, 0, pf[4]); b.go(10, ix, "").unwrap();
    let ix = b.two(vec![13], mk[2], pf[4]); b.table("a position cleared", 13, &ix, &mut rows); b.go(13, ix, "").unwrap();
    let ix = b.ix(vec![16], vec![meta(mk[2], true, false)]); b.table("a market resolved", 16, &ix, &mut rows); b.go(16, ix, "").unwrap();
    let place = legs(&b.data(&pf[4])).iter().find(|l| l.mkt == mk[2]).unwrap().place as u8;
    let ix = b.two(vec![17, place], mk[2], pf[4]); b.table("a claim", 17, &ix, &mut rows); b.go(17, ix, "").unwrap();
    for (op, pot) in [(9, M_INS), (25, M_BUF), (21, M_REW)] { let n = w(&b.data(&mk[2]), pot); if n > 0 { let ix = b.pay_ix(op, 0, mk[2], n); b.go(op, ix, "").unwrap(); } }
    let ix = b.ix(vec![26], vec![meta(mk[2], true, false), meta(b.u[5], true, false)]); b.table("a market closed", 26, &ix, &mut rows);
    let n = w(&b.data(&pf[3]), P_CAP); if n > 0 { let ix = b.pay_ix(7, 0, pf[3], n); b.go(7, ix, "").unwrap(); }
    let ix = b.ix(vec![19], vec![meta(pf[3], true, false), meta(b.u[3], true, true)]); b.table("a portfolio closed", 19, &ix, &mut rows);
    let mut o = l.clone(); o.wait(201); let ix = o.ix(vec![14], vec![meta(mk[0], true, false)]); o.table("a wind-down", 14, &ix, &mut rows);
    for r in &rows { println!("ROW {r}"); }
    println!("L1 direct rows {}", rows.len());
}

/// Odd keys that the program lets somebody choose: does money get stuck, does somebody else lose any?
#[test]
fn odd_keys() {
    let (l, mk, pf) = plain();
    let say = |what: &str, r: Sent1| println!("ROW odd | {what} | {}", r.map(|_| "ok".to_string()).unwrap_or_else(|e| e));
    // the owner of a portfolio is the portfolio's own key
    let mut c = l.clone();
    let k = c.g.key();
    c.set(k, (30_000_000, vec![0; P_SIZE], c.core));
    let ix = c.ix(vec![5], vec![meta(c.d[0].dex, false, false), meta(k, true, true), meta(k, false, true)]);
    let r = c.go(5, ix, "");
    let opened = r.is_ok();
    say("05 owner is the portfolio itself", r);
    if opened {
        let mut ix = c.pay_ix(6, 0, k, 100 * U); ix.accounts[2].pubkey = c.u[0]; ix.accounts[3].pubkey = c.tok[0][0];
        say("06 somebody pays into it", c.go(6, ix, ""));
        let mut ix = c.pay_ix(7, 0, k, 100 * U); ix.accounts[2].pubkey = k; ix.accounts[3].pubkey = c.tok[0][0];
        say("07 its key takes the money out", c.go(7, ix, ""));
        let ix = c.ix(vec![19], vec![meta(k, true, false), meta(k, true, true)]);
        say("19 it closes to itself", c.go(19, ix, ""));
    }
    // the SOL of a market goes to the market itself, or to its DEX
    for (what, own) in [("the market itself", true), ("its DEX", false)] {
        let mut c = l.clone();
        let k = c.g.key();
        c.set(k, (20_000_000, vec![0; MARKET_SIZE], c.core));
        let t = Terms { rent_to: if own { k } else { c.d[0].dex }, ..Terms::of(c.u[5]) };
        let ix = ix_new_market(c.core, c.d[0].dex, k, c.mint[0], c.u[4], &t);
        say(&format!("02 rent goes to {what}"), c.go(2, ix, ""));
        c.wait(500);
        for op in [14u8, 16] { let ix = c.ix(vec![op], vec![meta(k, true, false)]); say(&format!("{op} its market ends"), c.go(op, ix, "")); }
        let ix = c.ix(vec![26], vec![meta(k, true, false), meta(t.rent_to, true, false)]);
        say("26 it closes", c.go(26, ix, ""));
    }
    // money of the DEX that can be frozen
    for (auth, name) in [(true, "a mint that somebody can freeze"), (false, "a mint that nobody can freeze")] {
        for flag in [0u8, 1, 2] {
            let mut c = l.clone();
            let mint = c.g.key();
            let mut d = make_spl_mint(6, 1 << 40, &c.pay);
            if auth { d[46] = 1; d[50..82].copy_from_slice(c.pay.as_ref()); }
            c.set(mint, (10_000_000, d, TOKEN_PROGRAM_ID));
            let dex = c.g.key();
            c.set(dex, (10_000_000, vec![0; 80], c.core));
            let v = derive_dex_vault(&c.core, &dex).0;
            let ix = c.ix(vec![0, flag], vec![meta(dex, true, true), meta(c.pay, true, true), meta(mint, false, false), meta(v, true, false), meta(TOKEN_PROGRAM_ID, false, false), meta(SYSTEM_PROGRAM_ID, false, false)]);
            say(&format!("00 {name}, flag {flag}"), c.send(&[ix]));
        }
    }
    // the matcher program is Core itself or the token program, and the matcher account one of their records
    let (dex, vault, tok) = (l.d[0].dex, l.d[0].vault, l.tok[2][0]);
    for (name, ctx, prog) in [("Core, a market", mk[1], l.core), ("Core, the traded market", mk[0], l.core), ("Core, the DEX", dex, l.core), ("Core, the maker", pf[2], l.core), ("Core, the taker", pf[0], l.core), ("Core, somebody's portfolio", pf[5], l.core), ("the vault", vault, TOKEN_PROGRAM_ID), ("the maker's tokens", tok, TOKEN_PROGRAM_ID), ("a user, the System program", l.u[2], SYSTEM_PROGRAM_ID)] {
        let mut c = l.clone();
        let ix = ix_set_portfolio_matcher(c.core, pf[2], c.u[2], Some(ctx));
        if let Err(e) = c.go(22, ix, "") { say(&format!("22 matcher is {name}"), Err(e)); continue; }
        let m = Mat { d: 0, pfl: pf[2], kind: Kind::Test, prog, ctx };
        for n in 1..=4 { let asks: Vec<_> = (0..n).map(|i| (mk[i], U, 101 * U, 0, 1)).collect(); let ix = c.fill_ix(pf[0], &m, &asks); say(&format!("23 matcher is {name}, {n} markets"), c.go(23, ix, "")); }
    }
    // the vault as the place where money goes, and as the place where it comes from
    let mut c = l.clone();
    let v = c.d[0].vault;
    let mut ix = c.pay_ix(7, 0, pf[0], U); ix.accounts[3].pubkey = v;
    say("07 pays the vault itself", c.send(&[ix]));
    let mut ix = c.pay_ix(6, 0, pf[0], U); ix.accounts[3].pubkey = v;
    say("06 pays from the vault itself", c.send(&[ix]));
    let ix = c.pay_ix(6, 0, pf[0], U); let mut ix = ix; ix.accounts[2].pubkey = v; ix.accounts[3].pubkey = v; ix.accounts[2].is_signer = false;
    say("06 the vault pays without a signature", c.send(&[ix]));
}
