//! Random states of one insurance or buffer pool with the real Core. After every module instruction: did another holder lose anything? In every state: does every holder still get out?
//! H_FLOW8=<number of worlds>, H_CORE, H_INS = program files. H_KEEP=1: count failures instead of stopping at the first world that has one.
use super::*;
use std::collections::BTreeMap;
struct H { kp: Keypair, tok: Address, rec: Keypair }
struct W { e: BoringEnv, ins: Address, pool: Address, mkt: Address, kind: u8, cd: u64, dl: u64, id: u64, hs: Vec<H> }
type Snap = (u64, u64, u64, Vec<(Vec<u8>, u64)>); // cash, lent, total, per holder (receipt bytes, wallet)
fn part(s: u64, m: u64, t: u64) -> u64 { if t == 0 { 0 } else { (s as u128 * m as u128 / t as u128) as u64 } }
fn wd(d: &[u8], o: usize) -> u64 { if d.len() < o + 8 { 0 } else { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) } }
impl W {
    fn new(core: &[u8], ins_so: &[u8], kind: u8, cd: u64, dl: u64, n: usize) -> W {
        let mut e = BoringEnv::new(core); let ins = Address::new_unique(); e.svm.add_program(ins, ins_so).unwrap(); let mkt = create_prog_acc(&mut e.svm, &e.prog_id, MKT_SIZE); let (pool, bump) = derive_pool_kind(&ins, &mkt, cd, dl, kind);
        let mut w = W { e, ins, pool, mkt, kind, cd, dl, id: 0, hs: vec![] }; w.create_market(); let e = &mut w.e;
        send_ok(&mut e.svm, ix_ins_init_pool_kind(ins, pool, e.payer.pubkey(), mkt, e.dex, e.mint, e.prog_id, bump, cd, 2_500_000, dl, kind), &e.payer, &[&e.payer]); w.id = read_u64(&w.e.svm, &mkt, MKT_MARKET_ID);
        for _ in 0..n { let kp = Keypair::new(); w.e.svm.airdrop(&kp.pubkey(), 1_000_000_000).unwrap(); let tok = create_tok_acc(&mut w.e.svm, &w.e.mint, &kp.pubkey(), 1 << 50); let rec = create_prog_acc_kp(&mut w.e.svm, &ins, INS_REC_SIZE); w.hs.push(H { kp, tok, rec }); } w }
    fn create_market(&mut self) { let e = &mut self.e; let (a, b) = if self.kind == 0 { (Some(self.pool), None) } else { (Some(Address::new_unique()), Some(self.pool)) };
        send_ok(&mut e.svm, ix_create_market_full_buf(e.prog_id, e.dex, self.mkt, e.mint, e.oracle.pubkey(), e.admin.pubkey(), 100 * POS_SCALE, 1000, 700, 50, 20, 120, 1_000_000 * POS_SCALE, 10, 50, 1, Some(e.admin.pubkey()), 0, Some(5000), a, b), &e.payer, &[&e.payer, &e.admin]); }
    fn m(&self) -> Vec<u8> { self.e.svm.get_account(&self.mkt).map(|a| a.data).unwrap_or_default() }
    /// 0 alive, 1 gone, 2 another market at the same address
    fn life(&self) -> u8 { let m = self.m(); if m.len() < 464 { 1 } else if wd(&m, MKT_MARKET_ID) != self.id { 2 } else { 0 } }
    fn cash_off(&self) -> usize { if self.kind == 0 { MKT_INSURANCE } else { MKT_BUFFER } }
    fn money(&self) -> (u64, u64) { if self.life() != 0 { return (0, 0); } let m = self.m(); (wd(&m, self.cash_off()), if self.kind == 0 { wd(&m, MKT_INS_FRONTED) } else { 0 }) }
    fn total(&self) -> u64 { read_u64(&self.e.svm, &self.pool, INS_POOL_TOTAL_SHARES) }
    fn rec(&self, h: usize) -> Vec<u8> { self.e.svm.get_account(&self.hs[h].rec.pubkey()).map(|a| a.data).unwrap_or_default() }
    fn snap(&self) -> Snap { let (c, l) = self.money(); (c, l, self.total(), (0..self.hs.len()).map(|h| (self.rec(h), token_amount(&self.e.svm, &self.hs[h].tok))).collect()) }
    fn slot(&self) -> u64 { let c: Clock = self.e.svm.get_sysvar(); c.slot }
    fn to(&mut self, s: u64) { set_slot(&mut self.e.svm, s); }
    /// Core's books after a loss of `x` (lent = false) or money lent to winners (lent = true); negative x gives it back
    fn shift(&mut self, x: i64, lent: bool) { let off = self.cash_off(); let mut m = self.e.svm.get_account(&self.mkt).unwrap(); let mut d = self.e.svm.get_account(&self.e.dex).unwrap(); let add = |v: &mut Vec<u8>, o: usize, y: i64| { let n = (wd(v, o) as i128 + y as i128) as u64; v[o..o + 8].copy_from_slice(&n.to_le_bytes()); };
        add(&mut m.data, off, -x); if lent { add(&mut m.data, MKT_INS_FRONTED, x); } add(&mut d.data, if self.kind == 0 { DEX_TOTAL_INSURANCE } else { DEX_TOTAL_BUFFER }, -x); add(&mut d.data, DEX_TOTAL_RESIDUAL, x); self.e.svm.set_account(self.mkt, m).unwrap(); self.e.svm.set_account(self.e.dex, d).unwrap(); }
    fn go(&mut self, h: usize, ix: Instruction, rec_signs: bool) -> Result<(), String> { self.e.svm.expire_blockhash(); let mut k = vec![&self.e.payer, &self.hs[h].kp]; if rec_signs { k.push(&self.hs[h].rec); } let t = Transaction::new(&k, Message::new(&[ix], Some(&self.e.payer.pubkey())), self.e.svm.latest_blockhash()); self.e.svm.send_transaction(t).map(|_| ()).map_err(|f| format!("{:?}", f.err).replace("InstructionError(0, ", "").replace(")", "")) }
    fn r(&self, h: usize) -> Address { self.hs[h].rec.pubkey() } fn o(&self, h: usize) -> Address { self.hs[h].kp.pubkey() }
    fn deposit(&mut self, h: usize, a: u64, min: u64) -> Result<(), String> { let e = &self.e; let mut ix = ix_ins_deposit_min_shares(self.ins, self.pool, self.r(h), self.o(h), e.dex, self.mkt, self.hs[h].tok, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, a, min); let fresh = wd(&self.rec(h), 0) == 0; ix.accounts[1].is_signer = fresh; self.go(h, ix, fresh) }
    fn withdraw(&mut self, h: usize, s: u64) -> Result<(), String> { let e = &self.e; let ix = ix_ins_withdraw(self.ins, self.pool, self.r(h), self.o(h), e.dex, self.mkt, self.hs[h].tok, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, s); self.go(h, ix, false) }
    fn request(&mut self, h: usize, s: u64) -> Result<(), String> { let ix = ix_ins_request_withdraw(self.ins, self.pool, self.r(h), self.o(h), self.mkt, s); self.go(h, ix, false) }
    fn cancel(&mut self, h: usize) -> Result<(), String> { let ix = ix_ins_cancel_withdraw(self.ins, self.r(h), self.o(h)); self.go(h, ix, false) }
    fn forfeit(&mut self, h: usize) -> Result<(), String> { let ix = ix_ins_forfeit(self.ins, self.pool, self.r(h), self.o(h), self.mkt); self.go(h, ix, false) }
    fn close(&mut self, h: usize) -> Result<(), String> { let ix = ix_ins_close_receipt(self.ins, self.r(h), self.o(h)); self.go(h, ix, false) }
    fn copy(&self) -> W { W { e: BoringEnv { svm: self.e.svm.clone(), payer: self.e.payer.insecure_clone(), admin: self.e.admin.insecure_clone(), oracle: self.e.oracle.insecure_clone(), markets: self.e.markets.clone(), portfolios: vec![], ..self.e }, hs: self.hs.iter().map(|h| H { kp: h.kp.insecure_clone(), tok: h.tok, rec: h.rec.insecure_clone() }).collect(), ..*self } }
}
/// Everything that must hold after an instruction of holder `h` (`usize::MAX`: refused, nothing may change)
fn check(b: &Snap, a: &Snap, h: usize, what: &str, ok: bool, bad: &mut Vec<String>) {
    if !ok { if a != b { bad.push(format!("{what} refused, but something changed")); } return; }
    for i in 0..b.3.len() { let (x, y) = (&b.3[i], &a.3[i]); let s = wd(&x.0, 8); if i == h { continue; }
        if x != y { bad.push(format!("{what}: receipt or wallet of another holder changed")); }
        if part(s, a.0, a.2) < part(s, b.0, b.2) { bad.push(format!("{what}: another holder can take out {} instead of {}", part(s, a.0, a.2), part(s, b.0, b.2))); }
        if part(s, a.0 + a.1, a.2) < part(s, b.0 + b.1, b.2) { bad.push(format!("{what}: another holder's shares are worth {} instead of {}", part(s, a.0 + a.1, a.2), part(s, b.0 + b.1, b.2))); } }
    if (a.0 as u128 + a.1 as u128) * (b.2 as u128) < (b.0 as u128 + b.1 as u128) * a.2 as u128 && b.2 > 0 { bad.push(format!("{what}: a share is worth less")); }
    let sum = |s: &Snap| s.3.iter().map(|r| if r.0.get(..4) == Some(b"INSR") { wd(&r.0, 8) } else { 0 }).sum::<u64>(); if a.2 < sum(a) + if a.2 > 0 { 1000 } else { 0 } { bad.push(format!("{what}: more shares in receipts than the pool knows")); }
    // money: what the holder's wallet gained is what the pool lost
    let (wb, wa) = (b.3[h].1 as i128, a.3[h].1 as i128); if wa - wb != b.0 as i128 - a.0 as i128 { bad.push(format!("{what}: wallet {} pool {}", wa - wb, b.0 as i128 - a.0 as i128)); }
    if what == "Forfeit" { let s = wd(&b.3[h].0, 8); if part(s, b.0 + b.1, b.2) != 0 { bad.push(format!("Forfeit burned shares worth {}", part(s, b.0 + b.1, b.2))); } if wa != wb || a.2 != b.2 - s || s == 0 || [8usize, 88, 96, 112, 120, 128].iter().any(|o| wd(&a.3[h].0, *o) != 0) { bad.push("Forfeit: wrong result".into()); } }
}
/// Gets holder `h` out completely on a copy of the state. Err = stuck.
fn exit(w0: &W, h: usize, n: &mut BTreeMap<String, u64>) -> Result<(), String> {
    let mut w = w0.copy(); let life = ["market alive", "market gone", "market replaced"][w.life() as usize]; let pool = if w.dl > 0 { "delay" } else { "no delay" }; let mut path = vec![]; let r0 = w.rec(h); if r0.get(..4) != Some(b"INSR") { return Ok(()); }
    let (c, l) = w.money(); let zero = part(wd(&r0, 8), c + l, w.total()) == 0; let pend = wd(&r0, 88) > 0;
    for _ in 0..6 { let r = w.rec(h); let (s, p) = (wd(&r, 8), wd(&r, 88)); if s == 0 { break; } let t = w.slot().max(wd(&r, 80) + w.cd).max(wd(&r, 96)); 
        if w.dl == 0 || p > 0 { let b = if w.dl == 0 { s } else { p }; w.to(t); let (c, _) = w.money(); let mut want = part(b, c, w.total()); if w.dl > 0 { want = want.min(wd(&r, 120)); } let before = token_amount(&w.e.svm, &w.hs[h].tok); 
            // shares without value can also be given up, request or not
            if part(s, w.money().0 + w.money().1, w.total()) == 0 { let mut v = w.copy(); v.forfeit(h).map_err(|e| format!("worthless shares, Forfeit refused: {e}"))?; v.close(h).map_err(|e| format!("Forfeit, then Close refused: {e}"))?; *n.entry(format!("{pool}, {life}, request open: {pend}, also Forfeit > Close")).or_default() += 1; } else if w.copy().forfeit(h).is_ok() { return Err("shares with value: Forfeit accepted".into()); }
            w.withdraw(h, b).map_err(|e| format!("Withdraw refused: {e} ({life}, burn {b} of {s}, total {}, money {:?})", w.total(), w.money()))?; let got = token_amount(&w.e.svm, &w.hs[h].tok) - before; if got != want { return Err(format!("Withdraw paid {got}, expected {want}")); } path.push(if got > 0 { "Withdraw" } else { "Withdraw 0" }); }
        else { let mut v = w.copy(); let f = v.forfeit(h); let q = w.request(h, s); if f.is_ok() == q.is_ok() { return Err(format!("Request {q:?}, Forfeit {f:?} ({life}, shares {s}, total {}, money {:?})", w0.total(), w.money())); } if f.is_ok() { w = v; path.push("Forfeit"); } else { path.push("Request"); } } }
    w.close(h).map_err(|e| format!("Close refused: {e}"))?; path.push("Close"); *n.entry(format!("{pool}, {life}, request open: {pend}, worth 0: {zero}, {}", path.join(" > "))).or_default() += 1; Ok(())
}
fn files() -> Option<(u64, Vec<u8>, Vec<u8>)> { let n = std::env::var("H_FLOW8").ok()?.parse().unwrap(); let r = |k: &str| std::fs::read(std::env::var(k).unwrap()).unwrap(); Some((n, r("H_CORE"), r("H_INS"))) }
#[test] fn flow8() {
    let Some((n, core, ins)) = files() else { return }; let steps: u64 = std::env::var("H_STEPS").ok().and_then(|x| x.parse().ok()).unwrap_or(120); let first: u64 = std::env::var("H_FIRST").ok().and_then(|x| x.parse().ok()).unwrap_or(1);
    let stop = std::env::var("H_KEEP").is_err(); let (mut stat, mut exits, mut nbad, mut states) = (BTreeMap::<String, u64>::new(), BTreeMap::<String, u64>::new(), BTreeMap::<String, u64>::new(), 0u64);
    for seed in first..first + n { let mut g = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1; let mut rnd = move |n: u64| { g ^= g << 13; g ^= g >> 7; g ^= g << 17; (g >> 11) % n.max(1) };
        let (kind, cd, dl) = (rnd(2) as u8, [0u64, 0, 6][rnd(3) as usize], [0u64, 12, 25, 12][rnd(4) as usize]); let mut w = W::new(&core, &ins, kind, cd, dl, 4); let mut hist = vec![]; let mut had = vec![0u64; 4]; let end = steps * (60 + rnd(60)) / 100; let small = rnd(2) == 0;
        for st in 0..steps { let h = rnd(4) as usize; let r = w.rec(h); let (s, p) = (wd(&r, 8), wd(&r, 88)); let b = w.snap(); let (c, l) = w.money(); let mut bad: Vec<String> = vec![]; let alive = w.life() == 0; let some = |x: u64, q: u64| [x, x, x / 2, 1, x.saturating_sub(1), x + 1, q % (x + 1)][(q >> 20) as usize % 7]; let q = rnd(1 << 40);
            let (name, res) = match rnd(20) {
                0..=4 => { let a = if small { [1001, 1002, 1 + rnd(50), 1 + rnd(5000), 1003][rnd(5) as usize] } else { [1001, 1 + rnd(50), rnd(1 << 30), rnd(1 << 45), 40_000_000][rnd(5) as usize] }; let min = if rnd(3) == 0 { part(a, b.2, c) } else { 0 }; ("Deposit", w.deposit(h, a, min)) }
                5 | 6 => ("Request", w.request(h, some(s, q))), 7 => ("Cancel", w.cancel(h)), 8..=10 => ("Withdraw", w.withdraw(h, some(if dl > 0 && p > 0 { p } else { s }, q))), 11 | 12 => ("Forfeit", w.forfeit(h)),
                13 => { let x = w.close(h); if x.is_ok() { let k = create_prog_acc_kp(&mut w.e.svm, &w.ins, INS_REC_SIZE); let a = w.snap(); let mut b2 = b.clone(); b2.3[h].0 = vec![]; let mut a2 = a.clone(); a2.3[h].0 = vec![]; check(&b2, &a2, h, "Close", true, &mut bad); w.hs[h].rec = k; had[h] = 0; *stat.entry("Close | OK".into()).or_default() += 1; hist.push(format!("{st} close {h}")); (("skip"), Ok(())) } else { ("Close", x) } }
                // somebody else signs for the receipt: must be refused
                14 => { let o = (h + 1) % 4; let (me, he) = (w.o(h), w.r(o)); let (ins, pool, mkt) = (w.ins, w.pool, w.mkt); let ix = match rnd(4) { 0 => ix_ins_forfeit(ins, pool, he, me, mkt), 1 => ix_ins_request_withdraw(ins, pool, he, me, mkt, 1), 2 => ix_ins_cancel_withdraw(ins, he, me), _ => ix_ins_withdraw(ins, pool, he, me, w.e.dex, mkt, w.hs[h].tok, w.e.mint, w.e.dex_vault, TOKEN_PROGRAM_ID, w.e.prog_id, 1) }; let x = w.go(h, ix, false); if x.is_ok() { bad.push("a stranger used the receipt".into()); } ("Stranger", x) }
                15 => { let q = if rnd(2) == 0 { 5 } else { 40 }; let t = w.slot() + 1 + rnd(q); w.to(t); ("skip", Ok(())) }
                // Core's side: losses down to 0, 1 or a few units, lending and paying back, a donation
                16 | 17 if alive => { let x = [c, c.saturating_sub(1), c.saturating_sub(1 + rnd(4)), c / 2, rnd(c + 1)][rnd(5) as usize].min(c); w.shift(x as i64, kind == 0 && rnd(2) == 0); *stat.entry("Core loss or loan".into()).or_default() += 1; ("skip", Ok(())) }
                18 if alive => { if l > 0 { let x = [l, l / 2, 1][rnd(3) as usize].min(l); if rnd(3) == 0 { let mut m = w.e.svm.get_account(&w.mkt).unwrap(); let n = l - x; m.data[MKT_INS_FRONTED..MKT_INS_FRONTED + 8].copy_from_slice(&n.to_le_bytes()); w.e.svm.set_account(w.mkt, m).unwrap(); } else { w.shift(-(x as i64), true); } } else { w.shift(-(rnd(200) as i64), false); } *stat.entry("Core gain or repayment".into()).or_default() += 1; ("skip", Ok(())) }
                _ if st >= end && alive => { let mut m = w.e.svm.get_account(&w.mkt).unwrap(); match rnd(3) { 0 => { m.data[MKT_STATUS] = 2; }
                        1 => { if c + l > 0 { w.shift(c as i64, false); m = w.e.svm.get_account(&w.mkt).unwrap(); m.data[MKT_INS_FRONTED..MKT_INS_FRONTED + 8].fill(0); } if rnd(2) == 0 { m = Account::default(); } else { let n = w.id + 1 + rnd(5); m.data[MKT_MARKET_ID..MKT_MARKET_ID + 8].copy_from_slice(&n.to_le_bytes()); let o = w.cash_off(); m.data[o..o + 8].copy_from_slice(&rnd(1 << 30).to_le_bytes()); } }
                        _ => { m.data[MKT_STATUS] = 1; } } w.e.svm.set_account(w.mkt, m).unwrap(); *stat.entry("market winding down, resolved, gone or replaced".into()).or_default() += 1; ("skip", Ok(())) }
                _ => ("skip", Ok(())) };
            if name != "skip" { *stat.entry(format!("{name} | {}", res.clone().err().unwrap_or("OK".into()))).or_default() += 1; let a = w.snap(); check(&b, &a, h, name, res.is_ok(), &mut bad); if res.is_ok() && name == "Deposit" { had[h] = 1; } hist.push(format!("{st} {name} {h} {} -> cash {} lent {} total {}", res.err().unwrap_or("OK".into()), a.0, a.1, a.2)); }
            states += 1; for h in 0..4 { if let Err(e) = exit(&w, h, &mut exits) { bad.push(format!("STUCK holder {h}: {e}")); } }
            if !bad.is_empty() { for b in &bad { *nbad.entry(b.chars().map(|c| if c.is_ascii_digit() { '#' } else { c }).collect::<String>().replace("##", "#").replace("##", "#").replace("##", "#").chars().take(60).collect()).or_default() += 1; } if stop { println!("F8 world {seed} kind {kind} cooldown {cd} delay {dl}, step {st}: {bad:?}"); for x in hist.iter().rev().take(14).rev() { println!("F8   {x}"); } panic!("found"); } break; } } }
    println!("F8 worlds {n}, states {states}, exits tried {}, failures {}", exits.values().sum::<u64>(), nbad.values().sum::<u64>()); for (k, v) in &nbad { println!("F8 BAD {v:7} {k}"); } if std::env::var("H_QUIET").is_err() { for (k, v) in &stat { println!("F8 step {v:7} {k}"); } for (k, v) in &exits { println!("F8 exit {v:7} {k}"); } }
}
/// The market is closed by Core itself and made again at the same address, while requests are open
#[test] fn close8() {
    let Some((_, core, ins)) = files() else { return };
    for kind in 0..2u8 { for dl in [0u64, 20] { for again in [false, true] {
        let mut w = W::new(&core, &ins, kind, 0, dl, 3); w.deposit(0, 5_000_000, 0).unwrap(); w.deposit(1, 7_000, 0).unwrap(); w.deposit(2, 1, 0).unwrap(); if dl > 0 { let s = wd(&w.rec(0), 8); w.request(0, s).unwrap(); w.request(1, 10).unwrap(); }
        let c = w.money().0; w.shift(c as i64, false); let e = &mut w.e; // all money lost in the market; Core's own books: residual
        let mut d = e.svm.get_account(&e.dex).unwrap(); d.data[DEX_TOTAL_RESIDUAL..DEX_TOTAL_RESIDUAL + 8].fill(0); d.data[DEX_VAULT_BALANCE..DEX_VAULT_BALANCE + 8].fill(0); e.svm.set_account(e.dex, d).unwrap();
        let s0: Clock = e.svm.get_sysvar(); set_slot(&mut e.svm, s0.slot + 60); send_ok(&mut e.svm, ix_start_wind_down(e.prog_id, w.mkt, e.payer.pubkey()), &e.payer, &[&e.payer]); set_slot(&mut e.svm, s0.slot + 90);
        send_ok(&mut e.svm, ix_resolve_market(e.prog_id, e.dex, w.mkt), &e.payer, &[&e.payer]); send_ok(&mut e.svm, ix_close_account(e.prog_id, w.mkt, e.oracle.pubkey(), e.payer.pubkey()), &e.payer, &[&e.payer, &e.oracle]); assert_eq!(w.life(), 1);
        if again { let (k, p) = (w.mkt, w.e.prog_id); w.e.svm.set_account(k, Account { lamports: 10_000_000, data: vec![0; MKT_SIZE], owner: p, ..Default::default() }).unwrap(); w.create_market(); assert_eq!(w.life(), 2); let e = &mut w.e; let t = w.hs[0].tok; let o = w.hs[0].kp.insecure_clone(); let ix = if kind == 0 { ix_deposit_insurance(e.prog_id, e.dex, k, o.pubkey(), t, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, 9_000_000) } else { ix_deposit_buffer(e.prog_id, e.dex, k, o.pubkey(), t, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, 9_000_000) }; send_ok(&mut e.svm, ix, &e.payer, &[&e.payer, &o]); }
        for h in 0..3 { let mut n = BTreeMap::new(); let r = exit(&w, h, &mut n); println!("F8 real close, kind {kind} delay {dl} made again {again}, holder {h}: {r:?} {:?}", n.keys().collect::<Vec<_>>()); assert!(r.is_ok()); }
        let r = w.deposit(0, 1000, 0); assert!(r.is_err()); println!("F8 real close: a deposit now: {r:?}"); } } }
}
