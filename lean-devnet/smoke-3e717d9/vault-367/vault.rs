//! vault-367: model check of the armed-exit counter of PercolatorVault (#367, 1ca509f0), and the pin experiments.
//! Runs only with H_VAULT=1. World: Core, Oracle Adapter, Oracle AMM, vault with several owners, one taker against the vault's AMM.
//! Model kept beside the program: per receipt the queued shares and how many of them were queued before the last arm. It never reads the stamp.
use super::*;

use std::collections::{BTreeMap, HashMap};
#[derive(Clone, Copy)]
struct R(u64);
impl R { fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0.wrapping_mul(0x2545F4914F6CDD1D) >> 16 } fn below(&mut self, n: u64) -> u64 { self.next() % n.max(1) } }
fn w(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }
fn envn(k: &str, d: u64) -> u64 { std::env::var(k).ok().and_then(|x| x.parse().ok()).unwrap_or(d) }
const P: u64 = POS_SCALE;
pub struct W { e: BoringEnv, adp_prog: Address, adp: Address, orac: Address, feed: Address, m: Address, pv: Address, vault: Address, pda: Address, pfl: Address, amm_prog: Address, amm: Address, taker: Trader,
    owners: Vec<(Keypair, Address)>, rec: Vec<(usize, Keypair)>, price: u64, fid: [u8; 32],
    q: Vec<u64>, pre: Vec<u64>, exiting: bool, log: Vec<String>, seen: BTreeMap<String, u64>, keeper: Keypair, checks: u64, cu: HashMap<u8, (u64, u64, u64)> }
type Res = Result<(), String>;
impl W {
    pub fn new(delay: u64, cooldown: u64, lockup: u64, n_owners: usize, n_rec: usize) -> W {
        let l = |n: &str| std::fs::read(repo_root().join("build").join(n)).unwrap();
        let mut e = BoringEnv::new(&l("percolator.so")); let (adp_prog, pv, amm_prog) = (Address::new_unique(), Address::new_unique(), Address::new_unique());
        let vf = std::env::var("H_VAULT_ELF").map(|p| std::fs::read(p).unwrap()).unwrap_or_else(|_| l("percolator_vault.so"));
        e.svm.add_program(adp_prog, &l("oracle_adapter.so")).unwrap(); e.svm.add_program(pv, &vf).unwrap(); e.svm.add_program(amm_prog, &l("oracle_amm_matcher.so")).unwrap();
        let pyth = Address::from_str_const("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"); let fid = [0x97u8; 32];
        let mut clk: Clock = e.svm.get_sysvar(); clk.unix_timestamp = 1_760_000_000; e.svm.set_sysvar(&clk);
        let adp_kp = create_prog_acc_kp(&mut e.svm, &adp_prog, ADP_SIZE); let adp = adp_kp.pubkey(); let (orac, bump) = Address::find_program_address(&[b"orac", adp.as_ref()], &adp_prog);
        let feed = create_prog_acc(&mut e.svm, &pyth, 133); let m = create_prog_acc(&mut e.svm, &e.prog_id, MKT_SIZE);
        let cm = ix_create_market(e.prog_id, e.dex, m, e.mint, orac, e.admin.pubkey(), 100 * P, 10, 500, 1000, 500, 50, 0, 75, 1_000_000 * P);
        send_ok(&mut e.svm, cm, &e.payer, &[&e.payer, &e.admin]); e.markets.push(m); let mid = read_u64(&e.svm, &m, 8);
        let pay = Keypair::new(); let _ = pay; let vk = create_prog_acc_kp(&mut e.svm, &pv, PV_SIZE); let vault = vk.pubkey(); let (pda, vb) = Address::find_program_address(&[b"pvlt", vault.as_ref()], &pv);
        let pfl = create_prog_acc(&mut e.svm, &e.prog_id, PFL_SIZE); e.portfolios.push(pfl); let fee = create_tok_acc(&mut e.svm, &e.mint, &pda, 0);
        let taker = e.create_trader(1_000_000 * P, 500_000 * P); let keeper = Keypair::new(); e.svm.airdrop(&keeper.pubkey(), 1_000_000_000_000).unwrap();
        let mut x = W { e, adp_prog, adp, orac, feed, m, pv, vault, pda, pfl, amm_prog, amm: Address::default(), taker, owners: vec![], rec: vec![], price: 100 * P, fid, q: vec![], pre: vec![], exiting: false, log: vec![], seen: Default::default(), keeper, checks: 0, cu: Default::default() };
        x.set_feed(); let mut ia = vec![0u8; 60]; ia[1] = bump; ia[2] = 1; ia[4..12].copy_from_slice(&60u64.to_le_bytes()); ia[12..20].copy_from_slice(&100u64.to_le_bytes()); ia[28..60].copy_from_slice(&fid);
        let c = |k| AccountMeta::new_readonly(k, false); let i = Instruction { program_id: adp_prog, accounts: vec![AccountMeta::new(adp, true), c(x.e.admin.pubkey()), c(x.e.prog_id), c(m), c(feed)], data: ia };
        send_ok(&mut x.e.svm, i, &x.e.payer, &[&x.e.payer, &adp_kp]);
        let mut init = ix_init_pv_vault(pv, vault, x.e.payer.pubkey(), x.e.dex, pfl, pda, fee, x.e.prog_id, amm_prog, vb, lockup, 0, P, &[mid]); init.data.extend_from_slice(&delay.to_le_bytes());
        send_ok(&mut x.e.svm, init, &x.e.payer, &[&x.e.payer, &vk]);
        let ak = create_prog_acc_kp(&mut x.e.svm, &amm_prog, ORACLE_AMM_SIZE); x.amm = ak.pubkey();
        let mut ai = ix_init_oracle_amm(amm_prog, x.amm, pfl, x.e.prog_id, feed, m, adp, 0, 1, mid, 5, 2, 7, 5, 10_000, 100_000 * P, 100_000 * P, 20_000, 60, 100, Some(fid)); ai.data.extend_from_slice(&cooldown.to_le_bytes());
        send_ok(&mut x.e.svm, ai, &x.e.payer, &[&x.e.payer, &ak]);
        let sm = ix_set_pv_matcher(pv, vault, x.e.payer.pubkey(), pfl, pda, x.e.prog_id, Some(x.amm), None); send_ok(&mut x.e.svm, sm, &x.e.payer, &[&x.e.payer, &vk]);
        for _ in 0..n_owners { x.add_owner(); } for i in 0..n_rec { x.add_rec(i % n_owners.max(1)); } x
    }
    fn add_owner(&mut self) -> usize { let k = Keypair::new(); self.e.svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap(); let t = create_tok_acc(&mut self.e.svm, &self.e.mint, &k.pubkey(), 1_000_000_000 * P); self.owners.push((k, t)); self.owners.len() - 1 }
    fn add_rec(&mut self, o: usize) -> usize { let k = Keypair::new(); self.rec.push((o, k)); self.q.push(0); self.pre.push(0); let i = self.rec.len() - 1; self.fund_rec(i); i }
    /// (re-)create the receipt account at the same address
    fn fund_rec(&mut self, i: usize) { let k = self.rec[i].1.pubkey(); self.e.svm.set_account(k, Account { lamports: 100_000_000, data: vec![0; PV_REC_SIZE], owner: self.pv, executable: false, rent_epoch: 0 }).unwrap(); }
    fn set_feed(&mut self) { let clk: Clock = self.e.svm.get_sysvar(); let mut d = vec![0u8; 133]; d[0..8].copy_from_slice(&[34, 241, 35, 99, 157, 126, 244, 205]); d[40] = 1; d[41..73].copy_from_slice(&self.fid);
        d[73..81].copy_from_slice(&self.price.to_le_bytes()); d[81..89].copy_from_slice(&50_000u64.to_le_bytes()); d[89..93].copy_from_slice(&(-6i32).to_le_bytes()); d[93..101].copy_from_slice(&clk.unix_timestamp.to_le_bytes()); d[125..133].copy_from_slice(&clk.slot.to_le_bytes());
        let o = Address::from_str_const("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"); self.e.svm.set_account(self.feed, Account { lamports: 10_000_000, data: d, owner: o, executable: false, rent_epoch: 0 }).unwrap(); }
    /// `by` slots later: fresh feed, market cranked, both portfolios refreshed
    fn go(&mut self, by: u64) { self.e.advance_slot(by); self.set_feed(); let r = |k| AccountMeta::new_readonly(k, false);
        let crank = Instruction { program_id: self.adp_prog, accounts: vec![r(self.adp), AccountMeta::new(self.m, false), r(self.feed), r(self.orac), r(self.e.prog_id)], data: vec![1] };
        let _ = self.tx(vec![crank], &[]); for p in [self.pfl, self.taker.pfl] { let _ = self.tx(vec![ix_refresh_leg(self.e.prog_id, self.e.dex, self.m, p, false)], &[]); } self.log.push(format!("+{by} slots, price {}", self.price)); }
    fn tx(&mut self, ixs: Vec<Instruction>, ks: &[&Keypair]) -> Res { self.e.svm.expire_blockhash(); let p = &self.e.payer; let mut all: Vec<&Keypair> = vec![p]; for k in ks { if all.iter().all(|x| x.pubkey() != k.pubkey()) { all.push(k); } }
        let one = if ixs.len() == 1 && ixs[0].program_id == self.pv { Some(ixs[0].data[0]) } else { None };
        let t = Transaction::new(&all, Message::new(&ixs, Some(&p.pubkey())), self.e.svm.latest_blockhash());
        match self.e.svm.send_transaction(t) { Ok(m) => { if let Some(o) = one { let c = self.cu.entry(o).or_insert((0, u64::MAX, 0)); c.0 += 1; c.1 = c.1.min(m.compute_units_consumed); c.2 = c.2.max(m.compute_units_consumed); } Ok(()) }
            Err(x) => { let s = format!("{:?}", x.err); if std::env::var("H_LOGS").is_ok() { for l in &x.meta.logs { println!("    {l}"); } } Err(s.replace("InstructionError(", "").replace("Custom(", "").replace(')', "")) } } }
    fn d(&self, k: &Address) -> Vec<u8> { self.e.svm.get_account(k).map(|a| a.data).unwrap_or_default() }
    fn vw(&self, o: usize) -> u64 { w(&self.d(&self.vault), o) }
    fn pw(&self, o: usize) -> u64 { w(&self.d(&self.pfl), o) }
    fn im(&self) -> u64 { self.pw(104) } fn cap(&self) -> u64 { let d = self.d(&self.pfl); w(&d, CAP) + w(&d, MM) }
    fn is_open(&self, i: usize) -> bool { let d = self.d(&self.rec[i].1.pubkey()); d.len() == PV_REC_SIZE && d[..4] == *b"PVLR" }
    fn shares(&self, i: usize) -> u64 { if self.is_open(i) { w(&self.d(&self.rec[i].1.pubkey()), PVR_SHARES) } else { 0 } }
    fn dep(&self, i: usize, amt: u64) -> Instruction { let (o, k) = &self.rec[i]; let (ow, t) = (&self.owners[*o].0.pubkey(), self.owners[*o].1); let e = &self.e; let fresh = !self.is_open(i);
        let x = if self.im() == 0 { ix_deposit_pv(self.pv, self.vault, k.pubkey(), *ow, t, e.dex, self.pfl, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, amt) } else { ix_deposit_pv_open(self.pv, self.vault, k.pubkey(), *ow, t, e.dex, self.pfl, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, amt, &[self.m], self.amm, &[self.feed]) };
        if fresh { with_fresh_pv_receipt(x) } else { x } }
    fn wd(&self, i: usize, burn: u64) -> Instruction { let (o, k) = &self.rec[i]; let (ow, t) = (&self.owners[*o].0.pubkey(), self.owners[*o].1); let e = &self.e;
        if self.im() == 0 { ix_withdraw_pv(self.pv, self.vault, k.pubkey(), *ow, t, e.dex, self.pfl, self.pda, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, burn) } else { ix_withdraw_pv_open(self.pv, self.vault, k.pubkey(), *ow, t, e.dex, self.pfl, self.pda, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, burn, &[self.m], self.amm, &[self.feed]) } }
    fn settle(&self, i: usize) -> Instruction { let mut x = self.wd(i, 0); x.accounts[2].is_signer = false; x.data = vec![9]; x }
    fn req(&self, i: usize, s: u64) -> Instruction { let (o, k) = &self.rec[i]; ix_request_withdraw_pv(self.pv, self.vault, k.pubkey(), self.owners[*o].0.pubkey(), self.pfl, self.e.prog_id, s, &[self.m]) }
    fn cancel(&self, i: usize) -> Instruction { let (o, k) = &self.rec[i]; ix_cancel_withdraw_pv(self.pv, self.vault, k.pubkey(), self.owners[*o].0.pubkey()) }
    fn arm(&self) -> Instruction { ix_request_vault_amm_exit(self.pv, self.vault, self.pfl, self.pda, self.amm_prog, self.amm) }
    fn reopen(&self) -> Instruction { ix_cancel_vault_amm_exit(self.pv, self.vault, self.pfl, self.pda, self.amm_prog, self.amm) }
    fn trade(&self, units: u64, long: bool, close: bool) -> Instruction { let lim = if long != close { self.price / 100 * 103 } else { self.price / 100 * 97 }; ix_trade_with_matcher(self.e.prog_id, self.e.dex, self.m, self.taker.pfl, self.taker.kp.pubkey(), self.pfl, self.amm_prog, self.amm, Some(self.feed), close as u8, long, units, lim) }
    fn sim(&self, x: Instruction) -> Res { let msg = Message::new(&[x], Some(&self.keeper.pubkey())); let mut s = self.e.svm.clone(); s.expire_blockhash(); let t = Transaction::new(&[&self.keeper], msg, s.latest_blockhash()); s.send_transaction(t).map(|_| ()).map_err(|e| format!("{:?}", e.err).replace("InstructionError(", "").replace("Custom(", "").replace(')', "")) }
    /// run one transaction of vault steps, then compare the program with the model
    fn act(&mut self, steps: &[S]) -> Res {
        let mut ixs = vec![]; let mut ks: Vec<Keypair> = vec![];
        for s in steps { ixs.push(match s { S::Dep(i, a) => { ks.push(self.owners[self.rec[*i].0].0.insecure_clone()); ks.push(self.rec[*i].1.insecure_clone()); let mut x = self.dep(*i, *a); if steps.len() > 1 { x.accounts[1].is_signer = true; } x }
            S::Wd(i, b) => { ks.push(self.owners[self.rec[*i].0].0.insecure_clone()); self.wd(*i, *b) } S::Req(i, n) => { ks.push(self.owners[self.rec[*i].0].0.insecure_clone()); self.req(*i, *n) }
            S::Cancel(i) => { ks.push(self.owners[self.rec[*i].0].0.insecure_clone()); self.cancel(*i) } S::Settle(i) => self.settle(*i), S::Arm => self.arm(), S::Reopen => self.reopen() }); }
        let need: std::collections::BTreeSet<Address> = ixs.iter().flat_map(|x| x.accounts.iter().filter(|a| a.is_signer).map(|a| a.pubkey)).collect(); ks.retain(|k| need.contains(&k.pubkey()));
        for s in steps { if let S::Dep(i, _) = s { if self.e.svm.get_account(&self.rec[*i].1.pubkey()).map(|a| a.data.len()).unwrap_or(0) == 0 && steps.len() == 1 { self.fund_rec(*i); } } }
        let before = self.pre.iter().sum::<u64>(); let kr: Vec<&Keypair> = ks.iter().collect(); let r = self.tx(ixs, &kr);
        self.log.push(format!("{steps:?} -> {}", r.clone().err().unwrap_or("OK".into())));
        *self.seen.entry(format!("{} {}", steps.iter().map(|s| s.name()).collect::<Vec<_>>().join("+"), r.clone().err().unwrap_or("OK".into()))).or_default() += 1;
        if r.is_ok() { for s in steps { match s { S::Dep(i, _) => { if self.q[*i] != 0 { self.fail("Op 2 topped up a receipt with a queue"); } } S::Wd(i, b) => { let x = (*b).min(self.q[*i]); self.q[*i] -= x; self.pre[*i] -= x.min(self.pre[*i]); }
            S::Req(i, n) => { self.q[*i] = *n; } S::Cancel(i) | S::Settle(i) => { self.q[*i] = 0; self.pre[*i] = 0; } S::Arm => { if steps.len() == 1 && before != 0 { self.fail("Op 7 re-armed over unpaid pre-arm requests"); } self.pre = self.q.clone(); self.exiting = true; }
            S::Reopen => { if self.pre.iter().sum::<u64>() != 0 { self.fail("Q2: Op 8 passed while a pre-arm request is unpaid"); } self.exiting = false; } } } }
        self.check(); r }
    fn fail(&self, why: &str) { println!("BREAK {why}"); for l in &self.log { println!("  {l}"); } println!("  model queued {:?} pre-arm {:?} | program pending {} armed {} epoch {}", self.q, self.pre, self.vw(296), self.vw(312), self.vw(304)); panic!("{why}"); }
    fn check(&mut self) { self.checks += 1; let v = self.d(&self.vault); let (pend, armed, ep) = (w(&v, 296), w(&v, 312), w(&v, 304)); let (mut sp, mut sa, mut ss) = (0u64, 0u64, 0u64);
        for i in 0..self.rec.len() { if !self.is_open(i) { if self.q[i] != 0 { self.fail("a closed receipt had a queue in the model"); } continue; } let d = self.d(&self.rec[i].1.pubkey()); let (p, st) = (w(&d, 88), w(&d, 0) >> 32); sp += p; ss += w(&d, 72); if st < ep { sa += p; } if p != self.q[i] { self.fail("receipt queue differs from the model"); } if p > w(&d, 72) { self.fail("queued more than held"); } }
        if pend != sp { self.fail("totalPending is not the sum of the queues"); } if armed != sa { self.fail("armed is not the sum of the queues with an old stamp"); } if armed != self.pre.iter().sum::<u64>() { self.fail("armed is not the model's pre-arm sum"); }
        let tot = w(&v, 152); if tot != 0 && ss + 1000 != tot { self.fail("total shares are not the receipts' shares + 1000"); }
        let ex = w(&self.d(&self.amm), AMM_EXIT_REQUEST_SLOT) != 0; if ex != self.exiting { self.fail("AMM exit flag differs from the model"); }
        if envn("H_PROBE", 1) == 1 { let r = self.sim(self.reopen()); let want = if armed != 0 { Err("0, 515".to_string()) } else if !ex { r.clone() } else { Ok(()) }; if r != want || (armed == 0 && !ex && r.is_ok()) { self.fail(&format!("Q1/Q2: a stranger's Op 8 gives {r:?} with armed {armed}, exiting {ex}")); } } }
}
#[derive(Clone, Copy, Debug)]
enum S { Dep(usize, u64), Wd(usize, u64), Req(usize, u64), Cancel(usize), Settle(usize), Arm, Reopen }
impl S { fn name(&self) -> &'static str { match self { S::Dep(..) => "2", S::Wd(..) => "3", S::Req(..) => "5", S::Cancel(..) => "6", S::Settle(..) => "9", S::Arm => "7", S::Reopen => "8" } } }
const CAP: usize = 88; const MM: usize = 16;
/// random sequences; 24 worlds in parallel threads would exceed the limit, so one per test thread
fn random(part: u64) {
    if std::env::var("H_VAULT").is_err() { return; } let n = envn("H_SEQS", 60); let steps = envn("H_STEPS", 150); let mut seen: BTreeMap<String, u64> = Default::default(); let mut cu: BTreeMap<u8, (u64, u64, u64)> = Default::default(); let (mut checks, mut arms, mut maxarms, mut drained) = (0, 0u64, 0u64, 0u64);
    for s in 0..n { let seed = part * 100_000 + s + envn("H_SEED", 0); let mut r = R(0x9e37_79b9_7f4a_7c15u64.wrapping_mul(seed + 1)); for _ in 0..5 { r.next(); }
        let delay = [0, 1, 7, 40][r.below(4) as usize]; let cool = [0, 5, 60][r.below(3) as usize]; let lock = [0, 0, 3, 20][r.below(4) as usize]; let owners = 3 + r.below(3) as usize; let nrec = owners * (1 + r.below(3) as usize) + 1;
        let mut x = W::new(delay, cool, lock, owners, nrec); x.log.push(format!("seed {seed} delay {delay} cooldown {cool} lockup {lock} owners {owners} receipts {nrec}")); x.go(1);
        for i in 0..nrec { let a = [10_000 * P, 100 * P, P, 3][if i == 0 { 0 } else { r.below(4) as usize }]; let _ = x.act(&[S::Dep(i, a)]); }
        let mut ep = 0;
        for _ in 0..steps { let i = r.below(nrec as u64) as usize; let sh = x.shares(i); let q = x.q[i]; let amt = |r: &mut R, m: u64| match r.below(6) { 0 => 1, 1 => m, 2 => m / 2, 3 => m.saturating_add(1), 4 => m.saturating_sub(1), _ => r.below(m.max(1)) + 1 };
            let st: Vec<S> = match r.below(44) { 0..=4 => vec![S::Dep(i, [1000 * P, P, 7, 5000 * P][r.below(4) as usize])], 5..=11 => vec![S::Wd(i, { let m = if q > 0 && r.below(3) > 0 { q } else { sh }; amt(&mut r, m) })], 12..=18 => vec![S::Req(i, amt(&mut r, sh))], 19..=20 => vec![S::Cancel(i)], 21..=24 => vec![S::Settle(i)], 25..=28 => { if seed % 2 == 1 && r.below(2) == 0 { let b = (0..nrec).filter(|j| x.q[*j] == 0).max_by_key(|j| x.shares(*j)).unwrap_or(i); let n = x.shares(b); if r.below(2) == 0 { vec![S::Req(b, n), S::Arm, S::Cancel(b)] } else { vec![S::Req(b, n), S::Arm] } } else { vec![S::Arm] } } 29..=30 => vec![S::Reopen],
                31 => { let n = amt(&mut r, sh); vec![S::Cancel(i), S::Req(i, n)] } 32 => vec![S::Reopen, S::Arm], 33 => { let n = amt(&mut r, sh); vec![S::Req(i, n), S::Arm, S::Cancel(i), S::Reopen] } 34 => vec![S::Wd(i, sh), S::Dep(i, 5 * P)], 35 => { let j = r.below(nrec as u64) as usize; vec![S::Settle(i), S::Settle(j)] } 36 => vec![S::Settle(i), S::Dep(i, 5 * P)], 37 => vec![S::Settle(i), S::Req(i, 1), S::Arm],
                38 => { let k = [1, 2, 9, 45][r.below(4) as usize]; if r.below(2) == 0 { x.price = (x.price as i64 + [-1, 1][r.below(2) as usize] * (r.below(700_000) as i64)) as u64; } x.go(k); continue; }
                _ => { let c = x.cap(); let u = r.below(c * P / x.price + 2) + 1; let long = r.below(4) > 0; let k = x.taker.kp.insecure_clone(); let shut = r.below(2) == 0; let t = x.trade(u, long, shut); let res = x.tx(vec![t], &[&k]); *x.seen.entry(format!("trade close={shut} {}", res.clone().err().unwrap_or("OK".into()))).or_default() += 1; x.log.push(format!("trade {u} long {long} close {shut}: {res:?}")); if res.is_ok() { x.go(1); } x.check(); continue; } };
            let _ = x.act(&st); if x.vw(304) > ep { arms += x.vw(304) - ep; ep = x.vw(304); }
            if r.below(3) == 0 { x.go(1 + r.below(4)); } }
        maxarms = maxarms.max(ep);
        // the end: no more requests; the taker leaves; strangers settle everything; the AMM must open again
        if x.exiting { let k = x.taker.kp.insecure_clone(); x.go(delay.max(lock) + 1); for _ in 0..3 { let d = x.d(&x.pfl); if w(&d, 104) == 0 { break; } for long in [true, false] { let t = x.trade(1_000_000 * P, long, true); let _ = x.tx(vec![t], &[&k]); } x.go(1); }
            for i in 0..nrec { if x.pre[i] > 0 { let r = x.act(&[S::Settle(i)]); if r.is_err() { *x.seen.entry(format!("END settle {r:?}")).or_default() += 1; } } }
            if x.pre.iter().sum::<u64>() == 0 { drained += 1; x.act(&[S::Reopen]).unwrap(); } else { *x.seen.entry("END still armed".into()).or_default() += 1; if std::env::var("H_SHOW").is_ok() { println!("STILL ARMED seed {seed}: im {} cap {} pre {:?} last {:?}", x.im(), x.cap(), x.pre, x.log.iter().rev().take(6).collect::<Vec<_>>()); } } }
        for (k, v) in &x.seen { *seen.entry(k.clone()).or_default() += v; } for (k, v) in &x.cu { let c = cu.entry(*k).or_insert((0, u64::MAX, 0)); c.0 += v.0; c.1 = c.1.min(v.1); c.2 = c.2.max(v.2); } checks += x.checks; }
    println!("RANDOM part {part}: sequences {n} x {steps}, checks {checks}, arms {arms} (most in one sequence {maxarms}), exits drained and reopened by strangers {drained}\n  CU {cu:?}\n  {}", seen.iter().map(|(k, v)| format!("{k}:{v}")).collect::<Vec<_>>().join(" | "));
}
#[test] fn vault_random_1() { random(1) }
#[test] fn vault_random_2() { random(2) }
#[test] fn vault_random_3() { random(3) }

fn say(x: &W, t: &str) { println!("  slot {:>5} | equity {:>9.2} IM {:>8.2} ({:>5.2}% of equity) | pending {} armed {} epoch {} exit {} | {t}", x.e.slot, x.cap() as f64 / 1e6, x.im() as f64 / 1e6, 100.0 * x.im() as f64 / x.cap() as f64, x.vw(296), x.vw(312), x.vw(304), x.exiting); }
fn sh(r: &Res) -> String { r.clone().err().unwrap_or("OK".into()) }
fn open_trade(x: &mut W, qty: u64) -> Res { let k = x.taker.kp.insecure_clone(); let t = x.trade(qty, true, false); let r = x.tx(vec![t], &[&k]); x.go(1); r }
fn close_trade(x: &mut W, qty: u64) -> Res { let k = x.taker.kp.insecure_clone(); let t = x.trade(qty, true, true); let r = x.tx(vec![t], &[&k]); x.go(1); r }
/// would the AMM sell one more unit now?
fn quotes(x: &W) -> String { let mut s = x.e.svm.clone(); s.expire_blockhash(); let p = &x.e.payer; let k = &x.taker.kp; let t = Transaction::new(&[p, k], Message::new(&[x.trade(P / 10, true, false)], Some(&p.pubkey())), s.latest_blockhash()); s.send_transaction(t).err().map(|e| format!("refused {}", format!("{:?}", e.err).replace("InstructionError(0, Custom(", "").replace("))", ""))).unwrap_or("opens".into()) }
/// open the AMM's short to `bps` of equity in IM (at most 1000)
fn load(x: &mut W, bps: u64) { let q = x.cap() * bps / 1000 * P / x.price; let mut lo = 0; let mut hi = q; while lo + 1000 < hi { let m = (lo + hi) / 2; let mut s = x.e.svm.clone(); s.expire_blockhash(); let p = &x.e.payer; let t = Transaction::new(&[p, &x.taker.kp], Message::new(&[x.trade(m, true, false)], Some(&p.pubkey())), s.latest_blockhash()); if s.send_transaction(t).is_ok() { lo = m } else { hi = m } } let r = open_trade(x, if q - lo < 2000 { q.min(lo) } else { lo }); assert!(r.is_ok(), "{r:?}"); }
/// smallest queue on receipt i with which Op 7 passes (0: none does)
fn least(x: &W, i: usize) -> u64 { let ok = |n: u64| { let mut s = x.e.svm.clone(); s.expire_blockhash(); let p = &x.e.payer; let o = &x.owners[x.rec[i].0].0; let t = Transaction::new(&[p, o], Message::new(&[x.req(i, n), x.arm()], Some(&p.pubkey())), s.latest_blockhash()); s.send_transaction(t).is_ok() }; let max = x.shares(i); if !ok(max) { return 0; } let (mut lo, mut hi) = (0, max); while lo + 1 < hi { let m = (lo + hi) / 2; if ok(m) { hi = m } else { lo = m } } hi }
#[test] fn vault_pin() { if std::env::var("H_VAULT").is_err() { return; }
    println!("P1 smallest queue that lets anyone arm (holder has 99% of the vault)");
    for bps in [0u64, 100, 250, 500, 750, 1000] { let mut x = W::new(40, 10, 0, 2, 2); x.go(1); x.act(&[S::Dep(0, 9_900 * P)]).unwrap(); x.act(&[S::Dep(1, 100 * P)]).unwrap(); if bps > 0 { load(&mut x, bps); } let l = least(&x, 0); say(&x, &format!("least queue {:.2}% of the shares", 100.0 * l as f64 / x.vw(152) as f64)); }
    println!("P2 a large holder leaves until the 20% gate stops him; then a holder of a few units");
    { let mut x = W::new(40, 10, 0, 3, 3); x.go(1); for (i, a) in [(0, 6_000 * P), (1, 3_999 * P), (2, P)] { x.act(&[S::Dep(i, a)]).unwrap(); } load(&mut x, 1000); say(&x, &format!("AMM {}", quotes(&x)));
      let s = x.shares(0); x.act(&[S::Req(0, s)]).unwrap(); x.go(41); let (mut lo, mut hi) = (0, s); while lo + 1 < hi { let m = (lo + hi) / 2; let mut z = x.e.svm.clone(); z.expire_blockhash(); let p = &x.e.payer; let t = Transaction::new(&[p, &x.owners[0].0], Message::new(&[x.wd(0, m)], Some(&p.pubkey())), z.latest_blockhash()); if z.send_transaction(t).is_ok() { lo = m } else { hi = m } }
      x.act(&[S::Wd(0, lo)]).unwrap(); let r = x.act(&[S::Cancel(0)]); say(&x, &format!("large holder took {:.2} and cancelled the rest ({}), AMM {}", lo as f64 / 1e6, sh(&r), quotes(&x)));
      let l = least(&x, 2); say(&x, &format!("least queue that arms: {l} shares")); let r = x.act(&[S::Req(2, l.max(1)), S::Arm]); say(&x, &format!("small holder requests {l} and arms in one transaction: {}", sh(&r))); x.go(41);
      let r = x.act(&[S::Settle(2)]); say(&x, &format!("matured; a stranger settles it: {}", sh(&r))); let r = x.act(&[S::Reopen]); say(&x, &format!("Op 8: {}, AMM {}", sh(&r), quotes(&x)));
      x.go(100_000); let r = x.act(&[S::Settle(2)]); say(&x, &format!("100,000 slots later, still the same position; settle: {}", sh(&r)));
      let snap = (x.e.svm.clone(), x.q.clone(), x.pre.clone(), x.e.slot);
      let r = x.act(&[S::Dep(1, 10)]); let r2 = x.act(&[S::Settle(2)]); let r3 = x.act(&[S::Reopen]); say(&x, &format!("way out A: a stranger deposits 10 units {}, settles {}, Op 8 {}, AMM {}", sh(&r), sh(&r2), sh(&r3), quotes(&x)));
      let l = least(&x, 2); say(&x, &format!("again: least queue that arms now {l}"));
      x.e.svm = snap.0; x.q = snap.1; x.pre = snap.2; x.e.slot = snap.3; x.exiting = true; let r = close_trade(&mut x, P); let r2 = x.act(&[S::Settle(2)]); let r3 = x.act(&[S::Reopen]); say(&x, &format!("way out B: the taker closes 1 unit {}, settle {}, Op 8 {}, AMM {}", sh(&r), sh(&r2), sh(&r3), quotes(&x))); }
    println!("P3 a holder of 51% with a second receipt of 1 share: request both, arm, cancel the large one, all in one transaction; repeated (delay 40, cooldown 10)");
    for (own, im) in [(50u64, 970u64), (52, 970), (60, 970), (80, 500), (40, 970)] { let mut x = W::new(40, 10, 0, 2, 3); x.go(1); x.rec[2].0 = 1; x.act(&[S::Dep(0, (100 - own) * 100 * P)]).unwrap(); x.act(&[S::Dep(1, own * 100 * P)]).unwrap(); x.act(&[S::Dep(2, 100)]).unwrap(); load(&mut x, im); let s = x.shares(1); let bal = |x: &W| w(&x.d(&x.owners[1].1), 64); let (b0, s0) = (bal(&x), x.shares(2)); let mut open = 0; let mut total = 0; let mut n = 0; let start = x.vw(304);
      for _ in 0..20 { let r = x.act(&[S::Req(1, s), S::Req(2, 1), S::Arm, S::Cancel(1)]); if n == 0 { say(&x, &format!("own {own}%: {}", sh(&r))); } if r.is_err() { break; } n += 1; for _ in 0..40 { total += 1; if quotes(&x) == "opens" { open += 1; } x.go(1); } let a = x.act(&[S::Settle(2)]); let b = x.act(&[S::Reopen]); if n == 1 { say(&x, &format!("matured: settle {}, Op 8 {}, AMM {}", sh(&a), sh(&b), quotes(&x))); } }
      if n > 0 { say(&x, &format!("{} arms: the AMM took new positions in {open} of {total} slots; dust shares used {}, paid out for them {}, big receipt still {} shares", x.vw(304) - start, s0 - x.shares(2), bal(&x) - b0, x.shares(1))); } }
    println!("P3b can a newcomer do it with money he has for one transaction? vault 10,000 at 9.7% IM, he deposits F, requests all of it and arms");
    for f in [1u64, 10_000, 1_000_000, 100_000_000] { let mut x = W::new(40, 10, 0, 2, 2); x.go(1); x.act(&[S::Dep(0, 10_000 * P)]).unwrap(); load(&mut x, 970); let r = x.act(&[S::Dep(1, f * P)]); let s = x.shares(1); let r2 = x.act(&[S::Req(1, s), S::Arm]); say(&x, &format!("F = {f}: deposit {}, request + arm {}", sh(&r), sh(&r2))); }
    println!("P4 shortfall ends early, dust not matured (delay 40, cooldown 0)");
    { let mut x = W::new(40, 0, 0, 3, 3); x.go(1); for (i, a) in [(0, 6_000 * P), (1, 3_999 * P), (2, P)] { x.act(&[S::Dep(i, a)]).unwrap(); } load(&mut x, 1000); let s = x.shares(0); let r = x.act(&[S::Req(0, s), S::Req(2, 1), S::Arm]); say(&x, &format!("large holder requests, dust joins, arm: {}", sh(&r))); let r = x.act(&[S::Cancel(0)]); let c = close_trade(&mut x, 60 * P); say(&x, &format!("large holder cancels {}, taker closes 60% {}: AMM {}", sh(&r), sh(&c), quotes(&x))); let r = x.act(&[S::Reopen]); say(&x, &format!("Op 8 {}", sh(&r))); x.go(39); let a = x.act(&[S::Settle(2)]); let b = x.act(&[S::Reopen]); say(&x, &format!("dust matured: settle {}, Op 8 {}, AMM {}", sh(&a), sh(&b), quotes(&x))); let r = x.act(&[S::Req(2, 1), S::Arm]); say(&x, &format!("dust again + arm: {}", sh(&r))); }
    println!("P4b the same with lockup 100 and a receipt funded just before the arm (delay 40)");
    { let mut x = W::new(40, 0, 100, 3, 3); x.go(1); for (i, a) in [(0, 6_000 * P), (1, 4_000 * P)] { x.act(&[S::Dep(i, a)]).unwrap(); } load(&mut x, 1000); let s = x.shares(0); let r0 = x.act(&[S::Dep(2, 100)]); let r = x.act(&[S::Req(0, s), S::Req(2, 1), S::Arm, S::Cancel(0)]); let c = close_trade(&mut x, 60 * P); say(&x, &format!("deposit {}, arm {}, taker closes 60% {}", sh(&r0), sh(&r), sh(&c))); let mut n = 0; while x.act(&[S::Settle(2)]).is_err() { x.go(1); n += 1; assert!(n < 500); } let b = x.act(&[S::Reopen]); say(&x, &format!("settled after {n} more slots, Op 8 {}, AMM {}", sh(&b), quotes(&x))); }
    println!("P5 a request made after the arm, and Op 8 by someone else");
    { let mut x = W::new(40, 10, 0, 3, 4); x.go(1); x.rec[3].0 = 2; for (i, a) in [(0, 6_000 * P), (1, 3_900 * P), (2, 100 * P)] { x.act(&[S::Dep(i, a)]).unwrap(); } load(&mut x, 1000); let s = x.shares(0); let s1 = x.shares(1); let _ = (s1,);
      let r = x.act(&[S::Req(0, s), S::Arm]); say(&x, &format!("holder 0 (60%) requests and arms: {}", sh(&r))); let r = x.act(&[S::Req(1, s1)]); say(&x, &format!("holder 1 (39%) requests after the arm: {}", sh(&r))); let r = x.act(&[S::Cancel(0), S::Reopen]); say(&x, &format!("holder 0 cancels and calls Op 8: {}, AMM {}", sh(&r), quotes(&x)));
      let r = x.act(&[S::Arm]); say(&x, &format!("holder 1 arms: {}", sh(&r))); let r = x.act(&[S::Req(0, s), S::Arm]); say(&x, &format!("holder 0 requests again and arms: {}", sh(&r))); let r = x.act(&[S::Cancel(1), S::Req(1, s1), S::Reopen]); say(&x, &format!("holder 1 re-queues in one transaction with Op 8: {}", sh(&r))); }
}
/// P6 can the owner make his matured dust impossible to settle?
#[test] fn vault_unsettleable() { if std::env::var("H_VAULT").is_err() { return; } let loader = Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111"); let elf = std::fs::read(repo_root().join("build/matcher.so")).unwrap();
    for kind in ["ordinary wallet", "wallet with 0 lamports", "wallet became a token account", "wallet became a program (whole receipt queued)", "wallet became a program (part queued)", "wallet owned by another program, 10 MB of data", "wallet key is also the receipt's own rent payer (payer of the settle)", "owner wallet passed read-only"] {
        let mut x = W::new(40, 0, 0, 3, 3); x.go(1); for (i, a) in [(0, 6_000 * P), (1, 3_999 * P), (2, P)] { x.act(&[S::Dep(i, a)]).unwrap(); } load(&mut x, 1000); let all = x.shares(2); let n = if kind.contains("part") { all - 1 } else { all }; let s0 = x.shares(0); x.act(&[S::Req(0, s0), S::Req(2, n), S::Arm, S::Cancel(0)]).unwrap();
        let ow = x.owners[2].0.pubkey(); match kind { "wallet with 0 lamports" => { x.e.svm.set_account(ow, Account::default()).unwrap(); } "wallet became a token account" => { let d = x.d(&x.owners[2].1); x.e.svm.set_account(ow, Account { lamports: 10_000_000, data: d, owner: TOKEN_PROGRAM_ID, ..Default::default() }).unwrap(); }
            k if k.contains("became a program") => { x.e.svm.set_account(ow, Account::default()).unwrap(); x.e.svm.add_program(ow, &elf).unwrap(); let a = x.e.svm.get_account(&ow).unwrap(); assert!(a.executable && a.owner == loader); }
            k if k.contains("10 MB") => { x.e.svm.set_account(ow, Account { lamports: 80_000_000_000, data: vec![1; 10 * 1024 * 1024], owner: x.adp_prog, ..Default::default() }).unwrap(); } _ => {} }
        x.go(41); let mut i = x.settle(2); if kind.contains("read-only") { i.accounts[2].is_writable = false; }
        let r = if kind.contains("rent payer") { let k = x.owners[2].0.insecure_clone(); x.e.svm.expire_blockhash(); let t = Transaction::new(&[&k], Message::new(&[i], Some(&ow)), x.e.svm.latest_blockhash()); x.e.svm.send_transaction(t).map(|_| ()).map_err(|e| format!("{:?}", e.err)) } else { x.tx(vec![i], &[]) };
        let r8 = if r.is_ok() { sh(&x.sim(x.reopen())) } else { "-".into() }; println!("P6 {kind}: settle {} | Op 8 {r8}", sh(&r)); }
}
