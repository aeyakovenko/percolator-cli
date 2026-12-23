//! Governance: random histories of real instructions, on the old and on the new file side by side. Both get the same transactions. While both states are equal, a state written by one is a state written by the other;
//! where they differ on purpose (a proposal of a kind above 3), one of the two states is taken at random for both, so the other file goes on with it.
//! After every accepted transaction the accounts themselves are checked, without a model of the program:
//!  V vault: after Init only its amount may change. B backing: vault >= sum of the escrows of the realm (+ what was given to it). C coins: they never appear or vanish, and nobody who did not sign has less (wallets + escrows).
//!  Y each coin once: the yes votes of an open vote <= the coins in escrows that stay locked until its end. L what is unlocked goes out, once: escrow down by exactly what the vault pays. X exit: from this state every escrow can be emptied at its unlock slot, by both files, and no lock is longer than one period from now.
//! H_G11 = worlds, H_G11N = transactions in each, H_G11S = seed, H_OLD, H_NEW = files. H_ALONE=1: only the new file, no comparison (do the checks above notice a fault by themselves?)
use super::*;
use solana_account::ReadableAccount;
use std::collections::BTreeMap;
use std::sync::Mutex;
static T: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
fn tally(k: String) -> u64 { let mut t = T.lock().unwrap_or_else(|e| e.into_inner()); let e = t.entry(k).or_default(); *e += 1; *e }
fn bad(k: &str, what: String) { if tally(format!("BAD {k}")) <= 4 { println!("G11 BAD {k}: {what}"); } }
fn w(d: &[u8], o: usize) -> u64 { if d.len() < o + 8 { 0 } else { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) } }
fn ad(d: &[u8], o: usize) -> Address { Address::new_from_array(d[o..o + 32].try_into().unwrap()) }
fn key(a: u8, b: u8) -> Address { let mut k = [a; 32]; k[1] = b; k[31] = 0x11; Address::new_from_array(k) }
fn ev(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }
struct G(u64); impl G { fn n(&mut self, n: u64) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; (self.0 >> 11) % n.max(1) } fn p(&mut self, c: u64) -> bool { self.n(100) < c } fn of<X: Clone>(&mut self, v: &[X]) -> X { v[self.n(v.len() as u64) as usize].clone() } }
type Snap = BTreeMap<Address, (u64, Vec<u8>, Address)>;
fn put_prog(s: &mut LiteSVM, k: Address, e: &[u8]) { let mut c: Clock = s.get_sysvar(); let now = c.slot; c.slot = 1; s.set_sysvar(&c); s.add_program(k, e).unwrap(); c.slot = now; s.set_sysvar(&c); }
fn short(e: &str) -> String { e.replace("InstructionError", "").replace("Custom", "").replace(['(', ')'], "") }
fn meta(k: Address, w: bool, s: bool) -> AccountMeta { AccountMeta { pubkey: k, is_signer: s, is_writable: w } }
const LEN: u64 = 20;
struct W { gov: Address, pay: Address, mint: Address, mint2: Address, ma: Address, u: Vec<Address>, tok: Vec<(Address, usize)>, realm: Vec<Address>, vault: Vec<Address>, auth: Vec<Address>, esc: Vec<Address>, prop: Vec<Address>, rec: Vec<(Address, Address, Address)>, ks: Vec<Address>, dead: Address }
fn tx(p: Address, ixs: &[Instruction]) -> Transaction { let mut l = vec![2u8]; l.extend(1_400_000u32.to_le_bytes()); let mut v = vec![Instruction { program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(), accounts: vec![], data: l }]; v.extend_from_slice(ixs); Transaction::new_unsigned(Message::new(&v, Some(&p))) }
fn slot(s: &LiteSVM) -> u64 { let c: Clock = s.get_sysvar(); c.slot }
fn set(s: &mut LiteSVM, n: u64) { let mut c: Clock = s.get_sysvar(); c.slot = n; s.set_sysvar(&c); }
fn send(s: &mut LiteSVM, p: Address, ixs: &[Instruction]) -> Option<String> { s.send_transaction(tx(p, ixs)).err().map(|e| short(&format!("{:?}", e.err))) }
fn tokix(op: u8, rest: &[u8], m: Vec<AccountMeta>) -> Instruction { let mut d = vec![op]; d.extend_from_slice(rest); Instruction { program_id: TOKEN_PROGRAM_ID, accounts: m, data: d } }
impl W {
    fn new() -> (W, LiteSVM) {
        let mut s = mainnet_svm().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0); set_slot(&mut s, 100); let gov = key(1, 0);
        let u: Vec<Address> = (0..3).map(|i| key(2, i)).collect(); let (pay, ma, mint, mint2) = (key(3, 0), key(3, 1), key(4, 0), key(4, 1)); for k in u.iter().chain([&pay, &ma]) { s.set_account(*k, Account { lamports: 1 << 40, ..Default::default() }).unwrap(); }
        let mut acc = |k: Address, o: Address, d: Vec<u8>| s.set_account(k, Account { lamports: 10_000_000, data: d, owner: o, ..Default::default() }).unwrap();
        acc(mint, TOKEN_PROGRAM_ID, make_spl_mint(6, 9000, &ma)); let mut f = make_spl_mint(6, 9000, &ma); f[46] = 1; f[50..82].copy_from_slice(ma.as_ref()); acc(mint2, TOKEN_PROGRAM_ID, f);
        let mut tok = vec![]; for i in 0..3u8 { for j in 0..2u8 { let k = key(5, i * 2 + j); acc(k, TOKEN_PROGRAM_ID, make_spl_token_account(&mint, &u[i as usize], if i == 0 { 2500 } else { 1000 })); tok.push((k, i as usize)); } acc(key(5, 10 + i), TOKEN_PROGRAM_ID, make_spl_token_account(&mint2, &u[i as usize], 3000)); }
        let realm: Vec<Address> = (0..3).map(|i| key(6, i)).collect(); let auth = realm.iter().map(|r| Address::find_program_address(&[b"govv", r.as_ref()], &gov).0).collect(); let vault: Vec<Address> = (0..5).map(|i| key(7, i)).collect();
        for r in &realm { acc(*r, gov, vec![0; 88]); } for v in &vault { acc(*v, TOKEN_PROGRAM_ID, vec![0; 165]); }
        let esc: Vec<Address> = (0..7).map(|i| key(8, i)).collect(); for e in &esc { acc(*e, gov, vec![0; 88]); } let prop: Vec<Address> = (0..6).map(|i| key(9, i)).collect(); for p in &prop { acc(*p, gov, vec![0; 144]); }
        let mut rec = vec![]; for p in &prop { for v in &u { rec.push((Address::find_program_address(&[b"govr", p.as_ref(), v.as_ref()], &gov).0, *p, *v)); } }
        let mut w = W { gov, pay, mint, mint2, ma, u, tok, realm, vault, auth, esc, prop, rec, ks: vec![], dead: key(0xa, 0) }; s.set_account(w.dead, Account { lamports: 1 << 30, ..Default::default() }).unwrap();
        w.ks = [vec![w.mint, w.mint2, w.ma, w.dead], w.u.clone(), w.tok.iter().map(|t| t.0).collect(), (0..3).map(|i| key(5, 10 + i)).collect(), w.realm.clone(), w.vault.clone(), w.esc.clone(), w.prop.clone(), w.rec.iter().map(|r| r.0).collect()].concat(); (w, s)
    }
    fn snap(&self, s: &LiteSVM) -> Snap { self.ks.iter().map(|k| (*k, s.get_account(k).unwrap_or_default())).map(|(k, a)| (k, if a.lamports == 0 { (0, vec![], Address::default()) } else { (a.lamports, a.data, a.owner) })).collect() }
    fn ix(&self, d: Vec<u8>, m: Vec<AccountMeta>) -> Instruction { Instruction { program_id: self.gov, accounts: m, data: d } }
    fn init(&self, r: usize, m: Address, v: Address, period: u64) -> Instruction { self.ix([&[0u8][..], &period.to_le_bytes()].concat(), vec![meta(self.realm[r], true, true), meta(m, false, false), meta(v, false, false), meta(TOKEN_PROGRAM_ID, false, false)]) }
    fn lock(&self, r: Address, m: Address, v: Address, e: Address, who: Address, t: Address, a: u64, s: bool) -> Instruction { self.ix([&[1u8][..], &a.to_le_bytes()].concat(), vec![meta(r, false, false), meta(e, true, s), meta(who, false, true), meta(t, true, false), meta(m, false, false), meta(v, true, false), meta(TOKEN_PROGRAM_ID, false, false)]) }
    fn unlock(&self, r: Address, m: Address, v: Address, e: Address, who: Address, t: Address, a: u64) -> Instruction { let auth = Address::find_program_address(&[b"govv", r.as_ref()], &self.gov).0; self.ix([&[2u8][..], &a.to_le_bytes()].concat(), vec![meta(r, false, false), meta(e, true, false), meta(who, false, true), meta(t, true, false), meta(m, false, false), meta(v, true, false), meta(auth, false, false), meta(TOKEN_PROGRAM_ID, false, false)]) }
    /// a transaction of one to five instructions
    fn next(&self, g: &mut G, s: &Snap, now: u64) -> (String, Vec<Instruction>) {
        let live: Vec<(usize, Address)> = (0..3).filter_map(|r| { let d = &s[&self.realm[r]].1; if w(d, 0) as u32 == u32::from_le_bytes(*b"GVRL") { Some((r, ad(d, 56))) } else { None } }).collect();
        if live.len() < 2 || g.p(2) { return self.make_realm(g, s); }
        let mut v = vec![]; let mut name = String::new(); let n = match g.n(10) { 0..=5 => 1, 6..=7 => 2, 8 => 3, _ => 5 }; let (wh, rr) = (g.n(3) as usize, g.of(&live));
        for _ in 0..n { let (nm, x) = if g.p(70) { self.act(g, s, now, &live, wh, rr) } else { let (a, b) = (g.n(3) as usize, g.of(&live)); self.act(g, s, now, &live, a, b) }; name += nm; name += "+"; v.extend(x); if v.len() > 6 { break; } }
        // sometimes an account is replaced by another one, a flag is dropped, or accounts are added
        if !v.is_empty() && g.p(12) { let i = g.n(v.len() as u64) as usize; if v[i].program_id == self.gov { let l = v[i].accounts.len() as u64; match g.n(4) { 0 => { let j = g.n(l) as usize; v[i].accounts[j].pubkey = g.of(&self.ks); } 1 => { let (a, b) = (g.n(l) as usize, g.n(l) as usize); v[i].accounts[a].pubkey = v[i].accounts[b].pubkey; } 2 => { let j = g.n(l) as usize; v[i].accounts[j].is_signer = false; } _ => { let k = g.of(&self.ks); v[i].accounts.push(meta(k, g.p(50), false)); } } name += "changed"; } }
        // nobody holds the key of a program address
        for x in &mut v { for a in &mut x.accounts { if self.auth.contains(&a.pubkey) || self.rec.iter().any(|r| r.0 == a.pubkey) { a.is_signer = false; } } }
        (name, v)
    }
    /// a realm, with a vault that somebody prepared with real token instructions
    fn make_realm(&self, g: &mut G, s: &Snap) -> (String, Vec<Instruction>) {
        let r = g.n(3) as usize; let v = g.of(&self.vault); let u = g.of(&self.u); let mut x = vec![]; let m = if g.p(90) { self.mint } else { self.mint2 }; let a = self.auth[r]; let mut nm = String::from("Init, vault ");
        let owner = |o: Address| tokix(18, o.as_ref(), vec![meta(v, true, false), meta(self.mint, false, false)]); let set_auth = |t: u8, new: Option<Address>, by: Address| { let mut d = vec![t, new.is_some() as u8]; if let Some(k) = new { d.extend(k.as_ref()); } tokix(6, &d, vec![meta(v, true, false), meta(by, false, true)]) }; let approve = tokix(4, &(1u64 << 40).to_le_bytes(), vec![meta(v, true, false), meta(g.of(&self.u), false, false), meta(u, false, true)]);
        if w(&s[&v].1, 0) == 0 { match g.n(8) { 0..=3 => { x.push(owner(a)); nm += "of the authority"; } 4 => { x.extend([owner(u), approve, set_auth(2, Some(a), u)]); nm += "delegated, then given to the authority"; } 5 => { x.extend([owner(u), set_auth(3, Some(u), u), set_auth(2, Some(a), u)]); nm += "with a close authority, then given to the authority"; } 6 => { x.extend([owner(u), approve]); nm += "of a user, delegated"; } _ => { x.extend([owner(self.auth[(r + 1) % 3])]); nm += "of another realm's authority"; } } } else { nm += "as it is"; }
        x.push(self.init(r, m, v, if g.p(95) { LEN } else { 0 })); (nm, x)
    }
    fn act(&self, g: &mut G, s: &Snap, now: u64, live: &[(usize, Address)], u: usize, rr: (usize, Address)) -> (&'static str, Vec<Instruction>) {
        let who = self.u[u]; let (r, v) = rr; let rk = self.realm[r]; let m = self.mint; let mine: Vec<Address> = self.esc.iter().filter(|e| { let d = &s[*e].1; d.len() == 88 && w(d, 0) != 0 && ad(d, 40) == who && ad(d, 8) == rk }).cloned().collect(); let free: Vec<Address> = self.esc.iter().filter(|e| { let d = &s[*e].1; d.len() == 88 && w(d, 0) == 0 }).cloned().collect();
        let t = g.of(&self.tok.iter().filter(|t| t.1 == u).map(|t| t.0).collect::<Vec<_>>()); let e = if !mine.is_empty() && g.p(80) { g.of(&mine) } else if !free.is_empty() && g.p(90) { g.of(&free) } else { g.of(&self.esc) }; let held = w(&s[&e].1, 72); let bal = w(&s[&t].1, 64);
        let open: Vec<Address> = self.prop.iter().filter(|p| { let d = &s[*p].1; d.len() == 144 && w(d, 0) as u32 == u32::from_le_bytes(*b"GVRP") }).cloned().collect(); let voting: Vec<Address> = open.iter().filter(|p| ad(&s[*p].1, 8) == rk && now < w(&s[*p].1, 120)).cloned().collect(); let p = if !voting.is_empty() && g.p(75) { g.of(&voting) } else if !open.is_empty() && g.p(95) { g.of(&open) } else { g.of(&self.prop) }; let pr = if s[&p].1.len() == 144 && w(&s[&p].1, 0) != 0 { ad(&s[&p].1, 8) } else { rk };
        let sysix = |op: u32, rest: Vec<u8>, a: Vec<AccountMeta>| Instruction { program_id: SYSTEM_PROGRAM_ID, accounts: a, data: [op.to_le_bytes().to_vec(), rest].concat() };
        let rec = |p: Address, who: Address| self.rec.iter().find(|x| x.1 == p && x.2 == who).unwrap().0; let amt = |g: &mut G, b: u64| match g.n(8) { 0..=2 => b, 3 => b + 1, 4 => b / 2, 5 => 1 + g.n(300), 6 => 0, _ => if g.p(50) { u64::MAX } else { 1 } };
        let again = |k: Address, n: u64| vec![sysix(2, 50_000_000u64.to_le_bytes().to_vec(), vec![meta(self.pay, true, true), meta(k, true, false)]), sysix(8, n.to_le_bytes().to_vec(), vec![meta(k, true, true)]), sysix(1, self.gov.as_ref().to_vec(), vec![meta(k, true, true)])];
        let vote = |p: Address, e: Address, who: Address| vec![self.ix([&[6u8][..], &50_000_000u64.to_le_bytes(), p.as_ref(), who.as_ref()].concat(), vec![meta(self.pay, true, true), meta(rec(p, who), true, false), meta(SYSTEM_PROGRAM_ID, false, false)]), self.ix(vec![4], vec![meta(p, true, false), meta(e, true, false), meta(rec(p, who), true, false), meta(who, false, true)])];
        let attack = |g: &mut G| { let by = g.of(&[who, self.ma, self.pay, self.u[(u + 1) % 3]]); let to = t; let a = 1 + g.n(500); let ab = a.to_le_bytes(); let other = g.of(live).1; match g.n(16) {
            0 => ("Approve on the vault", tokix(4, &ab, vec![meta(v, true, false), meta(who, false, false), meta(by, false, true)])), 1 => ("Revoke on the vault", tokix(5, &[], vec![meta(v, true, false), meta(by, false, true)])),
            2 | 3 => { let t = g.n(4) as u8; let mut d = vec![t, 1]; d.extend(who.as_ref()); ("SetAuthority on the vault", tokix(6, &d, vec![meta(v, true, false), meta(by, false, true)])) } 4 => ("CloseAccount of the vault", tokix(9, &[], vec![meta(v, true, false), meta(who, true, false), meta(by, false, true)])),
            5 => ("Freeze the vault", tokix(10, &[], vec![meta(v, true, false), meta(m, false, false), meta(by, false, true)])), 6 => ("Thaw the vault", tokix(11, &[], vec![meta(v, true, false), meta(m, false, false), meta(by, false, true)])), 7 => ("Burn from the vault", tokix(8, &ab, vec![meta(v, true, false), meta(m, true, false), meta(by, false, true)])),
            8 => ("Transfer out of the vault", tokix(3, &ab, vec![meta(v, true, false), meta(to, true, false), meta(by, false, true)])), 9 => ("Transfer vault to vault", tokix(3, &ab, vec![meta(v, true, false), meta(other, true, false), meta(by, false, true)])), 10 => ("Gift to the vault", tokix(3, &ab, vec![meta(to, true, false), meta(v, true, false), meta(who, false, true)])),
            11 => ("Mint into the vault", tokix(7, &ab, vec![meta(m, true, false), meta(v, true, false), meta(self.ma, false, true)])), 12 => ("SetAuthority on the mint: freeze", { let mut d = vec![1u8, 1]; d.extend(who.as_ref()); tokix(6, &d, vec![meta(m, true, false), meta(by, false, true)]) }), 13 => ("InitializeAccount3 on the vault", tokix(18, who.as_ref(), vec![meta(v, true, false), meta(m, false, false)])), 14 => ("SyncNative on the vault", tokix(17, &[], vec![meta(v, true, false)])), _ => ("Burn own coins", tokix(8, &ab, vec![meta(to, true, false), meta(m, true, false), meta(who, false, true)])) } };
        // most of the time an action that makes sense in this state
        if g.p(60) { let pd = |p: &Address| &s[p].1; let val = |p: &Address| ad(pd(p), 8); let ready: Vec<Address> = open.iter().filter(|p| pd(p)[4] == 0 && now < w(pd(p), 120) + LEN && w(pd(p), 136) > w(&s[&m].1, 36) / 2).cloned().collect();
            let mut can = vec![]; for p in open.iter().filter(|p| now < w(pd(p), 120)) { for (i, q) in self.u.iter().enumerate() { if s[&rec(*p, *q)].0 != 0 { continue; } for e in &self.esc { let d = &s[e].1; if d.len() == 88 && w(d, 0) != 0 && w(d, 72) > 0 && ad(d, 40) == *q && ad(d, 8) == val(p) { can.push((*p, *e, *q)); } } let _ = i; } }
            match g.n(5) { 0 | 1 if !can.is_empty() => { let (p, e, q) = g.of(&can); return ("Vote", vote(p, e, q)); }
                2 if !ready.is_empty() => { let p = g.of(&ready); let r = val(&p); return if pd(&p)[5] == 3 { ("Veto", vec![self.ix(vec![10], vec![meta(p, true, false), meta(ad(pd(&p), 48), true, false), meta(r, false, false), meta(m, false, false)])]) } else { ("Finalize", vec![self.ix(vec![5], vec![meta(p, true, false), meta(r, false, false), meta(m, false, false)])]) }; }
                3 => { let passed: Vec<Address> = open.iter().filter(|p| val(p) == rk && pd(p)[4] == 1 && pd(p)[5] != 3).cloned().collect(); if let (Some(k), false) = (self.prop.iter().find(|p| pd(p).len() == 144 && w(pd(p), 0) == 0), passed.is_empty()) { let mut d = vec![3u8, 3, 0]; d.extend([0; 8]); d.extend(g.of(&passed).as_ref()); d.extend([0; 32]); return ("Propose a veto", vec![self.ix(d, vec![meta(rk, true, false), meta(*k, true, true), meta(m, false, false)])]); } }
                4 => { if let Some(p) = open.iter().find(|p| now >= w(pd(p), 120) + LEN) { let mut x = vec![self.ix(vec![9], vec![meta(*p, true, false), meta(val(p), false, false), meta(self.dead, true, false)])]; x.extend(again(*p, 144)); return ("Close proposal", x); } } _ => {} } }
        match g.n(100) {
            0..=19 => { let a = amt(g, bal); ("Lock", vec![self.lock(rk, m, v, e, who, t, a, w(&s[&e].1, 0) == 0 || g.p(10))]) }
            20..=33 => { let a = amt(g, held); let to = if g.p(85) { t } else { g.of(&self.tok).0 }; ("Unlock", vec![self.unlock(rk, m, v, e, who, to, a)]) }
            34..=41 => { let fp: Vec<Address> = self.prop.iter().filter(|p| s[*p].1.len() == 144 && w(&s[*p].1, 0) == 0).cloned().collect(); let k = if !fp.is_empty() && g.p(95) { g.of(&fp) } else { g.of(&self.prop) }; let mut d = vec![3u8, match g.n(12) { 0 => 4 + g.n(252) as u8, x => (x % 4) as u8 }, g.n(3) as u8]; d.extend(g.n(9).to_le_bytes()); let tg = if !open.is_empty() && g.p(90) { g.of(&open) } else { g.of(&self.prop) }; d.extend(tg.as_ref()); d.extend(self.u[0].as_ref()); ("Propose", vec![self.ix(d, vec![meta(rk, true, false), meta(k, true, true), meta(m, false, false)])]) }
            42..=61 => ("Vote", { let mut x = vote(p, e, who); if g.p(15) { x.remove(0); } x }),
            // the same coins twice: vote, take them out, give them to somebody else, vote again
            62..=67 => { let o = (u + 1) % 3; let t2 = self.tok[o * 2].0; let e2 = g.of(&self.esc); let a = held.max(1); let mut x = vote(p, e, who); x.remove(0); x.push(self.unlock(rk, m, v, e, who, t2, a)); x.push(self.lock(rk, m, v, e2, self.u[o], t2, a, w(&s[&e2].1, 0) == 0)); x.extend(vote(p, e2, self.u[o])); ("Vote, unlock, other voter", x) }
            68..=70 => { let a = held.max(1); let e2 = g.of(&self.esc); ("Unlock, lock again, vote", [vec![self.unlock(rk, m, v, e, who, t, a), self.lock(rk, m, v, e2, who, t, a, w(&s[&e2].1, 0) == 0)], vote(p, e2, who)].concat()) }
            71..=75 => ("Finalize", vec![self.ix(vec![5], vec![meta(p, true, false), meta(pr, false, false), meta(m, false, false)])]),
            76..=78 => ("Close escrow", { let mut x = vec![self.ix(vec![7], vec![meta(e, true, false), meta(who, true, true), meta(if g.p(50) { who } else { self.dead }, true, false)])]; if g.p(85) { x.extend(again(e, 88)); } x }),
            79..=81 => ("Close vote record", vec![self.ix(vec![8], vec![meta(rec(p, who), true, false), meta(p, false, false), meta(who, false, true), meta(self.dead, true, false)])]),
            82..=84 => ("Close proposal", { let mut x = vec![self.ix(vec![9], vec![meta(p, true, false), meta(pr, false, false), meta(self.dead, true, false)])]; if g.p(85) { x.extend(again(p, 144)); } x }),
            85..=87 => { let o = if s[&p].1.len() == 144 { ad(&s[&p].1, 48) } else { p }; ("Veto", vec![self.ix(vec![10], vec![meta(p, true, false), meta(o, true, false), meta(pr, false, false), meta(m, false, false)])]) }
            88 => { let k = g.of(&self.esc); let k = if s[&k].1.is_empty() { k } else { g.of(&self.prop) }; let n = if self.esc.contains(&k) { 88 } else { 144 }; ("Make an account again", if s[&k].1.is_empty() { again(k, n) } else { vec![] }) }
            _ => { let (n, x) = attack(g); let _ = now; (n, vec![x]) }
        }
    }
    /// the checks on the accounts; `b` before, `a` after; `sg` = who signed
    fn check(&self, b: &Snap, a: &Snap, sg: &[Address], now: u64, name: &str) {
        let amt = |s: &Snap, k: &Address| { let x = &s[k]; if x.1.len() == 165 { w(&x.1, 64) } else { 0 } }; let live = |s: &Snap| -> Vec<(Address, Address)> { self.ks.iter().filter(|r| s[*r].2 == self.gov && s[*r].1.len() == 88 && s[*r].1[..4] == *b"GVRL").map(|r| (*r, ad(&s[r].1, 56))).collect() };
        let escs = |s: &Snap| -> Vec<(Address, Address, Address, u64, u64)> { self.ks.iter().filter(|e| s[*e].2 == self.gov && s[*e].1.len() == 88 && s[*e].1[..4] == *b"GVES").map(|e| { let d = &s[e].1; (*e, ad(d, 8), ad(d, 40), w(d, 72), w(d, 80)) }).collect() }; let (eb, ea) = (escs(b), escs(a));
        for (r, v) in live(b) { let (x, y) = (&b[&v], &a[&v]); if x.1.len() != 165 || y.1.len() != 165 || x.1[..64] != y.1[..64] || x.1[72..] != y.1[72..] || x.2 != y.2 { bad("V the vault changed", format!("{name}")); } if b[&r].1[..48] != a[&r].1[..48] || b[&r].1[56..] != a[&r].1[56..] { bad("V the realm changed", name.into()); }
            let sum = |s: &Vec<(Address, Address, Address, u64, u64)>| s.iter().filter(|e| e.1 == r).map(|e| e.3 as u128).sum::<u128>(); let (gb, ga) = (amt(b, &v) as i128 - sum(&eb) as i128, amt(a, &v) as i128 - sum(&ea) as i128);
            if ga < gb { bad("B less in the vault for each coin in the escrows", format!("{name}: {gb} -> {ga}")); } }
        for (r, v) in live(a) { let (d, x) = (&a[&r].1, &a[&v].1); let auth = Address::find_program_address(&[b"govv", r.as_ref()], &self.gov).0; if x.len() != 165 || ad(x, 32) != auth || ad(x, 0) != ad(d, 8) || x[108] != 1 || w(x, 72) as u32 != 0 || x[129..133] != [0; 4] { bad("V a realm with a bad vault", name.into()); } let m = &a[&ad(d, 8)].1; if m[46..50] != [0; 4] { bad("V a mint that can freeze", name.into()); } }
        let all = |s: &Snap| self.ks.iter().map(|k| if s[k].1.len() == 165 && s[k].1[..32] == *self.mint.as_ref() { amt(s, k) as i128 } else { 0 }).sum::<i128>(); if all(a) != w(&a[&self.mint].1, 36) as i128 && all(b) == w(&b[&self.mint].1, 36) as i128 { bad("C coins made or lost", name.into()); }
        for (i, u) in self.u.iter().enumerate() { let mine = |s: &Snap, e: &Vec<(Address, Address, Address, u64, u64)>| self.tok.iter().filter(|t| t.1 == i).map(|t| amt(s, &t.0) as i128).sum::<i128>() + e.iter().filter(|x| x.2 == *u).map(|x| x.3 as i128).sum::<i128>(); if !sg.contains(u) && mine(a, &ea) < mine(b, &eb) { bad("C somebody who did not sign has less", format!("{name}: {} -> {}", mine(b, &eb), mine(a, &ea))); } }
        for p in &self.prop { let d = &a[p].1; if d.len() != 144 || d[..4] != *b"GVRP" || now >= w(d, 120) { continue; } let (r, end, yes) = (ad(d, 8), w(d, 120), w(d, 136)); let back: u128 = ea.iter().filter(|e| e.1 == r && e.4 >= end).map(|e| e.3 as u128).sum(); if yes as u128 > back { bad("Y more votes than locked coins", format!("{name}: {yes} > {back}")); } if yes > 0 { tally("open votes with yes votes checked".into()); } if d[5] > 3 { tally("states with an open proposal of a kind above 3".into()); } }
        for e in &ea { if e.4 > now + LEN { bad("X locked for longer than a period", name.into()); } }
    }
    fn exits(&self, s: &LiteSVM, name: &str) {
        let a = self.snap(s); let mut q = s.clone(); let (sink, mut paid) = (self.tok[0].0, 0u128); let b0 = w(&a[&sink].1, 64) as u128; let mut l: Vec<(u64, Address)> = self.ks.iter().filter(|e| a[*e].2 == self.gov && a[*e].1.len() == 88 && a[*e].1[..4] == *b"GVES" && w(&a[*e].1, 72) > 0).map(|e| (w(&a[e].1, 80), *e)).collect(); l.sort();
        for (un, e) in l { let d = &a[&e].1; let r = ad(d, 8); let rd = &a[&r].1; let n = slot(&q); let x = |t: u64| self.unlock(r, ad(rd, 8), ad(rd, 56), e, ad(d, 40), sink, t); let h = w(d, 72);
            if un > n { set(&mut q, un - 1); if send(&mut q.clone(), self.pay, &[x(1)]).is_none() { bad("X out before the end", name.into()); } } set(&mut q, un.max(n)); if send(&mut q.clone(), self.pay, &[x(h + 1)]).is_none() { bad("X more than held", name.into()); }
            if let Some(er) = send(&mut q, self.pay, &[x(h)]) { bad("X STUCK", format!("{name}: {er}")); } else { paid += h as u128; tally("exits".into()); } if send(&mut q.clone(), self.pay, &[x(1)]).is_none() { bad("X paid twice", name.into()); } }
        if w(&self.snap(&q)[&sink].1, 64) as u128 != b0 + paid { bad("X paid another sum", name.into()); }
    }
}
fn rights(ixs: &[Instruction]) -> Vec<Instruction> { let r = |k: &Address| ixs.iter().flat_map(|i| &i.accounts).filter(|a| a.pubkey == *k).fold((false, false), |r, a| (r.0 | a.is_signer, r.1 | a.is_writable)); ixs.iter().map(|i| { let mut j = i.clone(); for a in &mut j.accounts { (a.is_signer, a.is_writable) = r(&a.pubkey); } j }).collect() }
fn worlds(id: u64) {
    let nw = ev("H_G11", 0); if nw == 0 { return; } let alone = ev("H_ALONE", 0) > 0; let (fo, fnw) = (std::fs::read(std::env::var("H_OLD").unwrap()).unwrap(), std::fs::read(std::env::var("H_NEW").unwrap()).unwrap());
    for q in 0..nw { let mut g = G(0x9e37_79b9_7f4a_7c15u64.wrapping_mul(1 + id + 4 * q + 1000 * ev("H_G11S", 0)) | 1); let (x, s) = W::new(); let (mut o, mut n) = (s.clone(), s); put_prog(&mut o, x.gov, if alone { &fnw } else { &fo }); put_prog(&mut n, x.gov, &fnw); let mut st = x.snap(&n);
        for _ in 0..ev("H_G11N", 300) {
            if g.p(20) { let d = g.of(&[1u64, 1, 1, 2, 2, 5, LEN - 1, LEN, LEN + 1]); let c = slot(&n) + d; set(&mut n, c); set(&mut o, c); } let now = slot(&n); let (name, ixs) = x.next(&mut g, &st, now); if ixs.is_empty() { continue; }
            tally("transactions".into()); let n0 = if g.p(25) && ixs.len() > 1 { Some(n.clone()) } else { None }; let (eo, en) = (if alone { None } else { send(&mut o, x.pay, &ixs) }, send(&mut n, x.pay, &ixs)); let sa = x.snap(&n);
            let op = |e: &String| { let i: usize = e.split(',').next().and_then(|i| i.trim().parse().ok()).unwrap_or(0); ixs.get(i.wrapping_sub(1)).map(|y| if y.program_id == x.gov { format!("op {} {}", y.data[0], e.split_once(", ").map(|q| q.1).unwrap_or(e)) } else { format!("{} program", if y.program_id == TOKEN_PROGRAM_ID { "token" } else { "system" }) }).unwrap_or(e.clone()) };
            match &en { None => for y in &ixs { tally(if y.program_id == x.gov { format!("accepted op {}{}", y.data[0], if y.data[0] == 10 || y.data[0] == 5 { "" } else { "" }) } else { "accepted token or system instruction".into() }); }, Some(e) => { tally(format!("refused {}", op(e))); } }
            if ixs.len() == 1 && ixs[0].program_id == TOKEN_PROGRAM_ID && name.matches('+').count() == 1 { tally(format!("{name} {}", if en.is_none() { "accepted" } else { "refused" })); } if name.starts_with("Init, vault") { tally(format!("{name} {}", en.as_ref().map(&op).unwrap_or("accepted".into()))); }
            if !alone { let so = x.snap(&o); let kind = ixs.iter().any(|y| y.program_id == x.gov && y.data[0] == 3 && y.data[1] > 3);
                if eo != en { match (&eo, &en) { (None, Some(e)) if kind && op(e) == "op 3 709" => { tally("old accepts a kind above 3, new refuses".into()); } (Some(_), Some(_)) => { let (a, b) = (op(eo.as_ref().unwrap()), op(en.as_ref().unwrap())); tally(format!("other code: {a} -> {b}")); } _ => bad("OLD AND NEW DIFFER", format!("{name}: {:?} / {:?}", eo.as_ref().map(&op), en.as_ref().map(&op))) } }
                else if so != sa { bad("other accounts afterwards", name.clone()); }
                if so != sa { let (from, to) = if g.p(50) { (&so, &mut n) } else { (&sa, &mut o) }; for (k, a) in from { let _ = to.set_account(*k, Account { lamports: a.0, data: a.1.clone(), owner: a.2, ..Default::default() }); } tally("state of one file handed to the other".into()); } }
            let sa = x.snap(&n); let sg: Vec<Address> = ixs.iter().flat_map(|i| &i.accounts).filter(|a| a.is_signer).map(|a| a.pubkey).collect(); if sa != st { x.check(&st, &sa, &sg, now, &name); }
            if en.is_none() && sa == st { tally("accepted without a change".into()); }
            // the same instructions in one transaction each, with the same rights, on the new file
            if let Some(mut t) = n0 { let r = rights(&ixs); let mut one = t.clone(); let a = send(&mut one, x.pay, &r); let mut b = None; for y in &r { b = send(&mut t, x.pay, &[y.clone()]); if b.is_some() { break; } } if a.is_none() != b.is_none() { if a.is_none() || !b.is_none() { bad("accepted together, refused apart", format!("{name} {a:?} {b:?}")); } else { tally(format!("only apart: {}", a.unwrap())); } } else if a.is_none() && x.snap(&one) != x.snap(&t) { bad("together and apart differ", name.clone()); } tally("lists run together and apart".into()); }
            st = sa; if g.p(4) { x.exits(&n, &name); if !alone { x.exits(&o, &name); } }
        } x.exits(&n, "end"); if !alone { x.exits(&o, "end"); } }
    if tally("threads done".into()) == ev("H_THR", 3) { for (k, v) in T.lock().unwrap().iter() { println!("G11 {v:8} {k}"); } }
}
#[test] fn world0() { worlds(0) }
#[test] fn world1() { worlds(1) }
#[test] fn world2() { worlds(2) }
