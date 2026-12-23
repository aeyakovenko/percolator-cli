// Round-16 StartEpoch unfunded-epoch-account DoS reproduction, OLD programs (85709e4 / mainnet v13).
// LiteSVM only. H_R16=<folder with percolator.so + reward_module.so>. Test: r16_start_epoch_unfunded.
use super::*;

fn r16_elf(n: &str) -> Vec<u8> { std::fs::read(format!("{}/{n}", std::env::var("H_R16").unwrap())).unwrap() }

fn raw(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> Result<(), String> {
    svm.expire_blockhash();
    let mut all = vec![payer]; all.extend_from_slice(signers);
    let tx = Transaction::new(&all, Message::new(ixs, Some(&payer.pubkey())), svm.latest_blockhash());
    svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?} LOGS={:?}", e.err, e.meta.logs.iter().filter(|l| !l.contains("consumed")).collect::<Vec<_>>()))
}
fn sys_alloc(key: Address, size: u64) -> Instruction { let mut d = 8u32.to_le_bytes().to_vec(); d.extend_from_slice(&size.to_le_bytes()); Instruction::new_with_bytes(SYSTEM_PROGRAM_ID, &d, vec![AccountMeta::new(key, true)]) }
fn sys_assign(key: Address, owner: Address) -> Instruction { let mut d = 1u32.to_le_bytes().to_vec(); d.extend_from_slice(owner.as_ref()); Instruction::new_with_bytes(SYSTEM_PROGRAM_ID, &d, vec![AccountMeta::new(key, true)]) }
fn sys_create(payer: Address, key: Address, lamports: u64, size: u64, owner: Address) -> Instruction { let mut d = 0u32.to_le_bytes().to_vec(); d.extend_from_slice(&lamports.to_le_bytes()); d.extend_from_slice(&size.to_le_bytes()); d.extend_from_slice(owner.as_ref()); Instruction::new_with_bytes(SYSTEM_PROGRAM_ID, &d, vec![AccountMeta::new(payer, true), AccountMeta::new(key, true)]) }
fn target_mint(svm: &mut LiteSVM, auth: &Address) -> Address { let tm = Address::new_unique(); let mut md = vec![0u8; 82]; md[36..44].copy_from_slice(&(1_000_000u64 * POS_SCALE).to_le_bytes()); md[44] = 6; md[45] = 1; let _ = auth; svm.set_account(tm, Account { lamports: 10_000_000, data: md, owner: TOKEN_PROGRAM_ID, executable: false, rent_epoch: 0 }).unwrap(); tm }

#[test]
fn r16_start_epoch_unfunded() {
    if std::env::var("H_R16").is_err() { return; }
    let perc = r16_elf("percolator.so"); let rew = r16_elf("reward_module.so");
    let mut e = BoringEnv::new(&perc);
    let rew_prog = Address::new_unique(); e.svm.add_program(rew_prog, &rew).unwrap();
    let rew_cfg_kp = create_prog_acc_kp(&mut e.svm, &rew_prog, 400); let rew_cfg = rew_cfg_kp.pubkey();
    let (rew_pda, rew_bump) = Address::find_program_address(&[b"rewm", rew_cfg.as_ref()], &rew_prog);
    // Active market, trade fees route to m.rewardAccrued (reward_recipient = rew_pda), min_batch low.
    let mkt = create_prog_acc(&mut e.svm, &e.prog_id, MKT_SIZE);
    let r_cm = raw(&mut e.svm, &[ix_create_market_full_buf(e.prog_id, e.dex, mkt, e.mint, e.oracle.pubkey(), e.admin.pubkey(),
        POS_SCALE, 1000, 500, 50, 10, 50, 1_000_000 * POS_SCALE, 10, 50, 1, Some(rew_pda), 0, None, None, None)],
        &e.payer, &[&e.admin]); println!("R16 setup create_market = {r_cm:?}");
    e.markets.push(mkt);
    println!("R16 DBG mkt magic/status/recip-first8 = {:?} {} {:?}", &e.svm.get_account(&mkt).unwrap().data[0..4], read_u8(&e.svm,&mkt,MKT_STATUS), &e.svm.get_account(&mkt).unwrap().data[81..89]);
    // bisect: a trade_fee=0 donate-only market like upstream test_91
    let mkt0 = create_prog_acc(&mut e.svm, &e.prog_id, MKT_SIZE);
    let cfg0_kp = create_prog_acc_kp(&mut e.svm, &rew_prog, 400); let cfg0 = cfg0_kp.pubkey();
    let (pda0, bump0) = Address::find_program_address(&[b"rewm", cfg0.as_ref()], &rew_prog);
    let r_cm0 = raw(&mut e.svm, &[ix_create_market_full_buf(e.prog_id, e.dex, mkt0, e.mint, e.oracle.pubkey(), e.admin.pubkey(),
        POS_SCALE, 1000, 500, 50, 0, 50, 1_000_000 * POS_SCALE, 10, 50, 1, Some(pda0), 0, None, None, None)], &e.payer, &[&e.admin]);
    let tm0 = target_mint(&mut e.svm, &e.admin.pubkey());
    let qv0 = create_tok_acc(&mut e.svm, &e.mint, &pda0, 0); let esc0 = create_tok_acc(&mut e.svm, &tm0, &pda0, 0);
    let r_ir0 = raw(&mut e.svm, &[ix_init_reward(rew_prog, cfg0, e.payer.pubkey(), e.prog_id, e.dex, mkt0, pda0,
        e.mint, qv0, TOKEN_PROGRAM_ID, tm0, esc0, TOKEN_PROGRAM_ID, None, bump0, 0, 32, 2, 100_000)], &e.payer, &[&cfg0_kp]);
    println!("R16 DBG trade_fee=0 create={r_cm0:?} init_reward={r_ir0:?}");
    let tm = target_mint(&mut e.svm, &e.admin.pubkey());
    let rew_qv = create_tok_acc(&mut e.svm, &e.mint, &rew_pda, 0);
    let rew_esc = create_tok_acc(&mut e.svm, &tm, &rew_pda, 0);
    let r_ir = raw(&mut e.svm, &[ix_init_reward(rew_prog, rew_cfg, e.payer.pubkey(), e.prog_id, e.dex, mkt, rew_pda,
        e.mint, rew_qv, TOKEN_PROGRAM_ID, tm, rew_esc, TOKEN_PROGRAM_ID, None, rew_bump, 0, 32, 2, 100_000)],
        &e.payer, &[&rew_cfg_kp]); println!("R16 setup init_reward = {r_ir:?}");
    // accrue fees via a trade
    let t1 = e.create_trader(10_000 * POS_SCALE, 5_000 * POS_SCALE);
    let t2 = e.create_trader(10_000 * POS_SCALE, 5_000 * POS_SCALE);
    e.trade(mkt, &t1, &t2, 0, 10_000);
    let accrued = read_u64(&e.svm, &mkt, MKT_REWARD_ACCRUED);
    println!("R16 rewardAccrued after trade = {accrued}");
    assert!(accrued >= 2, "need rewardAccrued >= minBatch");

    // ---- THE ATTACK: Allocate(112, 0 lamports) + Assign(reward) + StartEpoch, one transaction ----
    let epoch_kp = Keypair::new(); let epoch = epoch_kp.pubkey();
    let start = ix_start_epoch(rew_prog, rew_cfg, epoch, e.dex, mkt, rew_pda, e.mint, e.dex_vault, rew_qv, TOKEN_PROGRAM_ID, e.prog_id);
    let r = raw(&mut e.svm, &[sys_alloc(epoch, 112), sys_assign(epoch, rew_prog), start.clone()], &e.payer, &[&epoch_kp]);
    let after = e.svm.get_account(&epoch);
    let active_q = read_u64(&e.svm, &rew_cfg, 360);
    let accrued2 = read_u64(&e.svm, &mkt, MKT_REWARD_ACCRUED);
    println!("R16 attack tx result = {r:?}");
    println!("R16 epoch account after tx = {}", after.as_ref().map(|a| format!("lamports {} datalen {}", a.lamports, a.data.len())).unwrap_or("GONE".into()));
    println!("R16 cfg.activeQuote = {active_q}; mkt.rewardAccrued now = {accrued2}");

    if r.is_err() || active_q == 0 {
        println!("R16 VERDICT: StartEpoch did NOT take effect (result {r:?}, activeQuote {active_q}). Claim not reproduced this way.");
        return;
    }
    // (1) further StartEpoch / SubmitBid / SettleEpoch
    let epoch2 = create_prog_acc(&mut e.svm, &rew_prog, EPOCH_SIZE);
    let r_se = raw(&mut e.svm, &[ix_start_epoch(rew_prog, rew_cfg, epoch2, e.dex, mkt, rew_pda, e.mint, e.dex_vault, rew_qv, TOKEN_PROGRAM_ID, e.prog_id)], &e.payer, &[]);
    println!("R16 (1) StartEpoch again = {r_se:?}  (expect epochActive 405/already)");
    let bidder = Keypair::new(); e.svm.airdrop(&bidder.pubkey(), 1_000_000_000).unwrap();
    let bt = create_tok_acc(&mut e.svm, &tm, &bidder.pubkey(), 100);
    let rec = Keypair::new();
    let r_bid = raw(&mut e.svm, &[ix_submit_bid_fresh(rew_prog, rew_cfg, epoch, rec.pubkey(), bidder.pubkey(), bt, rew_esc, tm, TOKEN_PROGRAM_ID, 5)], &e.payer, &[&bidder, &rec]);
    println!("R16 (1) SubmitBid on dead epoch = {r_bid:?}  (expect account-missing)");

    // (2) recovery: recreate the SAME dead address, funded + owned by reward program, zero data
    let r_recreate = raw(&mut e.svm, &[sys_create(e.payer.pubkey(), epoch, 10_000_000, 112, rew_prog)], &e.payer, &[&epoch_kp]);
    println!("R16 (2) recreate dead epoch addr funded = {r_recreate:?}");
    if r_recreate.is_ok() {
        let rec2 = Keypair::new();
        let r_use = raw(&mut e.svm, &[ix_submit_bid_fresh(rew_prog, rew_cfg, epoch, rec2.pubkey(), bidder.pubkey(), bt, rew_esc, tm, TOKEN_PROGRAM_ID, 5)], &e.payer, &[&bidder, &rec2]);
        println!("R16 (2) SubmitBid on recreated zero-data epoch = {r_use:?} (zero data -> not a live epoch)");
        let ep3 = create_prog_acc(&mut e.svm, &rew_prog, EPOCH_SIZE);
        let r_se2 = raw(&mut e.svm, &[ix_start_epoch(rew_prog, rew_cfg, ep3, e.dex, mkt, rew_pda, e.mint, e.dex_vault, rew_qv, TOKEN_PROGRAM_ID, e.prog_id)], &e.payer, &[]);
        println!("R16 (2) StartEpoch with recreated-addr still active? = {r_se2:?}");
    }

    // (3) flatten the open position first (so the market can resolve), then wind down + resolve + CloseAccount
    e.touch_oracle(mkt);
    e.trade(mkt, &t1, &t2, 1, 10_000);
    let w1 = e.withdraw_all(&t1); let w2 = e.withdraw_all(&t2);
    println!("R16 (3) trader withdraw_all after attack: t1={w1} t2={w2} (nonzero => collateral recoverable)");
    e.advance_slot(60);
    let r_wd = raw(&mut e.svm, &[ix_start_wind_down(e.prog_id, mkt, e.admin.pubkey())], &e.payer, &[&e.admin]);
    let r_rs = raw(&mut e.svm, &[ix_resolve_market(e.prog_id, e.dex, mkt)], &e.payer, &[]);
    let st = read_u8(&e.svm, &mkt, MKT_STATUS); let ra = read_u64(&e.svm, &mkt, MKT_REWARD_ACCRUED);
    println!("R16 (3) windDown={r_wd:?} resolve={r_rs:?} status={st} rewardAccrued={ra}");
    let r_close = raw(&mut e.svm, &[ix_close_account(e.prog_id, mkt, e.admin.pubkey(), e.admin.pubkey())], &e.payer, &[&e.admin]);
    println!("R16 (3) Core CloseAccount(market) = {r_close:?}  (119 => cannot close while rewardAccrued>0)");
    println!("R16 (3) quoteVault stranded tokens = {}", token_amount(&e.svm, &rew_qv));
}

/// The whole life of a market with trader, insurance and buffer money, once with the attack and once with an honest StartEpoch. Fees are paid after it, as on a live market.
fn life(attack: bool, early: bool) {
    let w = format!("{} {}", if attack { "ATTACK " } else { "CONTROL" }, if early { "[no pools]" } else { "[module pools, as live]" });
    let mut e = BoringEnv::new(&r16_elf("percolator.so")); let (rp, ip) = (Address::new_unique(), Address::new_unique());
    e.svm.add_program(rp, &r16_elf("reward_module.so")).unwrap(); e.svm.add_program(ip, &r16_elf("insurance_module.so")).unwrap();
    let c = create_prog_acc_kp(&mut e.svm, &rp, 400); let cfg = c.pubkey(); let (pda, bump) = Address::find_program_address(&[b"rewm", cfg.as_ref()], &rp);
    let mkt = create_prog_acc(&mut e.svm, &e.prog_id, MKT_SIZE); let z = 0u64.to_le_bytes(); let dl = 2800u64;
    let pools: Vec<(Address, u8)> = [&b"ins_pool"[..], &b"buf_pool"[..]].iter().map(|t| Address::find_program_address(&[t, mkt.as_ref(), &z, &dl.to_le_bytes()], &ip)).collect();
    send_ok(&mut e.svm, ix_create_market_full_buf(e.prog_id, e.dex, mkt, e.mint, e.oracle.pubkey(), e.admin.pubkey(), POS_SCALE, 1000, 500, 50, 10, 50, 1_000_000 * POS_SCALE, 10, 50, 1, Some(pda), 0, Some(5000), if early { None } else { Some(pools[0].0) }, if early { None } else { Some(pools[1].0) }), &e.payer, &[&e.payer, &e.admin]); e.markets.push(mkt);
    let tm = target_mint(&mut e.svm, &cfg); let qv = create_tok_acc(&mut e.svm, &e.mint, &pda, 0); let esc = create_tok_acc(&mut e.svm, &tm, &pda, 0);
    send_ok(&mut e.svm, ix_init_reward(rp, cfg, e.payer.pubkey(), e.prog_id, e.dex, mkt, pda, e.mint, qv, TOKEN_PROGRAM_ID, tm, esc, TOKEN_PROGRAM_ID, None, bump, 0, 32, 2, 100_000), &e.payer, &[&e.payer, &c]);
    let lp = Keypair::new(); e.svm.airdrop(&lp.pubkey(), 1_000_000_000).unwrap(); let ltok = create_tok_acc(&mut e.svm, &e.mint, &lp.pubkey(), 2_000 * POS_SCALE); let mut recs = vec![];
    if !early { for k in 0..2usize { send_ok(&mut e.svm, ix_ins_init_pool_kind(ip, pools[k].0, e.payer.pubkey(), mkt, e.dex, e.mint, e.prog_id, pools[k].1, 0, 2_500_000, dl, k as u8), &e.payer, &[&e.payer]);
        let r = create_prog_acc_kp(&mut e.svm, &ip, INS_REC_SIZE); send_ok(&mut e.svm, ix_ins_deposit_signed(ip, pools[k].0, r.pubkey(), lp.pubkey(), e.dex, mkt, ltok, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, 1_000 * POS_SCALE), &e.payer, &[&e.payer, &lp, &r]); recs.push(r.pubkey()); } }
    let (t1, t2) = (e.create_trader(10_000 * POS_SCALE, 5_000 * POS_SCALE), e.create_trader(10_000 * POS_SCALE, 5_000 * POS_SCALE)); e.trade(mkt, &t1, &t2, 0, 1_000_000);
    let st = |e: &BoringEnv, s: &str| println!("L16 {w} {s}: rewardAccrued {}, activeQuote {}, quoteVault {}", e.svm.get_account(&mkt).map(|_| read_u64(&e.svm, &mkt, MKT_REWARD_ACCRUED).to_string()).unwrap_or("(market closed)".into()), read_u64(&e.svm, &cfg, 360), token_amount(&e.svm, &qv)); st(&e, "after the first trade");
    let short = |r: Result<(), String>| r.map(|_| "OK".to_string()).unwrap_or_else(|s| s.split(" LOGS").next().unwrap().to_string());
    let ek = Keypair::new(); let ep = ek.pubkey(); let start = |e: &BoringEnv, a: Address| ix_start_epoch(rp, cfg, a, e.dex, mkt, pda, e.mint, e.dex_vault, qv, TOKEN_PROGRAM_ID, e.prog_id); let s = start(&e, ep);
    let q = if attack { raw(&mut e.svm, &[sys_alloc(ep, 112), sys_assign(ep, rp), s], &e.payer, &[&ek]) } else { create_prog_acc_at(&mut e.svm, ep, &rp, 112); raw(&mut e.svm, &[s], &e.payer, &[]) }; println!("L16 {w} StartEpoch: {}; epoch account exists: {}", short(q), e.svm.get_account(&ep).is_some()); st(&e, "after StartEpoch");
    e.touch_oracle(mkt); e.trade(mkt, &t1, &t2, 0, 2_000_000); st(&e, "after a later trade");
    let settle = || ix_settle_epoch(rp, cfg, ep, pda, esc, tm, TOKEN_PROGRAM_ID, None); e.advance_slot(40); let q = raw(&mut e.svm, &[settle()], &e.payer, &[]); println!("L16 {w} SettleEpoch after the end slot: {}", short(q));
    if attack { create_prog_acc_at(&mut e.svm, ep, &rp, 112); let q = raw(&mut e.svm, &[settle()], &e.payer, &[]); println!("L16 {w} SettleEpoch, address created again, funded and blank: {}", short(q)); }
    let p = e.svm.get_account(&mkt).map(|_| read_u64(&e.svm, &mkt, MKT_MARK_PRICE)).unwrap(); let _ = p; e.touch_oracle(mkt); e.trade(mkt, &t1, &t2, 1, 3_000_000); st(&e, "after closing the positions");
    for k in 0..recs.len() { let sh = read_u64(&e.svm, &recs[k], INS_REC_SHARES); let q = raw(&mut e.svm, &[ix_ins_request_withdraw(ip, pools[k].0, recs[k], lp.pubkey(), mkt, sh)], &e.payer, &[&lp]); println!("L16 {w} request withdraw {}: {}", ["insurance", "buffer"][k], short(q)); }
    let out = |e: &mut BoringEnv| { for k in 0..2usize { let sh = read_u64(&e.svm, &recs[k], INS_REC_SHARES); let b = token_amount(&e.svm, &ltok); let q = raw(&mut e.svm, &[ix_ins_withdraw(ip, pools[k].0, recs[k], lp.pubkey(), e.dex, mkt, ltok, e.mint, e.dex_vault, TOKEN_PROGRAM_ID, e.prog_id, sh)], &e.payer, &[&lp]); println!("L16 {w} {} depositor withdraws {} of {}: {}", ["insurance", "buffer"][k], token_amount(&e.svm, &ltok) - b, 1_000 * POS_SCALE, short(q)); } };
    e.advance_slot(2801); let q = raw(&mut e.svm, &[ix_start_wind_down(e.prog_id, mkt, e.admin.pubkey())], &e.payer, &[&e.admin]); println!("L16 {w} StartWindDown: {}", short(q)); e.advance_slot(60); let q = raw(&mut e.svm, &[ix_resolve_market(e.prog_id, e.dex, mkt)], &e.payer, &[]); println!("L16 {w} ResolveMarket: {}, status {}", short(q), read_u8(&e.svm, &mkt, MKT_STATUS)); st(&e, "resolved");
    for t in [&t1, &t2] { let v = e.withdraw_all(t); let q = raw(&mut e.svm, &[ix_close_account(e.prog_id, t.pfl, t.kp.pubkey(), t.kp.pubkey())], &e.payer, &[&t.kp]); println!("L16 {w} trader withdraws {v}, wallet {}, closes portfolio: {}", token_amount(&e.svm, &t.tok), short(q)); }
    if !early { out(&mut e); }
    println!("L16 {w} left in the market: insurance {}, buffer {}, insurance shares {}", read_u64(&e.svm, &mkt, MKT_INSURANCE), read_u64(&e.svm, &mkt, MKT_BUFFER), read_u64(&e.svm, &mkt, MKT_TOTAL_INS_SHARES));
    let close = |e: &mut BoringEnv, a: Address| { let ad = e.admin.insecure_clone(); short(raw(&mut e.svm, &[ix_close_account(e.prog_id, a, ad.pubkey(), ad.pubkey())], &e.payer, &[&ad])) };
    println!("L16 {w} CloseAccount(market): {}", close(&mut e, mkt)); let a2 = create_prog_acc(&mut e.svm, &rp, 112); let s = start(&e, a2); let q = raw(&mut e.svm, &[s], &e.payer, &[]); println!("L16 {w} StartEpoch on the resolved market: {}", short(q)); st(&e, "after that");
    println!("L16 {w} CloseAccount(market) again: {}", close(&mut e, mkt)); let d = e.dex; println!("L16 {w} CloseAccount(DEX): {}", close(&mut e, d)); println!("L16 {w} tokens left in the DEX vault: {}", token_amount(&e.svm, &e.dex_vault));
}
#[test] fn r16_life() { if std::env::var("H_R16").is_err() { return; } for early in [true, false] { life(true, early); life(false, early); } }
