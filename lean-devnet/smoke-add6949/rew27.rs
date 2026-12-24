//! Reward: the old file (config 360 bytes) and the new one (368, the lowest rate at 360) in two worlds that are otherwise equal.
//! Pair mode: lowest rate always 1000, the epoch always signs. Alone (R_SAME=1): the new file in both worlds, any lowest rate; the judge looks.
use super::*;
use crate::new_market::{ix_new_market, Terms, MARKET_SIZE, NOBODY};
use crate::pair::{self, Watch};
use crate::world::elf;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

// the new layout
const C_AUTH_BUMP: usize = 4;
const C_CORE: usize = 8;
const C_DEX: usize = 40;
const C_MKT: usize = 72;
const C_QM: usize = 104;
const C_QV: usize = 136;
const C_TM: usize = 168;
const C_ES: usize = 200;
const C_TP: usize = 232;
const C_ACT: usize = 264;
const C_SLOTS: usize = 296;
const C_MIN: usize = 304;
const C_RATE: usize = 312;
const C_ID: usize = 320;
const C_QUOTE: usize = 328;
const C_ROLL: usize = 336;
const C_PEND: usize = 344;
const C_MID: usize = 352;
const C_LOW: usize = 360;
const E_SET: usize = 4;
const E_CFG: usize = 8;
const E_ID: usize = 40;
const E_POT: usize = 48;
const E_VIRT: usize = 56;
const E_TOT: usize = 64;
const E_PAID: usize = 72;
const E_START: usize = 80;
const E_END: usize = 88;
const B_CFG: usize = 8;
const B_EP: usize = 40;
const B_WHO: usize = 72;
const B_ID: usize = 104;
const B_AMT: usize = 112;
// Core's market
const M_STATUS: usize = 4;
const M_ID: usize = 8;
const M_DEX: usize = 16;
const M_REWARD_KEY: usize = 80;
const M_STALE: usize = 264;
const M_REW: usize = 400;
const T22: Address = Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const MAX_RATE: u128 = 1_000_000_000_000;

#[derive(Clone)]
struct G(u64);
impl G {
    fn next(&mut self) -> u64 { self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15); let mut z = self.0; z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9); z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB); z ^ (z >> 31) }
    fn n(&mut self, n: usize) -> usize { (self.next() % n.max(1) as u64) as usize }
    fn p(&mut self, percent: usize) -> bool { self.n(100) < percent }
    fn of<T: Copy>(&mut self, l: &[T]) -> T { l[self.n(l.len())] }
    fn range(&mut self, a: u64, b: u64) -> u64 { a + self.next() % (b.max(a) - a + 1) }
    /// of any size: as often small as large
    fn size(&mut self, bits: u32) -> u64 { let b = self.range(0, bits as u64); (1u64 << b) + if b == 0 { 0 } else { self.next() % (1 << b) } }
    fn key(&mut self) -> Address { let mut b = [0u8; 32]; for c in b.chunks_mut(8) { c.copy_from_slice(&self.next().to_le_bytes()); } b[0] |= 1; Address::new_from_array(b) }
}
fn w(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }
fn put(d: &mut [u8], o: usize, v: u64) { d[o..o + 8].copy_from_slice(&v.to_le_bytes()) }
fn ad(d: &[u8], o: usize) -> Address { Address::new_from_array(d[o..o + 32].try_into().unwrap()) }
fn meta(k: Address, writable: bool, signer: bool) -> AccountMeta { AccountMeta { pubkey: k, is_signer: signer, is_writable: writable } }
static COUNT: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
fn count(k: String) { *COUNT.lock().unwrap().entry(k).or_default() += 1; }

/// R_SAME=1: both worlds run a file with the new layout (to see what the judge notices on its own)
fn one_layout() -> bool { static S: std::sync::OnceLock<bool> = std::sync::OnceLock::new(); *S.get_or_init(|| std::env::var("R_SAME").is_ok()) }
/// A record in the new layout, written in the old one: without the lowest rate.
fn to_old(d: &[u8]) -> Vec<u8> { if d.len() == 368 && !one_layout() { d[..360].to_vec() } else { d.to_vec() } }

type Acc = Account;
#[derive(Clone)]
struct Cfg { key: Address, auth: Address, d: usize, m: usize, t: usize, qv: Address, es: Address, eps: Vec<Address>, left: u64 }
#[derive(Clone)]
struct R {
    a: LiteSVM, b: LiteSVM, g: G, z: G, pay: Address, core: Address, rew: Address, other: Address, noop: Address,
    dex: Vec<Address>, vault: Vec<Address>, qm: Vec<Address>, tm: Vec<Address>, mk: Vec<Address>, md: Vec<usize>,
    who: Vec<Address>, qt: Vec<Vec<Address>>, tt: Vec<Vec<Address>>, c: Vec<Cfg>, rc: Vec<Address>, dead: Vec<Address>, paid: HashMap<Address, u128>,
    extra: HashMap<Address, i64>, size: Option<(Address, usize, usize)>, slow: bool, seed: u64, step: usize, kind: &'static str, log: Vec<String>,
}

impl R {
    fn new(seed: u64) -> R {
        let mut g = G(seed.wrapping_mul(0x5851F42D4C957F2D) ^ 0x26);
        let mk = || mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
        let (mut a, mut b) = (mk(), mk());
        let (core, rew, other, noop, pay) = (g.key(), g.key(), g.key(), g.key(), g.key());
        let f = |k: &str, d: &str| std::env::var(k).unwrap_or(d.into());
        for (s, r) in [(&mut a, f("R_OLD", "reward-old.so")), (&mut b, f("R_NEW", "reward-new.so"))] {
            for (k, n) in [(core, "percolator-new.so"), (rew, r.as_str()), (other, r.as_str()), (noop, "noop.so")] { s.add_program(k, &elf(n)).unwrap(); }
            set_slot(s, 1000);
        }
        if std::env::var("SBF_TRACE_DIR").is_ok() { a.set_invocation_inspect_callback(Watch { which: 0, core: rew }); b.set_invocation_inspect_callback(Watch { which: 1, core: rew }); }
        let mut r = R { a, b, z: G(seed ^ 0x99), pay, core, rew, other, noop, dex: vec![], vault: vec![], qm: vec![], tm: vec![], mk: vec![], md: vec![], who: vec![], qt: vec![], tt: vec![], c: vec![], rc: vec![], dead: vec![], paid: HashMap::new(), extra: HashMap::new(), size: None, slow: false, seed, step: 0, kind: "histories", log: vec![], g };
        // R_FREEZE=1: quote mints with a freeze authority, like USDC, and DEXes that allow it
        let freeze = std::env::var("R_FREEZE").is_ok();
        r.set(pay, 1 << 50, vec![], SYSTEM_PROGRAM_ID);
        for _ in 0..2 { let k = r.g.key(); r.qm.push(k); let mut m = make_spl_mint(6, 1 << 63, &pay); if freeze { m[46] = 1; m[50..82].copy_from_slice(pay.as_ref()); } r.set(k, 10_000_000, m, TOKEN_PROGRAM_ID); }
        for i in 0..2 { let k = r.g.key(); r.tm.push(k); r.set(k, 10_000_000, make_spl_mint([9, 0][i], 1 << 62, &pay), TOKEN_PROGRAM_ID); }
        for _ in 0..4 {
            let k = r.g.key(); r.set(k, 1 << 40, vec![], SYSTEM_PROGRAM_ID); r.who.push(k);
            let mut l = [vec![], vec![]];
            for i in 0..2 { let (q, t) = (r.qm[i], r.tm[i]); for (n, m, v) in [(0, q, 0u64), (1, t, 1 << 59)] { let x = r.g.key(); r.set(x, 10_000_000, make_spl_token_account(&m, &k, v), TOKEN_PROGRAM_ID); l[n].push(x); } }
            let [q, t] = l; r.qt.push(q); r.tt.push(t);
        }
        for i in 0..2 {
            let k = r.g.key(); r.set(k, 10_000_000, vec![0; 80], core); r.dex.push(k);
            let v = derive_dex_vault(&core, &k).0; r.vault.push(v);
            let ix = Instruction { program_id: core, accounts: vec![meta(k, true, true), meta(pay, true, true), meta(r.qm[i], false, false), meta(v, true, false), meta(TOKEN_PROGRAM_ID, false, false), meta(SYSTEM_PROGRAM_ID, false, false)], data: vec![0, freeze as u8] };
            r.both(&ix).unwrap();
        }
        for i in 0..4 { r.reward(i % 2, None); }
        r
    }

    // ---- the two worlds ----
    fn set(&mut self, k: Address, lamports: u64, d: Vec<u8>, owner: Address) {
        let o = to_old(&d);
        let more = self.a.minimum_balance_for_rent_exemption(o.len()) as i64 - self.a.minimum_balance_for_rent_exemption(d.len()) as i64;
        self.extra.insert(k, more);
        self.a.set_account(k, Account { lamports: (lamports as i64 + if lamports > 0 { more } else { 0 }) as u64, data: o, owner, executable: false, rent_epoch: 0 }).unwrap();
        self.b.set_account(k, Account { lamports, data: d, owner, executable: false, rent_epoch: 0 }).unwrap();
    }
    fn get(&self, k: &Address) -> Acc { Account { rent_epoch: 0, ..self.b.get_account(k).unwrap_or_default() } }
    fn d(&self, k: &Address) -> Vec<u8> { self.get(k).data }
    fn tok(&self, k: &Address) -> u64 { let d = self.d(k); if d.len() == 165 { w(&d, 64) } else { 0 } }
    fn slot(&self) -> u64 { get_slot(&self.b) }
    fn to_slot(&mut self, s: u64) { set_slot(&mut self.a, s); set_slot(&mut self.b, s); }
    fn n(&self, k: String) { count(format!("{}: {k}", if self.kind == "histories" { "world" } else { self.kind })); }
    fn bad(&self, what: &str) -> ! {
        eprintln!("R BAD seed {} step {} {}: {what}", self.seed, self.step, self.kind);
        for l in self.log.iter().rev().take(10).rev() { eprintln!("R    {l}"); }
        panic!("R BAD {what}")
    }
    fn must(&self, ok: bool, what: impl Fn() -> String) { if !ok { self.bad(&what()); } }

    /// Pair mode keeps to the question: lowest rate 1000, all 33 bytes or fewer than 25, and the epoch record signs.
    fn hold(&self, ix: &mut Instruction) {
        if one_layout() || !(ix.program_id == self.rew || ix.program_id == self.other) { return; }
        if ix.data.first() == Some(&0) { if ix.data.len() >= 33 { put(&mut ix.data, 25, 1000); } else { let n = ix.data.len().min(24); ix.data.truncate(n); } }
        if ix.data.first() == Some(&1) && ix.accounts.len() > 1 { ix.accounts[1].is_signer = true; }
    }
    /// One call to both files; everything that comes out is compared.
    fn both(&mut self, ix: &Instruction) -> Result<u64, String> {
        let mut ix = ix.clone(); self.hold(&mut ix); let ix = &ix;
        let t = Transaction::new_unsigned(Message::new(&[ix.clone()], Some(&self.pay)));
        let keys = t.message.account_keys.clone();
        let run = |s: &mut LiteSVM| {
            let (res, m) = match s.send_transaction(t.clone()) { Ok(m) => ("ok".to_string(), m), Err(e) => (format!("{:?}", e.err), e.meta) };
            let logs: Vec<String> = m.logs.iter().map(|l| if l.contains(" consumed ") { l.split(" consumed ").next().unwrap().to_string() } else { l.clone() }).collect();
            (res, m.compute_units_consumed, logs, format!("{:?} {:?}", m.inner_instructions, m.return_data))
        };
        let (x, y) = (run(&mut self.a), run(&mut self.b));
        let op = if ix.program_id == self.rew || ix.program_id == self.other { format!("op {}", ix.data.first().map_or(-1, |b| *b as i32)) } else { "others".into() };
        self.log.push(format!("{} {op} {} slot {} {:?} {:?}", self.step, y.0, self.slot(), &ix.data[..ix.data.len().min(25)], ix.accounts.iter().map(|a| format!("{}{}{}", &a.pubkey.to_string()[..5], if a.is_signer { "S" } else { "" }, if a.is_writable { "W" } else { "" })).collect::<Vec<_>>()));
        if self.log.len() > 40 { self.log.drain(..20); }
        // Each file asks for at least the size of its record, then for the marker, then for the exact size. An account whose length (made by
        // `odd`) one file takes for long enough or right and the other does not is refused by both, for another reason.
        if let Some((_, o, n)) = self.size {
            let apart = [(96, 96), (360, 368), (120, 120)].iter().any(|&(p, q)| (o < p) != (n < q) || (o == p) != (n == q));
            if x.0 != y.0 && x.0 != "ok" && y.0 != "ok" && apart {
                count(format!("wrong size, both refuse, another reason: {op} old {o} bytes: {}, new {n} bytes: {}", x.0, y.0));
                return Err(y.0);
            }
        }
        self.must(x.0 == y.0, || format!("DIFF {op}: old {} new {} {:?}", x.0, y.0, self.size));
        self.must(x.2 == y.2, || format!("DIFF {op}: logs {:?} / {:?}", x.2, y.2));
        self.must(x.3 == y.3, || format!("DIFF {op}: inner calls or return data"));
        self.same(&keys, &op);
        if op != "others" {
            count(format!("{} {op} {}", self.kind, if y.0 == "ok" { "accepted" } else { "refused" }));
            count(format!("answer {op} {}", y.0));
            count(format!("units {op} {}: new - old = {:+}", if y.0 == "ok" { "accepted" } else { "refused" }, y.1 as i64 - x.1 as i64));
        }
        if y.0 == "ok" { Ok(y.1) } else { Err(y.0) }
    }
    fn same(&self, keys: &[Address], op: &str) {
        for k in keys {
            let (p, q) = (self.a.get_account(k), self.b.get_account(k));
            let (Some(p), Some(q)) = (&p, &q) else { self.must(p.is_none() == q.is_none(), || format!("DIFF {op}: account {k} is there in one only")); continue };
            if p.executable && q.executable { continue; }
            self.must(p.owner == q.owner && p.lamports as i64 == q.lamports as i64 + if q.lamports > 0 { self.extra.get(k).copied().unwrap_or(0) } else { 0 }, || format!("DIFF {op}: owner or lamports of {k}: {} {}", p.lamports, q.lamports));
            if p.data.len() == q.data.len() { self.must(p.data == q.data, || format!("DIFF {op}: data of {k}")); continue; }
            // a record of a wrong size: each file must leave it alone, `odd` looks at that
            if !(p.data.len() == 360 && q.data.len() == 368) { continue; }
            let low = if &q.data[..4] == b"REWM" { 1000 } else { 0 };
            self.must(p.data == q.data[..360] && w(&q.data, C_LOW) == low, || format!("DIFF {op}: data of {k} at {:?}, lowest {}", (0..45).filter(|i| w(&p.data, 8 * i) != w(&q.data, 8 * i)).map(|i| 8 * i).collect::<Vec<_>>(), w(&q.data, C_LOW)));
        }
    }

    // ---- things ----
    fn market(&mut self, d: usize, key: Address, auth: Address) {
        self.set(key, 30_000_000, vec![0; MARKET_SIZE], self.core);
        let t = Terms { reward_recipient: auth, max_staleness: 50, ..Terms::of(self.who[0]) };
        let ix = ix_new_market(self.core, self.dex[d], key, self.qm[d], self.who[0], &t);
        self.both(&ix).unwrap();
    }
    fn reward(&mut self, d: usize, on: Option<usize>) {
        let key = self.g.key();
        let auth = Address::find_program_address(&[b"rewm", key.as_ref()], &self.rew).0;
        let m = match on { Some(m) => m, None => { let k = self.g.key(); self.market(d, k, auth); self.mk.push(k); self.md.push(d); self.mk.len() - 1 } };
        let t = self.g.n(2);
        let (qv, es) = (self.g.key(), self.g.key());
        self.set(key, 10_000_000, vec![0; 368], self.rew);
        self.set(qv, 10_000_000, make_spl_token_account(&self.qm[d], &auth, 0), TOKEN_PROGRAM_ID);
        self.set(es, 10_000_000, make_spl_token_account(&self.tm[t], &auth, 0), TOKEN_PROGRAM_ID);
        self.c.push(Cfg { key, auth, d, m, t, qv, es, eps: vec![], left: 0 });
    }
    fn ix(&self, data: Vec<u8>, accounts: Vec<AccountMeta>) -> Instruction { Instruction { program_id: self.rew, accounts, data } }
    fn ix0(&self, i: usize, slots: u64, min: u64, rate: u64, low: u64) -> Instruction {
        let c = &self.c[i]; let r = |k| meta(k, false, false);
        let data = [&[0u8][..], &slots.to_le_bytes(), &min.to_le_bytes(), &rate.to_le_bytes(), &low.to_le_bytes()].concat();
        self.ix(data, vec![meta(c.key, true, true), r(self.core), r(self.dex[c.d]), r(self.mk[c.m]), r(c.auth), r(self.qm[c.d]), r(c.qv), r(self.tm[c.t]), r(c.es), r(TOKEN_PROGRAM_ID)])
    }
    fn ix1(&self, i: usize, ep: Address) -> Instruction {
        let c = &self.c[i]; let (r, x) = (|k| meta(k, false, false), |k| meta(k, true, false));
        self.ix(vec![1], vec![x(c.key), meta(ep, true, true), x(self.dex[c.d]), x(self.mk[c.m]), r(c.auth), r(self.qm[c.d]), x(self.vault[c.d]), x(c.qv), r(TOKEN_PROGRAM_ID), r(self.core)])
    }
    fn ix2(&self, i: usize, ep: Address, rc: Address, u: usize, amount: u64) -> Instruction {
        let c = &self.c[i]; let (r, x) = (|k| meta(k, false, false), |k| meta(k, true, false));
        let new = self.d(&rc).iter().all(|b| *b == 0);
        self.ix([&[2u8][..], &amount.to_le_bytes()].concat(), vec![r(c.key), x(ep), meta(rc, true, new), meta(self.who[u], false, true), x(self.tt[u][c.t]), x(c.es), x(self.tm[c.t]), r(TOKEN_PROGRAM_ID)])
    }
    fn ix3(&self, i: usize, ep: Address) -> Instruction {
        let c = &self.c[i]; let (r, x) = (|k| meta(k, false, false), |k| meta(k, true, false));
        self.ix(vec![3], vec![x(c.key), x(ep), r(c.auth), x(c.es), x(self.tm[c.t]), r(TOKEN_PROGRAM_ID)])
    }
    fn ix4(&self, rc: Address) -> Option<Instruction> {
        let d = self.d(&rc); if d.len() != 120 || &d[..4] != b"BIDR" { return None; }
        let c = self.c.iter().find(|c| c.key == ad(&d, B_CFG))?; let u = self.who.iter().position(|k| *k == ad(&d, B_WHO))?;
        let (r, x) = (|k| meta(k, false, false), |k| meta(k, true, false));
        Some(self.ix(vec![4], vec![x(c.key), r(ad(&d, B_EP)), x(rc), meta(self.who[u], true, true), r(c.auth), x(c.qv), x(self.qt[u][c.d]), r(self.qm[c.d]), r(TOKEN_PROGRAM_ID)]))
    }
    fn epoch(&mut self) -> Address { let k = self.g.key(); self.set(k, 5_000_000, vec![0; 96], self.rew); k }
    fn receipt(&mut self) -> Address { let k = self.g.key(); let l = self.g.range(1_800_000, 9_000_000); self.set(k, l, vec![0; 120], self.rew); k }
    fn fees(&mut self, m: usize, n: u64) {
        let (k, v) = (self.mk[m], self.vault[self.md[m]]);
        let (mut x, mut y) = (self.get(&k), self.get(&v));
        if x.data.len() != MARKET_SIZE { return; }
        let (r, t) = (w(&x.data, M_REW), w(&y.data, 64));
        let (Some(r), Some(t)) = (r.checked_add(n), t.checked_add(n)) else { return };
        put(&mut x.data, M_REW, r); put(&mut y.data, 64, t);
        self.set(k, x.lamports, x.data, x.owner); self.set(v, y.lamports, y.data, y.owner);
    }
    fn gift(&mut self, k: Address, n: u64) { let mut x = self.get(&k); if x.data.len() == 165 { let v = w(&x.data, 64); if let Some(v) = v.checked_add(n) { put(&mut x.data, 64, v); self.set(k, x.lamports, x.data, x.owner); } } }
    fn core_ix(&self, data: Vec<u8>, a: Vec<AccountMeta>) -> Instruction { Instruction { program_id: self.core, accounts: a, data } }
    /// The market goes through its real end in Core: price too old, wind-down, resolved.
    fn end(&mut self, m: usize) -> bool {
        let k = self.mk[m]; let d = self.d(&k); if d.len() != MARKET_SIZE { return false; }
        if d[M_STATUS] == 0 { let s = self.slot() + w(&d, M_STALE) + 1; self.to_slot(s); let ix = self.core_ix(vec![14], vec![meta(k, true, false)]); if let Err(e) = self.both(&ix) { self.bad(&format!("Core 14: {e}")); } if self.g.p(20) && self.kind != "exit" { return false; } }
        if self.d(&k)[M_STATUS] == 1 { let ix = self.core_ix(vec![16], vec![meta(k, true, false)]); if let Err(e) = self.both(&ix) { self.bad(&format!("Core 16: {e}")); } }
        true
    }
    fn closed(&mut self, m: usize) -> bool { let k = self.mk[m]; let ix = self.core_ix(vec![26], vec![meta(k, true, false), meta(self.who[0], true, false)]); self.both(&ix).is_ok() }

    // ---- the judge of the new file ----
    fn go(&mut self, ix: &Instruction, class: &str) -> Result<u64, String> {
        let mut ix = ix.clone(); self.hold(&mut ix); let ix = &ix;
        let keys: HashSet<Address> = ix.accounts.iter().map(|a| a.pubkey).collect();
        let pre: HashMap<Address, Acc> = keys.iter().map(|k| (*k, self.get(k))).collect();
        if self.kind == "histories" && ix.program_id == self.rew && !one_layout() && self.z.p(60) { self.odd(ix, &pre); }
        let r = self.both(ix);
        if !class.is_empty() { count(format!("spoiled, {class}: {}", if r.is_ok() { "accepted" } else { "refused" })); }
        if r.is_err() { for k in &keys { if *k != self.pay { self.must(self.get(k) == pre[k], || format!("a refused call changed {k}")); } } return r; }
        if ix.program_id != self.rew { self.must(ix.program_id == self.other, || "?".into()); return r; }
        self.judge(ix, &pre);
        self.sums();
        r
    }
    fn judge(&mut self, ix: &Instruction, pre: &HashMap<Address, Acc>) {
        let k = |i: usize| ix.accounts[i].pubkey;
        let mut want: HashMap<Address, Acc> = pre.clone();
        want.remove(&self.pay);
        let slot = self.slot();
        let op = ix.data[0];
        let full = |a: u128, b: u128, c: u128| (a * b / c) as u64;
        let c0 = pre[&k(0)].data.clone();
        let edit = |m: &mut HashMap<Address, Acc>, a: Address, o: usize, v: u64| put(&mut m.get_mut(&a).unwrap().data, o, v);
        macro_rules! mv { ($a:expr, $o:expr, $d:expr) => { { let a = $a; let v = w(&want[&a].data, $o) as i128 + $d as i128; self.must(v >= 0 && v < 1 << 64, || format!("op {op}: a number out of range")); edit(&mut want, a, $o, v as u64); } } }
        let signed = |i: usize| ix.accounts[i].is_signer;
        match op {
            0 => {
                self.must(signed(0) && c0.iter().take(4).all(|b| *b == 0), || "op 0 on a config that is in use or did not sign".into());
                let (auth, bump) = Address::find_program_address(&[b"rewm", k(0).as_ref()], &self.rew);
                let (dx, m) = (&pre[&k(2)], &pre[&k(3)]);
                self.must(k(4) == auth && dx.owner == k(1) && m.owner == k(1) && ad(&m.data, M_DEX) == k(2) && ad(&m.data, M_REWARD_KEY) == auth, || "op 0 for a market that does not pay this reward".into());
                for (v, t) in [(6, 5), (8, 7)] { let d = &pre[&k(v)].data; self.must(ad(d, 0) == k(t) && ad(d, 32) == auth && w(d, 64) == 0 && d[72..76] == [0; 4] && d[129..133] == [0; 4], || "op 0 with a bad token account".into()); }
                let (s, min, rate, low) = (w(&ix.data, 1), w(&ix.data, 9), w(&ix.data, 17), w(&ix.data, 25));
                self.must((32..=216_000).contains(&s) && (1..=4_611_686_018_427).contains(&min) && low >= 1 && low <= rate && rate <= 1_000_000_000_000, || "op 0 with bad terms".into());
                let mut d = vec![0u8; 368];
                d[..4].copy_from_slice(b"REWM"); d[C_AUTH_BUMP] = bump; d[6] = pre[&k(5)].data[44]; d[7] = pre[&k(7)].data[44];
                for (o, n) in [(C_CORE, 1), (C_DEX, 2), (C_MKT, 3), (C_QM, 5), (C_QV, 6), (C_TM, 7), (C_ES, 8), (C_TP, 9)] { d[o..o + 32].copy_from_slice(k(n).as_ref()); }
                put(&mut d, C_SLOTS, s); put(&mut d, C_MIN, min); put(&mut d, C_RATE, rate); put(&mut d, C_MID, w(&m.data, M_ID)); put(&mut d, C_LOW, low);
                self.n(format!("set up, lowest rate {}", match low { 1 => "1", 2..=999 => "2 to 999", 1000 => "1000", 1_000_000_000_000 => "10^12", _ => "others" }));
                want.get_mut(&k(0)).unwrap().data = d;
            }
            1 => {
                self.must(signed(1), || "an epoch record that did not sign".into());
                self.must(w(&c0, C_QUOTE) == 0, || "an epoch starts beside an open one".into());
                let m = &pre[&k(3)];
                let live = m.owner == k(9) && m.data.len() == MARKET_SIZE && &m.data[..4] == b"MKTP" && ad(&m.data, M_DEX) == k(2) && w(&m.data, M_ID) == w(&c0, C_MID) && ad(&m.data, M_REWARD_KEY) == k(4);
                let claim = if live { w(&m.data, M_REW) } else { 0 };
                let over = !live || m.data[M_STATUS] == 2;
                let (total, min, rate) = (w(&c0, C_ROLL) as u128 + claim as u128, w(&c0, C_MIN) as u128, w(&c0, C_RATE) as u128);
                self.must(total > 0 && (total >= min || over), || "an epoch with too small a pot".into());
                let last = over && (total < min || total == 1);
                let pot = if last || rate < 250_000 { total } else { total.min(((1u128 << 62) - 1) * 1_000_000 / rate) };
                let virt = if last { 0 } else { (pot * rate + 999_999) / 1_000_000 };
                let e = k(1);
                self.must(last || virt > 0, || "no reserve bid for a pot".into());
                self.must(k(3) == ad(&c0, C_MKT) && k(9) == ad(&c0, C_CORE) && pre[&e].data.len() == 96 && pre[&e].data[..4] == [0; 4], || "an epoch in a used account".into());
                let id = w(&c0, C_ID) + 1;
                let mut d = vec![0u8; 96];
                d[..4].copy_from_slice(b"EPCH"); d[E_CFG..E_CFG + 32].copy_from_slice(k(0).as_ref());
                put(&mut d, E_ID, id); put(&mut d, E_POT, pot as u64); put(&mut d, E_VIRT, virt as u64); put(&mut d, E_START, slot); put(&mut d, E_END, slot + w(&c0, C_SLOTS));
                want.get_mut(&e).unwrap().data = d;
                want.get_mut(&k(0)).unwrap().data[C_ACT..C_ACT + 32].copy_from_slice(e.as_ref());
                edit(&mut want, k(0), C_ID, id); edit(&mut want, k(0), C_QUOTE, pot as u64); edit(&mut want, k(0), C_ROLL, (total - pot) as u64);
                if claim > 0 { edit(&mut want, k(3), M_REW, 0); mv!(ad(&c0, C_QV), 64, claim); mv!(k(6), 64, -(claim as i128)); }
                if let Some(c) = self.c.iter_mut().find(|c| c.key == k(0)) { c.eps.push(e); }
                self.n(format!("epochs, {}{}", if over { "market over" } else { "market open" }, if last { ", last small pot" } else if pot < total { ", pot cut" } else { "" }));
            }
            2 => {
                let e = pre[&k(1)].data.clone(); let r = pre[&k(2)].data.clone(); let n = w(&ix.data, 1);
                self.must(signed(3) && n > 0 && slot < w(&e, E_END) && e[E_SET] == 0 && ad(&c0, C_ACT) == k(1) && ad(&e, E_CFG) == k(0), || "a bid that is late, empty or for another epoch".into());
                let fresh = r[..4] == [0; 4];
                self.must(if fresh { signed(2) } else { ad(&r, B_WHO) == k(3) && ad(&r, B_EP) == k(1) && ad(&r, B_CFG) == k(0) }, || "a bid into somebody else's receipt".into());
                let mut d = r.clone();
                if fresh { d[..8].copy_from_slice(b"BIDR\0\0\0\0"); put(&mut d, B_AMT, 0); }
                d[B_CFG..B_CFG + 32].copy_from_slice(k(0).as_ref()); d[B_EP..B_EP + 32].copy_from_slice(k(1).as_ref()); d[B_WHO..B_WHO + 32].copy_from_slice(k(3).as_ref());
                put(&mut d, B_ID, w(&e, E_ID));
                want.get_mut(&k(2)).unwrap().data = d;
                mv!(k(2), B_AMT, n); mv!(k(1), E_TOT, n); mv!(k(4), 64, -(n as i128)); mv!(k(5), 64, n);
                self.must(ad(&pre[&k(4)].data, 32) == k(3) && k(5) == ad(&c0, C_ES), || "tokens of somebody who did not sign".into());
                if fresh { self.dead.retain(|x| *x != k(2)); self.rc.push(k(2)); } else { self.n("bids into a used receipt".into()); }
            }
            3 => {
                let e = pre[&k(1)].data.clone();
                self.must(slot >= w(&e, E_END) && e[E_SET] == 0 && ad(&c0, C_ACT) == k(1) && w(&c0, C_QUOTE) > 0, || "settled too early or twice".into());
                let (pot, virt, tot, rate) = (w(&e, E_POT) as u128, w(&e, E_VIRT) as u128, w(&e, E_TOT) as u128, w(&c0, C_RATE) as u128);
                let paid = if tot == 0 { 0 } else { full(pot, tot, tot + virt) };
                mv!(k(0), C_ROLL, pot as u64 - paid); mv!(k(0), C_PEND, paid); edit(&mut want, k(0), C_QUOTE, 0);
                let cap = (rate * 2).min(MAX_RATE); let low = w(&c0, C_LOW) as u128;
                let next = if tot > 0 && tot >= virt { (tot * 1_000_000 / pot).max(low).min(cap) } else if tot > 0 && 4 * tot >= virt { rate } else { (rate / 2).max(low) };
                self.must(low <= next && next <= MAX_RATE, || format!("rate {next} with lowest {low}"));
                self.n(format!("rate after settling {}", if next == low { "at the lowest" } else if next == MAX_RATE { "10^12" } else if next < 1000 { "between, below 1000" } else { "between" }));
                edit(&mut want, k(0), C_RATE, next as u64);
                want.get_mut(&k(1)).unwrap().data[E_SET] = 1; edit(&mut want, k(1), E_PAID, paid);
                if tot > 0 { mv!(k(3), 64, -(tot as i128)); mv!(k(4), 36, -(tot as i128)); }
                self.must(k(3) == ad(&c0, C_ES) && k(4) == ad(&c0, C_TM), || "burned somewhere else".into());
                self.n(format!("settled, {}", if tot == 0 { "no bid" } else if tot >= virt { "bids above the reserve" } else if 4 * tot >= virt { "bids above a quarter" } else { "few bids" }));
            }
            4 => {
                let (e, r) = (pre[&k(1)].data.clone(), pre[&k(2)].data.clone());
                self.must(signed(3) && ad(&r, B_WHO) == k(3) && ad(&r, B_EP) == k(1) && ad(&r, B_CFG) == k(0) && e[E_SET] == 1, || "a claim that is not his or too early".into());
                self.must(!self.dead.contains(&k(2)), || "claimed twice".into());
                let (pot, virt, tot, n) = (w(&e, E_POT) as u128, w(&e, E_VIRT) as u128, w(&e, E_TOT) as u128, w(&r, B_AMT) as u128);
                let pay = if tot == 0 { 0 } else { full(pot, n, tot + virt) };
                mv!(k(0), C_PEND, -(pay as i128)); if pay > 0 { mv!(ad(&c0, C_QV), 64, -(pay as i128)); mv!(k(6), 64, pay); }
                let l = pre[&k(2)].lamports; want.get_mut(&k(3)).unwrap().lamports += l;
                *want.get_mut(&k(2)).unwrap() = Acc::default();
                let p = self.paid.entry(k(1)).or_default(); *p += pay as u128; let p = *p;
                self.must(p <= w(&e, E_PAID) as u128, || "an epoch paid out more than it owes".into());
                self.rc.retain(|x| *x != k(2)); self.dead.push(k(2));
                self.n(format!("claims, {}", if pay == 0 { "worth 0" } else { "paid" }));
            }
            _ => self.bad("an operation that does not exist"),
        }
        for (key, a) in &want {
            let is = self.get(key);
            if a.lamports == 0 { self.must(is.lamports == 0 && is.data.iter().all(|b| *b == 0), || format!("op {op}: {key} is still there")); continue; }
            self.must(is.lamports == a.lamports && is.owner == a.owner && is.data == a.data, || format!("op {op}: {key} ({} bytes) is not what it should be: {:?}", a.data.len(), (0..a.data.len() / 8).filter(|i| is.data.len() == a.data.len() && w(&is.data, 8 * i) != w(&a.data, 8 * i)).map(|i| (8 * i, w(&is.data, 8 * i), w(&a.data, 8 * i))).collect::<Vec<_>>()));
        }
    }
    /// The money of every reward: what it owes is in the vault, the bids of the open epoch are in the escrow, the receipts add up.
    fn sums(&self) {
        for c in &self.c {
            let d = self.d(&c.key);
            if d.len() != 368 || &d[..4] != b"REWM" { continue; }
            self.must(w(&d, C_LOW) >= 1 && w(&d, C_LOW) <= w(&d, C_RATE) && w(&d, C_RATE) as u128 <= MAX_RATE, || "rate out of its range".into());
            let owed = w(&d, C_PEND) as u128 + w(&d, C_ROLL) as u128 + w(&d, C_QUOTE) as u128;
            self.must(self.tok(&c.qv) as u128 >= owed, || "the vault holds less than is owed".into());
            let (mut open, mut parts) = (0u128, 0u128);
            for r in &self.rc { let r = self.d(r); if ad(&r, B_CFG) != c.key { continue; } let e = self.d(&ad(&r, B_EP)); let n = w(&r, B_AMT) as u128;
                if e[E_SET] == 0 { open += n; } else if w(&e, E_TOT) > 0 { parts += w(&e, E_POT) as u128 * n / (w(&e, E_TOT) as u128 + w(&e, E_VIRT) as u128); } }
            self.must(parts <= w(&d, C_PEND) as u128, || "open claims are worth more than the record says".into());
            if w(&d, C_QUOTE) > 0 { let e = self.d(&ad(&d, C_ACT)); self.must(e[E_SET] == 0 && w(&e, E_TOT) as u128 == open && self.tok(&c.es) as u128 >= open, || format!("bids {open}, epoch {}, escrow {}", w(&e, E_TOT), self.tok(&c.es))); } else { self.must(open == 0, || "bids without an epoch".into()); }
        }
        count("books checked".into());
    }

    // ---- wrong inputs ----
    fn any(&mut self) -> Address {
        let mut l = vec![self.pay, self.core, self.rew, self.other, self.noop, TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID];
        for v in [&self.dex, &self.vault, &self.qm, &self.tm, &self.mk, &self.who, &self.rc] { l.extend(v); }
        for c in &self.c { l.extend([c.key, c.auth, c.qv, c.es]); l.extend(c.eps.iter().rev().take(3)); }
        for v in self.qt.iter().chain(&self.tt) { l.extend(v); }
        self.g.of(&l)
    }
    fn spoil(&mut self, ix: &mut Instruction) -> &'static str {
        let n = ix.accounts.len(); let j = self.g.n(n);
        match self.g.n(15) {
            0 => { ix.accounts[j].pubkey = self.any(); "another account" }
            1 => { let k = self.g.n(n); ix.accounts[j].pubkey = ix.accounts[k].pubkey; "an account twice" }
            2 => { let s: Vec<usize> = (0..n).filter(|j| ix.accounts[*j].is_signer).collect(); if s.is_empty() { return "nobody signs"; } let j = self.g.of(&s); ix.accounts[j].is_signer = false; "a signature is missing" }
            3 => { let s: Vec<usize> = (0..n).filter(|j| ix.accounts[*j].is_signer).collect(); if s.is_empty() { return "nobody signs"; } let j = self.g.of(&s); let u = self.who.clone(); ix.accounts[j].pubkey = self.g.of(&u); "somebody else signs" }
            4 | 5 => {
                let (k, a) = (ix.accounts[j].pubkey, self.get(&ix.accounts[j].pubkey)); if a.executable || a.data.is_empty() { return "nothing to copy"; }
                let o = [self.other, self.noop, SYSTEM_PROGRAM_ID, self.rew, self.core]; let o = self.g.of(&o); let mut a = a;
                if o == a.owner { return "nothing to copy"; } // only the owner itself writes its records
                if a.data.len() == 165 { put(&mut a.data, 64, 1 << 40); }
                let f = self.g.key(); self.set(f, a.lamports, a.data, o); for x in &mut ix.accounts { if x.pubkey == k { x.pubkey = f; } } "a copy that another program owns" }
            6 => { ix.accounts.remove(j); "an account missing" }
            7 => { let k = self.any(); let j = self.g.n(n + 1); ix.accounts.insert(j, meta(k, true, false)); "an account too many" }
            8 => { let k = self.g.n(n); ix.accounts.swap(j, k); "two accounts swapped" }
            9 => { ix.accounts[j].is_writable ^= true; "writable or not" }
            10 => { let k = self.g.n(ix.data.len() + 3); ix.data.resize(k, 0); "data cut or longer" }
            11 => { if ix.data.is_empty() { return "no data"; } let k = self.g.n(ix.data.len()); ix.data[k] ^= 1 << self.g.n(8); "a bit of the data" }
            12 => { if ix.data.len() < 9 { return "no number"; } let o = 1 + 8 * self.g.n((ix.data.len() - 1) / 8); let v = match self.g.n(5) { 0 => 0, 1 => 1, 2 => u64::MAX, 3 => 1 << 63, _ => 1 << self.g.n(64) }; put(&mut ix.data, o, v); "an extreme number" }
            13 => { let i = self.g.n(self.c.len()); let (x, y) = (ix.accounts[0].pubkey, self.c[i].clone()); if let Some(c) = self.c.iter().find(|c| c.key == x).cloned() { let all = self.g.p(50); let t = self.g.n(4); for a in &mut ix.accounts { for (n, (f, g)) in [(c.key, y.key), (c.auth, y.auth), (c.qv, y.qv), (c.es, y.es)].into_iter().enumerate() { if a.pubkey == f && (all || n == t) { a.pubkey = g; } } } } "of another reward" }
            _ => { if let Some(a) = ix.accounts.iter_mut().find(|a| a.pubkey == TOKEN_PROGRAM_ID) { a.pubkey = if self.g.p(50) { T22 } else { self.noop }; } "another token program" }
        }
    }
    /// The same call with other numbers in the records, the token accounts, the mints, the market or the data, or with a record of a wrong size. Only compared; then all is put back.
    fn odd(&mut self, ix: &Instruction, pre: &HashMap<Address, Acc>) {
        let mut l: Vec<Address> = pre.iter().filter(|(_, a)| !a.executable && a.data.len() >= 80).map(|x| *x.0).collect(); l.sort();
        if l.is_empty() { return; }
        for _ in 0..4 {
            self.kind = "odd numbers";
            let mut ix = ix.clone();
            if self.z.p(10) {
                self.kind = "wrong size";
                let k = self.z.of(&l); let x = self.get(&k); let by = self.z.of(&[-1i64, 1, -8, 8, -16, 16, -48, 48, -80, 8000]);
                let cut = |d: &[u8]| { let mut d = d.to_vec(); d.resize((d.len() as i64 + by).max(0) as usize, 0); d };
                for (s, d) in [(&mut self.a, cut(&to_old(&x.data))), (&mut self.b, cut(&x.data))] { let mut a = s.get_account(&k).unwrap(); a.data = d; a.lamports = 200_000_000; s.set_account(k, a).unwrap(); }
                self.extra.insert(k, 0);
                let was = (self.a.get_account(&k), self.b.get_account(&k));
                self.size = Some((k, was.0.as_ref().unwrap().data.len(), was.1.as_ref().unwrap().data.len()));
                let r = self.both(&ix);
                self.size = None;
                let now = (self.a.get_account(&k), self.b.get_account(&k));
                if x.owner == self.rew { self.must(r.is_err(), || format!("a record of {} bytes {by:+} was accepted", x.data.len())); }
                if r.is_err() { self.must(was == now, || "a refused call changed a record of a wrong size".into()); }
                else {
                    // did this call move or burn tokens? Read from the token accounts and mints themselves, and from the market's fees
                    let place: Vec<usize> = (0..ix.accounts.len()).filter(|i| ix.accounts[*i].pubkey == k).collect();
                    let moves = pre.iter().any(|(q, a)| { let now = self.d(q); let o = match a.data.len() { 165 => 64, 82 => 36, MARKET_SIZE => M_REW, _ => return false }; now.len() >= o + 8 && w(&now, o) != w(&a.data, o) });
                    let gone = ix.data[0] == 1 && { let (m, c) = (self.d(&ix.accounts[3].pubkey), &pre[&ix.accounts[0].pubkey].data); m.len() != MARKET_SIZE || w(&m, M_ID) != w(c, C_MID) || ad(&m, M_REWARD_KEY) != ix.accounts[4].pubkey };
                    count(format!("wrong size accepted, op {} account {place:?}, tokens moved: {moves}{}", ix.data[0], if gone { ", the market is not the reward's any more" } else { "" }));
                }
                count(format!("wrong size, op {}: {} bytes of {}: {}", ix.data.first().map_or(-1, |b| if *b < 5 { *b as i32 } else { -1 }), x.data.len(), if x.owner == self.rew { "Reward" } else if x.owner == self.core { "Core" } else { "SPL Token or others" }, if r.is_ok() { "accepted" } else { "refused" }));
            } else {
                for _ in 0..self.z.range(1, 3) {
                    let z = &mut self.z;
                    let some = |z: &mut G, x: u64| match z.n(14) { 0 => 0, 1 => 1, 2 => u64::MAX, 3 => 1 << 63, 4 => x.wrapping_add(1), 5 => x.wrapping_sub(1), 6 => x << z.n(20), 7 => x >> z.n(20), 8 => 1 << z.n(64), 9 => u64::MAX >> z.n(64), 10 => z.next(), 11 => x.saturating_mul(1000), 12 => x / 1000, _ => x ^ (1 << z.n(64)) };
                    if z.p(12) && ix.data.len() > 9 { let o = 1 + 8 * z.n((ix.data.len() - 1) / 8); let v = some(z, w(&ix.data, o)); put(&mut ix.data, o, v); continue; }
                    let k = z.of(&l); let mut a = self.b.get_account(&k).unwrap_or_default(); if a.data.len() < 80 { continue; }
                    let o = match a.data.len() { 368 if z.p(85) => 296 + 8 * z.n(8), 96 if z.p(85) => 40 + 8 * z.n(7), 120 if z.p(80) => 104 + 8 * z.n(2), 165 if z.p(80) => 64, 82 if z.p(50) => 36, MARKET_SIZE if z.p(60) => z.of(&[0, 8, M_REW]), n => 8 * z.n(n / 8) };
                    let v = some(z, w(&a.data, o));
                    // byte 5 of a config is the burn mode of the old file, see `gone`
                    put(&mut a.data, o, v); if a.data.len() == 368 { a.data[5] = 0; if !one_layout() { put(&mut a.data, C_LOW, w(&self.get(&k).data, C_LOW)); if &a.data[..4] != b"REWM" { put(&mut a.data, C_LOW, 0); } } }
                    self.set(k, a.lamports, a.data, a.owner);
                }
            }
            if self.kind != "wrong size" { let _ = self.both(&ix); }
            for (k, a) in pre { if !a.executable { self.set(*k, a.lamports, a.data.clone(), a.owner); } }
        }
        self.kind = "histories";
    }

    /// Starting rate and lowest rate. In pair mode the lowest is 1000.
    fn rates(&mut self, r: u64) -> (u64, u64) {
        if !one_layout() { return (r, 1000); }
        match self.g.n(8) { 0 => (r, 1), 1 => (1, 1), 2 => { let r = self.g.range(1, 999); (r, self.g.range(1, r)) } 3 => { let r = self.g.range(1, 999); (r, r) } 4 => (1_000_000_000_000, 1_000_000_000_000), 5 => (r.min(1_000_000_000_000), r.min(1_000_000_000_000)), 6 => { let l = self.g.size(39).min(1_000_000_000_000); (self.g.range(l, 1_000_000_000_000), l) } _ => (r, self.g.range(1, r)) }
    }
    // ---- what happens next ----
    fn act(&mut self) {
        let i = self.g.n(self.c.len());
        let c = self.c[i].clone();
        let d = self.d(&c.key);
        let (used, open) = (d.len() == 368 && &d[..4] == b"REWM", d.len() == 368 && w(&d, C_QUOTE) > 0);
        let ep = ad(&d, C_ACT);
        let end = if open { w(&self.d(&ep), E_END) } else { 0 };
        let mut ix = if !used && self.g.p(75) { let m = self.g.size(30).max(1); let r = match self.g.n(3) { 0 => 1_000_000, 1 => self.g.range(1_000, 1_000_000_000_000), _ => self.g.size(39).max(1000) }; let s = self.g.of(&[32u64, 50, 200]); let (r, l) = self.rates(r); self.ix0(i, s, m, r, l) } else { match self.g.n(100) {
            0..=9 => { let s = self.slot(); let n = match self.g.n(5) { 0 if end > s => end - 1, 1 | 2 if end > s => end, 3 => s + 1, _ => s + self.g.range(1, 20) }; self.to_slot(n.max(s)); return; }
            10..=21 => { let n = match self.g.n(12) { 0 => self.g.size(61), 1 => self.g.size(48), _ => self.g.size(34) }; self.fees(c.m, n); return; }
            22 => { if self.g.p(50) { let k = self.g.of(&[c.qv, c.es]); let n = self.g.size(40); self.gift(k, n); } return; }
            23 => { if self.g.p(40) { self.end(c.m); if self.g.p(40) && self.closed(c.m) && self.g.p(70) { let k = self.mk[c.m]; let auth = if self.g.p(70) { c.auth } else { self.who[1] }; self.market(self.md[c.m], k, auth); count("markets made again at the same address".into()); } } return; }
            24 => { if self.c.len() < 7 { let on = if self.g.p(20) { Some(c.m) } else { None }; self.reward(c.d, on); } return; }
            25..=29 => { let s = self.g.of(&[32u64, 32, 33, 60, 200, 216_000, 31, 216_001]); let m = match self.g.n(6) { 0 => 4_611_686_018_427, 1 => 4_611_686_018_428, 2 => 0, _ => self.g.size(30) }; let r = match self.g.n(8) { 0 => 999, 1 => 1000, 2 => 1_000_000_000_000, 3 => 1_000_000_000_001, 4 => 1_000_000, 5 => 249_999, _ => self.g.size(39).max(1000) }; let (mut r, mut l) = self.rates(r); if one_layout() { match self.g.n(8) { 0 => l = 0, 1 => l = r + 1, 2 => r = 1_000_000_000_001, 3 => (r, l) = (1_000_000_000_001, 1_000_000_000_001), 4 => r = 0, _ => {} } } self.ix0(i, s, m, r, l) }
            30..=46 => { if !used || open && self.g.p(90) { if used { let n = end.max(self.slot()); if self.g.p(30) { self.to_slot(n); } } let e = self.epoch(); self.ix1(i, e) } else { let e = if self.g.p(5) && !c.eps.is_empty() { self.g.of(&c.eps) } else { self.epoch() }; self.ix1(i, e) } }
            47..=68 => {
                if !open && self.g.p(90) { return; }
                let u = self.g.n(4);
                let mine: Vec<Address> = self.rc.iter().copied().filter(|r| { let r = self.d(r); ad(&r, B_WHO) == self.who[u] && (ad(&r, B_EP) == ep) }).collect();
                let e = if self.g.p(4) && !c.eps.is_empty() { self.g.of(&c.eps) } else { ep };
                let v = if d.len() == 368 && open { w(&self.d(&ep), E_VIRT) } else { 1 };
                let r = if !mine.is_empty() && self.g.p(75) { self.g.of(&mine) } else if self.g.p(5) && !self.dead.is_empty() { let k = self.dead.clone(); let k = self.g.of(&k); self.set(k, 3_000_000, vec![0; 120], self.rew); k } else { self.receipt() };
                let n = match self.g.n(8) { 0 => 1, 1 => self.g.size(58), 2 => v, 3 => v / 4, 4 => (v / 4).saturating_sub(1), 5 => v / 100 + 1, _ => { let x = self.g.range(1, 300); (v as u128 * x as u128 / 100).min(1 << 58) as u64 } }.min(self.tok(&self.tt[u][c.t]).max(1));
                self.ix2(i, e, r, u, n.max(1))
            }
            69..=82 => { if !open && self.g.p(85) { return; } if self.g.p(70) { let n = end.max(self.slot()); self.to_slot(n); } let e = if self.g.p(5) && !c.eps.is_empty() { self.g.of(&c.eps) } else { ep }; self.ix3(i, e) }
            _ => { let l = self.rc.clone(); if l.is_empty() { return; } let r = self.g.of(&l); match self.ix4(r) { Some(x) => x, None => return } }
        } };
        let class = if self.g.p(25) { let s = self.spoil(&mut ix); if self.g.p(20) { self.spoil(&mut ix); } s } else { "" };
        let _ = self.go(&ix, class);
    }

    /// On a copy: every open epoch is settled by anybody, every receipt is paid in any order, none twice, and then all quote that is left is sold.
    fn exit(&self) {
        let mut c = self.clone();
        c.kind = "exit";
        for i in 0..c.c.len() {
            let x = c.d(&c.c[i].key); if x.len() != 368 || &x[..4] != b"REWM" { continue; }
            if w(&x, C_QUOTE) > 0 { let e = ad(&x, C_ACT); let n = w(&c.d(&e), E_END).max(c.slot()); c.to_slot(n); let ix = c.ix3(i, e); if let Err(e) = c.go(&ix, "") { c.bad(&format!("STUCK, an epoch cannot be settled: {e}")); } }
        }
        let mut l = c.rc.clone();
        for k in (1..l.len()).rev() { let r = c.g.n(k + 1); l.swap(k, r); }
        for r in l {
            let Some(ix) = c.ix4(r) else { c.bad("STUCK, a receipt of nobody") };
            if let Err(e) = c.go(&ix, "") { c.bad(&format!("STUCK, a claim is refused: {e}")); }
            count("exit: claims paid".into());
            let again = c.both(&ix).is_err(); c.must(again, || "claimed twice".into());
        }
        for i in 0..c.c.len() {
            let f = c.c[i].clone();
            let x = c.d(&f.key); if x.len() != 368 || &x[..4] != b"REWM" { continue; }
            let tokens = c.get(&c.tm[f.t]); if w(&tokens.data, 36) < 1 << 60 { continue; }
            let m = c.d(&c.mk[f.m]); if m.len() == MARKET_SIZE && &m[..4] == b"MKTP" { c.end(f.m); }
            // One bidder buys all that is left. A pot is cut to what 2^62 - 1 units of the bid token buy at the current rate. An epoch
            // without a bid halves the rate, so he waits while pots are cut. R_BID=3: he always bids three times the reserve.
            let (mut rounds, always3) = (0, std::env::var("R_BID").is_ok());
            loop {
                let before = c.d(&f.key);
                let e = c.epoch(); let ix = c.ix1(i, e);
                match c.go(&ix, "") { Ok(_) => {} Err(x) if x.contains("Custom(408)") => break, Err(x) if x.contains("ArithmeticOverflow") => { count("exit: two sums over 64 bits, left out".into()); return; } Err(e) => { let m = ad(&x, C_MKT); c.bad(&format!("STUCK, quote cannot be sold: {e}; reward {i}, its market {m} is the one I hand over: {}, key in the record {}, live {}", m == c.mk[f.m], ad(&c.d(&m), M_REWARD_KEY) == f.auth, c.d(&m).len())) } }
                rounds += 1; if rounds > 200 { let l = w(&c.d(&f.key), C_LOW); c.must(one_layout() && l >= 250_000, || "STUCK, the quote does not come to an end".into()); c.slow = true; }
                let open = c.d(&f.key); let v = w(&c.d(&e), E_VIRT);
                let cut = w(&open, C_ROLL) > 0;
                let r = c.receipt();
                let n = if always3 { v.saturating_mul(3).min(1 << 61).max(1) } else if cut && w(&open, C_RATE) > w(&open, C_LOW) { 0 } else if cut { v.saturating_mul(3).min(1 << 61) } else if v < 100 || w(&open, C_QUOTE) < 100 || w(&open, C_RATE) < 100_000 { v.saturating_mul(3).max(1) } else { (v / 10 * 9).max(1) };
                if n > 0 {
                    // with fresh tokens for the test
                    let t = c.tt[0][f.t]; let have = c.tok(&t);
                    if have < n { let s = c.tm[f.t]; let mut a = c.get(&s); let q = w(&a.data, 36); if q as u128 + n as u128 >= 1 << 64 { count("exit: supply too large, left out".into()); return; } put(&mut a.data, 36, q + n); c.set(s, a.lamports, a.data, a.owner); c.gift(t, n); }
                    let ix = c.ix2(i, e, r, 0, n); if let Err(e) = c.go(&ix, "") { c.bad(&format!("STUCK, no bid: {e}")); }
                }
                let end = w(&c.d(&e), E_END); c.to_slot(end);
                let ix = c.ix3(i, e); if let Err(e) = c.go(&ix, "") { c.bad(&format!("STUCK, no settling: {e}")); }
                let (after, ep) = (c.d(&f.key), c.d(&e));
                if std::env::var("L_ONE").is_ok() { println!("SHOW reward {i} round {rounds}: rate {} rollover {} pot {} reserve {v} bid {n} paid {} rollover after {} rate after {}", w(&open, C_RATE), w(&open, C_ROLL), w(&ep, E_POT), w(&ep, E_PAID), w(&after, C_ROLL), w(&after, C_RATE)); }
                let had = if rounds == 1 { u64::MAX } else { w(&before, C_ROLL) };
                c.must(w(&after, C_ROLL) < had || w(&after, C_RATE) < w(&before, C_RATE), || "STUCK, a round lowers neither the quote left nor the rate".into());
                if n > 0 { let ix = c.ix4(r).unwrap(); if let Err(e) = c.go(&ix, "") { c.bad(&format!("STUCK, no claim: {e}")); } }
                if c.slow { break; }
            }
            if c.slow { c.slow = false; count("exit: rewards not sold out in 200 rounds, lowest rate of 250,000 or more: every round sold some".into()); continue; }
            count(format!("exit: rewards that took {} rounds", if rounds < 10 { "0 to 9" } else if rounds < 50 { "10 to 49" } else { "50 to 200" }));
            let x = c.d(&f.key);
            c.must(w(&x, C_ROLL) == 0 && w(&x, C_QUOTE) == 0, || "STUCK, quote is left".into());
            count(format!("exit: rewards sold out, {}", if w(&x, C_PEND) == 0 { "nothing left" } else { "less than one unit per receipt left" }));
            // rounding: less than one unit for each receipt that was ever claimed
            c.must(w(&x, C_PEND) <= c.dead.len() as u64, || format!("{} left of the claims", w(&x, C_PEND)));
        }
        count("exit: worlds".into());
    }
}

fn env(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }

#[test]
fn histories() {
    let (n, steps, seed, threads) = (env("L_N", 2), env("L_STEPS", 300), env("L_SEED", 1), env("L_T", 2));
    std::thread::scope(|s| for t in 0..threads { s.spawn(move || for n in 0..n {
        let mut r = R::new(env("L_ONE", seed * 1_000_000 + t * 10_000 + n));
        for step in 0..steps as usize { r.step = step; r.act(); if step % 100 == 99 { r.exit(); } }
        count("worlds".into());
    }); });
    println!();
    for (k, v) in COUNT.lock().unwrap().iter() { println!("R {k}: {v}"); }
    pair::report();
}

// ---- one test each ----
fn ready(op: u8) -> (R, Instruction) {
    let mut r = R::new(7);
    r.kind = "direct";
    let ix = r.ix0(0, 32, 1000, 1_000_000, 1000);
    if op == 0 { return (r, ix); }
    r.go(&ix, "").unwrap();
    let ix = r.ix0(2, 32, 1000, 1_000_000, 1000); r.go(&ix, "").unwrap();
    r.fees(0, 5_000_000); r.fees(2, 5_000_000);
    let e = r.epoch(); let ix = r.ix1(0, e); if op == 1 { return (r, ix); }
    r.go(&ix, "").unwrap();
    let e2 = r.epoch(); let ix = r.ix1(2, e2); r.go(&ix, "").unwrap();
    let c = r.receipt(); let ix = r.ix2(0, e, c, 1, 10_000_000); if op == 2 { return (r, ix); }
    r.go(&ix, "").unwrap();
    if op == 20 { return (r.clone(), r.ix2(0, e, c, 1, 10_000_000)); }
    let c2 = r.receipt(); let ix = r.ix2(0, e, c2, 2, 777); r.go(&ix, "").unwrap();
    let ix = r.ix3(0, e); if op == 30 { return (r, ix); }
    let s = r.slot() + 32; r.to_slot(s); if op == 3 { return (r, ix); }
    r.go(&ix, "").unwrap();
    let ix = r.ix4(c).unwrap();
    (r, ix)
}
#[test]
fn direct() {
    println!();
    for (op, name) in [(0, "0 set up"), (1, "1 start"), (2, "2 first bid"), (20, "2 later bid"), (3, "3 settle"), (4, "4 claim")] {
        let (r, ix) = ready(op);
        let say = |r: &R, ix: &Instruction, what: String| { let mut c = r.clone(); let x = c.go(ix, "direct"); println!("ROW {name} | {what} | {}", x.map(|_| "ok".to_string()).unwrap_or_else(|e| e.replace("InstructionError(0, ", ""))); };
        say(&r, &ix, "as it is".into());
        for j in 0..ix.accounts.len() {
            let k = ix.accounts[j].pubkey; let a = r.get(&k);
            for i in 0..ix.accounts.len() { if i != j { let mut x = ix.clone(); x.accounts[j].pubkey = ix.accounts[i].pubkey; say(&r, &x, format!("account {j} is account {i}")); } }
            if ix.accounts[j].is_signer { let mut x = ix.clone(); x.accounts[j].is_signer = false; say(&r, &x, format!("account {j} does not sign")); }
            if ix.accounts[j].is_writable { let mut x = ix.clone(); x.accounts[j].is_writable = false; say(&r, &x, format!("account {j} is not writable")); }
            if a.executable { continue; }
            for (o, n) in [(r.other, "the same program elsewhere"), (r.noop, "another program"), (SYSTEM_PROGRAM_ID, "System"), (TOKEN_PROGRAM_ID, "SPL Token"), (r.core, "Core"), (r.rew, "Reward")] {
                if a.owner == o || a.data.is_empty() { continue; }
                let mut c = r.clone(); let f = c.g.key(); c.set(f, a.lamports, a.data.clone(), o); let mut x = ix.clone(); x.accounts[j].pubkey = f;
                say(&c, &x, format!("account {j}: a copy owned by {n}"));
            }
            if a.owner == r.rew { let mut c = r.clone(); let f = c.g.key(); c.set(f, a.lamports, vec![0; a.data.len()], r.rew); let mut x = ix.clone(); x.accounts[j].pubkey = f; say(&c, &x, format!("account {j}: an unused record of the same size")); }
            for by in [-1i64, 1, -8, 8, -10_000, 10_000] {
                if a.data.is_empty() { continue; }
                let mut c = r.clone();
                for s in [&mut c.a, &mut c.b] { let mut q = s.get_account(&k).unwrap(); let n = (q.data.len() as i64 + by).max(0) as usize; q.data.resize(n, 0); q.lamports = 500_000_000; s.set_account(k, q).unwrap(); }
                c.extra.insert(k, 0);
                say(&c, &ix, format!("account {j}: {by:+} bytes"));
            }
            if a.lamports > 0 && !a.data.is_empty() { let mut c = r.clone(); c.set(k, 0, vec![], SYSTEM_PROGRAM_ID); say(&c, &ix, format!("account {j} is gone")); }
        }
        // the other version's record, with the right content: old size for the new file, new size for the old one
        for j in 0..ix.accounts.len() {
            let k = ix.accounts[j].pubkey; let (o, n) = (r.a.get_account(&k).unwrap_or_default(), r.b.get_account(&k).unwrap_or_default());
            if o.data.len() == n.data.len() { continue; }
            let mut c = r.clone();
            c.a.set_account(k, Account { lamports: 50_000_000, ..n }).unwrap(); c.b.set_account(k, Account { lamports: 50_000_000, ..o }).unwrap(); c.extra.insert(k, 0);
            say(&c, &ix, format!("account {j}: the record of the other version"));
        }
    }
    let (r, ix) = ready(30); let mut c = r.clone(); println!("ROW 3 settle | too early | {:?}", c.go(&ix, ""));
    c = r.clone(); let s = c.slot() + 31; c.to_slot(s); println!("ROW 3 settle | one slot too early | {:?}", c.go(&ix, "")); c.to_slot(s + 1); println!("ROW 3 settle | on time | {:?}", c.go(&ix, "").is_ok()); println!("ROW 3 settle | twice | {:?}", c.go(&ix, ""));
    let (r, ix) = ready(2); for by in [31, 32] { let mut c = r.clone(); let s = c.slot() + by; c.to_slot(s); println!("ROW 2 first bid | {by} slots after the start of 32 | {:?}", c.go(&ix, "").map(|_| "ok")); }
}
/// Two or three calls in one transaction, tokens that can be frozen, rent at the minimum.
#[test]
fn more() {
    println!();
    let two = |r: &R, l: Vec<Instruction>| { let mut c = r.clone(); let t = Transaction::new_unsigned(Message::new(&l, Some(&c.pay)));
        let run = |s: &mut LiteSVM| s.send_transaction(t.clone()).map(|_| "ok".to_string()).unwrap_or_else(|e| format!("{:?}", e.err));
        let (x, y) = (run(&mut c.a), run(&mut c.b)); assert_eq!(x, y); c.same(&t.message.account_keys, "one transaction"); (y, c) };
    let pay_back = |r: &R, k: Address| Instruction { program_id: SYSTEM_PROGRAM_ID, accounts: vec![meta(r.pay, true, true), meta(k, true, false)], data: [&[2u8, 0, 0, 0][..], &5_000_000u64.to_le_bytes()].concat() };
    let (r, claim) = ready(4);
    let rc = claim.accounts[2].pubkey; let got = |c: &R| c.tok(&claim.accounts[6].pubkey);
    println!("ROW one transaction | claim | {} paid {}", { let x = two(&r, vec![claim.clone()]); x.0 }, got(&two(&r, vec![claim.clone()]).1));
    for (what, l) in [("claim, claim", vec![claim.clone(), claim.clone()]), ("claim, SOL to the receipt, claim", vec![claim.clone(), pay_back(&r, rc), claim.clone()])] { let (x, c) = two(&r, l); println!("ROW one transaction | {what} | {x} paid {}", got(&c)); }
    let (x, c) = two(&r, vec![claim.clone(), pay_back(&r, rc)]); let left = c.get(&rc); println!("ROW one transaction | claim, SOL to the receipt | {x}: the receipt then has owner {}, {} bytes, zero {}", if left.owner == SYSTEM_PROGRAM_ID { "System" } else { "Reward" }, left.data.len(), left.data.iter().all(|b| *b == 0));
    println!("ROW next transaction | claim again after that | {}", two(&c, vec![claim.clone()]).0);
    let (r, settle) = ready(3); let ep = settle.accounts[1].pubkey;
    let mut claim3 = claim.clone(); claim3.accounts[0].pubkey = settle.accounts[0].pubkey;
    println!("ROW one transaction | settle, claim | {}", two(&r, vec![settle.clone(), claim.clone()]).0);
    println!("ROW one transaction | settle, settle | {}", two(&r, vec![settle.clone(), settle.clone()]).0);
    let mut c = r.clone(); c.fees(0, 9_000_000); let e = c.epoch(); let start = c.ix1(0, e); let b = c.receipt(); let bid = c.ix2(0, e, b, 3, 1000);
    println!("ROW one transaction | settle, start, bid, claim of the old epoch | {}", two(&c, vec![settle.clone(), start.clone(), bid, claim.clone()]).0);
    println!("ROW one transaction | start again in the epoch just settled | {}", two(&c, vec![settle.clone(), { let mut s = start.clone(); s.accounts[1].pubkey = ep; s }]).0);
    println!("ROW one transaction | start, start | {}", two(&c, vec![settle.clone(), start.clone(), start]).0);
    // token accounts frozen by the issuer (state 2), or with a delegate, a close authority, a balance
    let rows: [(u8, &str, usize, usize, Vec<u8>); 17] = [
        (0, "quote vault frozen", 6, 108, vec![2]), (0, "escrow frozen", 8, 108, vec![2]), (0, "quote vault with a delegate", 6, 72, vec![1]), (0, "escrow with a close authority", 8, 129, vec![1]),
        (0, "quote vault not empty", 6, 64, vec![1]), (0, "escrow not empty", 8, 64, vec![1]), (0, "quote mint with a freeze authority", 5, 46, vec![1]), (0, "bid mint with a freeze authority", 7, 46, vec![1]), (0, "bid mint not initialised", 7, 45, vec![0]),
        (1, "quote vault frozen", 7, 108, vec![2]), (1, "DEX vault frozen", 6, 108, vec![2]), (2, "escrow frozen", 5, 108, vec![2]), (2, "source frozen", 4, 108, vec![2]), (3, "escrow frozen", 3, 108, vec![2]), (4, "quote vault frozen", 5, 108, vec![2]), (4, "bidder's account frozen", 6, 108, vec![2]), (4, "quote mint with a freeze authority", 7, 46, vec![1])];
    for (op, what, j, at, v) in rows { let (mut r, ix) = ready(op); let k = ix.accounts[j].pubkey; let mut a = r.get(&k); a.data[at..at + v.len()].copy_from_slice(&v); r.set(k, a.lamports, a.data, a.owner); println!("ROW op {op} | {what} | {}", r.go(&ix, "").map(|_| "ok".into()).unwrap_or_else(|e| e)); }
    // Token-2022, wrapped SOL
    for (what, sol, on) in [("bid token of Token-2022", false, [7usize, 8]), ("quote of Token-2022", false, [5, 6]), ("bid token is wrapped SOL", true, [7, 8])] {
        let (mut r, mut ix) = ready(0); 
        if sol { let k = Address::from_str_const("So11111111111111111111111111111111111111112"); let mut m = make_spl_mint(9, 0, &r.pay); m[0] = 0; r.set(k, 10_000_000, m, TOKEN_PROGRAM_ID); let v = ix.accounts[8].pubkey; let mut a = r.get(&v); a.data[..32].copy_from_slice(k.as_ref()); r.set(v, a.lamports, a.data, a.owner); ix.accounts[7].pubkey = k; }
        else { for j in on { let k = ix.accounts[j].pubkey; let a = r.get(&k); r.set(k, a.lamports, a.data, T22); } println!("ROW op 0 | {what}, SPL Token named | {}", r.go(&ix, "").map(|_| "ok".into()).unwrap_or_else(|e| e)); ix.accounts[9].pubkey = T22; }
        println!("ROW op 0 | {what} | {}", r.go(&ix, "").map(|_| "ok".into()).unwrap_or_else(|e| e));
    }
    // the new record holds just the rent of its size, or one lamport less
    for (op, j, size, what) in [(0u8, 0usize, 368usize, "config"), (1, 1, 96, "epoch"), (2, 2, 120, "receipt")] { for less in [0u64, 1] {
        let (mut r, ix) = ready(op); let l = r.b.minimum_balance_for_rent_exemption(size) - less; r.set(ix.accounts[j].pubkey, l, vec![0; size], r.rew);
        let rent = r.a.get_account(&ix.accounts[j].pubkey).unwrap().lamports; println!("ROW op {op} | {what} with {l} lamports (old {rent}) | {}", r.go(&ix, "").map(|_| "ok".into()).unwrap_or_else(|e| e));
    } }
}
fn both_say(r: &R, a: &Instruction, b: &Instruction) -> (String, String) {
    let mut c = r.clone(); let t = |i: &Instruction| Transaction::new_unsigned(Message::new(&[i.clone()], Some(&r.pay)));
    let f = |x: Result<litesvm::types::TransactionMetadata, litesvm::types::FailedTransactionMetadata>| x.map(|_| "ok".to_string()).unwrap_or_else(|e| format!("{:?}", e.err).replace("InstructionError(0, ", "").replace("))", ")"));
    (f(c.a.send_transaction(t(a))), f(c.b.send_transaction(t(b))))
}
/// What is meant to change, both answers side by side. Pair mode only.
#[test]
fn meant() {
    println!();
    let one = 1_000_000_000_000u64;
    let (r, _) = ready(0);
    for (low, rate) in [(1000, 1000), (1000, 1_000_000), (0, 1000), (0, 0), (1, 0), (1, 1), (1, 999), (2, 1), (999, 999), (999, 1000), (1000, 999), (1001, 1000), (1, one), (1, one + 1), (one, one), (one, one - 1), (one + 1, one), (one + 1, one + 1), (u64::MAX, u64::MAX), (1 << 63, one)] {
        let ix = r.ix0(0, 32, 1000, rate, low); let (o, n) = both_say(&r, &ix, &ix); println!("ROW op 0 | lowest {low}, starting rate {rate} | old {o} | new {n}");
    }
    for len in [24, 25, 26, 32, 33, 34, 41] { let mut ix = r.ix0(0, 32, 1000, 1_000_000, 1000); ix.data.resize(len, 0); let (o, n) = both_say(&r, &ix, &ix); println!("ROW op 0 | {len} bytes of data | old {o} | new {n}"); }
    let (r, ix) = ready(1); let ep = ix.accounts[1].pubkey;
    let mut row = |r: &R, what: &str, ix: &Instruction| { let (o, n) = both_say(r, ix, ix); println!("ROW op 1 | {what} | old {o} | new {n}"); };
    row(&r, "blank record signs", &ix);
    let mut x = ix.clone(); x.accounts[1].is_signer = false; row(&r, "blank record does not sign", &x);
    for (what, j) in [("the config signs instead", 0), ("the authority signs instead", 4), ("the token program signs instead", 8)] { let mut y = x.clone(); y.accounts[j].is_signer = true; row(&r, what, &y); }
    let mut y = x.clone(); y.accounts.push(meta(r.who[0], false, true)); row(&r, "an eleventh account signs instead", &y);
    let mut y = x.clone(); y.accounts.push(meta(ep, false, true)); row(&r, "the record signs as an eleventh account", &y);
    let mut y = x.clone(); y.accounts[4] = meta(ep, false, true); row(&r, "the record signs in the place of the authority", &y);
    // somebody made the blank record for reward 2; a stranger uses it for reward 0
    let mut c = r.clone(); let theirs = c.epoch(); let mut y = c.ix1(0, theirs); y.accounts[1].is_signer = false; row(&c, "a stranger takes a blank record made for another reward", &y);
    let (r4, _) = ready(4); let mut c = r4.clone(); c.fees(0, 9_000_000);
    let (old0, open2) = (ad(&c.d(&c.c[0].key), C_ACT), ad(&c.d(&c.c[2].key), C_ACT));
    for (what, k) in [("its own settled epoch signs", old0), ("the open epoch of another reward signs", open2)] { let y = c.ix1(0, k); row(&c, what, &y); }
    let rc = c.rc[0]; let y = c.ix1(0, rc); row(&c, "a bid receipt signs", &y);
    let b = c.receipt(); let y = c.ix1(0, b); row(&c, "a blank receipt record signs", &y);
    let k = c.g.key(); c.set(k, 5_000_000, vec![0; 368], c.rew); let y = c.ix1(0, k); row(&c, "a blank config record signs", &y);
    let y = c.ix1(0, c.who[0]); row(&c, "a wallet signs", &y);
    let k = c.g.key(); c.set(k, 5_000_000, vec![0; 96], c.other); let y = c.ix1(0, k); row(&c, "a blank record of another program signs", &y);
    // the epoch need not sign afterwards; two starts with one record in one transaction
    let (r, ix) = ready(1); let mut c = r.clone(); c.fees(2, 9_000_000); let two = c.ix1(2, ep);
    for (what, l) in [("start twice with the same record, two rewards, one transaction", vec![ix.clone(), two]), ("start twice with the same record, one reward", vec![ix.clone(), ix.clone()])] { let t = Transaction::new_unsigned(Message::new(&l, Some(&c.pay))); let mut d = c.clone(); println!("ROW op 1 | {what} | old {:?} | new {:?}", d.a.send_transaction(t.clone()).map(|_| 0).map_err(|e| e.err), d.b.send_transaction(t).map(|_| 0).map_err(|e| e.err)); }
    // records of the other version, right in everything else
    for (op, name) in [(1, "1"), (2, "2"), (3, "3"), (4, "4")] {
        let (r, ix) = ready(op); let k = ix.accounts[0].pubkey; let mut c = r.clone();
        let (o, n) = (r.a.get_account(&k).unwrap(), r.b.get_account(&k).unwrap()); c.a.set_account(k, n).unwrap(); c.b.set_account(k, o).unwrap();
        row(&c, &format!("(op {name}) the config of the other version"), &ix);
    }
}
/// How cheap a pot gets: quiet epochs, then one bidder. New file only.
#[test]
fn cheap() {
    println!();
    for (pot, start) in [(100_000_000u64, 1_000_000u64), (100_000_000, 1_000_000_000), (1_000_000_000_000, 1_000_000)] { for low in [1000u64, 1] {
        let mut r = R::new(7); r.kind = "cheap";
        let ix = r.ix0(0, 32, 1000, start, low); r.go(&ix, "").unwrap(); r.fees(0, pot);
        let mut quiet = 0;
        loop {
            let e = r.epoch(); let ix = r.ix1(0, e); r.go(&ix, "").unwrap();
            let d = r.d(&r.c[0].key); let rate = w(&d, C_RATE);
            if rate > low { let end = w(&r.d(&e), E_END); r.to_slot(end); let ix = r.ix3(0, e); r.go(&ix, "").unwrap(); quiet += 1; continue; }
            let v = w(&r.d(&e), E_VIRT);
            for (share, n) in [("1 unit", 1), ("50%", v), ("90%", 9 * v), ("99%", 99 * v)] {
                let mut c = r.clone(); let rc = c.receipt(); let ix = c.ix2(0, e, rc, 1, n); c.go(&ix, "").unwrap();
                let end = w(&c.d(&e), E_END); c.to_slot(end); let ix = c.ix3(0, e); c.go(&ix, "").unwrap(); let ix = c.ix4(rc).unwrap(); c.go(&ix, "").unwrap();
                let got = c.tok(&c.qt[1][0]);
                println!("ROW pot {pot} | starting rate {start} | lowest {low} | {quiet} quiet epochs, {} slots | reserve {v} | bid {share}: {n} units | gets {got} | the same at the starting rate would cost {} | next rate {}", quiet * 32, (n as u128 * start as u128 / rate as u128), w(&c.d(&c.c[0].key), C_RATE));
            }
            break;
        }
    } }
}
/// Extreme pots, rates and bids, each through a whole epoch, a claim and one more epoch. New file only; the judge looks at every call.
#[test]
fn edges() {
    println!();
    let one = 1_000_000_000_000u64; let (mut tried, mut whole) = (0, 0); let mut no: BTreeMap<String, u64> = BTreeMap::new();
    let base = R::new(7);
    for (low, rate) in [(1, 1), (1, 2), (1, 3), (1, 999), (1, 1000), (1, one), (2, 3), (500, 999), (999, 999), (1000, 1000), (249_999, 249_999), (250_000, 250_000), (one / 2, one / 2 + 1), (one - 1, one), (one, one)] {
        for pot in [1u64, 2, 3, 999, 1000, 1001, 999_999, 1_000_000, 1_000_001, 1 << 32, 4_611_686_018_426, 4_611_686_018_427, 4_611_686_018_428, 1 << 53, (1 << 62) - 1, 1 << 63, u64::MAX - 1, u64::MAX] {
            let mut r = base.clone(); r.kind = "edges";
            let ix = r.ix0(0, 32, 1, rate, low); r.go(&ix, "").unwrap(); r.fees(0, pot);
            r.must(w(&r.d(&r.mk[r.c[0].m]), M_REW) == pot, || "the harness did not pay in".into());
            let e = r.epoch(); let ix = r.ix1(0, e); if let Err(x) = r.go(&ix, "") { *no.entry(format!("start: {x}")).or_default() += 1; println!("ROW start refused | lowest {low} rate {rate} pot {pot} | {x}"); continue; }
            let v = w(&r.d(&e), E_VIRT); r.must(v >= 1, || "reserve 0".into());
            for n in [0u64, 1, v / 4, v / 4 + 1, v - 1, v, v + 1, v.saturating_mul(2), v.saturating_mul(1_000_000), u64::MAX - v - 1, u64::MAX - v, u64::MAX] {
                let mut c = r.clone(); tried += 1; let rc = c.receipt();
                if n > 0 {
                    let (t, m, mut a) = (c.tt[1][c.c[0].t], c.tm[c.c[0].t], vec![]); a.push(c.get(&t)); a.push(c.get(&m)); put(&mut a[0].data, 64, u64::MAX); put(&mut a[1].data, 36, u64::MAX);
                    c.set(t, a[0].lamports, a[0].data.clone(), TOKEN_PROGRAM_ID); c.set(m, a[1].lamports, a[1].data.clone(), TOKEN_PROGRAM_ID);
                    let ix = c.ix2(0, e, rc, 1, n); if let Err(x) = c.go(&ix, "") { c.must(n as u128 + v as u128 >= 1 << 64, || format!("a bid of {n} beside {v} refused: {x}")); *no.entry(format!("bid that makes 2^64 or more with the reserve: {x}")).or_default() += 1; continue; }
                }
                let end = w(&c.d(&e), E_END); c.to_slot(end); let ix = c.ix3(0, e); if let Err(x) = c.go(&ix, "") { c.bad(&format!("STUCK, no settling: lowest {low} rate {rate} pot {pot} bid {n}: {x}")); }
                if n > 0 { let ix = c.ix4(rc).unwrap(); if let Err(x) = c.go(&ix, "") { c.bad(&format!("STUCK, no claim: {x}")); } }
                let e2 = c.epoch(); let ix = c.ix1(0, e2); match c.go(&ix, "") { Ok(_) => {} Err(x) if x.contains("Custom(408)") => { c.must(w(&c.d(&c.c[0].key), C_ROLL) == 0, || "408 with quote left".into()); } Err(x) => c.bad(&format!("STUCK, no next epoch: {x}")) }
                whole += 1;
            }
        }
    }
    println!("ROW edges: {tried} tried, {whole} went through settling, claim and the next epoch; refused: {no:?}");
}
