//! Incentives module: the old program (H_OLD, 0c6c67f) and the new one (H_NEW, 3cc2e41) run the same story, each in its own distributor.
//! Every side has a model written down from the source. After every transaction: accepted or refused as the model says, all records, payouts and every lamport as the model says.
//! The two models may differ only by the reasons in WHY. "pure" worlds leave those out and then need equal records on both sides. H_I13=<worlds>, H_I13N=<steps>, H_I13S=<seed>
use super::*;
use crate::incentives_kit as kit;
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
static T: Mutex<BTreeMap<String, (u64, u64, u64)>> = Mutex::new(BTreeMap::new());
fn tally(k: String, v: u64) -> u64 { let mut t = T.lock().unwrap_or_else(|e| e.into_inner()); let e = t.entry(k).or_insert((0, v, v)); e.0 += 1; e.1 = e.1.min(v); e.2 = e.2.max(v); e.0 }
fn bad(k: &str, what: String) { if tally(format!("BAD {k}"), 0) <= 3 { println!("I13 BAD {k}: {what}"); } if ev("H_STOP", 0) == 1 { std::process::exit(7); } }
fn print() { for (k, (n, a, b)) in T.lock().unwrap().iter() { println!("E12T\t{n}\t{a}\t{b}\t{k}"); } }
fn ev(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }
struct G(u64);
impl G { fn n(&mut self, m: u64) -> u64 { self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15); let mut z = self.0; z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9); z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB); (z ^ (z >> 31)) % m.max(1) } fn p(&mut self, c: u64) -> bool { self.n(100) < c } fn of<A: Clone>(&mut self, v: &[A]) -> A { v[self.n(v.len() as u64) as usize].clone() } }
fn wd(d: &[u8], o: usize) -> u64 { if d.len() < o + 8 { 0 } else { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) } }
type Rs<A> = Result<A, &'static str>;
fn ck(x: u128) -> Rs<u64> { if x < 1 << 64 { Ok(x as u64) } else { Err("overflow") } }
fn add(a: u64, b: u64) -> Rs<u64> { ck(a as u128 + b as u128) }
fn mul(a: u64, b: u64) -> Rs<u64> { ck(a as u128 * b as u128) }
fn md(a: u64, b: u64, c: u64) -> Rs<u64> { if c == 0 { Err("overflow") } else { ck(a as u128 * b as u128 / c as u128) } }
fn need(b: bool, w: &'static str) -> Rs<()> { if b { Ok(()) } else { Err(w) } }
fn force(a: u64, p: u64, from: u64, e: u64) -> u64 { if from != 0 && from <= e { p } else { a } }
fn taken(a: u64, p: u64, from: u64) -> u64 { if from != 0 && a < p { p } else { a } }
#[derive(Clone, Debug, Default, PartialEq)] struct Cfg { init: u64, ramp: u64, term: u64, len: u64, gen: u64, delay: u64, max: u64, act: u64, pend: u64, from: u64, count: u64, prop: u64, res: u64 }
#[derive(Clone, Debug, PartialEq)] struct Tgt { live: bool, kind: u8, prog: Address, act: u64, pend: u64, from: u64, prop: u64, payer: usize, l: u64 }
#[derive(Clone, Debug, PartialEq)] struct Pool { cap: u64, total: u64, minted: u64, l: u64 }
#[derive(Clone, Debug, PartialEq)] struct Chk { claimed: bool, t: usize, owner: usize, last: u64, seen: u64, score: u64, l: u64 }
#[derive(Clone, Debug, PartialEq)] struct Mark { id: u64, close: u64, payer: usize, l: u64 }
/// a receipt of the other program; `log` = (slot, shares not queued) as they really were
#[derive(Clone, Debug)] struct Rec { key: Address, live: bool, t: usize, kind: u8, prog: Address, owner: usize, shares: u64, queued: u64, start: u64, req: u64, log: Vec<(u64, u64)> }
#[derive(Clone, Debug)] struct Prop { key: [Address; 2], kind: u8, t: usize, tkind: u8, prog: Address, value: u64, id: u64, end: u64, state: u8 }
#[derive(Clone, Debug)] struct Run { r: usize, from: u64, to: u64, active: u64 }
#[derive(Clone, Debug)] enum Op { Pool(usize, u64, usize), Open(usize), Submit(usize, usize, u64, u8, usize, bool), Claim(usize, usize, u64, usize, bool), Apply(usize, usize), Veto(usize), CloseC(usize, u8, usize, bool), CloseA(usize) }
#[derive(Clone)] struct M { old: bool, c: Cfg, t: BTreeMap<usize, Tgt>, p: BTreeMap<(usize, u64), Pool>, k: BTreeMap<usize, Chk>, a: BTreeMap<usize, Mark>, bal: Vec<u64>, runs: Vec<Run>, lam: Vec<i128>, pre: BTreeMap<Address, u64>, note: Vec<&'static str>, rent: [u64; 4] }
/// what only one of the two programs refuses, by design
const WHY: [&str; 7] = ["a new target has no mark of its own", "pool for weight 0", "older proposal after a newer one", "score of another owner", "grace window", "kind above 2", "no record to close"];
struct Ctx<'a> { slot: u64, r: &'a [Rec], pr: &'a [Prop], hide: bool }
impl M {
    fn win(&self, e: u64) -> Rs<(u64, u64, u64)> { let s = add(self.c.gen, mul(e, self.c.len)?)?; let z = add(s, self.c.len)?; Ok((s, z, add(z, self.c.len / 2)?)) }
    /// pay the rent of a new record at `k`; gives its balance
    fn pay(&mut self, k: Address, i: usize, who: usize) -> u64 { let p = self.pre.remove(&k).unwrap_or(0); let r = self.rent[i]; self.lam[who] -= r.saturating_sub(p) as i128; r.max(p) }
    fn sched(&self, e: u64) -> u64 { let c = &self.c; (c.init as u128 + e as u128 * c.ramp as u128).min(c.term as u128) as u64 }
    fn step(&mut self, op: &Op, x: &Ctx, a: &Adr) -> Rs<()> {
        let s = x.slot; let now = if s >= self.c.gen { (s - self.c.gen) / self.c.len } else { return Err("before the start") };
        match *op {
            Op::Pool(t, e, who) => { let g = self.t.get(&t).filter(|g| g.live).ok_or("no target")?; need(e == now, "not the running epoch")?; need(!self.p.contains_key(&(t, e)), "pool exists")?; let w = force(g.act, g.pend, g.from, e); if !self.old { need(w > 0, "pool for weight 0")?; }
                let cap = md(md(self.sched(e), force(self.c.act, self.c.pend, self.c.from, e), 10_000)?, w, 10_000)?; let l = self.pay(a.pool(t, e), 1, who); self.p.insert((t, e), Pool { cap, total: 0, minted: 0, l }); Ok(()) }
            Op::Open(r) => { if self.old { return Ok(()); } let q = &x.r[r]; self.fits(q, q.t)?; need(!self.k.contains_key(&r), "checkpoint exists")?; let l = self.pay(a.chk(r), 2, q.owner); self.k.insert(r, Chk { claimed: false, t: q.t, owner: q.owner, last: 0, seen: 0, score: 0, l }); Ok(()) }
            Op::Submit(r, t, e, forfeit, who, signed) => { let q = &x.r[r]; self.fits(q, t)?; need(who == q.owner, "not the receipt's owner")?; need(signed || !self.k.contains_key(&r), "not signed")?; // whoever opens the checkpoint in the same transaction has signed
                let isnew = !self.k.contains_key(&r); if isnew { let l = self.pay(a.chk(r), 2, q.owner); self.k.insert(r, Chk { claimed: false, t, owner: q.owner, last: 0, seen: 0, score: 0, l }); }
                let k = self.k[&r].clone(); need(k.t == t, "checkpoint of another target")?; let p = self.p.get(&(t, e)).ok_or("no pool")?.clone(); need(p.cap > 0, "empty pool")?; let (st, en, op) = self.win(e)?; need(s < op, "submissions are over")?; need(k.last <= e, "older epoch")?;
                let fresh = k.last < e || (self.old && isnew); need(fresh || !k.claimed, "claimed already")?; need(!fresh || k.claimed || k.score == 0 || forfeit == 1, "unclaimed score")?;
                if !self.old && k.owner != who { need(fresh && (k.claimed || k.score == 0), "score of another owner")?; }
                let from = q.start.max(st).max(k.seen); let mut to = s.min(en); let active = q.shares.saturating_sub(q.queued); if self.old && !x.hide && q.req != 0 && q.req < en && q.req < to { let was = to.saturating_sub(from); to = to.min(q.req); if active > 0 && to.saturating_sub(from) < was { self.note.push("fewer slots because of a request"); } }
                let add_ = md(active, to.saturating_sub(from), self.c.len)?; let total = add(p.total, add_)?; let score = add(if fresh { 0 } else { k.score }, add_)?;
                // the old program stores the clock slot even when it stopped at the request
                let seen = if add_ > 0 { if self.old { s.min(en).max(k.seen) } else { to } } else { k.seen }; if add_ > 0 { self.runs.push(Run { r, from, to, active }); }
                self.p.get_mut(&(t, e)).unwrap().total = total; let l = k.l; self.k.insert(r, Chk { claimed: false, t, owner: q.owner, last: e, seen, score, l }); Ok(()) }
            Op::Claim(r, t, e, who, signed) => { let k = self.k.get(&r).ok_or("no checkpoint")?.clone(); let p = self.p.get(&(t, e)).ok_or("no pool")?.clone(); need(signed, "not signed")?; need(k.t == t, "checkpoint of another target")?; need(k.owner == who, "not the checkpoint's owner")?; need(k.last == e, "scored in another epoch")?; need(!k.claimed, "claimed already")?; need(k.score > 0, "no score")?; let (_, _, op) = self.win(e)?; need(s >= op, "claims are not open")?; need(p.cap > 0 && p.cap <= self.c.term, "empty pool")?;
                let pay = md(k.score, p.cap, p.total)?; let m = add(p.minted, pay)?; need(m <= p.cap, "over the cap")?; need(self.bal.iter().map(|b| *b as u128).sum::<u128>() + (pay as u128) < 1 << 64, "mint is full")?; self.p.get_mut(&(t, e)).unwrap().minted = m; self.k.get_mut(&r).unwrap().claimed = true; self.bal[who] += pay; Ok(()) }
            Op::Apply(i, who) => { let q = &x.pr[i]; need(q.state == 1, "not passed")?; need(q.kind != 0 || !self.old || !self.a.contains_key(&i), "applied already")?; need(q.kind == 0 || !self.a.contains_key(&i), "applied already")?; let dl = add(q.end, mul(add(self.c.delay, 2)?, self.c.len)?)?; need(s < dl, "deadline over")?; need(q.value <= 10_000, "value above the whole")?; let on = add(now, self.c.delay)?; let late = (s - self.c.gen) % self.c.len >= self.c.len / 2;
                match q.kind {
                    0 => { need(!self.t.get(&q.t).map_or(false, |g| g.live), "target exists")?; need(q.tkind <= if self.old { 4 } else { 2 }, "kind above 2")?; need(self.c.count < self.c.max, "too many targets")?; let res = add(self.c.res, q.value)?; need(res <= 10_000, "over the whole")?;
                        if self.old { let l = self.pay(a.mark(i), 3, who); self.a.insert(i, Mark { id: q.id, close: dl, payer: who, l }); } let l = match self.t.get(&q.t) { Some(h) => h.l, None => self.pay(a.tgt(q.t), 0, who) };
                        self.t.insert(q.t, Tgt { live: true, kind: q.tkind, prog: q.prog, act: 0, pend: q.value, from: on, prop: q.id, payer: who, l }); self.c.count += 1; self.c.res = res; }
                    1 => { let g = self.t.get(&q.t).filter(|g| g.live).ok_or("no target")?.clone(); if self.old { need(g.from != now || g.from == 0 || late, "grace window")?; } else { need(g.prop <= q.id, "older proposal after a newer one")?; } let o = taken(g.act, g.pend, g.from); need(o <= self.c.res, "reserve")?; let eff = force(g.act, g.pend, g.from, now); let res = add(self.c.res - o, eff.max(q.value))?; need(res <= 10_000, "over the whole")?;
                        self.c.res = res; let g = self.t.get_mut(&q.t).unwrap(); g.act = eff; g.pend = q.value; g.from = on; g.prop = q.id; let l = self.pay(a.mark(i), 3, who); self.a.insert(i, Mark { id: q.id, close: dl, payer: who, l }); }
                    _ => { if self.old { need(self.c.from != now || self.c.from == 0 || late, "grace window")?; } else { need(self.c.prop <= q.id, "older proposal after a newer one")?; } self.c.act = force(self.c.act, self.c.pend, self.c.from, now); self.c.pend = q.value; self.c.from = on; self.c.prop = q.id; let l = self.pay(a.mark(i), 3, who); self.a.insert(i, Mark { id: q.id, close: dl, payer: who, l }); }
                } Ok(()) }
            Op::Veto(i) => { let q = &x.pr[i]; need(q.state == 2, "not vetoed")?; if q.kind == 2 { need(self.c.prop == q.id, "another proposal waits")?; need(now < self.c.from, "in force already")?; self.c.pend = 0; self.c.from = 0; self.c.prop = 0; return Ok(()); }
                let g = self.t.get(&q.t).filter(|g| g.live).ok_or("no target")?.clone(); need(g.prop == q.id, "another proposal waits")?; need(now < g.from, "in force already")?; let o = taken(g.act, g.pend, g.from); need(o <= self.c.res, "reserve")?;
                if q.kind == 1 { self.c.res = self.c.res - o + g.act; let g = self.t.get_mut(&q.t).unwrap(); g.pend = 0; g.from = 0; g.prop = 0; } else { need(g.act == 0, "in force already")?; need(self.c.count > 0, "reserve")?; self.c.res -= o; self.c.count -= 1; if self.old { self.t.get_mut(&q.t).unwrap().live = false; } else { self.t.remove(&q.t); self.lam[g.payer] += g.l as i128; } } Ok(()) }
            Op::CloseC(r, f, who, signed) => { let k = self.k.get(&r).ok_or("no checkpoint")?.clone(); need(signed, "not signed")?; need(k.owner == who, "not the checkpoint's owner")?; need(k.claimed || k.score == 0 || f == 1, "unclaimed score")?; let (_, _, op) = self.win(k.last)?; need(s >= op, "claims are not open")?; self.k.remove(&r); self.lam[who] += k.l as i128; Ok(()) }
            Op::CloseA(i) => { need(self.old || x.pr[i].kind != 0, "a new target has no mark of its own")?; let m = self.a.get(&i).ok_or("no mark")?.clone(); need(s >= m.close, "deadline not over")?; self.a.remove(&i); self.lam[m.payer] += m.l as i128; Ok(()) }
        }
    }
    fn fits(&self, q: &Rec, t: usize) -> Rs<()> { let g = self.t.get(&t).filter(|g| g.live).ok_or("no target")?; need(q.live, "no receipt")?; need(g.kind <= 2, "no receipt")?; need(q.t == t && q.prog == g.prog && (q.kind == 0) == (g.kind == 0), "receipt of something else") }
}
/// the addresses of one side
struct Adr { p: Address, cfg: Address, tk: Vec<Address>, rk: Vec<Address>, pk: Vec<Address>, memo: std::cell::RefCell<HashMap<(u8, usize, u64), Address>> }
impl Adr {
    fn m(&self, k: (u8, usize, u64), f: impl Fn() -> Address) -> Address { if let Some(a) = self.memo.borrow().get(&k) { return *a; } let a = f(); self.memo.borrow_mut().insert(k, a); a }
    fn tgt(&self, t: usize) -> Address { self.m((0, t, 0), || kit::target_of(self.p, self.cfg, self.tk[t])) }
    fn pool(&self, t: usize, e: u64) -> Address { let g = self.tgt(t); self.m((1, t, e), || kit::pool_of(self.p, g, e)) }
    fn chk(&self, r: usize) -> Address { self.m((2, r, 0), || kit::checkpoint_of(self.p, self.cfg, self.rk[r])) }
    fn mark(&self, i: usize) -> Address { self.m((3, i, 0), || kit::applied_of(self.p, self.cfg, self.pk[i])) }
}
struct W { s: LiteSVM, fee: Address, p: [Address; 2], gov: Address, realm: Address, a: [Adr; 2], m: Vec<M>, mint: [Address; 2], dest: [Vec<Address>; 2], own: Vec<Address>, r: Vec<Rec>, pr: Vec<Prop>, prev: [Vec<u8>; 0], hide: bool }
fn elf(k: &str) -> Vec<u8> { std::fs::read(std::env::var(k).unwrap()).unwrap() }
fn meta(k: Address, w: bool, s: bool) -> AccountMeta { AccountMeta { pubkey: k, is_writable: w, is_signer: s } }
fn tx(p: Address, ixs: &[Instruction]) -> Transaction { let mut l = vec![2u8]; l.extend(1_400_000u32.to_le_bytes()); let mut v = vec![Instruction { program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(), accounts: vec![], data: l }]; v.extend_from_slice(ixs); Transaction::new_unsigned(Message::new(&v, Some(&p))) }
fn put(s: &mut LiteSVM, k: Address, o: Address, d: Vec<u8>, l: u64) { s.set_account(k, Account { lamports: l, data: d, owner: o, executable: false, rent_epoch: 0 }).unwrap(); }
fn rec_bytes(q: &Rec, tk: Address, owner: Address) -> Vec<u8> { let v = q.kind == 0; let mut d = vec![0u8; if v { 152 } else { 136 }]; d[0..4].copy_from_slice(if v { b"PVLR" } else { b"INSR" }); let (t, o, s) = if v { (8, 40, 72) } else { (16, 48, 8) }; d[t..t + 32].copy_from_slice(tk.as_ref()); d[o..o + 32].copy_from_slice(owner.as_ref()); for (o, x) in [(s, q.shares), (88, q.queued), (104, q.start), (112, q.req)] { d[o..o + 8].copy_from_slice(&x.to_le_bytes()); } d }
fn prop_bytes(q: &Prop, realm: Address, tk: Address) -> Vec<u8> { let mut d = vec![0u8; 144]; d[0..4].copy_from_slice(&0x50525647u32.to_le_bytes()); d[4] = q.state; d[5] = q.kind; d[6] = q.tkind; d[8..40].copy_from_slice(realm.as_ref()); d[48..80].copy_from_slice(tk.as_ref()); d[80..112].copy_from_slice(q.prog.as_ref()); for (o, x) in [(40, q.id), (112, q.value), (120, q.end)] { d[o..o + 8].copy_from_slice(&x.to_le_bytes()); } d }
fn old_alloc(p: Address, payer: Address, rec: Address, kind: u8, l: u64, k1: Address, k2: [u8; 32]) -> Instruction { let mut d = vec![5u8, kind]; d.extend(l.to_le_bytes()); d.extend(k1.as_ref()); d.extend(k2); Instruction { program_id: p, accounts: vec![meta(payer, true, true), meta(rec, true, false), meta(kit::SYS, false, false)], data: d } }
impl W {
    fn slot(&self) -> u64 { let c: Clock = self.s.get_sysvar(); c.slot }
    fn time(&mut self, x: u64) { let mut c: Clock = self.s.get_sysvar(); c.slot = x; self.s.set_sysvar(&c); put(&mut self.s, self.fee, Address::default(), vec![], 1 << 50); }
    fn ixs(&self, i: usize, m: &M, op: &Op) -> Vec<Instruction> {
        let (a, p, c) = (&self.a[i], self.p[i], self.a[i].cfg); let ow = |w: usize| self.own[w]; let old = i == 0; let mut v = vec![]; let miss = |k: Address, j: usize| m.rent[j].saturating_sub(m.pre.get(&k).copied().unwrap_or(0));
        match *op {
            Op::Pool(t, e, who) => if old { let k = a.pool(t, e); let mut b = [0u8; 32]; b[..8].copy_from_slice(&e.to_le_bytes()); if !m.p.contains_key(&(t, e)) { v.push(old_alloc(p, ow(who), k, 0, miss(k, 1), a.tgt(t), b)); } let mut d = vec![1u8]; d.extend(e.to_le_bytes()); v.push(Instruction { program_id: p, accounts: vec![meta(c, false, false), meta(a.tgt(t), false, false), meta(k, true, false)], data: d }); } else { v.push(kit::ix_open_pool(p, c, a.tgt(t), ow(who), e)); },
            Op::Open(r) => { let q = &self.r[r]; let k = a.chk(r); let _ = k; if !old { v.push(kit::ix_open_checkpoint(p, c, a.tgt(q.t), q.key, ow(q.owner))); } }
            Op::Submit(r, t, e, f, who, signed) => { let q = &self.r[r]; if !m.k.contains_key(&r) { let k = a.chk(r); v.push(if old { old_alloc(p, ow(q.owner), k, 1, miss(k, 2), c, q.key.to_bytes()) } else { kit::ix_open_checkpoint(p, c, a.tgt(t), q.key, ow(q.owner)) }); } let mut x = kit::ix_submit(p, c, a.tgt(t), a.pool(t, e), a.chk(r), q.key, ow(who), signed); x.data = vec![2, f]; v.push(x); }
            Op::Claim(r, t, e, who, signed) => { let mut x = kit::ix_claim(p, c, a.pool(t, e), a.chk(r), ow(who), self.mint[i], self.dest[i][who]); x.accounts[3].is_signer = signed; v.push(x); }
            Op::Apply(j, who) => { let q = &self.pr[j]; let k = q.key[i]; if old { if !m.a.contains_key(&j) { v.push(old_alloc(p, ow(who), a.mark(j), 2, miss(a.mark(j), 3), c, k.to_bytes())); } if q.kind == 0 && !m.t.contains_key(&q.t) { v.push(old_alloc(p, ow(who), a.tgt(q.t), 3, miss(a.tgt(q.t), 0), c, a.tk[q.t].to_bytes())); } v.push(Instruction { program_id: p, accounts: vec![meta(c, true, false), meta(k, false, false), meta(a.mark(j), true, false), meta(a.tgt(q.t), true, false)], data: vec![4] }); }
                else { v.push(match q.kind { 0 => kit::ix_add_target(p, c, k, ow(who), a.tk[q.t]), 1 => kit::ix_apply_weight(p, c, k, ow(who), a.tgt(q.t)), _ => kit::ix_apply_rate(p, c, k, ow(who)) }); } }
            Op::Veto(j) => { let q = &self.pr[j]; let k = q.key[i]; if old { v.push(Instruction { program_id: p, accounts: vec![meta(c, true, false), meta(k, false, false), meta(a.tgt(q.t), true, false)], data: vec![8] }); } else { v.push(match q.kind { 0 => kit::ix_veto_add(p, c, k, a.tgt(q.t), ow(m.t.get(&q.t).map_or(0, |g| g.payer))), 1 => kit::ix_veto_weight(p, c, k, a.tgt(q.t)), _ => kit::ix_veto_rate(p, c, k) }); } }
            Op::CloseC(r, f, who, signed) => v.push(kit::ix_close_checkpoint(p, c, a.chk(r), ow(who), signed, &[6, f])),
            Op::CloseA(j) => { let who = ow(m.a.get(&j).map_or(0, |x| x.payer)); v.push(if old { Instruction { program_id: p, accounts: vec![meta(c, false, false), meta(self.pr[j].key[0], false, false), meta(a.mark(j), true, false), meta(who, true, false)], data: vec![7] } } else { kit::ix_close_applied(p, a.mark(j), who) }); }
        } v
    }
    fn lam(&self) -> Vec<u64> { self.own.iter().map(|k| self.s.get_account(k).map_or(0, |a| a.lamports)).collect() }
    /// what the model says about a group of steps in one transaction: the new state, the refusal, the instructions up to it
    fn plan(&self, i: usize, ops: &[Op]) -> (M, Rs<()>, Vec<Instruction>) { let x = Ctx { slot: self.slot(), r: &self.r, pr: &self.pr, hide: self.hide }; let mut m = self.m[i].clone(); m.lam = vec![0; self.own.len()]; m.note.clear(); let mut v = vec![]; for op in ops { v.extend(self.ixs(i, &m, op)); if let Err(w) = m.step(op, &x, &self.a[i]) { return (m, Err(w), v); } } (m, Ok(()), v) }
    fn side(&mut self, i: usize, ops: &[Op], name: &str) -> Rs<()> {
        let (m, want, ixs) = self.plan(i, ops); let l0 = self.lam(); let sd = ["old", "new"][i]; let got = self.s.send_transaction(tx(self.fee, &ixs));
        let (err, cu) = match &got { Ok(m) => (None, m.compute_units_consumed), Err(f) => (Some(format!("{:?}", f.err)), f.meta.compute_units_consumed) };
        match (&err, &want) { (None, Ok(())) => { tally(format!("{name} | {sd} accepts, CU"), cu); let l1 = self.lam(); for w in 0..l0.len() { if l1[w] as i128 - l0[w] as i128 != m.lam[w] { bad(&format!("{sd} lamports"), format!("{ops:?} owner {w}: {} want {}", l1[w] as i128 - l0[w] as i128, m.lam[w])); } } for n in &m.note { tally(format!("{sd} | {n}"), 0); } let from = self.m[i].runs.len(); self.m[i] = m; self.look(i, ops); self.rules(i, from, ops); }
            (Some(e), Err(w)) => { let e = e.split("InstructionError(").last().unwrap_or("").to_string(); tally(format!("{name} | {sd} refuses | {w} | {}", e.trim_end_matches(')')), cu); if e.contains("Insufficient") || e.contains("Exceeded") { bad("the test itself", e); } }
            (None, Err(w)) => bad(&format!("{sd} accepts {name}, the model refuses: {w}"), format!("{ops:?} slot {} {:?}", self.slot(), self.m[i].c)), (Some(e), Ok(())) => bad(&format!("{sd} refuses {name}, the model accepts"), format!("{e} {ops:?} slot {} {:?}", self.slot(), self.m[i].c)) } want
    }
    /// every record on the chain against the model
    fn look(&self, i: usize, ops: &[Op]) {
        let (m, a, old, p) = (&self.m[i], &self.a[i], i == 0, self.p[i]); let g = |k: Address| self.s.get_account(&k).unwrap_or_default(); let no = |w: &str, k: String| bad(&format!("{} record: {w}", ["old", "new"][i]), format!("{k} after {ops:?}")); let kb = |d: &[u8], o: usize, k: &Address| d.len() >= o + 32 && d[o..o + 32] == k.to_bytes();
        let c = g(a.cfg); let d = &c.data; let h = Cfg { init: wd(d, 104), ramp: wd(d, 112), term: wd(d, 120), len: wd(d, 128), gen: wd(d, 136), delay: wd(d, 144), max: wd(d, 152), act: wd(d, 160), pend: wd(d, 168), from: wd(d, 176), count: wd(d, 184), prop: wd(d, 192), res: wd(d, 200) }; if h != m.c || c.owner != p || d.len() != 208 || d[..4] != *b"INCG" || !kb(d, 8, &self.mint[i]) || !kb(d, 40, &self.gov) || !kb(d, 72, &self.realm) { no("config", format!("{h:?} want {:?}", m.c)); }
        for t in 0..a.tk.len() { let c = g(a.tgt(t)); let d = &c.data; match m.t.get(&t) { None => if c.owner == p || !d.is_empty() { no("a target that should not be there", format!("{t}")); }, Some(x) => { let o = if old { 136 } else { 128 }; if c.owner != p || c.lamports != x.l || (d.len() >= 8 && d[..4] == *b"INCT") != x.live || (x.live && (d[4] != x.kind || !kb(d, 8, &a.cfg) || !kb(d, 40, &a.tk[t]) || !kb(d, 72, &x.prog) || [wd(d, 104), wd(d, 112), wd(d, 120), wd(d, o)] != [x.act, x.pend, x.from, x.prop] || (!old && !kb(d, 136, &self.own[x.payer])))) { no("target", format!("{t} {x:?} {} {} {d:?}", c.lamports, c.owner)); } } } }
        let hot: Vec<(usize, u64)> = m.p.keys().rev().take(40).cloned().collect(); for (t, e) in hot { let x = &m.p[&(t, e)]; let c = g(a.pool(t, e)); let d = &c.data; if c.owner != p || c.lamports != x.l || d.len() != 104 || d[..4] != *b"INCP" || !kb(d, 8, &a.cfg) || !kb(d, 72, &a.tgt(t)) || [wd(d, 40), wd(d, 48), wd(d, 56), wd(d, 64)] != [e, x.cap, x.total, x.minted] { no("pool", format!("{t} {e} {x:?} {} {:?}", c.lamports, [wd(d, 40), wd(d, 48), wd(d, 56), wd(d, 64)])); } }
        for r in 0..self.r.len() { let c = g(a.chk(r)); let d = &c.data; match m.k.get(&r) { None => if c.owner == p || !d.is_empty() { no("a checkpoint that should not be there", format!("{r}")); }, Some(x) => { let blank = old && x.last == 0 && x.score == 0 && x.seen == 0 && d.len() == 160 && d[..4] == [0; 4]; if c.owner != p || c.lamports != x.l || d.len() != 160 || (!blank && (d[..4] != *b"INCK" || (d[4] == 1) != x.claimed || !kb(d, 8, &a.cfg) || !kb(d, 40, &a.tgt(x.t)) || !kb(d, 72, &self.r[r].key) || !kb(d, 104, &self.own[x.owner]) || [wd(d, 136), wd(d, 144), wd(d, 152)] != [x.last, x.seen, x.score])) { no("checkpoint", format!("{r} {x:?} {} {:?}", c.lamports, [wd(d, 136), wd(d, 144), wd(d, 152)])); } } } }
        for j in 0..self.pr.len() { let c = g(a.mark(j)); let d = &c.data; match m.a.get(&j) { None => if c.owner == p || !d.is_empty() { no("a mark that should not be there", format!("{j}")); }, Some(x) => if c.owner != p || c.lamports != x.l || d.len() < 80 || d[..4] != *b"INCA" || !kb(d, 8, &a.cfg) || !kb(d, 40, &self.pr[j].key[i]) || wd(d, 72) != x.id || (!old && (wd(d, 80) != x.close || !kb(d, 88, &self.own[x.payer]))) { no("mark", format!("{j} {x:?}")); } } }
        let sup = wd(&g(self.mint[i]).data, 36); if sup != m.bal.iter().sum::<u64>() { no("supply", format!("{sup}")); } for w in 0..self.own.len() { if wd(&g(self.dest[i][w]).data, 64) != m.bal[w] { no("coins", format!("{w}")); } }
    }
    /// what must hold whatever the program does
    fn rules(&self, i: usize, from: usize, ops: &[Op]) {
        let m = &self.m[i]; let sd = ["old", "new"][i]; let mut e: BTreeMap<u64, (u128, u128)> = BTreeMap::new(); for ((_, ep), p) in &m.p { let x = e.entry(*ep).or_default(); x.0 += p.cap as u128; x.1 += p.minted as u128; if p.minted > p.cap { bad(&format!("{sd} RULE a pool minted more than its cap"), format!("{ops:?}")); } } for (ep, x) in &e { if x.0 > m.sched(*ep) as u128 || x.1 > x.0 { bad(&format!("{sd} RULE more than the schedule"), format!("{ep} {x:?}")); } }
        if m.t.values().filter(|g| g.live).map(|g| taken(g.act, g.pend, g.from)).sum::<u64>() != m.c.res || m.c.res > 10_000 { bad(&format!("{sd} RULE reserve"), format!("{ops:?}")); } if m.t.values().filter(|g| g.live).count() as u64 != m.c.count { bad(&format!("{sd} RULE count"), String::new()); }
        for n in from..m.runs.len() { let q = &m.runs[n]; if m.runs[..n].iter().any(|z| z.r == q.r && z.to > q.from) { bad(&format!("{sd} RULE a slot counted twice"), format!("{q:?}")); }
            // the money really was there, not queued, in every slot that is paid
            let log = &self.r[q.r].log; let mut least = u64::MAX; for (j, (s, a)) in log.iter().enumerate() { let end = log.get(j + 1).map_or(u64::MAX, |x| x.0); if *s < q.to && end > q.from && end > *s { least = least.min(*a); } } if log.first().map_or(true, |x| x.0 > q.from) || least < q.active { bad(&format!("{sd} RULE paid for money that was not there"), format!("{q:?} {log:?}")); } }
    }
}
include!("inc13w.rs");
include!("inc13a.rs");
include!("inc13r.rs");
