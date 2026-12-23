//! Closed records and what can be done with the address in the same transaction. OLD files leave a "DEAD" record, NEW files leave nothing.
//! Every list of instructions runs (one) in one transaction, (many) one transaction each, same slot, (cpi) as calls of a proxy program inside ONE instruction. With the NEW files `one` and `cpi` must never
//! accept what `many` refuses, and the accounts must be equal afterwards.
//! H_OLD, H_NEW = folders with the 12 files. sweep: H_CLOSE9=1, driven by every instruction of the upstream tests. worlds: H_W9=<number>.
use super::*;
use super::diff::HSend;
use solana_account::ReadableAccount;
use std::collections::BTreeMap;
use std::sync::Mutex;
type A4 = (u64, Vec<u8>, Address, bool); type Post = BTreeMap<Address, A4>;
static T: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
fn tally(k: String) -> u64 { let mut t = T.lock().unwrap_or_else(|e| e.into_inner()); let e = t.entry(k).or_default(); *e += 1; *e }
fn bad(k: &str, what: String) { if tally(format!("BAD {k}")) <= 6 { println!("C9 BAD {k}: {what}"); } }
pub fn show() { for (k, v) in T.lock().unwrap().iter() { println!("C9 {v:8} {k}"); } }
fn w(d: &[u8], o: usize) -> u64 { if d.len() < o + 8 { 0 } else { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) } }
pub fn key(b: u8) -> Address { Address::new_from_array([b; 32]) }
const PAY: u8 = 0x5a; const RICH: u8 = 0x5b;
fn dir(k: &str) -> String { std::env::var(k).unwrap() }
pub fn file(set: &str, f: &str) -> Vec<u8> { let p = format!("{}/{f}", dir(set)); static C: Mutex<BTreeMap<String, Vec<u8>>> = Mutex::new(BTreeMap::new()); C.lock().unwrap().entry(p.clone()).or_insert_with(|| std::fs::read(&p).unwrap()).clone() }
fn sys(op: u32, rest: &[&[u8]], metas: Vec<AccountMeta>) -> Instruction { let mut d = op.to_le_bytes().to_vec(); for r in rest { d.extend_from_slice(r); } Instruction::new_with_bytes(SYSTEM_PROGRAM_ID, &d, metas) }
pub fn refill(k: Address, l: u64) -> Instruction { sys(2, &[&l.to_le_bytes()], vec![AccountMeta::new(key(RICH), true), AccountMeta::new(k, false)]) }
pub fn again(k: Address, size: u64, p: Address) -> Vec<Instruction> { vec![sys(8, &[&size.to_le_bytes()], vec![AccountMeta::new(k, true)]), sys(1, &[p.as_ref()], vec![AccountMeta::new(k, true)])] }
fn budget() -> Instruction { let mut l = vec![2u8]; l.extend(1_400_000u32.to_le_bytes()); Instruction { program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(), accounts: vec![], data: l } }
fn tx(ixs: &[Instruction]) -> Transaction { let mut v = vec![budget()]; v.extend_from_slice(ixs); Transaction::new_unsigned(Message::new(&v, Some(&key(PAY)))) }
fn norm(l: u64, d: &[u8], o: Address, x: bool) -> A4 { if l == 0 { (0, vec![], Address::default(), false) } else { (l, d.to_vec(), o, x) } }
fn keys(ixs: &[Instruction]) -> Vec<Address> { let mut v: Vec<Address> = ixs.iter().flat_map(|i| i.accounts.iter().map(|a| a.pubkey)).collect(); v.sort(); v.dedup(); v.retain(|k| *k != key(PAY)); v }
fn snap(s: &LiteSVM, ks: &[Address]) -> Post { ks.iter().map(|k| (*k, s.get_account(k).unwrap_or_default())).filter(|x| !x.1.executable && !x.0.to_string().starts_with("Sysvar")).map(|(k, a)| (k, norm(a.lamports, &a.data, a.owner, a.executable))).collect() }
fn short(e: &str) -> String { e.replace("InstructionError", "").replace("Custom", "").replace(['(', ')'], "") }
struct R { err: Option<(usize, String)>, post: Post, logs: Vec<String>, raw: Post }
fn split(e: String) -> (usize, String) { let s = short(&e); match s.split_once(", ") { Some((i, r)) if i.parse::<usize>().is_ok() => (i.parse::<usize>().unwrap().wrapping_sub(1), r.into()), _ => (99, s) } }
fn one(s: &LiteSVM, ixs: &[Instruction], ks: &[Address]) -> R {
    match s.simulate_transaction(tx(ixs)) { Err(e) => R { err: Some(split(format!("{:?}", e.err))), post: Default::default(), logs: e.meta.logs, raw: Default::default() },
        Ok(i) => { let mut p = snap(s, ks); let mut raw = Post::new(); for (k, x) in i.post_accounts { if p.contains_key(&k) { p.insert(k, norm(x.lamports(), x.data(), *x.owner(), x.executable())); } raw.insert(k, (x.lamports(), x.data().to_vec(), *x.owner(), x.executable())); } R { err: None, post: p, logs: i.meta.logs, raw } } } }
/// one transaction per instruction, really sent; stops at the first that fails
fn many(s: &LiteSVM, ixs: &[Instruction], ks: &[Address]) -> (R, LiteSVM) { let mut t = s.clone(); for (i, x) in ixs.iter().enumerate() { if let Err(e) = t.send_transaction(tx(&[x.clone()])) { let (j, r) = split(format!("{:?}", e.err)); return (R { err: Some((if j == 99 { 99 } else { i }, r)), post: Default::default(), logs: e.meta.logs, raw: Default::default() }, t); } } (R { err: None, post: snap(&t, ks), logs: vec![], raw: Default::default() }, t) }
/// A program that makes the calls `ixs` one after the other, and after call `look` logs what it sees of account `k` (lamports, data length, first word of the owner). All C structures lie in its instruction data.
pub fn proxy(s: &LiteSVM, ixs: &[Instruction], look: Option<(usize, Address)>, at: Address) -> (Instruction, Vec<u8>) {
    let mut m: Vec<AccountMeta> = vec![]; for i in ixs { for a in i.accounts.iter().cloned().chain([AccountMeta::new_readonly(i.program_id, false)]) { match m.iter_mut().find(|x| x.pubkey == a.pubkey) { Some(x) => { x.is_signer |= a.is_signer; x.is_writable |= a.is_writable; } None => m.push(a) } } }
    let mut p = 0x4_0000_0000u64 + 8; let mut at_: Vec<(u64, u64)> = vec![]; for a in &m { let l = s.get_account(&a.pubkey).map(|x| x.data.len() as u64).unwrap_or(0); at_.push((p, l)); p += 88 + l + 10240; p = (p + 7) / 8 * 8 + 8; }
    let base = p + 8; let mut d: Vec<u8> = vec![]; let n = m.len();
    for (i, a) in m.iter().enumerate() { let (q, l) = at_[i]; for v in [q + 8, q + 72, l, q + 88, q + 40, u64::MAX] { d.extend(v.to_le_bytes()); } d.extend([a.is_signer as u8, a.is_writable as u8, 0, 0, 0, 0, 0, 0]); }
    let ix_of = |k: &Address| m.iter().position(|x| x.pubkey == *k).unwrap(); let mut ins = vec![];
    for i in ixs { let ma = base + d.len() as u64; for a in &i.accounts { d.extend((at_[ix_of(&a.pubkey)].0 + 8).to_le_bytes()); d.extend([a.is_writable as u8, a.is_signer as u8, 0, 0, 0, 0, 0, 0]); }
        let da = base + d.len() as u64; d.extend(&i.data); while d.len() % 8 != 0 { d.push(0); } ins.push(base + d.len() as u64); for v in [at_[ix_of(&i.program_id)].0 + 8, ma, i.accounts.len() as u64, da, i.data.len() as u64] { d.extend(v.to_le_bytes()); } }
    let mut c: Vec<u8> = vec![]; let op = |c: &mut Vec<u8>, o: u8, r: u8, off: i16, imm: i32| { c.extend([o, r]); c.extend(off.to_le_bytes()); c.extend(imm.to_le_bytes()); }; let ld = |c: &mut Vec<u8>, r: u8, v: u64| { op(c, 0x18, r, 0, v as u32 as i32); op(c, 0, 0, 0, (v >> 32) as u32 as i32); };
    // the account list must not lie in the input region: copy it to the heap
    ld(&mut c, 6, base); ld(&mut c, 7, 0x3_0000_0000); op(&mut c, 0xb7, 8, 0, n as i32 * 7); op(&mut c, 0x79, 0x61, 0, 0); op(&mut c, 0x7b, 0x17, 0, 0); op(&mut c, 0x07, 6, 0, 8); op(&mut c, 0x07, 7, 0, 8); op(&mut c, 0x07, 8, 0, -1); op(&mut c, 0x55, 8, -6, 0);
    for (j, a) in ins.iter().enumerate() { ld(&mut c, 1, *a); ld(&mut c, 2, 0x3_0000_0000); op(&mut c, 0xb7, 3, 0, n as i32); op(&mut c, 0xb7, 4, 0, 0); op(&mut c, 0xb7, 5, 0, 0); op(&mut c, 0x85, 0, 0, -1574200187);
        if let Some((z, k)) = look { if z == j { let q = at_[ix_of(&k)].0; ld(&mut c, 6, q); op(&mut c, 0x79, 0x61, 72, 0); op(&mut c, 0x79, 0x62, 80, 0); op(&mut c, 0x79, 0x63, 40, 0); op(&mut c, 0xb7, 4, 0, 0); op(&mut c, 0xb7, 5, 0, 99); op(&mut c, 0x85, 0, 0, 1546269048); } } }
    op(&mut c, 0xb7, 0, 0, 0); op(&mut c, 0x95, 0, 0, 0);
    let mut e = file("H_NEW", "percolator.so"); let end = 0x78 + u64::from_le_bytes(e[0x78 - 56 + 32..0x78 - 56 + 40].try_into().unwrap()) as usize; for q in (0x78..end).step_by(8) { e[q..q + 8].copy_from_slice(&[0xb7, 0, 0, 0, 0, 0, 0, 0]); } e[end - 8] = 0x95; e[0x78..0x78 + c.len()].copy_from_slice(&c); (Instruction { program_id: at, accounts: m, data: d }, e)
}
fn put_prog(s: &mut LiteSVM, k: Address, e: &[u8]) { let mut c: Clock = s.get_sysvar(); let now = c.slot; c.slot = 1; s.set_sysvar(&c); s.add_program(k, e).unwrap(); c.slot = now; s.set_sysvar(&c); }
fn cpi(s: &LiteSVM, ixs: &[Instruction], look: Option<(usize, Address)>, ks: &[Address]) -> R { let at = key(0x5d); let (i, e) = proxy(s, ixs, look, at); let mut t = s.clone(); put_prog(&mut t, at, &e); one(&t, &[i], ks) }
fn lam(p: &Post) -> u128 { p.values().map(|a| a.0 as u128).sum() }
fn say(r: &R) -> String { match &r.err { None => "OK".into(), Some((i, e)) => format!("{e} at {i}") } }
/// `one` and `cpi` against `many` with the same files. The accounts must be equal, the lamports conserved.
fn same(tag: &str, s: &LiteSVM, ixs: &[Instruction], look: Option<(usize, Address)>, with_cpi: bool) -> (R, R, Option<R>) {
    let ks = keys(ixs); let before = snap(s, &ks); let a = one(s, ixs, &ks); let (b, _) = many(s, ixs, &ks); let sv = ks.iter().any(|k| k.to_string().starts_with("Sysvar1ns")); if sv { tally(format!("not tried as calls inside one instruction (instructions sysvar): {}", ixs.last().unwrap().data[0])); } let c = if with_cpi && !sv { Some(cpi(s, ixs, look, &ks)) } else { None };
    for (n, x) in [("one transaction", Some(&a)), ("one instruction", c.as_ref())] { let Some(x) = x else { continue }; let d = || format!("{tag}: {n} {} | several {} | {:?}", say(x), say(&b), ixs.iter().map(|i| (i.program_id.to_string()[..4].to_string(), i.data.first().cloned())).collect::<Vec<_>>());
        if x.err.is_none() { if b.err.is_some() { bad("accepted together, refused apart", d()); } else if x.post != b.post { bad("other accounts afterwards", d()); } if lam(&x.post) != lam(&before) { bad("lamports made or lost", d()); } }
        else if b.err.is_none() { tally(format!("{tag} only apart: {} {}", n, x.err.as_ref().unwrap().1)); }
        else if n == "one transaction" && x.err != b.err { tally(format!("{tag} other refusal together: {} instead of {}", say(x), say(&b))); } }
    (a, b, c)
}
fn l_accounts(s: &LiteSVM, x: &Instruction) -> Vec<(usize, bool, bool, String)> { x.accounts.iter().map(|a| { let q = s.get_account(&a.pubkey).unwrap_or_default(); (q.data.len(), q.executable, a.is_writable, format!("{} of {}", a.pubkey, &q.owner.to_string()[..6])) }).collect() }
/// the runtime gives an account the rights it has anywhere in the transaction: the same rights are used in all forms
fn rights(ixs: &[Instruction]) -> Vec<Instruction> { let r = |k: &Address| ixs.iter().flat_map(|i| &i.accounts).filter(|a| a.pubkey == *k).fold((false, false), |r, a| (r.0 | a.is_signer, r.1 | a.is_writable)); ixs.iter().map(|i| { let mut j = i.clone(); for a in &mut j.accounts { (a.is_signer, a.is_writable) = r(&a.pubkey); } j }).collect() }
/// the instruction that closes record `k`, and the record changed so that it can be closed
fn closable(k: Address, a: &Account, s: &LiteSVM) -> Option<(&'static str, Instruction, Account, Vec<(Address, Account)>, u64)> {
    let mut z = a.clone(); let d = &mut z.data; if d.len() < 136 { return None; } let ad = |d: &Vec<u8>, o: usize| Address::new_from_array(d[o..o + 32].try_into().unwrap());
    match (d.len(), &a.data[..4]) {
        (976, b"PFLO") => { let o = ad(d, 56); d[16..24].fill(0); d[88..112].fill(0); d[144..].fill(0); d[4] = 0; Some(("portfolio", ix_close_account(a.owner, k, o, key(0x5c)), z, vec![], 0)) }
        (464, b"MKTP") => { d[4] = 2; for r in [176..200, 208..240, 288..296, 304..312, 360..368, 400..408] { d[r].fill(0); } Some(("market", ix_close_account(a.owner, k, key(0x5e), key(0x5c)), z, vec![], 0)) }
        (136, b"INSR") => { let o = ad(d, 48); d[8..16].fill(0); d[88..96].fill(0); Some(("receipt", ix_ins_close_receipt(a.owner, k, o), z, vec![], 0)) }
        (160, b"INCK") => { let (c, o) = (ad(d, 8), ad(d, 104)); d[4] = 1; d[136..144].fill(0); let cfg = s.get_account(&c)?; if cfg.data.len() != 208 { return None; } let min = w(&cfg.data, 136) + 2 * w(&cfg.data, 128);
            Some(("checkpoint", Instruction::new_with_bytes(a.owner, &[6, 0], vec![AccountMeta::new_readonly(c, false), AccountMeta::new(k, false), AccountMeta::new(o, true)]), z, vec![(c, cfg)], min)) }
        _ => None }
}
const CHANGED: [&str; 3] = ["percolator.so", "insurance_module.so", "incentives_module.so"];
fn names() -> &'static Vec<(String, Vec<u8>)> { static S: std::sync::OnceLock<Vec<(String, Vec<u8>)>> = std::sync::OnceLock::new(); S.get_or_init(|| std::fs::read_dir(repo_root().join("build")).unwrap().map(|e| e.unwrap().path()).map(|p| (p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read(p).unwrap())).collect()) }
fn prog(s: &LiteSVM, k: &Address) -> Option<String> { let p = s.get_account(k)?; if !p.executable || p.data.len() != 36 { return None; } let d = s.get_account(&Address::new_from_array(p.data[4..36].try_into().unwrap()))?.data; if d.len() < 45 { return None; } names().iter().find(|(_, f)| d[45..].starts_with(f)).map(|x| x.0.clone()) }
/// every instruction of the upstream tests that names a record which can be closed: the record is closed, refilled, made again, just before it, in the same transaction
pub fn sweep(s0: &LiteSVM, t: &Transaction) {
    let m = &t.message; let ns = m.header.num_required_signatures as usize; let mut st = s0.clone().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
    st.set_account(key(PAY), Account { lamports: 1 << 40, ..Default::default() }).unwrap(); st.set_account(key(RICH), Account { lamports: 1 << 40, ..Default::default() }).unwrap(); st.set_account(key(0x5c), Account { lamports: 1 << 30, ..Default::default() }).unwrap();
    let cap: u64 = std::env::var("H_C9CAP").ok().and_then(|x| x.parse().ok()).unwrap_or(2);
    for ci in &m.instructions { let x = Instruction { program_id: m.account_keys[ci.program_id_index as usize], data: ci.data.clone(), accounts: ci.accounts.iter().map(|&k| AccountMeta { pubkey: m.account_keys[k as usize], is_signer: (k as usize) < ns, is_writable: m.is_maybe_writable(k as usize, None) }).collect() };
        if let Some(pn) = prog(&st, &x.program_id) { let mut sets: Option<(LiteSVM, LiteSVM)> = None;
            for (pos, a) in x.accounts.iter().enumerate() { if x.accounts[..pos].iter().any(|b| b.pubkey == a.pubkey) { continue; } let Some(acc) = st.get_account(&a.pubkey) else { continue }; let Some((ty, cl, z, more, min)) = closable(a.pubkey, &acc, &st) else { continue }; let k = a.pubkey; if prog(&st, &cl.program_id).is_none() { continue; }
                let label = format!("{}.{} account {pos} {ty}", pn.replace(".so", ""), x.data.first().cloned().unwrap_or(255)); { let mut t = T.lock().unwrap_or_else(|e| e.into_inner()); let e = t.entry(format!("sweep: {label}")).or_default(); if *e >= cap { continue; } *e += 1; }
                let (o, n) = sets.get_or_insert_with(|| { let mut o = st.clone(); let mut n = st.clone(); let mut ps: Vec<Address> = m.account_keys.to_vec(); ps.push(cl.program_id); ps.sort(); ps.dedup(); for q in ps { if let Some(f) = prog(&st, &q) { if CHANGED.contains(&f.as_str()) { put_prog(&mut o, q, &file("H_OLD", &f)); put_prog(&mut n, q, &file("H_NEW", &f)); } } } (o, n) });
                let (mut o, mut n) = (o.clone(), n.clone()); for s in [&mut o, &mut n] { s.set_account(k, z.clone()).unwrap(); for (q, b) in &more { s.set_account(*q, b.clone()).unwrap(); } let mut c: Clock = s.get_sysvar(); c.slot = c.slot.max(min); s.set_sysvar(&c); }
                let size = acc.data.len() as u64; let rf = refill(k, 50_000_000);
                let lists: Vec<(&str, Vec<Instruction>)> = vec![("close, use", vec![cl.clone(), x.clone()]), ("close, refill, use", vec![cl.clone(), rf.clone(), x.clone()]), ("close, refill, make, use", [&[cl.clone(), rf.clone()][..], &again(k, size, acc.owner), &[x.clone()]].concat()), ("close, refill, make for the program used", [&[cl.clone(), rf.clone()][..], &again(k, size, x.program_id), &[x.clone()]].concat())];
                { let ks = keys(&[cl.clone()]); let r = one(&n, &[cl.clone()], &ks); if r.err.is_some() { bad("cannot close", format!("{label} {}", say(&r))); continue; } }
                for (ln, l) in lists { let l = rights(&l); let tag = format!("{ln}"); let (a, b, c) = same(&tag, &n, &l, Some((0, k)), true); let (q, _) = many(&o, &l, &keys(&l)); if (q.err.clone(), &q.post) != (b.err.clone(), &b.post) { bad("several transactions: old and new differ", format!("{label} {ln}: {} / {}", say(&q), say(&b))); }
                    if let Some(c) = c { if c.err.is_some() != b.err.is_some() { tally(format!("{tag} calls {} / apart {}", c.err.clone().map(|e| e.1).unwrap_or("OK".into()), say(&b))); }
                    // what the caller sees of the closed account inside the same instruction
                    match c.logs.iter().find(|l| l.ends_with(", 0x0, 0x63")) { Some(l) if *l == "Program log: 0x0, 0x0, 0x0, 0x0, 0x63" => { tally("the caller sees 0 lamports, 0 bytes, System".into()); } l => bad("the caller sees something else", format!("{label} {l:?} {} {:?}", say(&c), l_accounts(&n, &x))) } }
                    let p = one(&o, &l, &keys(&l)); tally(format!("{tag} | old {} | new {}", if p.err.is_none() { "OK" } else { "refused" }, if a.err.is_none() { "OK" } else { "refused" })); if a.err.is_none() { tally(format!("accepted by new: {ln} | {label} | old {}", say(&p))); } } } }
        // the other way round: an address where this instruction makes a new record held a portfolio (or an insurance receipt, a market) one instruction before
        if let Some(pn) = prog(&st, &x.program_id) { for (pos, a) in x.accounts.iter().enumerate() { let k = a.pubkey; let Some(acc) = st.get_account(&k) else { continue }; if !a.is_writable || acc.data.is_empty() || acc.data.iter().any(|b| *b != 0) || prog(&st, &acc.owner).is_none() || x.accounts.iter().filter(|b| b.pubkey == k).count() > 1 { continue; }
            let label = format!("{}.{} new record at account {pos}", pn.replace(".so", ""), x.data.first().cloned().unwrap_or(255)); if tally(format!("sweep: {label}")) > cap { continue; }
            let (mut o, mut n) = (st.clone(), st.clone()); let (co, ins) = (key(0x35), key(0x36)); for (t, set) in [(&mut o, "H_OLD"), (&mut n, "H_NEW")] { for q in m.account_keys.iter() { if let Some(f) = prog(&st, q) { if CHANGED.contains(&f.as_str()) { put_prog(t, *q, &file(set, &f)); } } } put_prog(t, co, &file(set, "percolator.so")); put_prog(t, ins, &file(set, "insurance_module.so")); }
            for ty in ["portfolio", "receipt", "market"] { let (z, p) = match ty { "portfolio" => { let mut d = vec![0u8; 976]; d[..4].copy_from_slice(b"PFLO"); d[56..88].copy_from_slice(key(0x5e).as_ref()); (d, co) } "market" => { let mut d = vec![0u8; 464]; d[..4].copy_from_slice(b"MKTP"); d[4] = 2; (d, co) } _ => { let mut d = vec![0u8; 136]; d[..4].copy_from_slice(b"INSR"); d[48..80].copy_from_slice(key(0x5e).as_ref()); (d, ins) } };
                for t in [&mut o, &mut n] { t.set_account(k, Account { lamports: 40_000_000, data: z.clone(), owner: p, ..Default::default() }).unwrap(); } let cl = if ty == "receipt" { ix_ins_close_receipt(p, k, key(0x5e)) } else { ix_close_account(p, k, key(0x5e), key(0x5c)) };
                let l = [vec![cl, refill(k, acc.lamports)], again(k, acc.data.len() as u64, acc.owner), vec![x.clone()]].concat(); let l = rights(&l); let (q, b, c) = same("a new record where one was closed", &n, &l, None, true); let p = one(&o, &l, &keys(&l)); let plain = one(&st, &[x.clone()], &keys(&[x.clone()]));
                if q.err.is_some() != plain.err.is_some() { tally(format!("new record: together {} / without the close {} | {label}", say(&q), say(&plain))); } tally(format!("a new record where a {ty} was closed | old {} | new {} | apart {} | in one instruction {}", if p.err.is_none() { "OK" } else { "refused" }, if q.err.is_none() { "OK" } else { "refused" }, if b.err.is_none() { "OK" } else { "refused" }, if c.map(|c| c.err.is_none()).unwrap_or(false) { "OK" } else { "refused" })); } } }
        let _ = st.send_transaction(tx(&[x])); }
}
#[test] fn zz_show() { if std::env::var("H_CLOSE9").is_ok() { std::thread::sleep(std::time::Duration::from_secs(std::env::var("H_CLOSE9").unwrap().parse().unwrap())); show(); } }

// ---- worlds: two markets with an insurance pool each, both earn Incentives rewards; two users and six addresses that become receipts, portfolios and markets in turn
struct G(u64, usize, u8); impl G { fn n(&mut self, n: u64) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; (self.0 >> 11) % n.max(1) } fn p(&mut self, c: u64) -> bool { self.n(100) < c } }
struct W { core: Address, dex: Address, mint: Address, vault: Address, admin: Address, oracle: Address, ins: Address, inc: Address, cfg: Address, rmint: Address, auth: Address, gen: u64, mk: [Address; 2], pool: [Address; 2], tgt: [Address; 2], u: [Address; 2], tok: [Address; 2], rt: [Address; 2], ad: Vec<Address> }
const LEN: u64 = 100;
impl W {
    fn new() -> (W, LiteSVM) {
        let e = BoringEnv::new(&file("H_NEW", "percolator.so")); let (core, dex, mint, vault, admin, oracle, epay) = (e.prog_id, e.dex, e.mint, e.dex_vault, e.admin.pubkey(), e.oracle.pubkey(), e.payer.pubkey());
        let mut s = e.svm.with_sigverify(false).with_blockhash_check(false).with_transaction_history(0); for k in [PAY, RICH] { s.set_account(key(k), Account { lamports: 1 << 50, ..Default::default() }).unwrap(); } let _ = epay;
        let (ins, inc) = (key(0x31), key(0x32)); put_prog(&mut s, ins, &file("H_NEW", "insurance_module.so")); put_prog(&mut s, inc, &file("H_NEW", "incentives_module.so")); let ok = |s: &mut LiteSVM, i: Instruction| { s.send_transaction(tx(&[i])).unwrap_or_else(|e| panic!("{:?} {:?}", e.err, e.meta.logs)); };
        let mk = [key(0x41), key(0x42)]; let mut pool = [Address::default(); 2]; let u = [key(0x51), key(0x52)]; let mut tok = [Address::default(); 2]; let cfg = key(0x33); let auth = Address::find_program_address(&[b"incm", cfg.as_ref()], &inc).0; let rmint = key(0x34); let mut rt = tok; let mut tgt = tok;
        for i in 0..2 { let (p, b) = derive_pool_kind(&ins, &mk[i], 0, 20 * i as u64, 0); pool[i] = p; create_prog_acc_at(&mut s, mk[i], &core, MKT_SIZE); ok(&mut s, W::market(core, dex, mk[i], mint, oracle, admin, p)); ok(&mut s, ix_ins_init_pool_kind(ins, p, key(RICH), mk[i], dex, mint, core, b, 0, 2_500_000, 20 * i as u64, 0)); }
        s.set_account(rmint, Account { lamports: SPL_TOKEN_RENT_MIN, data: make_spl_mint(6, 0, &auth), owner: TOKEN_PROGRAM_ID, ..Default::default() }).unwrap();
        for i in 0..2 { s.set_account(u[i], Account { lamports: 1 << 40, ..Default::default() }).unwrap(); tok[i] = create_tok_acc(&mut s, &mint, &u[i], 1 << 50); rt[i] = create_tok_acc(&mut s, &rmint, &u[i], 0); tgt[i] = Address::find_program_address(&[b"inct", cfg.as_ref(), pool[i].as_ref()], &inc).0; create_prog_acc_at(&mut s, tgt[i], &inc, 144); }
        create_prog_acc_at(&mut s, cfg, &inc, 208); let mut d = vec![0u8; 114]; for (o, v) in [(1, 1_000_000u64), (17, 1_000_000), (25, LEN), (33, 2), (41, 2)] { d[o..o + 8].copy_from_slice(&v.to_le_bytes()); } d[113] = 2; for i in 0..2 { d.push(1); d.extend(pool[i].as_ref()); d.extend(ins.as_ref()); d.extend(5000u64.to_le_bytes()); }
        ok(&mut s, Instruction::new_with_bytes(inc, &d, vec![AccountMeta::new(cfg, true), AccountMeta::new_readonly(rmint, false), AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false), AccountMeta::new(tgt[0], false), AccountMeta::new(tgt[1], false)])); let gen = read_u64(&s, &cfg, 136);
        (W { core, dex, mint, vault, admin, oracle, ins, inc, cfg, rmint, auth, gen, mk, pool, tgt, u, tok, rt, ad: (0..6).map(|i| key(0x61 + i)).collect() }, s) }
    fn market(core: Address, dex: Address, m: Address, mint: Address, oracle: Address, admin: Address, pool: Address) -> Instruction { ix_create_market_full_buf(core, dex, m, mint, oracle, admin, 100 * POS_SCALE, 1000, 700, 50, 20, 120, 1_000_000 * POS_SCALE, 10, 500, 1, Some(admin), 0, Some(5000), Some(pool), None) }
    fn ep(&self, t: usize, e: u64) -> Address { Address::find_program_address(&[b"incp", self.tgt[t].as_ref(), &e.to_le_bytes()], &self.inc).0 } fn chk(&self, r: Address) -> Address { Address::find_program_address(&[b"incc", self.cfg.as_ref(), r.as_ref()], &self.inc).0 }
    /// one instruction, or the few that go together; mostly one that fits the state in `s`
    fn step(&self, s: &LiteSVM, g: &mut G) -> (String, Vec<Instruction>) {
        let c: Clock = s.get_sysvar(); if !g.p(75) { g.1 = g.n(6) as usize; } let r = self.ad[g.1]; let acc = s.get_account(&r).unwrap_or_default(); let d = &acc.data; let live = d.len() == 136 && d[..4] == *b"INSR"; let pf = d.len() == 976 && d[..4] == *b"PFLO";
        let own = |o: usize| self.u.iter().position(|k| d.len() >= o + 32 && d[o..o + 32] == *k.as_ref()); let mut ui = own(48).or(own(56)).unwrap_or(g.n(2) as usize); if pf { ui = own(56).unwrap_or(0); } if g.p(4) { ui = 1 - ui; } let u = self.u[ui];
        let mut t = self.pool.iter().position(|p| live && d[16..48] == *p.as_ref()).unwrap_or(g.n(2) as usize); if g.p(4) { t = 1 - t; } let ck = self.chk(r); let ca = s.get_account(&ck).unwrap_or_default(); let now = (c.slot - self.gen) / LEN; let e = if g.p(70) && now > 0 { now - 1 } else { now }; let ep = self.ep(t, e);
        let sh = w(d, 8); let (ins, m, pool) = (self.ins, self.mk[t], self.pool[t]); let some = |g: &mut G, x: u64| [x, x, x / 2, 1][g.n(4) as usize]; let rest = AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false);
        let sub = |f: u8| Instruction::new_with_bytes(self.inc, &[2, f], vec![AccountMeta::new_readonly(self.cfg, false), AccountMeta::new_readonly(self.tgt[t], false), AccountMeta::new(ep, false), AccountMeta::new(ck, false), AccountMeta::new_readonly(r, false), AccountMeta::new_readonly(u, true)]);
        let mkchk = || { let mut x = vec![5u8, 1]; x.extend(2_500_000u64.to_le_bytes()); x.extend(self.cfg.as_ref()); x.extend(r.as_ref()); Instruction::new_with_bytes(self.inc, &x, vec![AccountMeta::new(u, true), AccountMeta::new(ck, false), AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false)]) };
        let dep = |a: u64| { let mut i = ix_ins_deposit(ins, pool, r, u, self.dex, m, self.tok[ui], self.mint, self.vault, TOKEN_PROGRAM_ID, self.core, a); i.accounts[1].is_signer = true; i };
        let mt = self.ad.iter().position(|k| *k == r).unwrap_or(0) % 2; let mk = self.mk[mt]; let ma = s.get_account(&mk).unwrap_or_default();
        let pick = if g.2 > 0 && g.p(60) { [47, 47, 62, 74, 35][g.n(5) as usize] } else { g.n(100) };
        match pick {
            0..=9 if acc.owner == ins || g.p(10) => ("Deposit".into(), vec![dep([2_000_000u64, 5_000, 1_000_000_000][g.n(3) as usize])]),
            0..=17 if d.is_empty() => { let q = g.n(10); let (z, p) = if q < 7 { (136, ins) } else if q < 9 { (976, self.core) } else { (464, self.core) }; ("make".into(), if g.p(50) { [vec![refill(r, 9_000_000)], again(r, z, p)].concat() } else { vec![sys(0, &[&9_000_000u64.to_le_bytes(), &z.to_le_bytes(), p.as_ref()], vec![AccountMeta::new(u, true), AccountMeta::new(r, true)])] }) }
            0..=9 => ("InitPortfolio".into(), vec![ix_init_portfolio(self.core, self.dex, r, u)]),
            10..=17 if pf => ("core money".into(), vec![if g.p(50) { ix_deposit_collateral(self.core, self.dex, r, u, self.tok[ui], self.mint, self.vault, TOKEN_PROGRAM_ID, 1_000_000) } else { ix_withdraw_collateral(self.core, self.dex, r, u, self.tok[ui], self.mint, self.vault, TOKEN_PROGRAM_ID, w(d, 88)) }]),
            18..=27 => ("Withdraw".into(), vec![ix_ins_withdraw(ins, pool, r, u, self.dex, m, self.tok[ui], self.mint, self.vault, TOKEN_PROGRAM_ID, self.core, if w(d, 88) > 0 && live { w(d, 88) } else { some(g, sh) })]),
            28..=31 => ("Request".into(), vec![ix_ins_request_withdraw(ins, pool, r, u, m, some(g, sh))]), 32 => ("Cancel".into(), vec![ix_ins_cancel_withdraw(ins, r, u)]), 33 | 34 => ("Forfeit".into(), vec![ix_ins_forfeit(ins, pool, r, u, m)]),
            35..=46 => if pf { ("Core close portfolio".into(), vec![ix_close_account(self.core, r, u, u)]) } else { ("CloseReceipt".into(), vec![ix_ins_close_receipt(ins, r, u)]) },
            47..=61 => if ca.data.is_empty() { ("AllocRecord".into(), vec![mkchk()]) } else { ("Submit".into(), vec![sub(g.p(30) as u8)]) },
            62..=73 => ("Claim".into(), vec![Instruction::new_with_bytes(self.inc, &[3], vec![AccountMeta::new_readonly(self.cfg, false), AccountMeta::new(ep, false), AccountMeta::new(ck, false), AccountMeta::new_readonly(u, true), AccountMeta::new(self.rmint, false), AccountMeta::new(self.rt[ui], false), AccountMeta::new_readonly(self.auth, false), rest])]),
            74..=85 => ("CloseCheckpoint".into(), vec![Instruction::new_with_bytes(self.inc, &[6, g.p(30) as u8], vec![AccountMeta::new_readonly(self.cfg, false), AccountMeta::new(ck, false), AccountMeta::new(u, true)])]),
            86 | 87 => ("refill".into(), vec![refill(if g.p(60) { ck } else { r }, 3_000_000)]),
            88..=91 => ("Core close market".into(), vec![ix_close_account(self.core, mk, u, key(RICH))]),
            92..=99 if ma.data.is_empty() => ("make market account".into(), [vec![refill(mk, 9_000_000)], again(mk, 464, self.core)].concat()),
            92..=95 => ("CreateMarket".into(), vec![W::market(self.core, self.dex, mk, self.mint, self.oracle, self.admin, self.pool[mt])]),
            _ => ("Close, make, deposit".into(), vec![ix_ins_close_receipt(ins, r, u), refill(r, 9_000_000)].into_iter().chain(again(r, 136, ins)).chain([dep(2_000_000)]).collect()) } }
}
#[test] fn worlds9() {
    let Some(n) = std::env::var("H_W9").ok().and_then(|x| x.parse::<u64>().ok()) else { return }; let first: u64 = std::env::var("H_FIRST").ok().and_then(|x| x.parse().ok()).unwrap_or(1); let (x, s00) = W::new(); let mut lists = 0u64; let mut claims = 0u64;
    let mut o00 = s00.clone(); for (k, f) in [(x.core, "percolator.so"), (x.ins, "insurance_module.so"), (x.inc, "incentives_module.so")] { put_prog(&mut o00, k, &file("H_OLD", f)); }
    for seed in first..first + n { let mut g = G(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1, 0, 0); let mut s = s00.clone(); let mut paid: BTreeMap<(Address, Address), u64> = BTreeMap::new(); let mut minted = 0u64;
        for _round in 0..14 { let c: Clock = s.get_sysvar(); let now = c.slot; let k = now - x.gen; let next = [now, now + 1 + g.n(30), x.gen + (k / 50 + 1) * 50, x.gen + (k / 50 + 1) * 50 - 1, now + 20][g.n(5) as usize].max(now); set_slot(&mut s, next); let e = (next - x.gen) / LEN;
            for t in 0..2 { for q in [e.saturating_sub(1), e] { let p = x.ep(t, q); if s.get_account(&p).is_none() { create_prog_acc_at(&mut s, p, &x.inc, 104); let mut d = vec![1u8]; d.extend(q.to_le_bytes()); let _ = s.send_transaction(tx(&[Instruction::new_with_bytes(x.inc, &d, vec![AccountMeta::new_readonly(x.cfg, false), AccountMeta::new_readonly(x.tgt[t], false), AccountMeta::new(p, false)])])); } } }
            // a market resolves, its insurance is used up
            if g.p(25) { let t = g.n(2) as usize; if let Some(mut m) = s.get_account(&x.mk[t]) { if m.data.len() == 464 && m.data[..4] == *b"MKTP" { let i = w(&m.data, 184); let left = if g.p(80) { 0 } else { i }; m.data[4] = 2; m.data[184..192].copy_from_slice(&left.to_le_bytes()); s.set_account(x.mk[t], m).unwrap(); let mut d = s.get_account(&x.dex).unwrap(); for (o, v) in [(DEX_TOTAL_INSURANCE, w(&d.data, DEX_TOTAL_INSURANCE) - (i - left)), (DEX_TOTAL_RESIDUAL, w(&d.data, DEX_TOTAL_RESIDUAL) + (i - left))] { d.data[o..o + 8].copy_from_slice(&v.to_le_bytes()); } s.set_account(x.dex, d).unwrap(); } } }
            let s0 = s.clone(); let mut old = o00.clone(); let mut list: Vec<Instruction> = vec![]; let mut nm: Vec<String> = vec![]; let want = 2 + g.n(9) as usize; let mut tries = 0;
            while nm.len() < want && tries < 60 { tries += 1; let (name, ixs) = x.step(&s, &mut g);
                let all: Vec<Instruction> = list.iter().chain(&ixs).cloned().collect(); let ks = keys(&all); let a = one(&s0, &all, &ks); let (b, after) = many(&s, &ixs, &ks);
                match (a.err.is_none(), b.err.is_none()) {
                    (true, false) => bad("accepted together, refused apart", format!("world {seed}: {nm:?} + {name}: {}", say(&b))), (false, true) => { tally(format!("only apart: {name} {}", a.err.as_ref().unwrap().1)); }
                    (false, false) => { let (i, e) = a.err.clone().unwrap(); if i != 99 && (i.wrapping_sub(list.len()), e.clone()) != b.err.clone().unwrap() { bad("another refusal together", format!("world {seed}: {nm:?} + {name}: {} / {}", say(&a), say(&b))); } tally(format!("refused {name} {e}")); }
                    (true, true) => { tally(format!("accepted {name}")); let p = snap(&after, &ks); if a.post != p { bad("other accounts afterwards", format!("world {seed}: {nm:?} + {name}")); } if lam(&a.post) != lam(&snap(&s0, &ks)) { bad("lamports made or lost", format!("world {seed}: {nm:?} + {name}")); }
                        for (k, v) in &a.raw { if v.0 == 0 && (!v.1.is_empty() || v.2 != Address::default()) { bad("something left at a closed address", format!("{k} {} bytes", v.1.len())); } }
                        if name == "Claim" { claims += 1; let i = &ixs[0]; let got = (0..2).map(|q| token_amount(&after, &x.rt[q])).sum::<u64>(); let n = paid.entry((i.accounts[1].pubkey, i.accounts[2].pubkey)).or_default(); *n += 1; if *n > 1 { bad("PAID TWICE", format!("world {seed}: {nm:?}")); } minted = minted.max(got); if w(&after.get_account(&i.accounts[1].pubkey).unwrap().data, 64) > 500_000 { bad("more minted than the pool", format!("{seed}")); } }
                        if name == "CloseCheckpoint" { g.2 = 5; } else { g.2 = g.2.saturating_sub(1); } list = all; nm.push(name); s = after; } } }
            if list.is_empty() { continue; } lists += 1; let ks = keys(&list); let c = cpi(&s0, &list, None, &ks); if c.err.is_none() { tally("calls inside one instruction: accepted".into()); if c.post != snap(&s, &ks) { bad("other accounts afterwards (calls)", format!("world {seed}: {nm:?}")); } } else { if tally(format!("calls inside one instruction: {}", c.err.as_ref().unwrap().1)) <= 2 { println!("C9 log {:?}", &c.logs[c.logs.len().saturating_sub(5)..]); } }
            // really sent as one transaction: a closed address holds no account, a refilled one is a plain System account
            { let mut t = s0.clone(); t.send_transaction(tx(&list)).unwrap(); if snap(&t, &ks) != snap(&s, &ks) { bad("other accounts after sending", format!("world {seed}: {nm:?}")); } for i in &list { let k = match (i.data.first(), i.program_id) { (Some(19), p) if p == x.core => i.accounts[0].pubkey, (Some(3), p) if p == x.ins => i.accounts[0].pubkey, (Some(6), p) if p == x.inc => i.accounts[1].pubkey, _ => continue };
                match t.get_account(&k) { None => { tally("closed address after sending: no account".into()); } Some(a) if a.lamports == 0 => bad("an account with 0 lamports stays", format!("{k}")), Some(a) if a.owner == SYSTEM_PROGRAM_ID && a.data.is_empty() && !a.executable => { tally("closed address after sending: plain System account with the refill".into()); } Some(_) => { tally("closed address after sending: made again".into()); } } } }
            for k in &ks { if let Some(a) = s0.get_account(k) { if a.executable { continue; } old.set_account(*k, a).unwrap(); } } let c: Clock = s0.get_sysvar(); old.set_sysvar(&c); let p = one(&old, &list, &ks); tally(format!("the same lists with the old files: {}", if p.err.is_none() { if p.post == snap(&s, &ks) { "OK, same accounts" } else { "OK, other accounts" } } else { "refused" })); if nm.iter().any(|x| x.to_lowercase().contains("close")) { tally("lists with a close".into()); }
            let j = nm.join(" > "); for q in ["CloseCheckpoint > AllocRecord > Submit > Claim", "Claim > CloseCheckpoint > AllocRecord > Submit", "CloseCheckpoint > AllocRecord > Submit > CloseCheckpoint", "CloseReceipt > make > Deposit", "Close, make, deposit > Submit", "Core close portfolio > make > InitPortfolio", "Core close portfolio > make > Deposit", "CloseReceipt > make > InitPortfolio", "Core close market > make market account > CreateMarket"] { if j.contains(q) { tally(format!("lists with {q}")); } } if j.contains("CloseCheckpoint > AllocRecord") { tally("lists with a checkpoint closed and made again".into()); if j.contains("CloseCheckpoint > AllocRecord > Submit") { tally("lists with a checkpoint closed, made again and submitted".into()); } } } }
    tally(format!("worlds {n}, lists {lists}, claims {claims}")); show(); assert!(!T.lock().unwrap().keys().any(|k| k.starts_with("BAD")));
}
