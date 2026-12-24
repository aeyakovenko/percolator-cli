//! The limit book alone: OLD (4d4cded) and NEW (4c8c69a) get the same request bytes, and each answer is compared with
//! a model written from Audit/LimitBookTerms.lean. A small stand-in program ("fwd") plays Percolator, so that any bytes
//! can be sent, also ones that Core never sends.
use super::*;
use std::collections::BTreeMap;
use std::sync::Mutex;

// ---- counting ----
static T: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
pub fn count(k: impl Into<String>) { *T.lock().unwrap_or_else(|e| e.into_inner()).entry(k.into()).or_default() += 1; }
pub fn bad(k: &str, what: String) {
    let mut t = T.lock().unwrap_or_else(|e| e.into_inner());
    let n = t.entry(format!("BAD {k}")).or_default();
    *n += 1;
    if *n <= 3 { println!("A BAD {k}: {what}"); }
}
/// Prints all counts and stops the test if something was wrong.
pub fn finish(name: &str) {
    let t = std::mem::take(&mut *T.lock().unwrap_or_else(|e| e.into_inner()));
    println!();
    for (k, n) in &t { println!("A {name} | {n} | {k}"); }
    let wrong: u64 = t.iter().filter(|(k, _)| k.starts_with("BAD")).map(|x| x.1).sum();
    println!("A {name} | wrong: {wrong}");
    assert_eq!(wrong, 0);
}
pub fn env(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }

#[derive(Clone)]
pub struct G(pub u64);
impl G {
    pub fn n(&mut self, m: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        (z ^ (z >> 31)) % m.max(1)
    }
    pub fn p(&mut self, c: u64) -> bool { self.n(100) < c }
    pub fn of<A: Clone>(&mut self, v: &[A]) -> A { v[self.n(v.len() as u64) as usize].clone() }
}
pub fn threads(f: impl Fn(u64) + Sync) {
    let (t, seed) = (env("L_T", 3), env("L_SEED", 1));
    std::thread::scope(|s| { for i in 0..t { let f = &f; s.spawn(move || f(seed * 1000 + i)); } });
}

// ---- the book's bytes ----
pub const KINDS: [&str; 5] = ["limit", "stop", "take-profit", "trailing", "TWAP"];
pub const LIMIT: u8 = 0; pub const STOP: u8 = 1; pub const TAKE: u8 = 2; pub const TRAILING: u8 = 3; pub const TWAP: u8 = 4;
pub const POST: u8 = 1; pub const AON: u8 = 2; pub const REDUCE: u8 = 4; pub const BETTER: u8 = 8;
pub const NO: u8 = 255;
pub const SYSIX: Address = Address::from_str_const("Sysvar1nstructions1111111111111111111111111");
pub const FIRED: [u8; 2] = [32, 16];
pub fn wd(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }
pub fn sw(d: &mut [u8], o: usize, v: u64) { d[o..o + 8].copy_from_slice(&v.to_le_bytes()); }

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Ord8 { pub on: u8, pub kind: u8, pub buys: u8, pub flags: u8, pub link: u8, pub market: u64, pub limit: u64, pub trig: u64, pub rem: u64, pub exp: u64, pub param: u64, pub last: u64 }
pub fn ord(b: &[u8], i: usize) -> Ord8 {
    let o = 256 + 80 * i;
    Ord8 { on: b[o], kind: b[o + 1], buys: b[o + 2], flags: b[o + 3], link: b[o + 4], market: wd(b, o + 8), limit: wd(b, o + 16), trig: wd(b, o + 24), rem: wd(b, o + 32), exp: wd(b, o + 40), param: wd(b, o + 48), last: wd(b, o + 56) }
}
pub fn put_ord(b: &mut [u8], i: usize, r: &Ord8) {
    let o = 256 + 80 * i;
    b[o..o + 5].copy_from_slice(&[r.on, r.kind, r.buys, r.flags, r.link]);
    for (k, v) in [r.market, r.limit, r.trig, r.rem, r.exp, r.param, r.last].iter().enumerate() { sw(b, o + 8 + 8 * k, *v); }
}
/// The book of the OLD program as the NEW one would have written it: FIRED moves from 32 to 16, the user's 16 is gone.
pub fn as_new(b: &[u8]) -> Vec<u8> {
    let mut b = b.to_vec();
    for i in 0..8 { let f = &mut b[256 + 80 * i + 3]; *f = *f & 15 | if *f & 32 != 0 { 16 } else { 0 }; }
    b
}
pub fn as_old(b: &[u8]) -> Vec<u8> {
    let mut b = b.to_vec();
    for i in 0..8 { let f = &mut b[256 + 80 * i + 3]; *f = *f & 15 | if *f & 16 != 0 { 32 } else { 0 }; }
    b
}

#[derive(Clone, Copy, Debug)]
pub struct Row { pub buys: u8, pub old: u8, pub cut: u8, pub side: u8, pub pad: u32, pub market: u64, pub qty: u64, pub mark: u64, pub band: u64, pub held: u64 }
pub fn request(number: u64, rows: &[Row]) -> Vec<u8> {
    let mut d = vec![2, rows.len() as u8, 0, 0, 0, 0, 0, 0];
    d.extend(number.to_le_bytes());
    for r in rows {
        d.extend([r.buys, r.old, r.cut, r.side]); d.extend(r.pad.to_le_bytes());
        for v in [r.market, r.qty, r.mark, r.band, r.held] { d.extend(v.to_le_bytes()); }
    }
    d
}

// ---- the model ----
pub const MAXP: u64 = 1_000_000_000_000;
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum No { None301, Params, Overflow }
fn md(a: u64, b: u64, up: bool) -> Result<u64, No> { let x = a as u128 * b as u128 + if up { 9_999 } else { 0 }; u64::try_from(x / 10_000).map_err(|_| No::Overflow) }
fn market_price(buys: bool, mark: u64, limit: u64, slip: u64) -> u64 {
    let raw = if buys { mark.saturating_add(slip) } else if slip < mark { mark - slip } else { 1 };
    if limit == 0 { raw } else if buys { if raw <= limit { raw } else if mark <= limit { limit } else { 0 } } else if limit <= raw { raw } else if limit <= mark { limit } else { 0 }
}
fn cap(r: &Ord8) -> u64 { if r.kind == TWAP { r.trig.min(r.rem) } else { r.rem } }
/// Most that the order gives to the row, 0 for nothing.
fn most(r: &Ord8, a: &Row) -> u64 {
    let c = cap(r);
    let m = if r.flags & REDUCE != 0 { c.min(a.held) } else { c };
    if r.flags & AON != 0 && (c > a.qty || m != c) || r.kind == TWAP && a.qty < m { 0 } else { m }
}
fn price(v: usize, now: u64, r: &Ord8, a: &Row) -> Result<u64, No> {
    let (buys, fired) = (r.buys != 0, r.flags & FIRED[v] != 0);
    Ok(match r.kind {
        LIMIT => if r.limit != 0 && r.flags & BETTER != 0 { if buys { r.limit.min(a.mark) } else { r.limit.max(a.mark) } } else { r.limit },
        STOP | TAKE => {
            let met = if (r.kind == STOP) != buys { a.mark <= r.trig } else { r.trig <= a.mark };
            if !fired && !met { return Ok(0); }
            let widest = md(a.mark, a.band, false)?;
            market_price(buys, a.mark, r.limit, md(a.mark, r.param, false)?.min(widest))
        }
        TRAILING => {
            if r.trig == 0 || r.param == 0 { return Ok(0); }
            let step = md(r.trig, r.param, true)?;
            let met = if buys { a.mark as u128 >= r.trig as u128 + step as u128 } else { step < r.trig && a.mark <= r.trig - step };
            if fired || met { market_price(buys, a.mark, r.limit, 0) } else { 0 }
        }
        TWAP => if r.trig != 0 && (r.last == 0 || r.last as u128 + r.param as u128 <= now as u128) { market_price(buys, a.mark, r.limit, 0) } else { 0 },
        _ => 0,
    })
}
/// The price at which the order answers the row, 0 for not. `v`: 0 is the OLD program, 1 the NEW one.
pub fn gate(v: usize, now: u64, r: &Ord8, a: &Row) -> Result<u64, No> {
    let buys = r.buys != 0;
    if r.on == 0 || r.market != a.market || r.rem == 0 || (r.exp != 0 && now > r.exp) || buys == (a.buys != 0) { return Ok(0); }
    if r.flags & REDUCE != 0 && a.side != if buys { 2 } else { 1 } { return Ok(0); }
    if if v == 1 { a.old != 0 } else { r.flags & 16 != 0 && (a.old != 0 || a.cut != 0) } { return Ok(0); }
    if r.flags & POST != 0 && (r.limit == 0 || if buys { r.limit > a.mark } else { r.limit < a.mark }) { return Ok(0); }
    let p = price(v, now, r, a)?;
    if p == 0 || p > MAXP || p.abs_diff(a.mark) > md(a.mark, a.band, false)? || most(r, a) == 0 { return Ok(0); }
    Ok(p)
}
/// The answers and the book afterwards.
pub fn answer(v: usize, now: u64, book: &[u8], number: u64, rows: &[Row]) -> Result<Vec<u8>, No> {
    let mut b = book.to_vec();
    b[4..8].fill(0); sw(&mut b, 8, number);
    for (j, a) in rows.iter().enumerate() {
        if a.buys > 1 || a.qty == 0 || a.mark == 0 { return Err(No::Params); }
        let mut best: Option<(usize, u64)> = None;
        for i in 0..8 {
            let p = gate(v, now, &ord(&b, i), a)?;
            if p != 0 && best.map_or(true, |(_, q)| if a.buys != 0 { p < q } else { p > q }) { best = Some((i, p)); }
        }
        let Some((i, p)) = best else { return Err(No::None301) };
        let mut r = ord(&b, i);
        let q = most(&r, a).min(a.qty);
        r.rem -= q;
        if r.kind == TWAP { r.last = now; }
        if r.rem != 0 && (1..=3).contains(&r.kind) { r.flags |= FIRED[v]; }
        let k = r.link as usize;
        if r.rem == 0 { r.on = 0; r.link = NO; }
        if k < 8 && k != i {
            let mut o = ord(&b, k);
            if o.on != 0 && o.market == r.market {
                o.rem -= q.min(o.rem);
                if o.rem == 0 { o.on = 0; o.link = NO; r.link = NO; } else if r.rem == 0 { o.link = NO; }
                put_ord(&mut b, k, &o);
            }
        }
        put_ord(&mut b, i, &r);
        sw(&mut b, 16 + 16 * j, p); sw(&mut b, 24 + 16 * j, q);
    }
    Ok(b)
}

// ---- the two programs with the stand-in for Percolator ----
pub struct Duo { pub svm: [LiteSVM; 2], payer: Keypair, owner: Keypair, book: Address, pfl: Address, dex: Address, mkt: Address, fill: [Address; 2] }
fn key(n: u8) -> Address { let mut k = [7; 32]; k[0] = n; Address::new_from_array(k) }
pub const PROG: u8 = 1; const FWD: u8 = 2;
pub fn file(new: usize) -> String { [std::env::var("BOOK_OLD").unwrap_or("book-old.so".into()), std::env::var("BOOK_NEW").unwrap_or("book-new.so".into())][new].clone() }
fn acc(data: Vec<u8>, owner: Address) -> Account { Account { lamports: 10_000_000, data, owner, executable: false, rent_epoch: 0 } }
type Res = Result<Vec<u8>, String>;
impl Duo {
    pub fn new() -> Duo {
        let mut svm = mainnet_svm();
        let (payer, owner) = (Keypair::new(), Keypair::new());
        svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
        svm.add_program(key(FWD), &world::elf("fwd.so")).unwrap();
        let mut d = vec![0; world::size("Portfolio") + MAX_LEGS * world::size("Leg")];
        d[..4].copy_from_slice(b"PFLO"); d[8..40].copy_from_slice(key(5).as_ref()); d[40..72].copy_from_slice(owner.pubkey().as_ref()); d[72..104].copy_from_slice(key(3).as_ref());
        svm.set_account(key(4), acc(d, key(FWD))).unwrap();
        let mut dex = vec![0; world::size("Dex")]; dex[..4].copy_from_slice(b"PDEX");
        svm.set_account(key(5), acc(dex, key(FWD))).unwrap();
        for k in [6, 7, 8] { svm.set_account(key(k), acc(vec![], key(9))).unwrap(); }
        let mut two = [svm.clone(), svm];
        for v in 0..2 { two[v].add_program(key(PROG), &world::elf(&file(v))).unwrap(); }
        Duo { svm: two, payer, owner, book: key(3), pfl: key(4), dex: key(5), mkt: key(8), fill: [key(6), key(7)] }
    }
    pub fn slot(&mut self, s: u64) { for v in 0..2 { set_slot(&mut self.svm[v], s); } }
    /// An empty book as InitBook leaves it.
    pub fn blank(&self) -> Vec<u8> {
        let mut b = vec![0; 896];
        b[..4].copy_from_slice(b"MRET"); b[144..176].copy_from_slice(self.owner.pubkey().as_ref()); b[176..208].copy_from_slice(key(FWD).as_ref()); b[208..240].copy_from_slice(self.dex.as_ref());
        b
    }
    pub fn set(&mut self, v: usize, b: &[u8]) { self.svm[v].set_account(self.book, acc(b.to_vec(), key(PROG))).unwrap(); }
    pub fn get(&self, v: usize) -> Vec<u8> { self.svm[v].get_account(&self.book).unwrap().data }
    fn send(&mut self, v: usize, ix: Instruction, own: bool) -> Res {
        let s = &mut self.svm[v];
        s.expire_blockhash();
        let who: Vec<&Keypair> = if own { vec![&self.payer, &self.owner] } else { vec![&self.payer] };
        let tx = Transaction::new(&who, Message::new(&[ix], Some(&self.payer.pubkey())), s.latest_blockhash());
        match s.send_transaction(tx) { Ok(_) => Ok(self.get(v)), Err(e) => { let e = format!("{:?}", e.err); Err(e.trim_start_matches("InstructionError(0, ").trim_end_matches(')').to_string() + if e.contains("Custom") { ")" } else { "" }) } }
    }
    pub fn quote(&mut self, v: usize, req: &[u8]) -> Res {
        let mut data = vec![23u8, 3, 5, 1, 3, 0, 6, 0]; data.resize(20, 0); data.extend(req);
        let m = |k, w| if w { AccountMeta::new(k, false) } else { AccountMeta::new_readonly(k, false) };
        let accounts = vec![m(self.dex, false), m(self.fill[0], false), m(self.fill[1], false), m(self.pfl, false), m(key(PROG), false), m(self.book, true), m(SYSIX, false), m(self.mkt, false)];
        self.send(v, Instruction { program_id: key(FWD), accounts, data }, false)
    }
    pub fn owner_call(&mut self, v: usize, data: Vec<u8>) -> Res {
        let accounts = vec![AccountMeta::new(self.book, false), AccountMeta::new_readonly(self.owner.pubkey(), true)];
        self.send(v, Instruction { program_id: key(PROG), accounts, data }, true)
    }
    fn market(&mut self, status: u8, id: u64, mark: u64, last: u64, stale: u64) {
        let mut d = vec![0; world::size("Market")];
        d[..4].copy_from_slice(b"MKTP"); d[4] = status; d[16..48].copy_from_slice(self.dex.as_ref());
        for (o, x) in [(8, id), (280, mark), (288, last), (264, stale)] { sw(&mut d, o, x); }
        for v in 0..2 { self.svm[v].set_account(self.mkt, acc(d.clone(), key(FWD))).unwrap(); }
    }
    fn crank(&mut self, v: usize, slot: u8) -> Res { let accounts = vec![AccountMeta::new(self.book, false), AccountMeta::new_readonly(self.mkt, false)]; self.send(v, Instruction { program_id: key(PROG), accounts, data: vec![5, slot] }, false) }
}
pub fn place_data(slot: u8, r: &Ord8) -> Vec<u8> {
    let mut d = vec![1, slot, r.kind, r.buys, r.flags, r.link];
    for w in [r.market, r.limit, r.trig, r.rem, r.exp, r.param] { d.extend(w.to_le_bytes()); }
    d
}
fn text(r: &Result<Vec<u8>, No>) -> String { match r { Ok(_) => "ok".into(), Err(No::None301) => "Custom(301)".into(), Err(No::Params) => "Custom(103)".into(), Err(No::Overflow) => "ArithmeticOverflow".into() } }
fn same(a: &Res, m: &Result<Vec<u8>, No>) -> bool { match (a, m) { (Ok(x), Ok(y)) => x == y, (Err(e), Err(_)) => *e == text(m), _ => false } }

/// An order that is near to trading at `mark`.
pub fn near(g: &mut G, mark: u64, market: u64, now: u64) -> Ord8 {
    let kind = g.n(5) as u8;
    let buys = g.n(2) as u8;
    let off = |g: &mut G, most: u64| { let d = (mark as u128 * g.n(most + 1) as u128 / 10_000) as u64; if g.p(50) { mark.saturating_add(d).min(MAXP) } else { mark.saturating_sub(d).max(1) } };
    let limit = if kind == LIMIT || g.p(40) { if g.p(25) { mark } else { off(g, 700) } } else { 0 };
    let rem = g.of(&[1, 2, 7, 1_000, 333_333, 1_000_000, 2_000_000, 5_000_000]);
    let trig = if kind == TWAP { (rem / g.of(&[1, 2, 3, 10])).max(1) } else { off(g, 600) };
    let param = match kind { STOP | TAKE => g.of(&[0, 1, 50, 500, 10_000]), TRAILING => g.of(&[1, 50, 200, 500, 5_000]), _ => g.of(&[0, 1, 3, 20]) };
    let flags = if g.p(40) { 0 } else { g.n(16) as u8 };
    Ord8 { on: 1, kind, buys, flags, link: NO, market, limit, trig, rem, exp: if g.p(80) { 0 } else { now + g.n(30) }, param, last: 0 }
}
fn mark(g: &mut G) -> u64 { let x = [1, 2, 9_999, 10_000, 12_345, 1_000_000, 100_000_000, 3_000_000_000, 90_000_000_000, MAXP]; let m = g.of(&x); m - g.n(m / 7 + 1) }

/// A. Books of every shape and requests of every shape, one call each. L_N calls per thread. Both programs, both models.
#[test]
fn any_bytes() {
    let n = env("L_N", 20_000);
    threads(|seed| {
        let mut g = G(seed); let mut d = Duo::new();
        for c in 0..n {
            let now = 1_000 + c / 50 * 7; if c % 50 == 0 { d.slot(now); }
            let wild = g.p(25);
            let mut b = d.blank();
            let markets = [11u64, 12, 13]; let marks: Vec<u64> = (0..3).map(|_| mark(&mut g)).collect();
            let band = g.of(&[0, 1, 100, 500, 550, 1_000, 10_000]);
            for i in 0..8 {
                if g.p(30) { continue; }
                let m = g.n(3) as usize;
                let mut r = near(&mut g, marks[m], markets[m], now);
                if (1..=3).contains(&r.kind) && g.p(25) { r.flags |= FIRED[1]; }
                if g.p(20) { r.last = now - g.n(30); }
                if g.p(10) { r.exp = now + 1 - g.n(3); }
                if wild { let x = [0, 1, now, 1 << 63, u64::MAX, g.n(u64::MAX)]; let w = g.of(&x);
                    match g.n(11) { 0 => r.flags = g.n(256) as u8, 1 => r.kind = g.n(256) as u8, 2 => r.buys = g.n(256) as u8, 3 => r.link = g.n(10) as u8, 4 => r.limit = w, 5 => r.trig = w, 6 => r.rem = w, 7 => r.exp = w, 8 => r.param = w, 9 => r.last = w, _ => r.on = g.n(256) as u8 } }
                put_ord(&mut b, i, &r);
            }
            // links as the program makes them: mutual, the same market
            if g.p(50) { for i in 0..8 { let r = ord(&b, i); if r.on == 0 || r.link != NO { continue; } if let Some(j) = (i + 1..8).find(|j| { let o = ord(&b, *j); o.on != 0 && o.link == NO && o.market == r.market }) { b[256 + 80 * i + 4] = j as u8; b[256 + 80 * j + 4] = i as u8; } } }
            let k = 1 + if g.p(70) { 0 } else { g.n(8) as usize };
            let rows: Vec<Row> = (0..k).map(|_| {
                let m = g.n(3) as usize;
                let mut a = Row { buys: g.n(2) as u8, old: 0, cut: 0, side: g.n(3) as u8, pad: 0, market: markets[m], qty: g.of(&[1, 1_000, 333_333, 1_000_000, 5_000_000, 1 << 40]), mark: marks[m], band, held: g.of(&[0, 1, 1_000, 333_333, 1_000_000, 5_000_000]) };
                if g.p(8) { a.old = if g.p(50) { 1 } else { g.n(256) as u8 }; } if g.p(15) { a.cut = if g.p(50) { 1 } else { g.n(256) as u8 }; }
                if wild && g.p(30) { let x = [0, 1, 1 << 63, u64::MAX, g.n(u64::MAX)]; let w = g.of(&x); match g.n(8) { 0 => a.buys = g.n(256) as u8, 1 => a.side = g.n(256) as u8, 2 => a.pad = g.n(1 << 32) as u32, 3 => a.market = w, 4 => a.qty = w, 5 => a.mark = w, 6 => a.band = w, _ => a.held = w } }
                a
            }).collect();
            // half: the same meaning in both files (FIRED at its own place). Half: the very same bytes
            let meaning = g.p(50) && !wild;
            let old = if meaning { let mut o = as_old(&b); if g.p(30) { for i in 0..8 { if g.p(40) { o[259 + 80 * i] |= 16; } } } o } else { b.clone() };
            let new = if meaning { as_new(&old) } else { b.clone() };
            let number = g.n(u64::MAX); let req = request(number, &rows);
            d.set(0, &old); d.set(1, &new);
            let r = [d.quote(0, &req), d.quote(1, &req)];
            for v in 0..2 {
                let m = answer(v, now, [&old, &new][v], number, &rows);
                if !same(&r[v], &m) { bad(&format!("model {v}"), format!("seed {seed} case {c}: program {:?}, model {} rows {rows:?}", r[v].as_ref().map(|_| "ok"), text(&m))); }
            }
            let olds = rows.iter().any(|a| a.old != 0);
            let what = |r: &Res| match r { Ok(_) => "ok".to_string(), Err(e) => e.clone() };
            if olds && r[1].is_ok() { bad("NEW answers at an old price", format!("seed {seed} case {c}")); }
            if meaning && !olds {
                let flag = (0..8).any(|i| old[259 + 80 * i] & 16 != 0) && rows.iter().any(|a| a.cut != 0);
                let eq = match (&r[0], &r[1]) { (Ok(x), Ok(y)) => as_new(x) == *y, (Err(x), Err(y)) => x == y, _ => false };
                if !flag && !eq { bad("OLD and NEW differ", format!("seed {seed} case {c}: {} {}", what(&r[0]), what(&r[1]))); }
                count(format!("same meaning, young, {}: OLD {} NEW {}{}", if flag { "a row is cut and an order has the old flag" } else { "nothing cut or no old flag" }, what(&r[0]), what(&r[1]), if eq { ", the same" } else { ", differs" }));
            } else { count(format!("{}, {}: OLD {} NEW {}", if meaning { "same meaning" } else { "same bytes" }, if olds { "a row is old" } else { "young" }, what(&r[0]), what(&r[1]))); }
            if let Ok(x) = &r[1] { for i in 0..8 { let (p, q) = (ord(&new, i), ord(x, i)); if q.rem != p.rem && p.kind < 5 { count(format!("NEW: a {} order gave {}{}", KINDS[p.kind as usize], if q.rem == 0 { "all" } else { "a part" }, if p.link < 8 { ", linked" } else { "" })); } } }
        }
    });
    finish("any_bytes");
}

/// B. One order that answers, every kind, side, flag, fired or not, and every value of the byte `oldPrice`.
#[test]
fn every_old_byte() {
    threads(|seed| {
        let mut d = Duo::new(); d.slot(1_000); let t = env("L_T", 3);
        let m = 100_000_000u64;
        for kind in 0..5u8 { for buys in 0..2u8 { for flags in 0..16u8 { for fired in 0..2u8 {
            if (kind as u64 * 64 + buys as u64 * 32 + flags as u64 * 2 + fired as u64) % t != seed % 1000 { continue; }
            if fired == 1 && !(1..=3).contains(&kind) { continue; }
            let r = ready(kind, buys != 0, flags, m, 11, 1_000_000);
            for old in 0..=255u8 {
                let a = Row { buys: 1 - buys, old, cut: 0, side: if buys != 0 { 2 } else { 1 }, pad: 0, market: 11, qty: 1_000_000, mark: m, band: 500, held: 1_000_000 };
                let mut out = vec![];
                for v in 0..2 { let mut b = d.blank(); put_ord(&mut b, 3, &Ord8 { flags: flags | if fired == 1 { FIRED[v] } else { 0 }, ..r }); d.set(v, &b); out.push(d.quote(v, &request(5, &[a]))); if out[v].is_err() && d.get(v) != b { bad("a refused quote changed the book", String::new()); } }
                if out[0].is_err() { bad("control: OLD refuses", format!("{kind} {buys} {flags} {old} {:?}", out[0])); }
                match (old, &out[1]) { (0, Ok(x)) => { if *x != as_new(out[0].as_ref().unwrap()) { bad("young differs", String::new()); } count("oldPrice 0: OLD and NEW fill, the same bytes"); } (0, _) => bad("NEW refuses a young price", format!("{kind} {buys} {flags}")), (_, Err(e)) if e == "Custom(301)" => count("oldPrice 1 to 255: OLD fills, NEW refuses with 301"), (o, x) => bad("NEW at an old price", format!("{o} {x:?}")) }
            }
        } } } }
    });
    finish("every_old_byte");
}
/// An order that trades at `mark` now.
pub fn ready(kind: u8, buys: bool, flags: u8, mark: u64, market: u64, qty: u64) -> Ord8 {
    let (lo, hi) = (mark - mark / 100, mark + mark / 100);
    let trig = match kind { STOP => if buys { lo } else { hi }, TAKE => if buys { hi } else { lo }, TRAILING => if buys { lo } else { hi }, TWAP => qty, _ => 0 };
    let limit = if kind == LIMIT || flags & POST != 0 { mark } else { 0 };
    Ord8 { on: 1, kind, buys: buys as u8, flags, link: NO, market, limit, trig, rem: qty, exp: 0, param: match kind { TRAILING => 50, TWAP => 5, _ => 0 }, last: 0 }
}

/// C. Histories: place, cancel, cancel all, trailing crank, quote. OLD and NEW go side by side. L_N histories of L_STEPS per thread.
#[test]
fn histories_alone() {
    let (n, steps) = (env("L_N", 20), env("L_STEPS", 300));
    threads(|seed| {
        let mut d = Duo::new();
        let mut now = 1_000;
        for h in 0..n {
            let mut g = G(seed * 7919 + h);
            let b = d.blank(); d.set(0, &b); d.set(1, &b);
            let mut marks = [mark(&mut g).max(100), mark(&mut g).max(100)];
            let mut fills = 0;
            for s in 0..steps {
                if g.p(50) { now += 1 + g.n(4); d.slot(now); }
                let k = g.n(2) as usize; let m = marks[k];
                if g.p(30) { let x = m / 200 + 1; marks[k] = (m - x + g.n(2 * x + 1)).clamp(1, MAXP); }
                let (m, id) = (marks[k], 11 + k as u64);
                let before = [d.get(0), d.get(1)];
                let (name, r) = match g.n(100) {
                    0..=29 => { let mut r = near(&mut g, m, id, now); r.flags = match g.n(10) { 0 => g.n(256) as u8, _ => r.flags }; r.link = if g.p(40) { g.n(9) as u8 } else { NO }; if r.link == 8 { r.link = NO; } if g.p(5) { r.buys = g.n(256) as u8; }
                        let slot = g.n(8) as u8; let x = place_data(slot, &r); let out = [d.owner_call(0, x.clone()), d.owner_call(1, x)];
                        if let Ok(b) = &out[1] { if ord(b, slot as usize).flags != r.flags & 15 { bad("NEW stores other flags", format!("{r:?}")); } }
                        if let Ok(b) = &out[0] { if ord(b, slot as usize).flags != r.flags & 31 { bad("OLD stores other flags", format!("{r:?}")); } }
                        ("place", out) }
                    30..=33 => { let x = vec![3, g.n(9) as u8]; ("cancel", [d.owner_call(0, x.clone()), d.owner_call(1, x)]) }
                    34 => ("cancel all", [d.owner_call(0, vec![4]), d.owner_call(1, vec![4])]),
                    35..=47 => {
                        let stale = 50; let last = now - g.of(&[0, 1, 20, 49, 50, 51, 52, 200]); let status = if g.p(90) { 0 } else { 1 + g.n(2) as u8 };
                        d.market(status, id, m, last, stale); let t: Vec<u8> = (0..8).filter(|i| ord(&before[1], *i).on != 0 && ord(&before[1], *i).kind == TRAILING).map(|i| i as u8).collect();
                        let slot = if t.is_empty() || g.p(10) { g.n(8) as u8 } else { g.of(&t) };
                        let out = [d.crank(0, slot), d.crank(1, slot)];
                        if (status != 0 || now - last > stale) && out[1].is_ok() { bad("a trailing order moved at an old price", String::new()); }
                        if status == 0 && now - last <= stale { count(format!("trailing crank, price {} slots old of 50: NEW {}", if now - last == 50 { "50" } else { "fewer" }, if out[1].is_ok() { "ok" } else { "refused" })); }
                        ("trailing crank", out)
                    }
                    _ => {
                        let rows: Vec<Row> = (0..1 + if g.p(80) { 0 } else { g.n(8) }).map(|_| { let k = g.n(2) as usize; Row { buys: g.n(2) as u8, old: g.p(3) as u8, cut: g.p(10) as u8, side: g.n(3) as u8, pad: 0, market: 11 + k as u64, qty: g.of(&[1, 1_000, 333_333, 1_000_000, 5_000_000]), mark: marks[k], band: 500, held: g.of(&[0, 1_000, 333_333, 1_000_000, 5_000_000]) } }).collect();
                        let x = request(s, &rows);
                        let out = [d.quote(0, &x), d.quote(1, &x)];
                        for v in 0..2 { let a = answer(v, now, &before[v], s, &rows); if !same(&out[v], &a) { bad(&format!("model {v}"), format!("history {h} step {s}: {:?} {}", out[v].as_ref().err(), text(&a))); } }
                        let (old, cut) = (rows.iter().any(|a| a.old != 0), rows.iter().any(|a| a.cut != 0) && (0..8).any(|i| before[0][259 + 80 * i] & 16 != 0));
                        if old || cut {
                            if old && out[1].is_ok() { bad("NEW answers at an old price", String::new()); }
                            count(format!("quote, {}: OLD {} NEW {}", if old { "a row is old" } else { "a row is cut and the old flag is there" }, out[0].is_ok(), out[1].is_ok()));
                            for v in 0..2 { d.set(v, &before[v]); }
                            continue;
                        }
                        if out[1].is_ok() { fills += 1; }
                        ("quote", out)
                    }
                };
                match (&r[0], &r[1]) {
                    (Ok(x), Ok(y)) => { if as_new(x) != *y { bad("books differ", format!("history {h} step {s} {name}")); } }
                    (Err(x), Err(y)) if x == y => {}
                    (x, y) => bad("results differ", format!("history {h} step {s} {name}: {:?} {:?}", x.as_ref().err(), y.as_ref().err())),
                }
                count(format!("{name}, the same in both: {}", match &r[1] { Ok(_) => "ok".into(), Err(e) => e.clone() }));
            }
            if fills == 0 { count("a history without a fill"); }
        }
    });
    finish("histories_alone");
}

/// D. A book that the OLD program wrote, read by the NEW one in its place: an order with the old flag (16), and one that
/// has fired (32). Orders whose condition is NOT met.
#[test]
fn old_books_under_the_new_program() {
    let mut d = Duo::new(); d.slot(1_000); let m = 100_000_000u64; println!();
    for kind in 0..5u8 { for buys in [false, true] { for (what, bit) in [("no extra flag", 0u8), ("16, the user's old flag", 16), ("32, fired under OLD", 32)] {
        // a trigger 10% away on the side where it is not met
        let mut r = ready(kind, buys, 0, m, 11, 1_000_000);
        if kind == STOP || kind == TAKE { r.trig = if (kind == STOP) != buys { m * 9 / 10 } else { m * 11 / 10 }; }
        if kind == TRAILING { r.trig = m; r.param = 1_000; }
        r.flags |= bit;
        let a = Row { buys: !buys as u8, old: 0, cut: 0, side: 0, pad: 0, market: 11, qty: 400_000, mark: m, band: 500, held: 0 };
        let a = if kind == TWAP { Row { qty: 1_000_000, ..a } } else { a };
        let mut b = d.blank(); put_ord(&mut b, 0, &r);
        let say = |r: &Res| match r { Ok(b) => format!("fills, flags then {}", b[259]), Err(e) => e.clone() };
        d.market(0, 11, m, 990, 50);
        let mut l = vec![];
        for v in 0..2 { d.set(v, &b); let q = say(&d.quote(v, &request(1, &[a]))); d.set(v, &b); let c = if kind == TRAILING { format!(", trailing crank {}", d.crank(v, 0).map_or_else(|e| e, |_| "ok".into())) } else { String::new() }; l.push(format!("{q}{c}")); }
        println!("A old_books | {} {}, condition not met, stored flags {what} | OLD: {} | NEW: {}", KINDS[kind as usize], if buys { "buy" } else { "sell" }, l[0], l[1]);
        // the owner can always clean up: cancel, place again
        d.set(1, &b); let c = d.owner_call(1, vec![3, 0]); assert!(c.is_ok() && ord(&c.unwrap(), 0) == Ord8 { ..ord(&d.get(1), 0) } && d.get(1)[256] == 0);
        d.set(1, &b); let again = d.owner_call(1, place_data(0, &r)).unwrap(); assert_eq!(again[259] & 0xF0, 0);
    } } }
}

/// E. Every value of the flag byte, placed and placed over a fired order, and by a new link to it.
#[test]
fn every_flag_byte() {
    let mut d = Duo::new(); d.slot(1_000); let m = 100_000_000u64; println!();
    for kind in 0..5u8 { for f in 0..=255u8 { for over in [false, true] {
        let r = Ord8 { flags: f, ..ready(kind, true, 0, m, 11, 1_000_000) };
        let r = if f & POST != 0 && kind != LIMIT { Ord8 { limit: m, ..r } } else { r };
        for v in 0..2 {
            let mut b = d.blank(); if over { put_ord(&mut b, 2, &Ord8 { flags: 0xFF, ..ready(STOP, true, 0, m, 11, 5) }); } d.set(v, &b);
            let x = d.owner_call(v, place_data(2, &r)).unwrap(); if x[256 + 160 + 3] != f & [31, 15][v] { bad("stored flags", format!("{v} {f}")); } count(format!("{} stores flags & {}", ["OLD", "NEW"][v], [31, 15][v]));
            // another order links to it: the first word is written again
            let y = d.owner_call(v, place_data(5, &Ord8 { link: 2, flags: f, ..ready(LIMIT, false, 0, m, 11, 7) })).unwrap(); if y[256 + 160 + 3] != x[256 + 160 + 3] || y[256 + 164] != 5 { bad("link changed flags", format!("{v} {f}")); }
        }
    } } }
    finish("every_flag_byte");
}

/// F. Requests of a wrong length or count.
#[test]
fn lengths_and_counts() {
    let mut d = Duo::new(); d.slot(1_000); let m = 100_000_000u64; println!();
    let a = Row { buys: 0, old: 0, cut: 0, side: 0, pad: 0, market: 11, qty: 1, mark: m, band: 500, held: 0 };
    for rows in 0..=9usize { for said in 0..=255u8 { for more in [-1i64, 0, 1] {
        let mut x = request(1, &vec![a; rows]); x[1] = said; let l = (x.len() as i64 + more) as usize; x.resize(l, 0);
        let good = (1..=8).contains(&said) && 16 + 48 * said as usize <= l;
        let mut out = vec![];
        for v in 0..2 { let mut b = d.blank(); put_ord(&mut b, 0, &ready(LIMIT, true, 0, m, 11, 1_000)); d.set(v, &b); out.push(d.quote(v, &x)); }
        if out[0] != out[1] || out[1].is_ok() != good { bad("length", format!("{rows} {said} {more} {:?}", out[1].as_ref().err())); }
        count(format!("the same in both: {}", if good { "answered" } else { "refused" }));
    } } }
    finish("lengths_and_counts");
}
