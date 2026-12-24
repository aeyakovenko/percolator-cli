//! The insurance program with the real Core: OLD (4d4cded) and NEW (b66c189, #431). NEW runs in the world; before each
//! call to the insurance program the world is copied with OLD at the same address, and the copy gets the same call. Both
//! answers are compared with each other and with a model written from Percolator/Insurance/Audit.
//! Losses, loans and the end of a market are made by calls to Core. Only the tests named "written" write numbers.
use super::*;
use crate::incentives_kit::*;
use crate::new_market::*;
use crate::world::*;
use std::collections::BTreeMap;
use std::sync::Mutex;

// ---- counting ----
static T: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
fn count(k: impl Into<String>) { *T.lock().unwrap_or_else(|e| e.into_inner()).entry(k.into()).or_default() += 1; }
fn bad(k: &str, what: String) {
    let mut t = T.lock().unwrap_or_else(|e| e.into_inner());
    let n = t.entry(format!("BAD {k}")).or_default();
    *n += 1;
    if *n <= 3 { println!("\nA BAD {k}: {what}"); }
}
fn finish(name: &str) {
    let t = std::mem::take(&mut *T.lock().unwrap_or_else(|e| e.into_inner()));
    println!();
    for (k, n) in &t { println!("A {name} | {n} | {k}"); }
    let wrong: u64 = t.iter().filter(|(k, _)| k.starts_with("BAD")).map(|x| x.1).sum();
    println!("A {name} | wrong: {wrong}");
    assert_eq!(wrong, 0);
}
fn env(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }
#[derive(Clone)]
struct G(u64);
impl G {
    fn n(&mut self, m: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        (z ^ (z >> 31)) % m.max(1)
    }
    fn p(&mut self, c: u64) -> bool { self.n(100) < c }
    fn of<A: Clone>(&mut self, v: &[A]) -> A { v[self.n(v.len() as u64) as usize].clone() }
    /// Any size from 1 to 10^most, small ones as often as large ones.
    fn size(&mut self, most: u32) -> u64 { let e = self.n(most as u64) as u32; 10u64.pow(e) + self.n(9 * 10u64.pow(e)) }
}
fn threads(f: impl Fn(u64) + Sync) {
    let (t, seed) = (env("L_T", 3), env("L_SEED", 1));
    std::thread::scope(|s| { for i in 0..t { let f = &f; s.spawn(move || f(seed * 1000 + i)); } });
}
fn wd(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }
fn sw(d: &mut [u8], o: usize, v: u64) { d[o..o + 8].copy_from_slice(&v.to_le_bytes()); }

// ---- the program and its calls ----
const OLD: usize = 0;
const NEW: usize = 1;
fn code(v: usize) -> Vec<u8> { elf(&if v == OLD { "ins-old.so".into() } else { std::env::var("INS_NEW").unwrap_or("ins-new.so".into()) }) }
const INS: Address = Address::new_from_array([0x69; 32]);
const TOTAL: usize = 16;
const SHARES: usize = 8;
const LAST: usize = 80;
const PEND: usize = 88;
const UNLOCK: usize = 96;
const CAP: usize = 112;
const CLOSED: &str = "Custom(508)";
const PAY_BUFFER: u8 = 24;

struct P { w: World, kind: u8, cool: u64, wait: u64, mkt: Address, pool: Address, /** what the last loss brought to its traders together */ brought: i64 }
struct H { kp: Keypair, tok: Address, rec: Keypair }
fn read(k: Address) -> AccountMeta { AccountMeta::new_readonly(k, false) }
fn write(k: Address) -> AccountMeta { AccountMeta::new(k, false) }
/// The same world once more, with the insurance program `v`.
fn twin(p: &P, v: usize) -> P {
    let w = &p.w;
    let mut s = w.svm.clone();
    s.add_program(INS, &code(v)).unwrap();
    P { w: World { svm: s, core: w.core, payer: w.payer.insecure_clone(), admin: w.admin.insecure_clone(), mint: w.mint, dex: w.dex, vault: w.vault, markets: w.markets.clone(), portfolios: w.portfolios.clone(), used: vec![], inner: vec![] }, kind: p.kind, cool: p.cool, wait: p.wait, mkt: p.mkt, pool: p.pool, brought: p.brought }
}
fn mix(op: u8, numbers: &[u64], accounts: Vec<AccountMeta>) -> Instruction {
    Instruction { program_id: INS, accounts, data: [vec![op], numbers.iter().flat_map(|n| n.to_le_bytes()).collect()].concat() }
}
impl P {
    fn new(kind: u8, cool: u64, wait: u64) -> P {
        let mut w = World::new();
        w.svm.add_program(INS, &code(NEW)).unwrap();
        let key = create_prog_acc_kp(&mut w.svm, &w.core, size("Market"));
        let mkt = key.pubkey();
        let seeds: [&[u8]; 4] = [if kind == 0 { b"insp" } else { b"bufp" }, mkt.as_ref(), &cool.to_le_bytes(), &wait.to_le_bytes()];
        let pool = Address::find_program_address(&seeds, &INS).0;
        let mut terms = Terms { max_front_bps: 10_000, ..w.terms() };
        if kind == 0 { terms.insurance_auth = pool } else { terms.buffer_auth = pool }
        w.send(ix_new_market(w.core, w.dex, mkt, w.mint, w.admin.pubkey(), &terms), &[&key]).unwrap();
        w.markets.push(mkt);
        w.wait(1);
        w.price(mkt, PRICE);
        let init = mix(if kind == 0 { 0 } else { 7 }, &[cool, wait], vec![write(pool), AccountMeta::new(w.payer.pubkey(), true), read(mkt), read(w.dex), read(w.mint), read(w.core), read(SYSTEM_PROGRAM_ID)]);
        w.send(init, &[]).unwrap();
        P { w, kind, cool, wait, mkt, pool, brought: 0 }
    }
    fn holder(&mut self, money: u64) -> H {
        let kp = Keypair::new();
        self.w.svm.airdrop(&kp.pubkey(), 1_000_000_000).unwrap();
        let tok = create_tok_acc(&mut self.w.svm, &self.w.mint, &kp.pubkey(), money);
        H { kp, tok, rec: create_prog_acc_kp(&mut self.w.svm, &INS, 128) }
    }
    fn m(&self, name: &str) -> u64 { self.w.of_market(self.mkt, name) }
    fn cash(&self) -> u64 { self.m(if self.kind == 0 { "insurance" } else { "buffer" }) }
    fn total(&self) -> u64 { wd(&self.w.data(self.pool), TOTAL) }
    /// Shares, last deposit, request, end of the waiting time, limit: zeros without a receipt.
    fn r(&self, h: &H) -> [u64; 5] {
        let d = self.w.svm.get_account(&h.rec.pubkey()).map(|a| a.data).unwrap_or_default();
        if d.len() != 128 { return [0; 5]; }
        [SHARES, LAST, PEND, UNLOCK, CAP].map(|o| wd(&d, o))
    }
    fn shares(&self, h: &H) -> u64 { self.r(h)[0] }
    fn has(&self, h: &H) -> u64 { token_amount(&self.w.svm, &h.tok) }
    fn closed(&self) -> bool { self.total() / 1000 > self.cash() }
    /// The state in which one deposit is taken although a share is worth less than a thousandth of a unit.
    fn window(&self) -> bool { !self.closed() && self.total() as u128 > 1000 * self.cash() as u128 }
    fn dep(&self, h: &H, amount: u64, least: u64) -> Instruction {
        let w = &self.w;
        mix(1, &[amount, least], vec![write(self.pool), AccountMeta::new(h.rec.pubkey(), true), AccountMeta::new_readonly(h.kp.pubkey(), true), write(w.dex), write(self.mkt), write(h.tok), read(w.mint), write(w.vault), read(TOKEN_PROGRAM_ID), read(w.core)])
    }
    fn wdr(&self, h: &H, shares: u64, least: u64) -> Instruction {
        let w = &self.w;
        mix(if self.kind == 0 { 2 } else { 8 }, &[shares, least], vec![write(self.pool), write(h.rec.pubkey()), AccountMeta::new_readonly(h.kp.pubkey(), true), read(w.dex), write(self.mkt), write(h.tok), read(w.mint), write(w.vault), read(TOKEN_PROGRAM_ID), read(w.core)])
    }
    fn close(&self, h: &H) -> Instruction { mix(3, &[], vec![write(h.rec.pubkey()), AccountMeta::new(h.kp.pubkey(), true)]) }
    fn req(&self, h: &H, shares: u64) -> Instruction { mix(4, &[shares], vec![read(self.pool), write(h.rec.pubkey()), AccountMeta::new_readonly(h.kp.pubkey(), true), read(self.mkt)]) }
    fn cancel(&self, h: &H) -> Instruction { mix(5, &[], vec![write(h.rec.pubkey()), AccountMeta::new_readonly(h.kp.pubkey(), true)]) }
    fn forfeit(&self, h: &H) -> Instruction { mix(6, &[], vec![write(self.pool), write(h.rec.pubkey()), AccountMeta::new_readonly(h.kp.pubkey(), true), read(self.mkt)]) }
    /// Deposit without a least amount; the receipt and the holder sign.
    fn put(&mut self, h: &H, amount: u64) -> R { let ix = self.dep(h, amount, 0); self.call(&[ix], &[&h.rec, &h.kp], None) }
    fn sign(&mut self, h: &H, ix: Instruction) -> R { self.call(&[ix], &[&h.kp], None) }
    /// Takes everything out by whatever way is open. The waiting times pass. Returns the ways.
    fn out(&mut self, h: &H) -> String {
        let mut way = String::new();
        for _ in 0..6 {
            let [s, last, pend, unlock, cap] = self.r(h);
            if s == 0 { let ix = self.close(h); let r = self.sign(h, ix); return if r.ok() { way + "close" } else { format!("STUCK {way} close {}", r.say()) }; }
            let (t, c, lent) = (self.total() as u128, self.cash() as u128, if self.kind == 0 { self.m("insFronted") as u128 } else { 0 });
            let (ix, name) = if s as u128 * (c + lent) / t == 0 { (self.forfeit(h), "forfeit ") }
                else if self.wait != 0 && pend == 0 { (self.req(h, s), "request ") }
                else {
                    let now = get_slot(&self.w.svm);
                    let when = now.max(if self.cool > 0 { last + self.cool } else { 0 }).max(unlock);
                    if when > now { self.w.wait(when - now); }
                    let n = if self.wait != 0 { pend } else { s };
                    let part = (n as u128 * c / t) as u64;
                    let pay = if self.wait != 0 { part.min(cap) } else { part };
                    if pay == 0 && self.wait != 0 { (self.cancel(h), "cancel ") } else { (self.wdr(h, n, pay), "withdraw ") }
                };
            let r = self.sign(h, ix);
            way += name;
            if !r.ok() { return format!("STUCK {way}: {}", r.say()); }
        }
        format!("STUCK {way}")
    }
}

// ---- one transaction, and the same in OLD ----
#[derive(Clone)]
struct One { err: Option<String>, units: u64, logs: Vec<String>, inner: Vec<Vec<u8>> }
struct R { old: One, new: One }
fn short(e: &str) -> String { match e.find("Custom(") { Some(i) => e[i..].split(')').next().unwrap().to_string() + ")", None => e.trim_start_matches("InstructionError(").trim_end_matches(')').split(", ").last().unwrap().to_string() } }
impl One { fn say(&self) -> String { self.err.as_ref().map_or("ok".into(), |e| short(e)) } fn ok(&self) -> bool { self.err.is_none() } }
impl R { fn ok(&self) -> bool { self.new.ok() } fn say(&self) -> String { self.new.say() } }
fn tx(w: &mut World, ixs: &[Instruction], sg: &[&Keypair]) -> One {
    w.svm.expire_blockhash();
    let mut all = vec![&w.payer];
    for k in sg { if ixs.iter().any(|i| i.accounts.iter().any(|a| a.is_signer && a.pubkey == k.pubkey())) { all.push(k); } }
    let t = Transaction::new(&all, Message::new(ixs, Some(&w.payer.pubkey())), w.svm.latest_blockhash());
    let (err, m) = match w.svm.send_transaction(t) { Ok(m) => (None, m), Err(e) => (Some(format!("{:?}", e.err)), e.meta) };
    One { err, units: m.compute_units_consumed, logs: m.logs.into_iter().filter(|l| l.starts_with("Program log") || l.starts_with("Program data")).collect(), inner: m.inner_instructions.into_iter().flatten().map(|i| i.instruction.data).collect() }
}
const OPS: [&str; 9] = ["init", "deposit", "withdraw", "close", "request", "cancel", "forfeit", "init buffer", "withdraw buffer"];
impl P {
    /// Every account that somebody here can write to, without the one that pays the fees.
    fn state(&self, ixs: &[Instruction]) -> Vec<(Address, Option<Account>)> {
        let mut k: Vec<Address> = vec![self.pool, self.mkt, self.w.vault, self.w.dex];
        k.extend(&self.w.portfolios);
        k.extend(ixs.iter().flat_map(|i| i.accounts.iter().map(|a| a.pubkey)));
        k.sort(); k.dedup(); k.retain(|a| *a != self.w.payer.pubkey());
        k.into_iter().map(|a| (a, self.w.svm.get_account(&a))).collect()
    }
    /// `want`: what the audit pages say, for OLD and NEW.
    fn call(&mut self, ixs: &[Instruction], sg: &[&Keypair], want: Option<[bool; 2]>) -> R { self.call_(ixs, sg, want, false).0 }
    fn call_(&mut self, ixs: &[Instruction], sg: &[&Keypair], want: Option<[bool; 2]>, keep: bool) -> (R, Option<P>) {
        let name = OPS[*ixs.last().unwrap().data.first().unwrap_or(&3) as usize % 9];
        let shut = self.closed() && self.total() != 0;
        let before = self.state(ixs);
        let mut o = twin(self, OLD);
        let r = R { old: tx(&mut o.w, ixs, sg), new: tx(&mut self.w, ixs, sg) };
        let (so, sn) = (o.state(ixs), self.state(ixs));
        let what = || format!("{name} {:?} closed {shut} total {} cash {} OLD {} NEW {}", &ixs.last().unwrap().data, self.total(), self.cash(), r.old.say(), r.new.say());
        count("calls to both");
        for (one, s) in [(&r.old, &so), (&r.new, &sn)] { if !one.ok() && *s != before { bad("refused, but an account changed", what()); } }
        if let Some(w) = want { if [r.old.ok(), r.new.ok()] != w { bad("not what the pages say", format!("{w:?} {}", what())); } }
        match (r.old.ok(), r.new.ok()) {
            (true, true) => {
                if so != sn { bad("another result", what()); }
                if r.old.logs != r.new.logs || r.old.inner != r.new.inner { bad("another event or call", what()); }
                let d = r.new.units as i64 - r.old.units as i64;
                if ixs.len() == 1 { count(format!("same, done{}: {name}, units {d:+}", if shut { " in a closed pool" } else { "" })); if name != "deposit" && d != 0 { bad("other units", what()); } }
            }
            (false, false) => {
                if r.old.err != r.new.err { if shut && r.new.say() == CLOSED { count(format!("both refuse, OLD with another code: {name} {} -> {CLOSED}", r.old.say())); } else { bad("another error", what()); } }
                else { count(format!("both refuse: {name} {}", r.new.say())); }
            }
            (true, false) => { if name == "deposit" && shut && r.new.say() == CLOSED { count("only OLD takes it: a deposit into a closed pool"); } else { bad("only OLD does it", what()); } }
            (false, true) => bad("only NEW does it", what()),
        }
        (r, keep.then_some(o))
    }

    /// A real loss: Op 12 closes a broke long, and the buffer is left with exactly `leave`. The price falls by 60% and
    /// nobody settles in between. The loser pays in as much as is needed to hit the number.
    fn lose(&mut self, leave: u64) -> Result<(), String> { self.lose_(leave).map(|_| ()) }
    fn lose_(&mut self, leave: u64) -> Result<(Owner, Owner), String> {
        let have = self.m("buffer");
        if leave >= have || self.m("status") != ACTIVE { return Err("nothing to lose".into()); }
        let w = &mut self.w;
        let up = w.of_market(self.mkt, "markPrice");
        if up < 20 * U { w.prices_without_keeper(&[(self.mkt, PRICE)]); }
        let px = w.of_market(self.mkt, "markPrice");
        let debt = have - leave;
        let units = ((debt as u128 * 23 / 10 * POS_SCALE as u128 / px as u128) as u64).max(1000);
        let notional = (units as u128 * px as u128 / POS_SCALE as u128) as u64;
        let few = units / 9 + 1; // held by somebody with enough money, so that the losing side is not empty afterwards
        let (ann, bob, cat) = (w.owner(notional / 9 + 100), w.owner(notional * 2 + 1000), w.owner(notional / 4 + 1000));
        w.trade(self.mkt, &ann, &bob, units).map_err(|e| format!("trade {e}"))?;
        w.trade(self.mkt, &cat, &bob, few).map_err(|e| format!("trade {e}"))?;
        w.prices_without_keeper(&[(self.mkt, px * 4 / 10)]);
        // how much is missing, seen in a copy with a large buffer
        let mut c = twin(self, NEW);
        c.w.donate(PAY_BUFFER, self.mkt, notional);
        let b = c.m("buffer");
        c.w.send(c.w.whole_portfolio_ix(vec![12], ann.pfl), &[]).map_err(|e| format!("copy {e}"))?;
        let missing = b - c.m("buffer");
        if missing < debt { return Err(format!("only {missing} of {debt} missing")); }
        let w = &mut self.w;
        if missing > debt {
            let tok = create_tok_acc(&mut w.svm, &w.mint, &ann.kp.pubkey(), missing - debt);
            w.send(w.pay_ix(DEPOSIT, ann.pfl, ann.kp.pubkey(), tok, missing - debt), &[&ann.kp]).map_err(|e| format!("pay {e}"))?;
        }
        w.send(w.whole_portfolio_ix(vec![12], ann.pfl), &[]).map_err(|e| format!("close {e}"))?;
        w.check();
        for o in [&cat, &bob] { w.refresh(o.pfl); }
        w.trade(self.mkt, &bob, &cat, few).map_err(|e| format!("last trade {e}"))?; // the market is empty again
        if w.of_market(self.mkt, "rawBasisShort") + w.of_market(self.mkt, "rawBasisLong") != 0 { return Err("positions are left".into()); }
        for o in [&cat, &bob] { w.refresh(o.pfl); }
        w.check();
        if self.m("buffer") != leave { return Err(format!("left {} not {leave}", self.m("buffer"))); }
        self.brought = [&ann, &bob, &cat].iter().map(|o| self.w.money(o)).sum::<u64>() as i64 - (notional / 9 + 100 + notional * 2 + 1000 + notional / 4 + 1000 + (missing - debt)) as i64;
        Ok((ann, bob))
    }
    fn give(&mut self, n: u64) { let (op, m) = (if self.kind == 0 { DEPOSIT_INSURANCE } else { PAY_BUFFER }, self.mkt); self.w.donate(op, m, n); }
    /// Fewest units that somebody has to pay in so that the pool takes deposits.
    fn needed(&self) -> u64 { (self.total() / 1000).saturating_sub(self.cash()) }
}

/// #431 as it was reported, by a real loss that leaves 1 unit of $1,000,000.
#[test]
fn issue_431() {
    let mut p = P::new(1, 0, 0);
    let (alice, mallory, carol) = (p.holder(2_000_000 * U), p.holder(100 * U), p.holder(2_000_000 * U));
    assert!(p.put(&alice, 1_000_000 * U).ok());
    p.lose(1).unwrap();
    assert_eq!((p.total(), p.cash(), p.m("status")), (1_000_000 * U, 1, ACTIVE));
    println!("\nA after the loss: {} shares, buffer {}, the market is active", p.total(), p.cash());
    // OLD, a world of its own from here on
    let mut o = twin(&p, OLD);
    let try_ = |o: &mut P, h: &H, a: u64| { let ix = o.dep(h, a, 0); tx(&mut o.w, &[ix], &[&h.rec, &h.kp]).say() };
    println!("A OLD: Alice pays $20: {}", try_(&mut o, &alice, 20 * U));
    println!("A OLD: Mallory pays $18.446743: {}, total {}", try_(&mut o, &mallory, 18_446_743), o.total());
    println!("A OLD: Carol pays 1 unit: {}", try_(&mut o, &carol, 1));
    assert_eq!(try_(&mut o, &carol, 1), "ArithmeticOverflow");
    let ix = o.wdr(&alice, o.shares(&alice), 1);
    println!("A OLD: Alice withdraws all for at least 1: {}", tx(&mut o.w, &[ix], &[&alice.kp]).say());
    let ix = o.forfeit(&alice); println!("A OLD: Alice forfeits: {}", tx(&mut o.w, &[ix], &[&alice.kp]).say());
    println!("A OLD: Carol pays 1, 10^6: {}, {}; the total stays {} while Mallory stays", try_(&mut o, &carol, 1), try_(&mut o, &carol, U), o.total());
    o.w.donate(PAY_BUFFER, o.mkt, 1000 * U);
    println!("A OLD: after a gift of $1,000 Carol pays $1,000: {}", try_(&mut o, &carol, 1000 * U));
    // NEW
    for a in [1, 1000, 18_446_743, 1_000_000 * U] { let r = p.put(&mallory, a.min(100 * U)); assert_eq!(r.say(), CLOSED); }
    println!("A NEW: every deposit is refused with {CLOSED}; to open it by a gift: {} units", p.needed());
    let ix = p.forfeit(&alice); assert!(p.sign(&alice, ix).ok());
    println!("A NEW: Alice forfeits: {} shares, buffer {}", p.total(), p.cash());
    for (h, a) in [(&mallory, 18_446_743), (&carol, 1_000_000 * U), (&alice, 1_000_000 * U), (&mallory, 1)] { assert!(p.put(h, a).ok()); assert!(!p.closed()); }
    println!("A NEW: four deposits taken, total {}, buffer {}", p.total(), p.cash());
    for h in [&mallory, &carol, &alice] { let had = p.has(h); let way = p.out(h); println!("A NEW: leaves by {way}, gets {}", p.has(h) - had); assert!(!way.contains("STUCK")); }
    finish("issue_431");
}

/// The limit to the unit. Real losses for buffer pools; the total is every rest modulo 1000 that matters.
#[test]
fn exact_limit() {
    for (wait, first) in [(0, 1_000_000u64), (0, 1_000_001), (50, 1_000_999), (0, 50_000_500), (50, 1_000_000_000_001), (0, 1_000_000_000_999), (0, 2_000), (0, 2_999)] {
        for off in [-2i64, -1, 0, 1, 2] {
            let mut p = P::new(1, 0, wait);
            let (a, b) = (p.holder(first), p.holder(1_000_000 * U));
            assert!(p.put(&a, first).ok());
            let limit = p.total() / 1000;
            let leave = limit as i64 + off;
            if leave < 1 { count("not possible: below 1 unit"); continue; }
            if let Err(e) = p.lose(leave as u64) { bad("the loss did not come out", format!("{first} {off}: {e}")); continue; }
            for amount in [1, 7, 1000, 12 * U] {
                let mut q = twin(&p, NEW);
                let r = q.put(&b, amount);
                if r.ok() != (off >= 0) || !r.ok() && r.say() != CLOSED { bad("the limit is elsewhere", format!("{first} {off} {}", r.say())); }
                count(format!("cash = total/1000 {off:+}: NEW {}, OLD {}", r.say(), r.old.say()));
            }
            // unit by unit up to the limit
            if off < 0 { for left in (0..-off).rev() { p.give(1); let mut q = twin(&p, NEW); if q.put(&b, 1000).ok() != (left == 0) { bad("a gift opens it at another unit", format!("{first} {off} {left}")); } } count("opened by gifts of 1 unit exactly at the limit"); }
        }
    }
    finish("exact_limit");
}

/// Everybody forfeits except a holder of `h` shares, 1 unit is left. The pool counts as open. Does it stay open?
#[test]
fn stays_open() {
    println!("\nA others hold | first deposit | total, cash after it | next deposit | gift needed then | 1 unit given before the first deposit instead");
    for h in [0u64, 1, 10, 100, 500, 999] { for a in [1, 1000, U, 20 * U, 1000 * U] {
        let mut p = P::new(1, 0, 0);
        let (alice, mal, dave, carol) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U), p.holder(1_000_000 * U), p.holder(1_000_000 * U));
        assert!(p.put(&alice, 1_000_000 * U).ok());
        if h > 0 { assert!(p.put(&mal, h).ok()); assert_eq!(p.shares(&mal), h); }
        p.lose(1).unwrap();
        assert!(p.closed());
        let way = p.out(&alice); assert_eq!(way, "forfeit close");
        assert_eq!((p.total(), p.cash()), (1000 + h, 1));
        assert!(!p.closed());
        let mut q = twin(&p, NEW);
        assert!(p.put(&dave, a).ok());
        let (t, c, need) = (p.total(), p.cash(), p.needed());
        let next = p.put(&carol, 1000 * U);
        if next.ok() != (need == 0) { bad("the next deposit", next.say()); }
        // one unit less than needed does not open it, and what is needed does
        if need > 0 {
            if need > 1 { let mut x = twin(&p, NEW); x.give(need - 1); if x.put(&carol, 1000 * U).ok() { bad("opened too early", format!("{h} {a}")); } }
            // the first depositor leaves: open again, for one deposit
            let mut x = twin(&p, NEW); let had = x.has(&dave); let way = x.out(&dave); let back = x.has(&dave) - had; if way.contains("STUCK") || x.closed() || back + 1 < a { bad("the first depositor leaves", format!("{way} {back} of {a}")); } count("closed by the first deposit; when it is withdrawn, open again");
            p.give(need); if !p.put(&carol, 1000 * U).ok() { bad("not opened by the gift", format!("{h} {a}")); }
        } else { count("not closed by the first deposit"); }
        q.give(1);
        let mut all = true;
        for (who, x) in [(&dave, a), (&carol, 1000 * U), (&dave, 1), (&carol, 7), (&mal, 1000 * U)] { all &= q.put(who, x).ok() && !q.window(); }
        if !all { bad("not open for good after one unit", format!("{h} {a}")); }
        println!("A {h} shares | {a} | {t}, {c} | {} | {need} | {}", next.say(), if all { "stays open" } else { "NOT open" });
    } }
    finish("stays_open");
}

/// The same with more cash: the loss leaves exactly total/1000.
#[test]
fn stays_open_large() {
    println!("\nA total | cash | smallest deposit that closes it (computed) | one less | that much | gift needed then");
    for (first, rest) in [(1_000_000 * U, 999u64), (1_000_000 * U, 500), (1_000_000 * U, 1), (1000 * U, 999), (100_000, 999), (100_000, 1), (5_000, 999)] {
        let mut p = P::new(1, 0, 0);
        let (alice, dave, carol) = (p.holder(2 * first), p.holder(u64::MAX / 4), p.holder(1_000_000 * U));
        assert!(p.put(&alice, first + rest).ok());
        p.lose(first / 1000).unwrap();
        let (t, c) = (p.total() as u128, p.cash() as u128);
        assert!(p.window());
        let shut = |a: u128| (t + a * t / c) / 1000 > c + a;
        let (mut lo, mut hi) = (0u128, 1u128); while !shut(hi) { hi *= 2; } while hi - lo > 1 { let m = (lo + hi) / 2; if shut(m) { hi = m } else { lo = m } }
        // rounding makes the edge ragged by a few units, so both sides are only measured, not demanded
        let try_ = |a: u128| { let mut q = twin(&p, NEW); let ok = q.put(&dave, a as u64).ok(); (ok, q.closed(), q.needed(), q.put(&carol, 1000).say()) };
        let (x, y) = (try_(hi - 1), try_(hi));
        if hi > 1 && (!x.0 || x.1 != shut(hi - 1)) || !y.0 || !y.1 || y.3 != CLOSED { bad("not as computed", format!("{x:?} {y:?}")); }
        println!("A {t} | {c} | {hi} | {} | {} | {}", if hi == 1 { "-".into() } else { x.3 }, y.3, y.2);
    }
    finish("stays_open_large");
}

/// Holders who do not forfeit: only the locked 1000 shares and one absent holder are left.
#[test]
fn absent_holder() {
    println!("\nA absent holder paid | cash left | gift that opens it | the absent holder can take of it | the payer, who also deposits $1,000, gets back");
    for held in [999u64, 1000, U, 1000 * U, 1_000_000 * U] {
        for by in ["a stranger", "a holder of half"] {
        let mut p = P::new(1, 0, 0);
        let (alice, gone, payer) = (p.holder(1_000_000 * U), p.holder(held), p.holder(3_000_000 * U));
        assert!(p.put(&alice, 1_000_000 * U).ok());
        assert!(p.put(&gone, held).ok());
        if by == "a holder of half" { assert!(p.put(&payer, held).ok()); }
        p.lose(1).unwrap();
        assert_eq!(p.out(&alice), "forfeit close");
        let need = p.needed();
        let had = p.has(&payer);
        if need > 0 {
            if need > 1 { let mut x = twin(&p, NEW); x.give(need - 1); if x.put(&payer, 1000 * U).ok() { bad("opened too early", format!("{held}")); } }
            p.give(need);
        }
        assert!(p.put(&payer, 1000 * U).ok());
        let mut q = twin(&p, NEW);
        let way = q.out(&payer); let back = q.has(&payer) + 1000 * U - had;
        let had = p.has(&gone); let way2 = p.out(&gone); let took = p.has(&gone) - had;
        if way.contains("STUCK") || way2.contains("STUCK") { bad("stuck", format!("{way} / {way2}")); }
        println!("A {held} | 1 | {need} by {by} | {took} by {way2} | deposit and {}", back as i64 - 1000 * U as i64);
        let _ = way;
        }
    }
    finish("absent_holder");
}

/// Money that was in the buffer before the first deposit locks a share for each unit. Nobody can forfeit those.
#[test]
fn locked_by_money_before() {
    println!("\nA in the buffer before the first deposit | all holders forfeited: total, cash | a deposit | gift that opens it | of which goes to holders");
    for before in [0u64, 999, 1000, U, 100_000 * U, 1_000_000 * U] {
        let mut p = P::new(1, 0, 0);
        let (alice, carol) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U));
        if before > 0 { p.give(before); }
        assert!(p.put(&alice, 100_000 * U).ok());
        p.lose(1).unwrap();
        assert_eq!(p.out(&alice), "forfeit close");
        assert_eq!(p.total(), 1000 + before);
        let (t, c, need) = (p.total(), p.cash(), p.needed());
        let r = p.put(&carol, 1000 * U);
        if r.ok() != (need == 0) { bad("the deposit", r.say()); }
        if need > 0 { if need > 1 { let mut x = twin(&p, NEW); x.give(need - 1); if x.put(&carol, U).ok() { bad("opened too early", format!("{before}")); } } p.give(need); if !p.put(&carol, 1000 * U).ok() { bad("not opened", format!("{before}")); } }
        println!("A {before} | {t}, {c} | {} | {need} | 0, all shares are locked", r.say());
    }
    finish("locked_by_money_before");
}

/// How long does a gift last? The least gift that opens the pool, and total/1000 rounded up less the cash.
#[test]
fn how_long_a_gift_lasts() {
    println!("\nA in the buffer before, absent holder, paid in after the forfeit | total, cash | least gift: deposits of $1,000 taken after it, missing then | rounded up: gift, deposits taken (of 5)");
    for (before, held, paid) in [(0u64, 999u64, 20 * U), (0, 999, 1000 * U), (0, 1, 20 * U), (0, 1000, 0), (0, 1500, 0), (0, U, 0), (0, U + 1, 0), (0, 1000 * U + 500, 0), (0, 1_000_000 * U, 0), (999, 0, 0), (1000, 0, 0), (1500, 0, 0), (U + 999, 0, 0), (1_000_000 * U + 1, 0, 0)] {
        let mut p = P::new(1, 0, 0);
        let (alice, gone, dave) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U), p.holder(1_000_000 * U));
        if before > 0 { p.give(before); }
        assert!(p.put(&alice, 1_000_000 * U).ok());
        if held > 0 { assert!(p.put(&gone, held).ok()); }
        p.lose(1).unwrap();
        assert_eq!(p.out(&alice), "forfeit close");
        if paid > 0 { assert!(p.put(&dave, paid).ok()); }
        let (t, c) = (p.total(), p.cash());
        let (least, up) = (p.needed(), t.div_ceil(1000).saturating_sub(c));
        let mut seen = vec![];
        for gift in [least, up] {
            let mut q = twin(&p, NEW);
            if gift > 0 { q.give(gift); }
            let mut n = 0;
            while n < 5 { let h = q.holder(1000 * U); if !q.put(&h, 1000 * U).ok() { break; } n += 1; }
            seen.push((gift, n, q.needed()));
        }
        if seen[1].1 != 5 || seen[1].2 != 0 { bad("the gift rounded up does not last", format!("{seen:?}")); }
        println!("A {before}, {held}, {paid} | {t}, {c} | {}: {}, {} | {}, {}", seen[0].0, seen[0].1, seen[0].2, seen[1].0, seen[1].1);
    }
    finish("how_long_a_gift_lasts");
}

/// Can a stranger take a gift? Deposits just before are refused, deposits just after get nothing of it.
#[test]
fn a_gift_is_not_taken_by_a_stranger() {
    let mut g = G(env("L_SEED", 1));
    for _ in 0..env("L_N", 20) {
        let mut p = P::new(1, 0, 0);
        let (alice, eve) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U));
        let first = 2000 + g.size(11);
        assert!(p.put(&alice, first).ok());
        let limit = p.total() / 1000;
        if limit < 2 || p.lose(1 + g.n(limit - 1)).is_err() { count("no such loss"); continue; }
        assert!(!p.put(&eve, g.size(9)).ok(), "closed before the gift");
        p.give(p.needed() + if g.p(50) { 0 } else { g.size(9) });
        let (a, had) = (g.size(11), p.has(&eve));
        if !p.put(&eve, a).ok() { count("too small for a share"); continue; }
        let way = p.out(&eve);
        if way.contains("STUCK") || p.has(&eve) > had { bad("a stranger gains", format!("{} {way}", p.has(&eve) as i64 - had as i64)); }
        count("deposit right after a gift and out: no gain");
    }
    finish("a_gift_is_not_taken_by_a_stranger");
}

/// The loss is made on purpose: both sides of the trade are one person. What does it bring, and is it the same in OLD?
#[test]
fn both_sides_of_the_loss() {
    for (first, leave) in [(1_000_000 * U, 1u64), (1_000_000 * U, 999_999_999), (100_000 * U, 1)] {
        let mut p = P::new(1, 0, 0);
        let a = p.holder(first);
        assert!(p.put(&a, first).ok());
        let mut lines = vec![];
        for v in [OLD, NEW] {
            let mut q = twin(&p, v);
            let (ann, bob) = q.lose_(leave).unwrap();
            let shut = q.closed();
            let r = q.w.withdraw(&bob, q.w.of_portfolio(bob.pfl, "capital"));
            lines.push(format!("the buffer paid {}, the traders have {:+} together, the losing side {}, all out: {}, closed {shut}", first - leave, q.brought, q.w.money(&ann), r.is_ok()));
        }
        if lines[0] != lines[1] { bad("OLD and NEW differ", format!("{lines:?}")); }
        println!("\nA pool {first}, left {leave}: {}", lines[1]);
    }
    finish("both_sides_of_the_loss");
}

/// How many shares can there be, and what still fits? The deposit that takes the total to 2^64, at three limits.
#[test]
fn share_growth() {
    println!("\nA total | cash | shares for a unit | smallest deposit that does not fit");
    for (rest, leave) in [(0u64, 1u64), (999, 1), (999, 1_000_000_000)] {
        let mut p = P::new(1, 0, 0);
        let (alice, mal, big) = (p.holder(2_000_000 * U), p.holder(999), p.holder(u64::MAX / 2));
        assert!(p.put(&alice, 1_000_000 * U).ok());
        if rest > 0 { assert!(p.put(&mal, rest).ok()); }
        p.lose(leave).unwrap();
        if leave == 1 { assert_eq!(p.out(&alice), "forfeit close"); }
        let (t, c) = (p.total() as u128, p.cash() as u128);
        let edge = ((((1u128 << 64) - t) * c + t - 1) / t) as u64;
        let (x, y) = (twin(&p, NEW).put(&big, edge).say(), twin(&p, NEW).put(&big, edge - 1).say());
        if x != "ArithmeticOverflow" || y != "ok" { bad("the edge", format!("{edge} {x} {y}")); }
        println!("A {t} | {c} | {:.3} | {edge}", t as f64 / c as f64);
    }
    finish("share_growth");
}

/// A pool that was opened by a forfeit has a share price exactly at the limit. What does the next loss do? And with a
/// gift of 1,000 units before the first deposit?
#[test]
fn the_next_loss() {
    println!("\nA before the first deposit | then paid in | next loss | total, cash | a deposit | gift needed");
    for gift in [0u64, 1, 1000] { for loss in [1u64, U, 10_000 * U, 200_000 * U, 999_000 * U, 1_000_000 * U] {
        let mut p = P::new(1, 0, 0);
        let (alice, dave, carol) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U), p.holder(1_000_000 * U));
        assert!(p.put(&alice, 1_000_000 * U).ok());
        p.lose(1).unwrap();
        assert_eq!(p.out(&alice), "forfeit close");
        if gift > 0 { p.give(gift); }
        assert!(p.put(&dave, 1_000_000 * U).ok() && !p.closed());
        let leave = if loss == 1_000_000 * U { 1 } else { p.cash() - loss };
        p.lose(leave).unwrap();
        let (t, c, need) = (p.total(), p.cash(), p.needed());
        let r = p.put(&carol, 1000 * U);
        if r.ok() != (need == 0) { bad("the deposit", r.say()); }
        println!("A gift of {gift} | $1,000,000 | {loss} | {t}, {c} | {} | {need}", r.say());
        if need > 0 {
            if need > 1 { let mut x = twin(&p, NEW); x.give(need - 1); if x.put(&carol, 1000 * U).ok() { bad("opened too early", format!("{gift} {loss}")); } }
            p.give(need); if !p.put(&carol, 1000 * U).ok() { bad("not opened by the gift", format!("{gift} {loss}")); }
        }
        for h in [&dave, &carol] { if p.shares(h) > 0 { let way = p.out(h); if way.contains("STUCK") { bad("stuck", way); } } }
    } }
    finish("the_next_loss");
}

/// The next loss made on purpose with a small position: one person on both sides, the price falls by 13% and nobody
/// takes the position over. What does it cost?
#[test]
fn a_small_loss_on_purpose() {
    println!("\nA contracts x $100 | both sides paid in | they hold afterwards | the buffer paid | the pool of $1,000,000 is closed | gift needed");
    for units in [100u64, 10_000, 1_000_000, 100_000_000] {
        let mut p = P::new(1, 0, 0);
        let (alice, dave, carol) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U), p.holder(U));
        assert!(p.put(&alice, 1_000_000 * U).ok());
        p.lose(1).unwrap();
        assert_eq!(p.out(&alice), "forfeit close");
        assert!(p.put(&dave, 1_000_000 * U).ok());
        p.w.prices_without_keeper(&[(p.mkt, PRICE)]);
        let n = units * (PRICE / POS_SCALE);
        let (ann, bob) = (p.w.owner(n / 10 + 10), p.w.owner(n / 5 + 10));
        let paid = n / 10 + 10 + n / 5 + 10;
        p.w.trade(p.mkt, &ann, &bob, units).unwrap();
        let before = p.cash();
        p.w.prices_without_keeper(&[(p.mkt, PRICE * 87 / 100)]);
        p.w.send(p.w.whole_portfolio_ix(vec![12], ann.pfl), &[]).unwrap();
        p.w.refresh(bob.pfl);
        p.w.check();
        let lost = before - p.cash();
        let r = p.put(&carol, U);
        if r.ok() == (lost > 0) { bad("closed or not", r.say()); }
        println!("A {} | {paid} | {} | {lost} | {} | {}", units as f64 / 1e6, p.w.money(&ann) + p.w.money(&bob), !r.ok(), p.needed());
    }
    finish("a_small_loss_on_purpose");
}

/// The absent holder of a pool that was opened again: $1,000,000 at the limit price are 10^15 shares.
#[test]
fn absent_holder_the_second_time() {
    let mut p = P::new(1, 0, 0);
    let (alice, gone, payer) = (p.holder(1_000_000 * U), p.holder(1_000_000 * U), p.holder(3_000_000 * U));
    assert!(p.put(&alice, 1_000_000 * U).ok());
    p.lose(1).unwrap(); assert_eq!(p.out(&alice), "forfeit close");
    assert!(p.put(&gone, 1_000_000 * U).ok());
    p.lose(1).unwrap();
    let need = p.needed();
    println!("\nA one holder paid $1,000,000 into the opened pool, 1 unit is left, total {}: the gift needed is {need}", p.total());
    p.give(need); assert!(p.put(&payer, 1000 * U).ok());
    let had = p.has(&gone); let way = p.out(&gone);
    println!("A of the gift the holder takes {} ({way})", p.has(&gone) - had);
    finish("absent_holder_the_second_time");
}

// ---- random histories ----
/// What the audit pages say about a call, for OLD and NEW.
fn may(p: &P, h: &H, op: u8, n: u64, least: u64) -> [bool; 2] {
    let ([s, last, pend, unlock, cap], t, c, now) = (p.r(h), p.total() as u128, p.cash() as u128, get_slot(&p.w.svm));
    let (big, lent, st) = (1u128 << 64, p.m("insFronted") as u128, p.m("status"));
    let money = if p.kind == 0 { (c + lent).min(big - 1) } else { c };
    let there = p.w.svm.get_account(&h.rec.pubkey()).map_or(false, |a| a.data.len() == 128);
    let one = |x: bool| [x, x];
    match op {
        1 => {
            let mint = if t == 0 { (n as u128).saturating_sub(1000) } else if c == 0 { 0 } else { n as u128 * t / c };
            let all = if t == 0 { c + n as u128 } else { t + mint };
            let x = there && st == ACTIVE && (p.kind == 1 || lent == 0) && mint > 0 && least as u128 <= mint && all < big && s as u128 + mint < big && n <= p.has(h) && c + (n as u128) < big;
            [x, x && t / 1000 <= c]
        }
        2 => {
            if n == 0 || n > s || t == 0 { return one(false); }
            let part = n as u128 * c / t;
            let pay = if p.wait != 0 { if n > pend { return one(false); } part.min(n as u128 * cap as u128 / pend as u128) } else { part };
            one((p.cool == 0 || last + p.cool <= now) && (p.wait == 0 || unlock <= now) && least > 0 && least as u128 <= pay)
        }
        3 => one(there && wd(&p.w.data(h.rec.pubkey()), 0) as u32 == u32::from_le_bytes(*b"INSR") && s == 0),
        4 => one(n > 0 && n <= s && t > 0 && n as u128 * money / t > 0 && p.wait != 0 && pend == 0),
        5 => one(pend != 0),
        _ => one(s > 0 && s as u128 * money / t == 0),
    }
}
fn history(mut g: G, steps: u64) {
    let kind = if g.p(65) { 1 } else { 0 };
    let mut p = P::new(kind, g.of(&[0, 0, 5]), g.of(&[0, 0, 20]));
    let big = g.of(&[4u32, 6, 9, 12]);
    let mut hs: Vec<H> = (0..5).map(|_| p.holder(1_000_000_000 * U)).collect();
    let (long, short) = (p.w.owner(100_000 * U), p.w.owner(100_000 * U));
    let (mut resolved, mut locked) = (false, 0);
    for _ in 0..steps {
        let (was, win) = (p.closed(), p.window());
        if kind == 0 && was && p.total() > 0 && p.m("status") == ACTIVE {
            let (t, c, l) = (p.total(), p.cash(), p.m("insFronted"));
            if t > c + l || l == 0 { bad("an insurance pool is below the limit without a loan", format!("{t} {c} {l}")); }
            count("insurance pool: cash below the limit only because it is lent out, with the loan a share is worth 1 or more");
        }
        if p.total() > 0 { count(format!("states kind {kind}: {}", if p.m("status") != ACTIVE { "market not active" } else if was { "closed" } else if win { "open for a small rest" } else { "open" })); }
        let x = g.n(100);
        let i = g.n(5) as usize;
        if x < 6 && kind == 1 && p.total() > 0 && p.cash() > 1 && p.m("status") == ACTIVE {
            let l = p.total() / 1000;
            let leave = match g.n(8) { 0 => 1, 1 => 2, 2 => l, 3 => l.saturating_sub(1), 4 => l + 1, 5 => g.n(l + 1), 6 if g.p(10) => 0, _ => g.n(p.cash()) };
            match p.lose(leave.min(p.cash() - 1)) { Ok(()) => count(format!("real losses, then {}", if p.closed() { "closed" } else { "open" })), Err(e) => count(format!("no loss: {}", e.split(' ').next().unwrap())) }
            continue;
        }
        if x < 14 && kind == 0 && p.m("status") == ACTIVE {
            // a gain is paid from the insurance, or the loser pays it back
            if g.p(40) { let _ = p.w.trade(p.mkt, &long, &short, g.size(9)); }
            let m = p.m("markPrice"); p.w.wait(2);
            let _ = p.w.price_if(p.mkt, if g.p(50) { m + m * 70 / 10_000 } else { m - m * 70 / 10_000 });
            let _ = p.w.send(p.w.whole_portfolio_ix(vec![10], if g.p(50) { long.pfl } else { short.pfl }), &[]);
            if g.p(40) { p.w.keeper_if(); }
            count(if p.m("insFronted") > 0 { "insurance is lent out" } else { "nothing is lent out" });
            continue;
        }
        if x < 15 && g.p(8) && !resolved {
            p.w.wait(100_000);
            let r = p.w.send(p.w.market_ix(14, p.mkt), &[]);
            if g.p(70) {
                for o in p.w.portfolios.clone() { let _ = p.w.send(p.w.whole_portfolio_ix(vec![10], o), &[]); let _ = p.w.send(p.w.whole_portfolio_ix(vec![12], o), &[]); let _ = p.w.send(p.w.clear_ix(p.mkt, o), &[]); }
                resolved = p.w.send(p.w.market_ix(16, p.mkt), &[]).is_ok();
            }
            count(format!("market ends: {}, resolved {resolved}", r.is_ok()));
            continue;
        }
        if x < 18 { let n = g.size(big); if p.m("status") == ACTIVE { p.give(if g.p(50) { p.needed().max(1) } else { n }); count("gifts"); } continue; }
        if x < 24 { p.w.wait(g.n(25)); continue; }
        // a call to the insurance program
        let [s, _, pend, ..] = p.r(&hs[i]);
        if g.p(60) && p.w.svm.get_account(&hs[i].rec.pubkey()).is_none() { hs[i].rec = create_prog_acc_kp(&mut p.w.svm, &INS, 128); }
        let h = &hs[i];
        let least = |g: &mut G| if g.p(80) { 1 } else { g.size(12) };
        let (op, n, least) = match g.n(10) {
            0..=3 => (1, if g.p(4) { u64::MAX - g.n(3) } else if g.p(20) { g.n(3000) } else { g.size(big + 1) }, if g.p(85) { 0 } else { g.size(12) }),
            4 | 5 => (2, match g.n(4) { 0 => s, 1 => pend, 2 => g.n(s / 2 + 2), _ => s / 2 + 1 }, least(&mut g)),
            6 => (3, 0, 0), 7 => (4, if g.p(50) { s } else { g.n(s / 2 + 2) }, 0), 8 => (5, 0, 0), _ => (6, 0, 0),
        };
        let mut ix = match op { 1 => p.dep(h, n, least), 2 => p.wdr(h, n, least), 3 => p.close(h), 4 => p.req(h, n), 5 => p.cancel(h), _ => p.forfeit(h) };
        let sg = [h.rec.insecure_clone(), h.kp.insecure_clone()];
        let sg: Vec<&Keypair> = sg.iter().collect();
        if g.p(10) {
            // something about it is wrong: only OLD and NEW are compared
            let j = g.n(ix.accounts.len() as u64) as usize;
            match g.n(6) {
                0 => ix.accounts[j].is_writable = false,
                1 => ix.accounts[j].is_signer = false,
                2 => ix.accounts[j].pubkey = g.of(&[p.pool, p.mkt, p.w.dex, h.tok, hs[(i + 1) % 5].kp.pubkey(), hs[(i + 1) % 5].rec.pubkey(), INS, p.w.core]),
                3 => { ix.accounts.remove(j); }
                4 => ix.data.truncate(g.n(17) as usize + 1),
                _ => ix.accounts.push(read(h.tok)),
            }
            for a in &mut ix.accounts { a.is_signer &= sg.iter().any(|k| k.pubkey() == a.pubkey); } // nobody else can sign
            if !(ix.program_id == INS && ix.accounts.iter().any(|a| a.pubkey == p.w.payer.pubkey())) { let (t, c) = (p.total(), p.cash()); p.call(&[ix], &sg, None); if t == 0 && p.total() > 0 { locked = c + 1000; } count("calls with something wrong"); }
            continue;
        }
        let want = may(&p, h, op, n, least);
        let (t, c, had) = (p.total(), p.cash(), p.has(h));
        let (r, old) = p.call_(&[ix], &sg, Some(want), g.p(15));
        if op == 1 && kind == 0 && p.m("status") != 2 && was && t > 0 && p.m("insFronted") == 0 { bad("an insurance pool below the limit", format!("{t} {c}")); }
        if r.ok() {
            let s2 = p.shares(h);
            if op == 1 && t == 0 { locked = c + 1000; }
            if op == 1 { let mint = if t == 0 { n - 1000 } else { (n as u128 * t as u128 / c as u128) as u64 }; if s2 != s + mint || p.cash() != c + n || had - p.has(h) != n || p.total() != if t == 0 { c + n } else { t + mint } { bad("another number of shares", format!("{t} {c} {n}")); } if t > 0 && p.total() as u128 >= 2000 * p.cash() as u128 { bad("2000 shares for a unit", format!("{t} {c} {n}")); } }
            if op == 2 && (p.has(h) - had != c - p.cash() || (p.has(h) - had) as u128 > n as u128 * c as u128 / t as u128) { bad("another payout", format!("{t} {c} {n}")); }
            // who closes a pool? Only a loss, or a deposit in the window
            if p.closed() && !was && t > 0 { if op == 1 && win { count("closed by a deposit"); } else { bad("closed by something else", format!("op {op} {t} {c}")); } }
            if win && op == 1 && !p.closed() { count("a deposit in the window that did not close it"); }
        } else if want == [true, false] { if let Some(o) = old { if g.p(50) { p = twin(&o, NEW); count("went on from the state that OLD made"); } } }
        p.w.check();
    }
    // everybody leaves
    p.w.keeper_if(); p.w.keeper_if();
    let was = if p.m("status") != ACTIVE { "market not active" } else if p.closed() { "closed" } else { "open" };
    for i in 0..5 {
        if p.w.svm.get_account(&hs[i].rec.pubkey()).map_or(true, |a| wd(&a.data, 0) == 0) { continue; }
        let way = p.out(&hs[i]);
        if way.contains("STUCK") { if p.kind == 0 && p.m("insFronted") > 0 { count("the page's exception: lent out"); } else { bad("stuck", format!("{was} {way} total {} cash {} {:?}", p.total(), p.cash(), p.r(&hs[i]))); } } else { count(format!("left, {was}: {way}")); }
    }
    p.w.check();
    if p.total() > 0 && p.m("status") == ACTIVE && p.m("insFronted") == 0 {
        // nobody holds a share: what is left is locked, 1000 shares and one for each unit that was there before the first deposit
        let (t, c) = (p.total(), p.cash());
        if hs.iter().any(|h| p.shares(h) != 0) { bad("somebody still holds shares", String::new()); }
        if t != locked { bad("other shares are left than the locked ones", format!("{t} {locked}")); }
        let h = p.holder(u64::MAX / 4); let ok = p.put(&h, 1_000 * U.max(c)).ok();
        if ok != (c > 0 && t / 1000 <= c) || !ok && (locked == 1000 && c > 0) { bad("after everybody left", format!("{t} {c} {ok}")); }
        count(format!("everybody left, {} locked shares: a deposit is taken: {ok}", if locked == 1000 { "1000" } else { "more than 1000" }));
    }
}
#[test]
fn histories() {
    threads(|s| { for i in 0..env("L_N", 20) { history(G(s << 20 | i), env("L_STEPS", 100)); count("histories"); } });
    finish("histories");
}

/// Written numbers up to 2^64: one deposit or one call of a holder, OLD and NEW against the pages, both kinds of pool.
#[test]
fn written_numbers() {
    threads(|seed| for kind in [0u8, 1] {
        let mut g = G(seed * 2 + kind as u64);
        let mut n = P::new(kind, 0, 0);
        let h = n.holder(u64::MAX / 2);
        assert!(n.put(&h, 5000).ok());
        let mut o = twin(&n, OLD);
        let (cash_at, lent_at) = (field("Market", if kind == 0 { "insurance" } else { "buffer" }).0, field("Market", "insFronted").0);
        let (pool, mkt, rec) = (n.w.svm.get_account(&n.pool).unwrap(), n.w.svm.get_account(&n.mkt).unwrap(), n.w.svm.get_account(&h.rec.pubkey()).unwrap());
        let (vault, tok) = (n.w.svm.get_account(&n.w.vault).unwrap(), n.w.svm.get_account(&h.tok).unwrap());
        for _ in 0..env("L_N", 200) {
            let edge = |g: &mut G| match g.n(4) { 0 => u64::MAX - g.n(3), 1 => 1 << g.n(64), _ => g.size(19) };
            let c = if g.p(5) { 0 } else { edge(&mut g) };
            let t = match g.n(6) { 0 => 0, 1 => edge(&mut g), _ => { let x = c as u128 * 1000 + g.of(&[0u64, 1, 500, 998, 999, 1000, 1001, 1999, 2000]) as u128; x.min(u64::MAX as u128) as u64 - if g.p(20) { g.n(3).min(x as u64) } else { 0 } } };
            let s = if g.p(50) { 0 } else { edge(&mut g).min(t.saturating_sub(1000)) };
            let amount = if g.p(30) && t > 0 { (((1u128 << 64) - t as u128) * c as u128 / t as u128).saturating_add(g.n(3) as u128).saturating_sub(1).clamp(1, u64::MAX as u128) as u64 } else { edge(&mut g) };
            let lent = if g.p(5) { g.size(9) } else { 0 };
            for p in [&mut n, &mut o] {
                let set = |p: &mut P, k: Address, a: &Account, l: &[(usize, u64)]| { let mut a = a.clone(); for (o, v) in l { sw(&mut a.data, *o, *v); } p.w.svm.set_account(k, a).unwrap(); };
                let (k, m, v) = (p.pool, p.mkt, p.w.vault);
                set(p, k, &pool, &[(TOTAL, t)]); set(p, m, &mkt, &[(cash_at, c), (lent_at, lent)]); set(p, h.rec.pubkey(), &rec, &[(SHARES, s)]); set(p, v, &vault, &[(64, u64::MAX / 2)]); set(p, h.tok, &tok, &[(64, u64::MAX / 2)]);
            }
            let op = g.of(&[1u8, 1, 1, 1, 2, 6]);
            let (x, least) = match op { 1 => (amount, if g.p(90) { 0 } else { edge(&mut g) }), 2 => (if g.p(50) { s } else { g.n(s) }, 1), _ => (0, 0) };
            let mut want = may(&n, &h, op, x, least);
            if op == 2 && want[1] && x as u128 * c as u128 / t as u128 > u64::MAX as u128 / 2 { want = [false; 2]; } // more than the vault holds
            if op == 1 { want = want.map(|y| y && x <= u64::MAX / 2); }
            let ix = match op { 1 => n.dep(&h, x, least), 2 => n.wdr(&h, x, least), _ => n.forfeit(&h) };
            let (a, b) = (tx(&mut o.w, &[ix.clone()], &[&h.rec, &h.kp]), tx(&mut n.w, &[ix.clone()], &[&h.rec, &h.kp]));
            let what = format!("kind {kind} op {op} total {t} cash {c} lent {lent} shares {s} n {x} least {least}: OLD {} NEW {}", a.say(), b.say());
            if [a.ok(), b.ok()] != want { bad("not what the pages say", format!("{want:?} {what}")); }
            if a.ok() && b.ok() { if n.state(&[ix.clone()]) != o.state(&[ix]) || a.logs != b.logs { bad("another result", what.clone()); } if op == 1 && t > 0 && n.total() as u128 != t as u128 + x as u128 * t as u128 / c as u128 { bad("another total", what.clone()); } }
            if op == 1 && t > 0 && c > 0 { let k = (t / 1000) as i128 - c as i128; count(format!("kind {kind} deposit, total/1000 {} cash: OLD {} NEW {}", if k > 1 { "far above" } else if k == 1 { "1 above" } else if k == 0 { "equal to" } else { "below" }, a.say(), b.say())); } else { count(format!("kind {kind} op {op}{}: OLD {} NEW {}", if t == 0 { " no shares yet" } else { "" }, a.say(), b.say())); }
            if a.err != b.err && !(b.say() == CLOSED && t / 1000 > c) { bad("another answer", what); }
        }
    });
    finish("written_numbers");
}

/// The Incentives program pays 1,000 tokens an epoch for this pool. Who gets them when the pool takes no deposits?
#[test]
fn incentives() {
    let len = 10_000u64;
    let mut run = |v: usize, story: &str| {
        let mut p = P::new(1, 0, 0);
        let (alice, mal, carol) = (p.holder(1_000_000 * U), p.holder(1000 * U), p.holder(1_000_000 * U));
        assert!(p.put(&alice, 1_000_000 * U).ok());
        if story == "window" { assert!(p.put(&mal, 999).ok()); }
        p.lose(1).unwrap();
        let mut p = twin(&p, v);
        let inc = Address::new_unique(); p.w.svm.add_program(inc, &elf("incentives_module.so")).unwrap();
        let cfg = create_prog_acc_kp(&mut p.w.svm, &inc, CFG_SIZE);
        let mint = Address::new_unique();
        p.w.svm.set_account(mint, Account { lamports: 10_000_000, data: make_spl_mint(6, 0, &mint_auth(inc, cfg.pubkey())), owner: TOKEN_PROGRAM_ID, executable: false, rent_epoch: 0 }).unwrap();
        let payer = p.w.payer.insecure_clone();
        let s = Schedule { init_mint: 1000 * U, ramp: 0, terminal: 1000 * U, epoch_len: len, delay: 2, max_targets: 4 };
        init_with_targets(&mut p.w.svm, inc, &payer, &cfg, mint, &s, Address::new_unique(), Address::new_unique(), &[First { key: p.pool, kind: 2, program: INS, weight: 10_000 }]);
        let start = get_slot(&p.w.svm);
        let put = |p: &mut P, h: &H, a: u64| { let ix = p.dep(h, a, 0); tx(&mut p.w, &[ix], &[&h.rec, &h.kp]).say() };
        let mut told = vec![];
        match story {
            "stay" => { told.push(format!("Mallory pays $18.446743: {}", put(&mut p, &mal, 18_446_743))); told.push(format!("Carol pays $1,000: {}", put(&mut p, &carol, 1000 * U))); }
            "window" => { let ix = p.forfeit(&alice); assert!(tx(&mut p.w, &[ix], &[&alice.kp]).ok()); told.push("Alice forfeits".into()); told.push(format!("Mallory pays $20: {}", put(&mut p, &mal, 20 * U))); told.push(format!("Carol pays $1,000: {}", put(&mut p, &carol, 1000 * U))); told.push(format!("gift needed: {}", p.needed())); }
            _ => { let ix = p.forfeit(&alice); assert!(tx(&mut p.w, &[ix], &[&alice.kp]).ok()); told.push("Alice forfeits".into()); for (n, h, a) in [("Mallory", &mal, 20 * U), ("Carol", &carol, 1000 * U)] { told.push(format!("{n} pays {a}: {}", put(&mut p, h, a))); } }
        }
        let target = target_of(inc, cfg.pubkey(), p.pool);
        let epoch = 1u64;
        set_slot(&mut p.w.svm, start + len + 1);
        send_ok(&mut p.w.svm, ix_open_pool(inc, cfg.pubkey(), target, payer.pubkey(), epoch), &payer, &[&payer]);
        set_slot(&mut p.w.svm, start + 2 * len + 1);
        let ep = pool_of(inc, target, epoch);
        let mut who = vec![];
        for (n, h) in [("Alice", &alice), ("Mallory", &mal), ("Carol", &carol)] {
            if p.shares(h) == 0 { who.push(format!("{n} 0")); continue; }
            let chk = checkpoint_of(inc, cfg.pubkey(), h.rec.pubkey());
            send_ok(&mut p.w.svm, ix_open_checkpoint(inc, cfg.pubkey(), target, h.rec.pubkey(), h.kp.pubkey()), &payer, &[&payer, &h.kp]);
            send_ok(&mut p.w.svm, ix_submit(inc, cfg.pubkey(), target, ep, chk, h.rec.pubkey(), h.kp.pubkey(), true), &payer, &[&payer, &h.kp]);
            who.push(n.into());
        }
        set_slot(&mut p.w.svm, start + 2 * len + len / 2 + 1);
        for (i, h) in [&alice, &mal, &carol].iter().enumerate() {
            if p.shares(h) == 0 { continue; }
            let dest = create_tok_acc(&mut p.w.svm, &mint, &h.kp.pubkey(), 0);
            let r = send_ixs_try(&mut p.w.svm, &[ix_claim(inc, cfg.pubkey(), ep, checkpoint_of(inc, cfg.pubkey(), h.rec.pubkey()), h.kp.pubkey(), mint, dest)], &payer, &[&payer, &h.kp]);
            who[i] = format!("{} {}{}", who[i], token_amount(&p.w.svm, &dest), if r.is_ok() { "" } else { " (claim refused)" });
        }
        let worth: Vec<u64> = [&alice, &mal, &carol].iter().map(|h| (p.shares(h) as u128 * p.cash() as u128 / p.total() as u128) as u64).collect();
        println!("\nA {} | {} | worth in the pool {worth:?} | epoch of 1000000000: {}", ["OLD", "NEW"][v], told.join("; "), who.join(", "));
        who
    };
    let o = run(OLD, "stay"); let n = run(NEW, "stay"); run(NEW, "window"); run(NEW, "all forfeit");
    assert!(o[0].starts_with("Alice") && n[0] == "Alice 1000000000", "{o:?} {n:?}");
    finish("incentives");
}

#[test]
fn units() {
    println!("\nA units | kind | call | OLD | NEW");
    for kind in [0u8, 1] { for wait in [0u64, 10] {
        let mut p = P::new(kind, 0, wait);
        let (a, b) = (p.holder(1000 * U), p.holder(1000 * U));
        let mut l = vec![("first deposit", p.put(&a, 100 * U)), ("deposit, new receipt", p.put(&b, 77 * U)), ("deposit, old receipt", p.put(&b, 7 * U))];
        if wait > 0 { let ix = p.req(&a, U); l.push(("request", p.sign(&a, ix))); let ix = p.cancel(&a); l.push(("cancel", p.sign(&a, ix))); let ix = p.req(&a, U); p.sign(&a, ix); p.w.wait(wait); }
        let ix = p.wdr(&a, U, 1); l.push(("withdraw", p.sign(&a, ix)));
        for (n, r) in l { assert!(r.ok() && r.old.ok(), "{n}"); println!("A units | {} {} | {n} | {} | {}", ["insurance", "buffer"][kind as usize], if wait > 0 { "with a waiting time" } else { "" }, r.old.units, r.new.units); }
    } }
    finish("units");
}
