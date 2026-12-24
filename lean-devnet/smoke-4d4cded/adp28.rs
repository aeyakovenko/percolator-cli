//! Core and the oracle adapter together, old (add6949) and new (4d4cded). The expected numbers are computed here from Audit/Cranks.lean and
//! Oracles/Audit/AdapterCrank.lean, in 128 bits; the program's code is not used.
use super::*;
use std::cell::RefCell;

const KS: u128 = 10_000;
const D8: u128 = 1_000_000 * 72_000;
const CLAMP: &str = "Custom(104)";

#[derive(Clone)]
pub struct Setup { pub pair: bool, pub core: String, pub core2: String, pub scale: u64, pub fu: u64, pub adapter: Option<usize> }
fn file(kind: &str, ver: usize) -> String { let v = ["OLD", "NEW"][ver]; std::env::var(format!("{}_{v}", kind.to_uppercase())).unwrap_or(format!("{kind}-{}.so", v.to_lowercase())) }
fn stack(core: usize, adapter: Option<usize>) -> Setup { Setup { pair: false, core: file("core", core), core2: file("core", core), scale: 1, fu: [10_000, 1][core], adapter } }
thread_local! { static NOW: RefCell<Option<Setup>> = const { RefCell::new(None) }; }
pub fn setup() -> Setup {
    if let Some(s) = NOW.with(|n| n.borrow().clone()) { return s; }
    let v = |x: &str| (x == "new") as usize;
    match std::env::var("S28").unwrap_or("new/new".into()).as_str() {
        "pair" => Setup { pair: true, core: file("core", 0), core2: file("core", 1), scale: 10_000, fu: 10_000, adapter: None },
        "alone" => stack(1, None),
        x => { let (a, b) = x.split_once('/').unwrap(); stack(v(a), Some(v(b))) }
    }
}
fn with<T>(s: Setup, f: impl FnOnce() -> T) -> T { NOW.with(|n| *n.borrow_mut() = Some(s)); let r = f(); NOW.with(|n| *n.borrow_mut() = None); r }

/// One adapter and its market.
#[derive(Clone)]
pub struct Ad { ver: usize, prog: Address, key: Address, auth: Address, base: Address, quote: Option<Address>, from: Address, fund: u64, smooth: bool }

fn cu(l: &L, r: &Sent1) -> u64 { let _ = l; *r.as_ref().unwrap() }
fn feed(price: u64, conf: u64, slot: u64) -> Vec<u8> { let mut d = vec![0u8; 32]; d[..4].copy_from_slice(b"FEED"); put(&mut d, 8, price); put(&mut d, 16, conf); put(&mut d, 24, slot); d }
fn nobody_in(m: &[u8]) -> bool { w(m, M_OI) == 0 && w(m, M_OI + 8) == 0 && w(m, M_RAW) == 0 && w(m, M_RAW + 8) == 0 }
fn rate(m: &[u8]) -> u128 { (w(m, 272) >> 32 & 0xFFFF) as u128 }
/// The most that one price may move the mark.
fn allowed(m: &[u8], slot: u64) -> u128 { let b = w(m, 240); let b = if slot == w(m, M_LAST) + 1 && b > 1 { b / 2 } else { b }; w(m, M_MARK) as u128 * b as u128 / 10_000 }

/// Op 4 as the audit page says it. `f` in the unit of the file: `fu` index units each. None: refused.
fn price_model(m: &[u8], slot: u64, price: u64, side: u8, f: u64, fu: u64) -> Option<Vec<u8>> {
    let (fu, big) = (fu as u128, |x: u128| x > u64::MAX as u128);
    let (old, last) = (w(m, M_MARK) as u128, w(m, M_LAST));
    if m[M_STATUS] != 0 || slot <= last || price == 0 || price > 1_000_000 * U { return None; }
    let diff = (price as u128).abs_diff(old);
    let cfg = w(m, 272);
    if nobody_in(m) { if side != 0 || f != 0 { return None; } } else {
        let budget = allowed(m, slot);
        if big(budget) || diff > budget { return None; }
        if cfg == 0 { if side != 0 || f != 0 { return None; } } else {
            let n = KS / fu;
            let cap = old * (rate(m) * 100 * ((slot - last) as u128).min(720_000) * n) / D8;
            if side > 1 || big(cap) || big(budget * n) || f as u128 > cap.min((budget - diff) * n) { return None; }
        }
    }
    let most = w(m, M_OI).max(w(m, M_OI + 8)) as u128 * price as u128;
    if most.div_ceil(1_000_000) > 100_000_000_000_000_000 { return None; }
    let gain = (price as i128 - old as i128) * KS as i128 + f as i128 * fu as i128 * if side == 0 { -1 } else { 1 };
    let step = gain.unsigned_abs();
    if big(step) { return None; }
    let mut r = m.to_vec();
    for s in 0..2 {
        let (oi, raw, k) = (w(m, M_OI + 8 * s) as u128, w(m, M_RAW + 8 * s) as u128, w(m, M_K + 8 * s) as i128);
        let wins = (gain >= 0) == (s == 0);
        let k = if wins { k + if raw == 0 || oi >= raw { step } else { oi * step / raw } as i128 } else { k - if raw == 0 { step } else { (oi * step).div_ceil(raw) } as i128 };
        if k < 0 || big(k as u128) { return None; }
        put(&mut r, M_K + 8 * s, k as u64);
    }
    const PZ: u128 = 0; let _ = PZ;
    let (slots, dt, p) = ((cfg >> 48) as u128, (slot - last) as u128, w(m, M_PREM) as u128);
    let z = neutral();
    let q = if nobody_in(m) { z } else if slots == 0 { p } else if slots <= dt || p == 0 { z } else if p >= z { z + (p - z) * (slots - dt) / slots } else { z - (z - p) * (slots - dt) / slots };
    put(&mut r, M_PREM, q as u64); put(&mut r, M_MARK, price); put(&mut r, M_LAST, slot);
    Some(r)
}
/// The neutral premium: what a new market has.
fn neutral() -> u128 { static Z: std::sync::OnceLock<u128> = std::sync::OnceLock::new(); *Z.get_or_init(|| with(stack(1, None), || { let l = L::new(5); w(&l.data(&l.d[0].mk[0]), M_PREM) as u128 })) }

/// The adapter's step as the audit page says it: price, side, funding.
fn step_model(ver: usize, m: &[u8], target: u64, bps: u64, slot: u64) -> Option<(u64, u8, u64)> {
    let mark = w(m, M_MARK);
    if target == 0 || target > 1_000_000 * U || mark == 0 && !(nobody_in(m) && target >= 10_000) { return None; }
    if nobody_in(m) { return Some((target, 0, 0)); }
    let (all, gap) = (allowed(m, slot), mark.abs_diff(target) as u128);
    if ver == 1 && all == 0 && gap != 0 { return None; }
    let s = all.min(gap);
    let new = if target >= mark { mark + s as u64 } else { mark - s as u64 };
    if w(m, 272) == 0 || bps == 0 || gap == 0 || all == s { return Some((new, 0, 0)); }
    let n = if ver == 1 { KS } else { 1 };
    let dt = (slot.saturating_sub(w(m, M_LAST)) as u128).min(720_000);
    let f = (mark as u128 * bps as u128 * n / 10_000).min(mark as u128 * rate(m) * 100 * dt * n / D8).min((all - s) * n) as u64;
    Some((new, if f == 0 || mark > target { 0 } else { 1 }, f))
}

impl L {
    fn ad_init(&self, a: &Ad, m: Address, age: u64, conf: u64, alpha: u64, hybrid: u8) -> Instruction {
        let mut d = vec![0u8; 109];
        d[1] = a.quote.is_some() as u8;
        put(&mut d, 4, age); put(&mut d, 12, conf); put(&mut d, 20, a.fund);
        d[92] = hybrid; put(&mut d, 93, alpha);
        let mut x = vec![meta(a.key, true, true), meta(a.auth, false, false), meta(self.core, false, false), meta(m, false, false), meta(a.base, false, false)];
        if let Some(q) = a.quote { x.push(meta(q, false, false)); }
        Instruction { program_id: a.prog, accounts: x, data: d }
    }
    fn ad_crank(&self, a: &Ad, m: Address) -> Instruction { Instruction { program_id: a.prog, accounts: vec![meta(a.key, false, false), meta(m, true, false), meta(a.auth, false, false), meta(self.core, false, false)], data: vec![1] } }
    fn ad_record(&self, a: &Ad, quote: bool) -> Instruction { Instruction { program_id: a.prog, accounts: vec![meta(a.key, true, false), meta(if quote { a.quote.unwrap() } else { a.base }, false, false)], data: vec![2, if quote { 4 } else { 0 }] } }
    fn ad_prog(&mut self, ver: usize) -> Address { let k = Address::new_from_array([0xA0; 32]); if self.svm.get_account(&k).is_none() { self.svm.add_program(k, &elf(&file("adapter", ver))).unwrap(); } k }
    /// A market whose oracle is a new adapter, before its first price. Returns the market.
    fn ad_new(&mut self, i: usize, ver: usize, t: &Terms, fund: u64, quote: bool, alpha: u64, hybrid: u8) -> Address {
        let prog = self.ad_prog(ver);
        let (key, m, base, from) = (self.g.key(), self.g.key(), self.g.key(), self.g.key());
        let quote = quote.then(|| self.g.key());
        let auth = Address::find_program_address(&[b"orac", key.as_ref()], &prog).0;
        self.set(m, (20_000_000, vec![0; MARKET_SIZE], self.core));
        self.set(key, (20_000_000, vec![0; [432, 472][ver]], prog));
        let s = self.slot();
        for f in [Some(base), quote].into_iter().flatten() { self.set(f, (10_000_000, feed(U, 0, s), from)); }
        let ix = ix_new_market(self.core, self.d[i].dex, m, self.mint[self.d[i].mint], auth, t);
        if let Err(e) = self.go(2, ix, "") { self.bad(&format!("a sound market was refused: {e}")); }
        let a = Ad { ver, prog, key, auth, base, quote, from, fund, smooth: alpha > 0 || hybrid > 0 };
        let ix = self.ad_init(&a, m, 60, 100, alpha, hybrid);
        if let Err(e) = self.send(&[ix]) { self.bad(&format!("a sound adapter was refused: {e}")); }
        self.orac.insert(m, a);
        m
    }
    pub(super) fn ad_market(&mut self, i: usize) {
        let mut t = self.terms();
        if self.g.p(80) { t.funding_cfg = pack_funding_cfg(10, 5, self.g.of(&[1u16, 100, 1000]), self.g.of(&[0u16, 50])); }
        let (fund, quote, alpha, hybrid) = (self.g.of(&[0u64, 1, 10, 100, 10_000]), self.g.p(20), self.g.of(&[0u64, 0, 0, 500, 5_000]), self.g.p(10) as u8);
        let ver = self.set.adapter.unwrap();
        let m = self.ad_new(i, ver, &t, fund, quote, alpha, hybrid);
        self.wait(1);
        let price = self.g.of(&[10_000u64, 12_345, 70_000, U, 100 * U, 100 * U, 3_000 * U, 90_000 * U]);
        if !self.ad_price(m, price) { self.wait(1); if !self.ad_price(m, price + 1_000) { self.bad("no first price"); } } // a quote can take the first try below 1 cent
        self.set_trend(i, m);
    }
    /// The feed shows `price`; it is recorded and cranked. Everything the crank does is compared with the two models.
    fn ad_price(&mut self, m: Address, price: u64) -> bool {
        let a = self.orac[&m].clone();
        let s = self.slot();
        self.set(a.base, (10_000_000, feed(price, 0, s), a.from));
        let mut ixs = vec![self.ad_record(&a, false)];
        if let Some(q) = a.quote { let p = self.g.of(&[U, U, U + 7]); self.set(q, (10_000_000, feed(p, 0, s), a.from)); ixs.push(self.ad_record(&a, true)); }
        if let Err(e) = self.send(&ixs) { self.bad(&format!("a record was refused: {e}")); }
        self.ad_go(m).is_ok()
    }
    fn ad_go(&mut self, m: Address) -> Sent1 {
        let a = self.orac[&m].clone();
        let (r, b, slot) = (self.get(&a.key).1, self.get(&m), self.slot());
        let base = if a.smooth { w(&r, 296) } else { w(&r, 344) };
        let target = if a.quote.is_some() { base as u128 * 1_000_000 / w(&r, 400).max(1) as u128 } else { base as u128 } as u64;
        let plan = step_model(a.ver, &b.1, target, a.fund, slot);
        let want = plan.and_then(|(p, s, f)| price_model(&b.1, slot, p, s, f, self.fu));
        let got = self.send(&[self.ad_crank(&a, m)]);
        let n = self.get(&m);
        let nm = format!("core {} adapter {}", if self.fu == 1 { "new" } else { "old" }, ["old", "new"][a.ver]);
        let about = || format!("{nm}: mark {} last {} step {} cfg {:x} oi {}/{} raw {}/{}; slot {slot} target {target} rate {}; plan {plan:?}; answer {got:?}", w(&b.1, M_MARK), w(&b.1, M_LAST), w(&b.1, 240), w(&b.1, 272), w(&b.1, M_OI), w(&b.1, M_OI + 8), w(&b.1, M_RAW), w(&b.1, M_RAW + 8), a.fund);
        if got.is_ok() != want.is_some() { self.bad(&format!("CRANK {}", about())); }
        if let Some(x) = &want { if n.1 != *x || n.0 != b.0 || n.2 != b.2 { self.bad(&format!("CRANK booked something else: {}", about())); } } else if n != b { self.bad("a refused crank changed the market"); }
        if !self.quiet {
            let what = match (&plan, &want) { (None, _) => "refused by the adapter".to_string(), (Some(p), None) => format!("refused by Core, funding {}", if p.2 > 0 { "sent" } else { "0" }), (Some(p), Some(_)) => format!("accepted, {}", if nobody_in(&b.1) { "empty market" } else if p.2 == 0 { "funding 0" } else if p.1 == 0 { "longs pay" } else { "shorts pay" }) };
            count(format!("crank {nm}: {what}"), 1);
            if let Err(e) = &got { count(format!("crank {nm}: why {e}"), 1); if plan.is_none() { self.must(e.contains(CLAMP) || (w(&b.1, M_MARK) == 0 && target < 10_000), || format!("another reason: {e}")); } }
            if let (Some(p), Some(_)) = (&plan, &want) { if p.2 > 0 {
                let right = step_model(1, &b.1, target, a.fund, slot).unwrap().2 as u128;
                let paid = p.2 as u128 * self.fu as u128;
                let cap = (w(&b.1, M_MARK) as u128 * rate(&b.1) * 100 * ((slot - w(&b.1, M_LAST)) as u128).min(720_000) * KS / D8).min((allowed(&b.1, slot) - (w(&b.1, M_MARK).abs_diff(p.0)) as u128) * KS);
                if paid > cap { self.bad(&format!("more than Core's limit, {}", about())); }
                if right > 0 { most(format!("crank {nm}: funding booked, most per million of the right one"), (paid * 1_000_000 / right) as u64); }
                if paid == cap { count(format!("crank {nm}: funding exactly at Core's limit"), 1); }
            } }
        }
        if got.is_ok() { self.st.insert(m, n.1); }
        got
    }
    pub(super) fn ad_tick(&mut self, m: Address, dir: i64) -> bool {
        let x = self.data(&m);
        let (mark, all) = (w(&x, M_MARK), allowed(&x, self.slot()) as u64);
        if self.slot() == w(&x, M_LAST) { return false; }
        let by = match self.g.n(8) { 0 => 1, 1 => all, 2 => all + 1, 3 => 3 * all + 1, 4 => all.saturating_sub(1), _ => self.g.range(0, all) };
        let p = if dir > 0 { mark + by } else if dir < 0 { mark.saturating_sub(by) } else { mark }.clamp(1, 1_000_000 * U);
        self.ad_price(m, p)
    }
}

fn par(f: impl Fn(&mut G) + Sync) { let (n, t, seed) = (env("L_N", 1), env("L_T", 3), env("L_SEED", 1)); std::thread::scope(|s| { for i in 0..t { let f = &f; s.spawn(move || { let mut g = G(seed * 7_919 + i * 104_729); for _ in 0..n { f(&mut g); } }); } }); }
fn print() { println!(); for (k, v) in COUNT.lock().unwrap().iter() { println!("A {k}: {v}"); } }

/// Op 4 on markets with numbers of every size: old(f), new(f * 10,000), new(anything), each against the model.
#[test]
fn grid() {
    par(|g| {
        let (seed, mut both) = (g.next(), vec![]);
        for v in 0..2 { both.push(with(stack(v, None), || L::new(seed))); }
        let m = both[0].d[0].mk[0];
        for _ in 0..env("L_STEPS", 20_000) {
            let mut a = both[0].get(&m);
            let slot = both[0].slot();
            let real = g.p(85);
            let mark = match g.n(8) { 0 => g.range(1, 20_000), 1 => 1_000_000 * U - g.range(0, 3), 2 => g.next() >> g.range(24, 63), 3 => 100 * U, _ => g.range(1, 1_000_000 * U) >> g.n(30) }.clamp(1, 1_000_000 * U);
            let mark = if real { mark } else { g.next() >> g.n(40) };
            let bps = if real { g.of(&[1u64, 2, 3, 75, 1499, 1500]) } else { g.next() >> g.n(64) };
            let r = if real { g.of(&[1u64, 10, 100, 999, 1000]) } else { g.next() & 0xFFFF };
            let dt = match g.n(10) { 0 | 1 => 1, 2 => 2, 3 => 719_999, 4 => 720_000, 5 => 720_001, 6 => 1_512_000, 7 => 0, _ => g.range(1, 5_000) };
            let cfg = if g.p(12) { 0 } else { r << 32 | g.of(&[0u64, 1, 50, 65_535]) << 48 };
            let top = if g.p(60) { 1_000_000 * U } else { 1 << g.n(62) };
            let raw = [g.range(0, top), g.range(0, top)].map(|x| if g.p(12) { 0 } else { x });
            let oi = if g.p(60) { let n = g.range(0, raw[0].min(raw[1])); if g.p(60) { raw } else { [n, n] } } else { raw.map(|x| g.of(&[x, x / 3, 0, x + 1, 1])) };
            let k = if g.p(65) { [1 << 62, 1 << 62] } else { [0, 1].map(|_| match g.n(4) { 0 => g.next() >> g.n(64), 1 => u64::MAX - (g.next() >> g.n(64)), 2 => g.next(), _ => 1 << 62 }) };
            let z = neutral() as u64;
            for (o, v) in [(M_MARK, mark), (240, bps), (272, cfg), (M_LAST, slot.saturating_sub(dt)), (M_RAW, raw[0]), (M_RAW + 8, raw[1]), (M_OI, oi[0]), (M_OI + 8, oi[1]), (M_K, k[0]), (M_K + 8, k[1]), (M_PREM, g.of(&[z, z, 0, z + 5, z - 5]))] { put(&mut a.1, o, v); }
            if slot < 1_600_000 { for l in &mut both { l.wait(1_600_000); } continue; }
            let all = allowed(&a.1, slot).min(1 << 63) as u64;
            let by = match g.n(6) { 0 => 0, 1 => all, 2 => all.saturating_add(1), 3 => all.saturating_sub(1), _ => g.range(0, all) };
            let price = if g.p(50) { mark.saturating_add(by) } else { mark.saturating_sub(by) };
            let price = if g.p(2) { g.of(&[0, 1, 1_000_000 * U, 1_000_000 * U + 1, u64::MAX]) } else { price };
            let left = all.saturating_sub(price.abs_diff(mark)) as u128;
            let side = g.of(&[0u8, 0, 0, 1, 1, 1, 2]);
            // the limit in each unit, and what lies around it
            let lim = |n: u128| (mark as u128 * rate(&a.1) * 100 * (dt as u128).min(720_000) * n / D8).min(left * n).min(u64::MAX as u128 - 1) as u64;
            let near = |g: &mut G, x: u64| match g.n(10) { 0 | 1 => 0, 2 | 3 => x, 4 => x + 1, 5 => x.saturating_sub(1), 6 => g.of(&[1, 9_999, 10_000, 10_001]), 7 => if g.p(50) { u64::MAX } else { u64::MAX / 10_000 + g.n(3) as u64 }, _ => g.range(0, x) };
            let f = near(g, lim(1));
            // where price and funding cancel
            let f2 = if g.p(8) { price.abs_diff(mark).saturating_mul(10_000).saturating_add(g.n(3) as u64).saturating_sub(1) } else { near(g, lim(KS)) };
            let mut out: Vec<Option<Vec<u8>>> = vec![];
            for (v, f) in [(0, Some(f)), (1, f.checked_mul(10_000)), (1, Some(f2))] {
                let Some(f) = f else { out.push(None); continue };
                let l = &mut both[v];
                l.set(m, a.clone());
                let ix = l.price_ix(m, price, side, f);
                let r = l.send(&[ix]);
                let n = l.get(&m).1;
                let want = price_model(&a.1, slot, price, side, f, l.fu);
                let ok = r.is_ok() == want.is_some() && n == *want.as_ref().unwrap_or(&a.1);
                if !ok { println!("A GRID BAD version {v} real {real} mark {mark} bps {bps} rate {} dt {dt} raw {raw:?} oi {oi:?} k {k:?} price {price} side {side} f {f}: {r:?}", rate(&a.1)); panic!("GRID BAD"); }
                let sort = if real { "a market that can exist" } else { "numbers beyond the rules" };
                if let Err(e) = &r { for k in ["Memory", "ProgramFailed", "Access", "Panicked", "Budget"] { if e.contains(k) { panic!("GRID crash {e}"); } } }
                count(format!("grid {}: {sort}, funding {}{}: {}", ["old", "new, 10,000 times the old one", "new, any"][out.len()], if f == 0 { "0" } else if side == 0 { "from longs" } else if side == 1 { "from shorts" } else { "of side 2" }, if out.len() == 2 && f % 10_000 != 0 { ", not a multiple of 10,000" } else { "" }, if r.is_ok() { "ok" } else { "refused" }), 1);
                if r.is_ok() && f > 0 { let c = lim(KS / l.fu as u128); if f == c { count(format!("grid {}: accepted exactly at the limit", ["old", "new"][v]), 1); } if raw[0].min(raw[1]) > 0 && oi[0].max(oi[1]) == 0 { count("grid: funding with no contract left".into(), 1); } }
                out.push(r.is_ok().then_some(n));
            }
            if out[0] != out[1] {
                count(format!("grid old and new differ: {}", if real { "A MARKET THAT CAN EXIST" } else { "only with numbers beyond the rules" }), 1);
                if real { println!("A GRID BAD old and new differ: mark {mark} bps {bps} cfg {cfg:x} dt {dt} price {price} side {side} f {f}"); panic!("GRID BAD"); }
            } else { count(format!("grid old and new the same, {}", if out[0].is_some() { "accepted" } else { "refused" }), 1); }
        }
    });
    print();
}

// ---- a quiet world: one adapter market, two traders ----
struct Q { l: L, m: Address, long: Address, short: Address }
fn terms(bps: u64, rate: u16, stale: u64, u: Address) -> Terms {
    let up = |x: u64| (x + 9999) / 10_000;
    let mm = (5 * bps + up(12 * bps * bps)).max(100);
    Terms { im_bps: (mm + bps).min(10_000), mm_bps: mm, liq_fee_bps: 0, trade_fee_bps: 0, max_move_bps: bps, max_staleness: stale, funding_cfg: if rate == 0 { 0 } else { pack_funding_cfg(0, 0, rate, 0) }, max_oi: 10_000_000 * U, insurance_auth: u, reward_recipient: u, ..Terms::of(u) }
}
/// At `mark` with positions worth about 500 dollars. A price below 1 cent is reached while the market is empty, as on the chain.
fn quiet(core: usize, adapter: usize, mark: u64, bps: u64, rate: u16, fund: u64, stale: u64, open: bool) -> Q {
    let mut l = with(stack(core, Some(adapter)), || L::new(777));
    l.quiet = true;
    let t = terms(bps, rate, stale, l.u[5]);
    let m = l.ad_new(0, adapter, &t, fund, false, 0, 0);
    l.wait(1); assert!(l.ad_price(m, mark.max(10_000)));
    if mark < 10_000 { l.wait(1); assert!(l.ad_price(m, mark)); }
    let mut p = vec![];
    for u in 6..8 { let k = l.new_portfolio(0, u); let ix = l.pay_ix(6, 0, k, 10_000 * U); l.go(6, ix, "").unwrap(); p.push(k); }
    let q = Q { l, m, long: p[0], short: p[1] };
    if !open { return q; }
    let mut q = q; q.trade(true).unwrap(); q
}
impl Q {
    fn x(&self) -> Vec<u8> { self.l.get(&self.m).1 }
    fn mark(&self) -> u64 { w(&self.x(), M_MARK) }
    fn trade(&mut self, open: bool) -> Sent1 {
        let n = if open { (500 * U as u128 * 1_000_000 / self.mark() as u128).min(10_000_000 * U as u128) as u64 } else { legs(&self.l.get(&self.long).1)[0].raw };
        let (a, b) = if open { (self.long, self.short) } else { (self.short, self.long) };
        let ix = self.l.trade_ix(0, a, b, &[(self.m, n, 0, 0, 0)]);
        self.l.go(11, ix, "")
    }
    fn worth(&self, p: Address) -> i128 { let d = self.l.get(&p).1; self.l.equity(&d, &|k| self.l.get(k).1) }
}

/// Funding a long has paid (+) or received (-) per coin in index units, by hand from the index: the index less the price change.
fn paid(q: &Q, k0: u64, p0: u64) -> i128 { (q.mark() as i128 - p0 as i128) * 10_000 - (w(&q.x(), M_K) as i128 - k0 as i128) }

/// The same prices, cranked every slot, or once in N slots.
#[test]
fn timing() {
    println!();
    let mut rows = vec![];
    for (mark, rate, fund) in [(100 * U, 1u16, 10_000u64), (100 * U, 100, 10_000), (100 * U, 1000, 10_000), (100 * U, 1000, 1), (90_000 * U, 100, 10_000), (U, 100, 10_000), (50_000, 100, 10_000), (50_000, 1, 10_000), (10_000, 10, 10_000), (10_000, 1, 10_000)] {
        for up in [false, true] { for v in 0..2 { rows.push((mark, rate, fund, up, v)); } }
    }
    let out = Mutex::new(BTreeMap::new());
    let at = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|s| for _ in 0..env("L_T", 3) { s.spawn(|| loop {
        let i = at.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let Some(&(mark, rate, fund, up, v)) = rows.get(i) else { return };
        let q0 = quiet(v, v, mark, 1300, rate, fund, 1_512_000, true);
        let slots = if mark == 10_000 { 1_000u64 } else { 3_000 };
        let mut line = format!("A timing {slots} slots, {} | mark {mark} | market {rate} bps per 8 h | adapter {fund} bps | price goes {} | ", ["old", "new"][v], if up { "up" } else { "down" });
        // what an exact rule would take over all slots, with the price of the start
        let exact = mark as i128 * rate as i128 * 100 * slots as i128 * 10_000 / D8 as i128;
        for every in [1u64, 10, 100, 1000, 3000] { if every > slots { continue; }
            let mut q = q0.l.clone_q(&q0);
            let (k0, p0, a0, b0) = (w(&q.x(), M_K), q.mark(), q.worth(q.long), q.worth(q.short));
            // one unit of price in every slot, so that the price is always a little away from the mark
            let mut last = 0;
            for t in 1..=slots / every { q.l.wait(every); let d = t * every; let p = if up { p0 + d } else { p0.saturating_sub(d).max(1) }; if !q.l.ad_price(q.m, p) { q.l.bad("timing: a price was refused"); } last = p; }
            assert_eq!(q.mark(), last);
            let f = paid(&q, k0, p0);
            let units = legs(&q.l.get(&q.long).1)[0].raw as i128;
            let price = (last as i128 - p0 as i128) * units;
            let (a, b) = (q.worth(q.long) - a0, q.worth(q.short) - b0);
            if a + b > 0 { q.l.bad("funding made money"); }
            line += &format!("every {every}: {f} ({} millionths of the exact {exact}), long {:+}, short {:+}, nobody's {}; ", if exact == 0 { 0 } else { f.abs() * 1_000_000 / exact }, a - price.div_euclid(1_000_000), b + price.div_euclid(1_000_000), -(a + b));
            q.l.exit_all();
        }
        out.lock().unwrap().insert(i, line);
    }); });
    for l in out.lock().unwrap().values() { println!("{l}"); }
}
impl L { fn clone_q(&self, q: &Q) -> Q { Q { l: self.clone(), m: q.m, long: q.long, short: q.short } } }

/// What the time of a crank can do at most: the price is off the mark only at the end, or only until the end.
#[test]
fn bound() {
    println!();
    for v in [1usize, 0] { for (bps, rate, fund) in [(1300u64, 1000u16, 10_000u64), (1300, 1000, 100), (75, 1000, 10_000), (75, 100, 10_000), (75, 100, 10)] {
        for d in [100u64, 10_000, 72_000, 720_000, 1_500_000] {
            let mark = 100 * U;
            let q0 = quiet(v, v, mark, bps, rate, fund, 1_512_000, true);
            let bp = |f: i128| format!("{}.{:04}%", f.abs() * 100 / (mark as i128 * 10_000), f.abs() * 1_000_000 / (mark as i128 * 10_000) % 10_000);
            // nobody cranks for d slots, then one crank with the price one unit away
            let mut q = q0.l.clone_q(&q0); let (k0, p0) = (w(&q.x(), M_K), q.mark());
            q.l.wait(d); assert!(q.l.ad_price(q.m, mark + 1)); let late = paid(&q, k0, p0);
            // the same, but somebody cranks one slot earlier, with the price still at the mark
            let mut q = q0.l.clone_q(&q0);
            q.l.wait(d - 1); assert!(q.l.ad_price(q.m, mark)); q.l.wait(1); assert!(q.l.ad_price(q.m, mark + 1)); let kept = paid(&q, k0, p0);
            // the price was away all the time, but not at the one crank
            let mut q = q0.l.clone_q(&q0);
            q.l.wait(d); assert!(q.l.ad_price(q.m, mark)); let none = paid(&q, k0, p0);
            println!("A bound {} step {bps} bps, market {rate} bps per 8 h, adapter {fund} bps | {d} slots, one crank at the end, price one unit off: {} of the mark | with a crank one slot before: {} | price back at the mark: {}", ["old", "new"][v], bp(late), bp(kept), bp(none));
            assert!(late.unsigned_abs() <= mark as u128 * bps as u128); assert_eq!(none, 0);
        }
    } }
    // a price that stays where it is: funding is taken at most once
    let mut q = quiet(1, 1, 100 * U, 75, 1000, 10_000, 1_512_000, true); let (k0, p0) = (w(&q.x(), M_K), q.mark());
    let mut s = String::new();
    for _ in 0..6 { q.l.wait(100); q.l.ad_price(q.m, 101 * U); s += &format!("mark {} funding so far {}; ", q.mark(), paid(&q, k0, p0)); }
    println!("A bound a price that jumps 1% and stays, a crank every 100 slots: {s}");
}

/// ce7c2e3: a price away from the mark, and a move limit that rounds to 0.
#[test]
fn stuck() {
    let marks = [1u64, 5, 6, 7, 13, 14, 66, 67, 99, 100, 133, 134, 266, 267, 4_999, 5_000, 9_999, 10_000, 10_001, 19_999, 20_000, 1_000_000, 100 * U];
    let work: Vec<(u64, u64)> = marks.iter().flat_map(|m| [1u64, 2, 3, 75, 100, 300, 1300].map(|b| (*m, b))).collect();
    let at = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|s| for _ in 0..env("L_T", 3) { s.spawn(|| loop {
        let Some(&(mark, bps)) = work.get(at.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) else { return };
        let q = [0, 1].map(|v| quiet(1, v, mark, bps, 100, 100, 200, true));
        let c = |q: &Q| q.l.clone_q(q);
        for dt in [1u64, 2, 3] { for gap in [0i64, 1, -1, 2, -2, 50, mark as i64 * 9] {
            let p = mark as i64 + gap; if p < 1 || p > 1_000_000 * U as i64 { continue; }
            let p = p as u64;
            let mut a = [c(&q[0]), c(&q[1])];
            let r = [0, 1].map(|v| { a[v].l.wait(dt); let ok = a[v].l.ad_price(q[v].m, p); (ok, a[v].mark()) });
            let x = q[1].x();
            let slot = a[1].l.slot();
            let (now, full) = (allowed(&x, slot), mark as u128 * bps as u128 / 10_000);
            assert!(r[0].0);
            if r[1].0 { assert_eq!(r[0], r[1]); assert!(gap == 0 || r[1].1 != mark, "an accepted crank did not move"); count(format!("stuck: slot +{dt}, {}: both accept, same mark", if gap == 0 { "price at the mark" } else { "price away" }), 1); continue; }
            assert!(gap != 0 && now == 0 && r[0].1 == mark);
            if full > 0 {
                assert_eq!(dt, 1);
                a[1].l.wait(1);
                assert!(a[1].l.ad_price(q[1].m, p) && a[1].mark() != mark);
                count("stuck: refused in the very next slot only, accepted and moved one slot later (old: accepted, did not move)".into(), 1);
                continue;
            }
            count(format!("stuck: slot +{dt}, refused at every time (old: accepted, did not move)"), 1);
            let u = q[1].m;
            // free again when the price comes back
            let mut b = c(&a[1]); b.l.wait(1); assert!(b.l.ad_price(u, mark)); count("stuck: price back at the mark: accepted".into(), 1);
            // the two traders close while the last price is young: then the market jumps to the price
            let mut b = c(&a[1]); b.l.wait(150); b.trade(false).unwrap(); assert!(b.l.ad_price(u, p) && b.mark() == p); count("stuck: traders closed at the old mark, then the crank jumps to the price".into(), 1);
            let mut b2 = c(&b); b2.l.exit_all_ref();
            // after maxStaleness: no trade, wind-down by anybody, everybody out
            let mut b = c(&a[1]); b.l.wait(200); { let mut o = c(&b); assert!(o.trade(true).is_err()); let mut o = c(&b); assert!(o.trade(false).is_ok()); count("stuck: too old: opening refused, the two traders can still close together".into(), 1); }
            let ix = b.l.ix(vec![14], vec![meta(u, true, false)]); b.l.go(14, ix, "").unwrap();
            b.l.end_market(0, u).unwrap_or_else(|e| b.l.bad(&format!("STUCK {e}")));
            b.l.exit_all_ref();
            let n: u64 = 0; let _ = n;
            count("stuck: too old: wound down by anybody, everybody took his money".into(), 1);
            // with the old adapter the crank keeps the old price young for ever: no wind-down
            if dt == 1 { let mut b = c(&a[0]); for _ in 0..4 { b.l.wait(150); assert!(b.l.ad_price(u, p)); let ix = b.l.ix(vec![14], vec![meta(u, true, false)]); assert!(b.l.go(14, ix, "").is_err()); assert_eq!(b.mark(), mark); } count("old adapter: the frozen mark stays young, no wind-down".into(), 1); }
        } }
    }); });
    // only units without a contract are left (hand-made: OI 0, units above 0)
    for v in 0..2 { let mut q = quiet(1, v, 50, 75, 0, 0, 200, true); let mut a = q.l.get(&q.m); put(&mut a.1, M_OI, 0); put(&mut a.1, M_OI + 8, 0); let m = q.m; q.l.set(m, a); q.l.wait(2); let r = q.l.ad_price(m, 60); println!("A stuck: units left, no contract, adapter {}: accepted {r}, mark {}", ["old", "new"][v], q.mark()); }
    // the shortest staleness: refused in slot +1, already too old in slot +2
    for v in 0..2 { let mut q = quiet(1, v, 200, 75, 0, 0, 1, true); q.l.wait(1); let m = q.m; let r1 = q.l.ad_price(m, 300); q.l.wait(1); let ix = q.l.ix(vec![14], vec![meta(m, true, false)]); let mut c = q.l.clone(); let down = c.go(14, ix, "").is_ok(); let r2 = q.l.ad_price(m, 300); println!("A stuck: maxStaleness 1, adapter {}: slot +1 accepted {r1}; slot +2: anybody can wind down {down}, a crank is accepted {r2}", ["old", "new"][v]); }
    print();
}
impl L { fn exit_all_ref(&self) { self.exit_all() } }

// ---- the record: DEX and number ----
fn code(r: &Sent1) -> String { match r { Ok(_) => "ok".into(), Err(e) => e.replace("InstructionError(0, ", "").replace("))", ")") } }
/// Everybody leaves market `m` of DEX `i`, and it is closed.
fn end(l: &mut L, i: usize, m: Address) {
    let n = w(&l.data(&m), M_STALE) + 1; l.wait(n);
    let ix = l.ix(vec![14], vec![meta(m, true, false)]); l.go(14, ix, "").unwrap();
    l.end_market(i, m).unwrap(); l.sweep(i, m);
    l.d[i].mk.retain(|k| *k != m);
}
/// The oracle's own EWMA kit.
struct Ew { key: Address, auth: Address, live: Address, settle: Address, prog: Address, mode: u8 }
impl L {
    fn ew_new(&mut self, i: usize, ver: usize, mode: u8, expiry: u64, t: &Terms, size: usize) -> (Ew, Address, Sent1) {
        let prog = Address::new_from_array([0xE0; 32]);
        if self.svm.get_account(&prog).is_none() { self.svm.add_program(prog, &elf(&file("ewma", ver))).unwrap(); }
        let (key, m, live, settle, from) = (self.g.key(), self.g.key(), self.g.key(), self.g.key(), Address::new_from_array([7; 32]));
        let auth = Address::find_program_address(&[b"ewma", key.as_ref()], &prog).0;
        self.set(m, (20_000_000, vec![0; MARKET_SIZE], self.core)); self.set(key, (20_000_000, vec![0; size], prog));
        let s = self.slot(); for f in [live, settle] { self.set(f, (10_000_000, feed(100 * U, 1000, s), from)); }
        let ix = ix_new_market(self.core, self.d[i].dex, m, self.mint[self.d[i].mint], auth, t); self.go(2, ix, "").unwrap();
        let mut d = vec![0, (mode == 1) as u8, mode, 0, 0];
        for n in [300u64, 60, 500, 72_000, if mode == 1 { expiry } else { 0 }, U, 200 * U, 60, 500] { d.extend(n.to_le_bytes()); }
        d.extend([0; 64]);
        let mut a = vec![meta(key, true, true), meta(auth, false, false), meta(self.core, false, false), meta(m, false, false), meta(live, false, false)];
        if mode == 1 { a.push(meta(settle, false, false)); }
        let r = self.send(&[Instruction { program_id: prog, accounts: a, data: d }]);
        (Ew { key, auth, live, settle, prog, mode }, m, r)
    }
    fn ew_crank(&self, e: &Ew, m: Address, kind: u8) -> Instruction { Instruction { program_id: e.prog, accounts: vec![meta(e.key, true, false), meta(m, true, false), meta(e.live, false, false), meta(e.auth, false, false), meta(self.core, false, false)], data: vec![1, kind] } }
    fn ew_settle(&self, e: &Ew, m: Address) -> Instruction { Instruction { program_id: e.prog, accounts: vec![meta(e.key, true, false), meta(m, false, false), meta(e.settle, false, false), meta(self.core, false, false)], data: vec![2, 0] } }
    fn publish(&mut self, f: Address, price: u64, slot: u64) { self.set(f, (10_000_000, feed(price, 1000, slot), Address::new_from_array([7; 32]))); }
}
fn ew_terms(u: Address) -> Terms { Terms { trade_fee_bps: 10, max_move_bps: 80, funding_cfg: pack_funding_cfg(100, 500, 50, 1800), im_bps: 1000, mm_bps: 500, liq_fee_bps: 10, insurance_auth: u, reward_recipient: u, max_staleness: 400, ..Terms::of(u) } }

#[test]
fn record() {
    println!(); let say = |s: String| println!("A record {s}");
    for v in 0..2 {
        let nm = ["old", "new"][v];
        // a market is closed, and a new one is made at the same address
        for (kind, other_dex) in [("adapter", false), ("adapter", true), ("ewma", false), ("ewma settle", false), ("ewma", true), ("ewma settle", true)] {
            let mut l = with(stack(1, Some(v)), || L::new(777));
            l.quiet = true;
            let u5 = l.u[5];
            // the new market gets the same number in another DEX: the DEX that counted further makes the first one
            let next = |l: &L, i: usize| w(&l.get(&l.d[i].dex).1, 72);
            let (i, j) = if next(&l, 0) >= next(&l, 1) { (0usize, 1usize) } else { (1, 0) };
            let is_a = kind == "adapter";
            let (m, crank): (Address, Instruction);
            if is_a { m = l.ad_new(i, v, &terms(75, 100, 200, u5), 100, false, 0, 0); let a = l.orac[&m].clone(); crank = l.ad_crank(&a, m); l.wait(1); assert!(l.ad_price(m, 100 * U)); }
            else {
                let s = l.slot(); let (e, k, r) = l.ew_new(i, v, (kind == "ewma settle") as u8, s + 300, &ew_terms(u5), [376, 416][v]); r.unwrap(); m = k;
                l.wait(1); let s = l.slot(); l.publish(e.live, 100 * U, s); let ix = l.ew_crank(&e, m, 0); l.send(&[ix]).unwrap(); let x = l.get(&m).1; assert_eq!(w(&x, M_MARK), 100 * U); l.st.insert(m, x);
                crank = if kind == "ewma settle" { l.ew_settle(&e, m) } else { l.ew_crank(&e, m, 0) };
            }
            let was = l.get(&m).1;
            let auth = ad(&was, M_ORACLE);
            end(&mut l, i, m);
            assert_eq!(l.get(&m).1.len(), 0);
            let d = if other_dex { j } else { i };
            if other_dex { while next(&l, d) < w(&was, M_ID) { let t = terms(75, 0, 200, u5); let k = l.g.key(); l.set(k, (20_000_000, vec![0; MARKET_SIZE], l.core)); let ix = ix_new_market(l.core, l.d[d].dex, k, l.mint[l.d[d].mint], u5, &t); l.go(2, ix, "").unwrap(); } assert_eq!(next(&l, d), w(&was, M_ID)); }
            l.set(m, (20_000_000, vec![0; MARKET_SIZE], l.core));
            let ix = ix_new_market(l.core, l.d[d].dex, m, l.mint[l.d[d].mint], auth, &terms(75, 0, 200, u5)); l.go(2, ix, "").unwrap();
            let x = l.get(&m).1;
            assert_eq!((w(&x, M_ID) == w(&was, M_ID), ad(&x, M_DEX) == ad(&was, M_DEX)), (other_dex, !other_dex));
            l.wait(100); // the settle oracle has expired by now
            let s = l.slot();
            let f = crank.accounts[2].pubkey;
            if is_a { let a = l.orac[&m].clone(); l.set(a.base, (10_000_000, feed(200 * U, 0, s), a.from)); let ix = l.ad_record(&a, false); l.send(&[ix]).unwrap(); } else { l.publish(f, 150 * U, s); }
            let r = l.send(&[crank.clone()]);
            say(format!("{nm} {kind} | the market is closed, another one at the same address, {} | {}", if other_dex { "another DEX, the same number" } else { "the same DEX, another number" }, code(&r)));
            if v == 1 { assert!(code(&r) == "Custom(110)"); }
            // it never got a price from there: anybody ends it
            if v == 1 { end(&mut l, d, m); }
        }
        // the bytes that Init writes, and each byte of the DEX and of the number wrong, in the record or in the market
        let mut l = with(stack(1, Some(v)), || L::new(778)); l.quiet = true; let u5 = l.u[5];
        let m = l.ad_new(0, v, &terms(75, 100, 200, u5), 100, false, 0, 0); l.wait(1); assert!(l.ad_price(m, 100 * U)); l.wait(2); let s = l.slot();
        let a = l.orac[&m].clone(); l.set(a.base, (10_000_000, feed(100 * U + 5, 0, s), a.from)); let ix = l.ad_record(&a, false); l.send(&[ix]).unwrap();
        let early = l.clone(); let s0 = l.slot(); let mut sets = vec![(a.key, m, l.ad_crank(&a, m), 432usize, "adapter crank")];
        let (e, n, r) = l.ew_new(0, v, 1, s0 + 5, &ew_terms(u5), [376, 416][v]); r.unwrap(); l.wait(1); let s = l.slot(); l.publish(e.live, 100 * U, s); let ix = l.ew_crank(&e, n, 0); l.send(&[ix]).unwrap();
        l.wait(10); let s = l.slot(); l.publish(e.live, 100 * U + 7, s); l.publish(e.settle, 101 * U, s);
        sets.push((e.key, n, l.ew_crank(&e, n, 0), 376, "ewma crank")); sets.push((e.key, n, l.ew_settle(&e, n), 376, "ewma settle"));
        let mut c = l.clone(); { let ix = l.ew_settle(&e, n); c.send(&[ix]).unwrap(); let ix = c.ew_crank(&e, n, 4); sets.push((e.key, n, ix, 376, "ewma settling crank")); }
        let worlds = [early, l.clone(), l.clone(), c];
        for ((rec, mkt, ix, at, name), l) in sets.iter().zip(&worlds) {
            let mut c = l.clone(); let r = c.send(&[ix.clone()]); say(format!("{nm} {name} | as it is | {}, {} units", code(&r), r.as_ref().copied().unwrap_or(0))); assert!(r.is_ok());
            let mut n = BTreeMap::new();
            if v == 1 {
                let (x, y) = (l.get(rec), l.get(mkt));
                assert_eq!((&x.1[*at..at + 32], &x.1[at + 32..at + 40]), (&y.1[M_DEX..M_DEX + 32], &y.1[M_ID..M_ID + 8]));
                for b in 0..40 { for bit in [1u8, 128] { for inmkt in [false, true] {
                    let mut c = l.clone(); let (k, mut z, o) = if inmkt { (*mkt, y.clone(), if b < 32 { M_DEX + b } else { M_ID + b - 32 }) } else { (*rec, x.clone(), at + b) };
                    z.1[o] ^= bit; c.set(k, z); *n.entry(format!("one bit of {} wrong in the {}: {}", if b < 32 { "the DEX" } else { "the number" }, if inmkt { "market" } else { "record" }, code(&c.send(&[ix.clone()])))).or_insert(0) += 1; } } }
                for (what, len, zero) in [("the old length", *at, false), ("the old length and 40 zero bytes", at + 40, true), ("one byte short", at + 39, false), ("one byte long", at + 41, false), ("one word long", at + 48, false), ("empty", 0, false)] {
                    let mut c = l.clone(); let mut z = x.clone(); z.1.resize(len, 0); if zero { z.1[*at..].fill(0); } c.set(*rec, z.clone());
                    let r = c.send(&[ix.clone()]); assert!(r.is_err() && c.get(rec).1 == z.1); *n.entry(format!("a record of {what}: {}", code(&r))).or_insert(0) += 1;
                }
            }
            // wrong owners, wrong marks, wrong programs: copies at another address, and the same address with one thing wrong
            { let mut bad = |what: &str, f: &dyn Fn(&mut L, &mut Instruction)| { let mut c = l.clone(); let mut t = ix.clone(); f(&mut c, &mut t); let r = c.send(&[t]); assert!(r.is_err(), "{name} accepted {what}"); say(format!("{nm} {name} | {what} | {}", code(&r))); };
              bad("the record belongs to another program", &|c, _| { let mut z = c.get(rec); z.2 = c.noop; c.set(*rec, z); });
              // (a settlement would take such a copy, but no chain can hold one: only Init of this program writes a record)
              if name.contains("crank") { bad("a copy of the record at another address", &|c, t| { let z = c.get(rec); let k = c.g.key(); c.set(k, z); t.accounts[0].pubkey = k; }); }
              bad("the record without its mark", &|c, _| { let mut z = c.get(rec); z.1[0] ^= 1; c.set(*rec, z); });
              bad("the market belongs to another program", &|c, _| { let mut z = c.get(mkt); z.2 = c.noop; c.set(*mkt, z); });
              bad("a copy of the market at another address", &|c, t| { let z = c.get(mkt); let k = c.g.key(); c.set(k, z); t.accounts[1].pubkey = k; });
              bad("the market without its mark", &|c, _| { let mut z = c.get(mkt); z.1[0] ^= 1; c.set(*mkt, z); });
              bad("the market one word longer", &|c, _| { let mut z = c.get(mkt); z.1.extend([0; 8]); c.set(*mkt, z); });
              bad("the market one word shorter", &|c, _| { let mut z = c.get(mkt); z.1.truncate(416); c.set(*mkt, z); });
              bad("another Core, the market belongs to it", &|c, t| { let mut z = c.get(mkt); z.2 = c.other; c.set(*mkt, z); for a in &mut t.accounts { if a.pubkey == c.core { a.pubkey = c.other; } } });
              bad("another Core", &|c, t| { for a in &mut t.accounts { if a.pubkey == c.core { a.pubkey = c.other; } } });
              if !name.contains("settle") || name.contains("settling") { bad("the market is not writable", &|_, t| t.accounts[1].is_writable = false); bad("another signing address", &|c, t| { let j = t.accounts.len() - 2; t.accounts[j].pubkey = c.u[0]; }); }
              bad("one account missing", &|_, t| { t.accounts.pop(); }); }
            // an account in two places
            for i in 0..ix.accounts.len() { for j in 0..ix.accounts.len() { if i == j { continue; } let mut c = l.clone(); let mut t = ix.clone(); t.accounts[j].pubkey = t.accounts[i].pubkey; let r = c.send(&[t]); assert!(r.is_err(), "{name} accepted account {i} also as {j}"); *n.entry("an account in two places: refused".to_string()).or_insert(0) += 1; } }
            for (k, c) in n { say(format!("{nm} {name} | {k} | {c} cases")); }
        }
        if v == 1 {
            // the old length in Op 2 of the adapter (record a side), and in Init
            let mut c = l.clone(); let mut z = c.get(&a.key); z.1.truncate(432); c.set(a.key, z); let ix = c.ad_record(&a, false); say(format!("new adapter record side | a record of the old length | {}", code(&c.send(&[ix]))));
            let mut c = l.clone(); let (_, _, r) = c.ew_new(0, 1, 0, 0, &ew_terms(u5), 376); say(format!("new ewma init | an account of the old length | {}", code(&r)));
            let mut b = a.clone(); b.key = l.g.key(); b.auth = Address::find_program_address(&[b"orac", b.key.as_ref()], &b.prog).0; let k = l.g.key(); l.set(k, (20_000_000, vec![0; MARKET_SIZE], l.core)); let ix = ix_new_market(l.core, l.d[0].dex, k, l.mint[0], b.auth, &terms(75, 0, 200, u5)); l.go(2, ix, "").unwrap();
            for len in [432usize, 471, 473, 472] { l.set(b.key, (20_000_000, vec![0; len], b.prog)); let ix = l.ad_init(&b, k, 60, 100, 0, 0); say(format!("new adapter init | an account of {len} bytes | {}", code(&l.send(&[ix])))); }
            let ix = l.ad_init(&b, k, 60, 100, 0, 0); say(format!("new adapter init | a second time | {}", code(&l.send(&[ix]))));
        }
    }
    // the oracle programs are replaced where they are: the records keep their old length
    let mut q = quiet(1, 0, 100 * U, 75, 100, 100, 200, true); let m = q.m;
    q.l.svm.add_program(q.l.orac[&m].prog, &elf(&file("adapter", 1))).unwrap();
    let a = q.l.orac[&m].clone(); q.l.wait(1);
    let mut rows = vec![];
    for (n, ix) in [("record", q.l.ad_record(&a, false)), ("crank", q.l.ad_crank(&a, m)), ("init again", q.l.ad_init(&a, m, 60, 100, 0, 0))] { let r = q.l.send(&[ix]); assert!(r.is_err()); rows.push(format!("{n} {}", code(&r))); }
    q.l.wait(201); let ix = q.l.ix(vec![14], vec![meta(m, true, false)]); q.l.go(14, ix, "").unwrap(); q.l.end_market(0, m).unwrap(); q.l.exit_all();
    println!("A record the new adapter in place of the old one, a market with positions | {} | after its maxStaleness: wound down by anybody, everybody took his money", rows.join(", "));
    // the same for the EWMA oracle, one that is past its expiry
    let mut l = with(stack(1, None), || L::new(779)); l.quiet = true; let u = l.u[5]; let s = l.slot();
    let (e, m, r) = l.ew_new(0, 0, 1, s + 20, &ew_terms(u), 376); r.unwrap(); l.wait(1); let s = l.slot(); l.publish(e.live, 100 * U, s); let ix = l.ew_crank(&e, m, 0); l.send(&[ix]).unwrap(); let x = l.get(&m).1; l.st.insert(m, x);
    let mut p = vec![]; for u in 6..8 { let k = l.new_portfolio(0, u); let ix = l.pay_ix(6, 0, k, 10_000 * U); l.go(6, ix, "").unwrap(); p.push(k); }
    let ix = l.trade_ix(0, p[0], p[1], &[(m, 5 * U, 0, 0, 0)]); l.go(11, ix, "").unwrap();
    l.svm.add_program(e.prog, &elf(&file("ewma", 1))).unwrap(); l.wait(30); let s = l.slot(); l.publish(e.live, 120 * U, s); l.publish(e.settle, 120 * U, s);
    let mut rows = vec![]; for (n, ix) in [("crank", l.ew_crank(&e, m, 0)), ("settle", l.ew_settle(&e, m))] { let r = l.send(&[ix]); assert!(r.is_err()); rows.push(format!("{n} {}", code(&r))); }
    let n = w(&l.data(&m), M_STALE); l.wait(n); let ix = l.ix(vec![14], vec![meta(m, true, false)]); l.go(14, ix, "").unwrap(); l.end_market(0, m).unwrap(); let left = [p[0], p[1]].map(|k| w(&l.get(&k).1, P_CAP)); l.exit_all();
    println!("A record the new ewma in place of the old one, a market with positions at 100 dollars, settle feed at 120 | {} | after its maxStaleness: wound down by anybody at the last mark, not at the settle price: {left:?} of 10000000000 each, less the trading fee", rows.join(", "));
}

/// The EWMA oracle, old and new, on the same prices: the same answers, the same market, the same record (the new one has 40 bytes more).
#[test]
fn ewma() {
    par(|g| {
        let seed = g.next();
        let mode = g.p(50) as u8;
        let mut ls = vec![];
        for v in 0..2 { let mut l = with(stack(1, None), || L::new(seed)); l.quiet = true; let u = l.u[5]; let s = l.slot(); let (e, m, r) = l.ew_new(0, v, mode, s + 200, &ew_terms(u), [376, 416][v]); r.unwrap(); let mut p = vec![]; for u in 6..8 { let k = l.new_portfolio(0, u); let ix = l.pay_ix(6, 0, k, 10_000 * U); l.go(6, ix, "").unwrap(); p.push(k); } ls.push((l, e, m, p)); }
        let mut price = 100 * U;
        for step in 0..env("L_STEPS", 300) {
            let (n, up, by, dead, what) = (g.of(&[0u64, 1, 1, 2, 5, 30, 90]), g.p(50), g.range(0, price / 60), g.p(15), g.n(12));
            price = if up { price + by } else { price - by }.clamp(U, 190 * U);
            let zero = g.p(1);
            let mut out = vec![];
            for (l, e, m, p) in &mut ls {
                l.wait(n); let s = l.slot(); if !dead { l.publish(e.live, if zero { 0 } else { price }, s); l.publish(e.settle, price, s); }
                let state = l.get(&e.key).1[4];
                let (name, r) = match what {
                    0 if e.mode == 1 => { let ix = l.ew_settle(e, *m); ("settle", l.send(&[ix])) }
                    1 | 2 => { let mk = w(&l.data(m), M_MARK); if mk == 0 { continue; } let ix = l.trade_ix(0, p[(what - 1)], p[(2 - what)], &[(*m, U, mk + mk / 300 * (step % 3), 0, 0)]); ("trade", l.go(11, ix, "")) }
                    _ => { let ix = l.ew_crank(e, *m, if state == 1 { 4 } else { 0 }); (if state == 1 { "settling crank" } else { "crank" }, l.send(&[ix])) }
                };
                let x = l.get(m).1; l.st.insert(*m, x.clone()); l.books(0);
                out.push((name, code(&r), x, l.get(&e.key).1[..376].to_vec(), r.unwrap_or(0)));
            }
            if out.is_empty() { continue; }
            let (a, b) = (&out[0], &out[1]);
            if (a.0, &a.1, &a.2, &a.3) != (b.0, &b.1, &b.2, &b.3) { println!("A EWMA BAD step {step} {} {} {}", a.0, a.1, b.1); panic!("EWMA BAD"); }
            count(format!("ewma {}: {}", a.0, a.1), 1);
            if a.4 > 0 && a.0 != "trade" { count(format!("ewma units {}: new - old {:+}", a.0, b.4 as i64 - a.4 as i64), 1); most(format!("ewma units {}: most, old", a.0), a.4); most(format!("ewma units {}: most, new", a.0), b.4); }
        }
        for (l, ..) in &ls { l.exit_all(); }
    });
    print();
}

/// Compute units: the same prices in the old pair and in the new pair.
#[test]
fn units() {
    println!();
    let mut t: BTreeMap<String, Vec<u64>> = BTreeMap::new();
    for v in 0..2 {
        let s = |t: &mut BTreeMap<String, Vec<u64>>, k: &str, r: Sent1| t.entry(k.to_string()).or_default().push(r.unwrap());
        for (open, name) in [(false, "no position"), (true, "positions, funding")] {
            let mut q = quiet(v, v, 100 * U, 75, 100, 100, 200, open); let m = q.m; let a = q.l.orac[&m].clone();
            q.l.wait(2); let now = q.l.slot(); q.l.set(a.base, (10_000_000, feed(100 * U + 100, 0, now), a.from));
            let ix = q.l.ad_record(&a, false); let r = q.l.send(&[ix]); s(&mut t, &format!("adapter record, {name}"), r);
            let ix = q.l.ad_crank(&a, m); let r = q.l.send(&[ix]); s(&mut t, &format!("adapter crank with Core inside, {name}"), r);
            q.l.wait(2); let f = if open { [1, 10_000][v] } else { 0 };
            let mut c = q.l.clone(); let ix = c.price_ix(m, 100 * U + 200, 0, 0); let r = c.send(&[ix]); s(&mut t, &format!("Core price alone, funding 0, {name}"), r);
            if open { let ix = q.l.price_ix(m, 100 * U + 200, 1, f); let r = q.l.send(&[ix]); s(&mut t, "Core price alone, funding above 0, positions", r); }
        }
        let mut l = with(stack(1, Some(v)), || L::new(777)); l.quiet = true; let u = l.u[5];
        let prog = l.ad_prog(v); let a = Ad { ver: v, prog, key: l.g.key(), auth: Address::default(), base: l.g.key(), quote: None, from: l.u[1], fund: 5, smooth: false }; let a = Ad { auth: Address::find_program_address(&[b"orac", a.key.as_ref()], &prog).0, ..a };
        let k = l.g.key(); l.set(k, (20_000_000, vec![0; MARKET_SIZE], l.core)); l.set(a.key, (20_000_000, vec![0; [432, 472][v]], prog)); l.set(a.base, (10_000_000, feed(U, 0, 1), a.from));
        let ix = ix_new_market(l.core, l.d[0].dex, k, l.mint[0], a.auth, &terms(75, 0, 200, u)); l.go(2, ix, "").unwrap(); let ix = l.ad_init(&a, k, 60, 100, 0, 0); let r = l.send(&[ix]); s(&mut t, "adapter init", r);
        let now = l.slot(); let (_, _, r) = l.ew_new(0, v, 1, now + 100, &ew_terms(u), [376, 416][v]); s(&mut t, "ewma init", r);
    }
    for (k, x) in t { println!("A units {k}: {} -> {} ({:+})", x[0], x[1], x[1] as i64 - x[0] as i64); }
}

/// A price account in each of the four formats, mostly good.
fn price_account(g: &mut G, kind: u8, price: u64, slot: u64, time: i64) -> Vec<u8> {
    let old = if g.p(80) { 0 } else { g.of(&[1u64, 5, 59, 60, 61, 1000]) };
    let conf = if g.p(80) { price / 1000 } else { g.of(&[0, price / 100, price / 100 + 1, price / 20, price, u64::MAX]) };
    let mut d = match kind {
        0 => feed(price, conf, slot.saturating_sub(old)),
        1 => { let e = -(g.n(4) as i32) - 6; let m = 10u64.pow((-e - 6) as u32); let mut d = vec![0u8; 133]; d[..8].copy_from_slice(&0xCDF47E9D6323F122u64.to_le_bytes()); d[40] = 1; d[41..73].fill(0x28); put(&mut d, 73, price * m); put(&mut d, 81, conf.saturating_mul(m)); d[89..93].copy_from_slice(&e.to_le_bytes()); put(&mut d, 93, (time - old as i64 + if g.p(5) { 31 } else { 0 }) as u64); put(&mut d, 125, slot.saturating_sub(old)); d }
        2 => { let (n, at, dec) = (g.range(1, 6) as u32, 0u32, g.range(6, 9) as u8); let at = if n > 1 { g.n(n as usize) as u32 } else { at }; let mut d = vec![0u8; 200 + 48 * n as usize]; d[..8].copy_from_slice(&0x754981804245B360u64.to_le_bytes()); d[8] = 2; d[138] = dec; d[143..147].copy_from_slice(&(slot as u32).to_le_bytes()); d[148..152].copy_from_slice(&n.to_le_bytes()); d[152..156].copy_from_slice(&at.to_le_bytes()); let o = 200 + 48 * ((at + n - 1) % n) as usize; put(&mut d, o, slot.saturating_sub(old)); put(&mut d, o + 16, price * 10u64.pow(dec as u32 - 6)); d }
        _ => { let mut d = vec![0u8; 2392]; d[..8].copy_from_slice(&0x28DBD70AC46C1BC4u64.to_le_bytes()); d[2264..2280].copy_from_slice(&(price as i128 * 1_000_000_000_000).to_le_bytes()); d[2280..2296].copy_from_slice(&((conf.min(1 << 50)) as i128 * 1_000_000_000_000).to_le_bytes()); d[2360] = g.of(&[1u8, 1, 1, 3, 0]); put(&mut d, 2368, slot.saturating_sub(old)); d }
    };
    if g.p(8) { let n = d.len(); let b = g.n(n); d[b] ^= 1 << g.n(8); }
    d
}
/// Every feed format: adapter (record a side, crank) and EWMA oracle (crank, settle), old against new; and the DEX and the number in each copy of the check.
#[test]
fn formats() {
    par(|g| {
        let seed = g.next();
        let (kind, qkind, quote, mode) = (g.n(4) as u8, g.n(4) as u8, g.p(40), g.p(50) as u8);
        let (alpha, hyb, dev, fund) = (g.of(&[0u64, 500, 10_000]), g.p(30) as u8, g.of(&[0u64, 100]), 0u64); // funding: the two units are compared elsewhere
        let dev = if alpha > 0 || hyb > 0 { dev } else { 0 };
        let owner = Address::new_from_array([7; 32]);
        let mut price = 100 * U;
        let mut ls = vec![];
        let keys: Vec<Address> = (0..8).map(|_| g.key()).collect();
        let first: Vec<Vec<u8>> = [kind, qkind].iter().map(|k| price_account(&mut G(1), *k, price, 1000, 1_760_000_000)).collect();
        for v in 0..2 {
            let mut l = with(stack(1, None), || L::new(seed)); l.quiet = true; let u = l.u[5];
            let ap = l.ad_prog(v);
            let ep = Address::new_from_array([0xE0; 32]); l.svm.add_program(ep, &elf(&file("ewma", v))).unwrap();
            let auth = [Address::find_program_address(&[b"orac", keys[0].as_ref()], &ap).0, Address::find_program_address(&[b"ewma", keys[1].as_ref()], &ep).0];
            for i in 0..2 { l.set(keys[2 + i], (20_000_000, vec![0; MARKET_SIZE], l.core)); let ix = ix_new_market(l.core, l.d[0].dex, keys[2 + i], l.mint[0], auth[i], &ew_terms(u)); l.go(2, ix, "").unwrap(); l.set(keys[4 + i], (10_000_000, first[i].clone(), owner)); }
            l.set(keys[0], (20_000_000, vec![0; [432, 472][v]], ap)); l.set(keys[1], (20_000_000, vec![0; [376, 416][v]], ep));
            let mut d = vec![0u8; 109]; d[1] = quote as u8; d[2] = kind; d[3] = if quote { qkind } else { 0 }; put(&mut d, 4, 60); put(&mut d, 12, 100); put(&mut d, 20, fund);
            if kind == 1 { d[28..60].fill(0x28); } if quote && qkind == 1 { d[60..92].fill(0x28); } d[92] = hyb; put(&mut d, 93, alpha); put(&mut d, 101, dev);
            let mut a = vec![meta(keys[0], true, true), meta(auth[0], false, false), meta(l.core, false, false), meta(keys[2], false, false), meta(keys[4], false, false)]; if quote { a.push(meta(keys[5], false, false)); }
            let i1 = Instruction { program_id: ap, accounts: a, data: d };
            let mut d = vec![0, (mode == 1) as u8, mode, kind, qkind];
            for n in [300u64, 60, 500, 72_000, if mode == 1 { 1100 } else { 0 }, U, 200 * U, 60, 500] { d.extend(n.to_le_bytes()); }
            d.extend([if kind == 1 { 0x28u8 } else { 0 }; 32]); d.extend([if qkind == 1 && mode == 1 { 0x28u8 } else { 0 }; 32]);
            if mode == 0 { d[4] = 0; }
            let mut a = vec![meta(keys[1], true, true), meta(auth[1], false, false), meta(l.core, false, false), meta(keys[3], false, false), meta(keys[4], false, false)]; if mode == 1 { a.push(meta(keys[5], false, false)); }
            let i2 = Instruction { program_id: ep, accounts: a, data: d };
            let r1 = l.send(&[i1]); if let Err(e) = &r1 { panic!("adapter init kind {kind} quote {quote} {qkind}: {e}"); }
            let r2 = l.send(&[i2]); if let Err(e) = &r2 { panic!("ewma init kind {kind} mode {mode} {qkind}: {e}"); }
            let mut p = vec![]; for u in 6..8 { let k = l.new_portfolio(0, u); let ix = l.pay_ix(6, 0, k, 10_000 * U); l.go(6, ix, "").unwrap(); p.push(k); }
            ls.push((l, ap, ep, auth, p));
        }
        let mut time = 1_760_000_000i64;
        let start = ls[0].0.slot(); let mut now = start;
        for _ in 0..env("L_STEPS", 200) {
            let n = g.of(&[1u64, 1, 2, 3, 20]); now += n; time += g.range(0, n) as i64;
            let by = g.range(0, price / 100); price = if g.p(50) { price + by } else { price - by }.clamp(U, 190 * U);
            let a = price_account(g, kind, price, now, time); let bp = if quote && g.p(50) { U } else { price }; let b = price_account(g, qkind, bp, now, time);
            let what = g.n(5);
            let dirty = g.p(10); let (bit, inmkt) = (g.n(320), g.p(50));
            let mut out: Vec<Vec<(String, String, Vec<u8>)>> = vec![];
            for (v, (l, ap, ep, auth, p)) in ls.iter_mut().enumerate() {
                l.wait(n); let mut c = l.svm.get_sysvar::<Clock>(); c.unix_timestamp = time; l.svm.set_sysvar(&c);
                l.set(keys[4], (10_000_000, a.clone(), owner)); l.set(keys[5], (10_000_000, b.clone(), owner));
                let core = l.core;
                let state = l.get(&keys[1]).1[4];
                let mut t: Vec<(String, Instruction, usize)> = vec![];
                if what < 2 { for k in 0..2 { let m = keys[2 + k]; let mk = w(&l.get(&m).1, M_MARK); if mk > 0 { let ix = l.trade_ix(0, p[what], p[1 - what], &[(m, U, 0, 0, 0)]); t.push(("trade".into(), ix, 9)); } } }
                let rec = |q: bool| Instruction { program_id: *ap, accounts: vec![meta(keys[0], true, false), meta(if q { keys[5] } else { keys[4] }, false, false)], data: vec![2, if q { 4 + qkind } else { kind }] };
                t.push((format!("adapter record, format {kind}"), rec(false), 9));
                if quote { t.push((format!("adapter record of the quote, format {qkind}"), rec(true), 9)); }
                t.push(("adapter crank".into(), Instruction { program_id: *ap, accounts: vec![meta(keys[0], false, false), meta(keys[2], true, false), meta(auth[0], false, false), meta(core, false, false)], data: vec![1] }, 0));
                if mode == 1 { t.push((format!("ewma settle, format {qkind}"), Instruction { program_id: *ep, accounts: vec![meta(keys[1], true, false), meta(keys[3], false, false), meta(keys[5], false, false), meta(core, false, false)], data: vec![2, qkind] }, 1)); }
                let ck = if state == 1 { 4 } else { kind };
                t.push((format!("ewma crank, format {ck}"), Instruction { program_id: *ep, accounts: vec![meta(keys[1], true, false), meta(keys[3], true, false), meta(keys[4], false, false), meta(auth[1], false, false), meta(core, false, false)], data: vec![1, ck] }, 1));
                let mut o = vec![];
                for (name, ix, which) in t {
                    // one bit of the DEX or of the number wrong: refused by the new file with 110, and by the first check that a good call passes
                    if (dirty || name.contains("settle")) && which < 2 && v == 1 {
                        let mut c = l.svm.clone(); let r0 = c.send_transaction(Transaction::new_unsigned(Message::new(&[ix.clone()], Some(&l.pay)))).is_ok();
                        if r0 { let mut c = l.clone(); let k = if inmkt { keys[2 + which] } else { keys[which] }; let mut z = c.get(&k); let o = if inmkt { if bit < 256 { M_DEX + bit / 8 } else { M_ID + (bit - 256) / 8 } } else { [432, 376][which] + bit / 8 }; z.1[o] ^= 1 << (bit % 8); c.set(k, z); let r = c.send(&[ix.clone()]); if code(&r) != "Custom(110)" { println!("A FORMATS BAD {name} bit {bit}: {}", code(&r)); panic!("FORMATS BAD"); } count(format!("formats {name}: a wrong bit of the DEX or the number: refused with 110"), 1); }
                    }
                    let r = if name == "trade" { l.go(11, ix, "") } else { l.send(&[ix]) };
                    for k in 0..2 { let x = l.get(&keys[2 + k]).1; l.st.insert(keys[2 + k], x); }
                    if v == 1 && name != "trade" { count(format!("formats {name}: {}", code(&r)), 1); }
                    let mut st = l.get(&keys[0]).1[..432].to_vec(); st.extend(&l.get(&keys[1]).1[..376]); let mut x = l.get(&keys[3]).1; x.extend(l.get(&keys[2]).1); st.extend(x);
                    if v == 1 { assert_eq!((l.get(&keys[0]).1[432..464].to_vec(), l.get(&keys[1]).1[376..408].to_vec()), (l.d[0].dex.as_ref().to_vec(), l.d[0].dex.as_ref().to_vec())); }
                    o.push((name, code(&r), st));
                }
                l.books(0);
                out.push(o);
            }
            // ce7c2e3: a wrong quote can take the price of the empty market very low, and then the step rounds to 0. The two worlds part here
            let low = { let l = &ls[1].0; let x = l.get(&keys[2]).1; !nobody_in(&x) && allowed(&x, l.slot()) == 0 };
            if out[0].iter().zip(&out[1]).any(|(x, y)| x.0 == "adapter crank" && x.1 == "ok" && y.1 == "Custom(104)") && low { count("formats adapter crank: old ok, new 104, the step rounds to 0 (end of this world)".into(), 1); break; }
            for (x, y) in out[0].iter().zip(&out[1]) { if x != y { println!("A FORMATS BAD old against new: {} {} / {}", x.0, x.1, y.1); panic!("FORMATS BAD"); } }
        }
        for (l, ..) in &ls { l.exit_all(); }
    });
    print();
}

/// What a crank should move the market to: the audit page's `target`, on the record as it is.
fn target_model(r: &[u8], m: &[u8], slot: u64, time: u64) -> Option<u64> {
    let live = |o: usize, pyth: bool| {
        let (lv, p, c, t, at) = (w(r, o + 8), w(r, o + 24), w(r, o + 32), w(r, o + 40), w(r, o + 48));
        let age = w(r, 104);
        let fresh = if pyth { if t > time { t - time <= 30 } else { time - t <= age } } else { slot >= t && slot - t <= age };
        at == slot && lv != 0 && fresh && p != 0 && p <= 1_000_000 * U && w(r, 112) <= 10_000 && c as u128 <= p as u128 * w(r, 112) as u128 / 10_000
    };
    let (flags, avg, moved) = (r[7], w(r, 296), w(r, 312));
    let b = if flags & 8 != 0 { if w(r, 368) != slot || avg == 0 || slot < moved || slot - moved > w(m, M_STALE) { return None; } avg }
        else { if !live(320, r[5] == 1) { return None; } if w(r, 288) != 0 { avg } else { w(r, 344) } };
    if b == 0 || b > 1_000_000 * U { return None; }
    if flags & 1 == 0 { return Some(b); }
    if !live(376, r[6] == 1) { return None; }
    let x = b as u128 * 1_000_000 / w(r, 400) as u128;
    (x > 0 && x <= 1_000_000 * U as u128).then_some(x as u64)
}
/// One crank on records and markets with numbers of every kind, old with old and new with new, each against the models.
#[test]
fn odd() {
    par(|g| {
        let mut qs: Vec<Q> = (0..2).map(|v| quiet(v, v, 100 * U, 75, 100, 100, 200, true)).collect();
        for q in &mut qs { q.l.wait(2_000_000); }
        for _ in 0..env("L_STEPS", 20_000) {
            let slot = qs[0].l.slot(); let time = g.of(&[1_760_000_000u64, 1_000, 0]);
            let mut words: Vec<(bool, usize, u64)> = vec![]; // (in the market, offset, value)
            let mark = match g.n(8) { 0 => 0, 1 => g.range(1, 20_000), 2 => 1_000_000 * U - g.range(0, 3), _ => g.range(1, 1_000_000 * U) >> g.n(30) };
            let bps = g.of(&[1u64, 2, 3, 75, 1300, 1500]);
            let dt = g.of(&[0u64, 1, 1, 1, 2, 2, 100, 5_000, 719_999, 720_001, 1_512_000]);
            let mut mw = vec![(M_K, 1 << 62), (M_K + 8, 1 << 62), (M_MARK, mark), (240, bps), (M_LAST, slot - dt), (272, if g.p(15) { 0 } else { (g.of(&[1u64, 10, 100, 1000])) << 32 }), (M_STALE, g.of(&[1u64, 200, 1_512_000]))];
            let none = g.p(15); for o in [M_OI, M_OI + 8, M_RAW, M_RAW + 8] { mw.push((o, if none || g.p(20) { 0 } else { g.range(1, 1 << 40) })); }
            if !none && g.p(20) { let one = g.of(&[M_OI, M_OI + 8, M_RAW, M_RAW + 8]); for x in &mut mw { if x.0 == M_OI || x.0 == M_OI + 8 || x.0 == M_RAW || x.0 == M_RAW + 8 { x.1 = (x.0 == one) as u64; } } }
            words.extend(mw.into_iter().map(|(o, v)| (true, o, v)));
            let flags = g.of(&[0u8, 0, 0, 1, 8, 9]); let kinds = [g.n(4) as u8, g.n(4) as u8];
            let all = (mark as u128 * if dt == 1 && bps > 1 { bps / 2 } else { bps } as u128 / 10_000) as u64;
            let by = match g.n(8) { 0 | 1 => 0, 2 => all, 3 => all + 1, 4 => 1, 5 => all.saturating_sub(1), _ => g.range(0, 2 * all) };
            let near = if g.p(50) { mark + by } else { mark.saturating_sub(by) };
            let near = if g.p(4) { g.of(&[0, 1, 9_999, 10_000, 1_000_000 * U, 1_000_000 * U + 1, u64::MAX]) } else { near };
            let (age, conf) = (g.of(&[1u64, 60, 9_000]), g.of(&[0u64, 100, 100, 10_000]));
            let maxconf = if g.p(2) { 10_001 } else { conf };
            words.extend([(false, 104, age), (false, 112, maxconf), (false, 120, g.of(&[0u64, 1, 100, 10_000])), (false, 288, g.of(&[0u64, 0, 0, 500])), (false, 296, if g.p(5) { 0 } else { near }), (false, 312, slot - g.of(&[0u64, 1, 200, 201]) + if g.p(2) { 1 } else { 0 })]);
            for (i, o) in [320usize, 376].into_iter().enumerate() {
                let p = if i == 0 { near } else { g.of(&[U, U, U, 1, 2 * U, 1_000_000 * U]) };
                let lim = (p as u128 * maxconf as u128 / 10_000).min(u64::MAX as u128 - 1) as u64;
                let c = match g.n(12) { 0 => lim, 1 => lim + 1, _ => 0 };
                let base = if kinds[i] == 1 { time } else { slot };
                let t = match g.n(16) { 0 => base.saturating_sub(age), 1 => base.saturating_sub(age + 1), 2 => base + 30, 3 => base + 31, 4 => base + 1, 5 => u64::MAX, _ => base };
                words.extend([(false, o + 8, if g.p(4) { 0 } else { 1 }), (false, o + 24, p), (false, o + 32, c), (false, o + 40, t), (false, o + 48, if g.p(4) { slot - 1 } else { slot })]);
            }
            let mut res = vec![];
            for (v, q) in qs.iter_mut().enumerate() {
                let a = q.l.orac[&q.m].clone();
                let (r0, m0) = (q.l.get(&a.key), q.l.get(&q.m));
                let (mut r, mut m) = (r0.clone(), m0.clone());
                r.1[5] = kinds[0]; r.1[6] = kinds[1]; r.1[7] = flags;
                for (inm, o, x) in &words { put(if *inm { &mut m.1 } else { &mut r.1 }, *o, *x); }
                q.l.set(a.key, r.clone()); q.l.set(q.m, m.clone());
                let mut c = q.l.svm.get_sysvar::<Clock>(); c.unix_timestamp = time as i64; q.l.svm.set_sysvar(&c);
                let t = target_model(&r.1, &m.1, slot, time);
                let plan = t.and_then(|t| step_model(v, &m.1, t, w(&r.1, 120), slot));
                let want = plan.and_then(|(p, s, f)| price_model(&m.1, slot, p, s, f, q.l.fu));
                let ix = q.l.ad_crank(&a, q.m); let got = q.l.send(&[ix]);
                let n = q.l.get(&q.m).1;
                if got.is_ok() != want.is_some() || n != *want.as_ref().unwrap_or(&m.1) { println!("A ODD BAD version {v} flags {flags} kinds {kinds:?} words {words:?} target {t:?} plan {plan:?} got {got:?}"); panic!("ODD BAD"); }
                count(format!("odd {}: {}", ["old", "new"][v], if t.is_none() { "no usable price, refused" } else if plan.is_none() { "no step, refused" } else if want.is_none() { let big = w(&m.1, M_OI).max(w(&m.1, M_OI + 8)) as u128 * plan.unwrap().0 as u128 > 100_000_000_000_000_000 * 1_000_000; if dt == 0 { "refused by Core, same slot" } else if big { "refused by Core, market worth more than its limit" } else if (0..2).any(|s| w(&m.1, M_OI + 8 * s) > w(&m.1, M_RAW + 8 * s)) { "refused by Core, more contracts than units on a side (hand-made)" } else { panic!("ODD BAD Core refuses a planned price: {plan:?} dt {dt} mark {mark} bps {bps} index {} {}", w(&m.1, M_K), w(&m.1, M_K + 8)) } } else if plan.unwrap().2 > 0 { "ok, funding" } else { "ok, no funding" }), 1);
                res.push((got.is_ok(), n[M_MARK..M_MARK + 16].to_vec()));
            }
            if res[0] != res[1] { count("odd: old ok, new refused, the step rounds to 0".into(), 1); if !(res[0].0 && !res[1].0 && all == 0 && !none) { panic!("ODD BAD parts"); } }
        }
    });
    print();
}
