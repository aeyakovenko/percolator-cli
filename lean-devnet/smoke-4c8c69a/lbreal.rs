//! The limit book behind the real Core (9b903920): two copies of one world, one with the OLD book program, one with the
//! NEW one at the same address. Every call goes to both.
use super::*;
use crate::amm::*;
use crate::lb29::*;
use crate::new_market::*;
use crate::world::*;

const BOOK: u8 = 0x77;
fn prog() -> Address { Address::new_from_array([BOOK; 32]) }
fn cp(o: &Owner) -> Owner { Owner { kp: o.kp.insecure_clone(), tok: o.tok, pfl: o.pfl } }
/// The same world once more, with the book program `v`.
fn twin(w: &World, v: usize) -> World {
    let mut s = w.svm.clone();
    s.add_program(prog(), &elf(&file(v))).unwrap();
    World { svm: s, core: w.core, payer: w.payer.insecure_clone(), admin: w.admin.insecure_clone(), mint: w.mint, dex: w.dex, vault: w.vault, markets: w.markets.clone(), portfolios: w.portfolios.clone(), used: vec![], inner: vec![] }
}
fn world() -> World { let mut w = World::new(); w.svm.add_program(prog(), &elf(&file(0))).unwrap(); w }
fn place(w: &World, b: &Amm, slot: u8, r: &Ord8) -> Instruction { let _ = w; own(b, place_data(slot, r)) }
fn own(b: &Amm, data: Vec<u8>) -> Instruction { Instruction { program_id: b.program, accounts: vec![AccountMeta::new(b.context, false), AccountMeta::new_readonly(b.owner.kp.pubkey(), true)], data } }
fn trail(b: &Amm, m: Address, slot: u8) -> Instruction { Instruction { program_id: b.program, accounts: vec![AccountMeta::new(b.context, false), AccountMeta::new_readonly(m, false)], data: vec![5, slot] } }
fn id(w: &World, m: Address) -> u64 { w.of_market(m, "marketId") }
fn mark(w: &World, m: Address) -> u64 { w.of_market(m, "markPrice") }
fn short(e: &str) -> String { let e = e.trim_start_matches("InstructionError("); match e.find("Custom(") { Some(i) => e[i..].split(')').next().unwrap().to_string() + ")", None => e.trim_end_matches(')').split(", ").last().unwrap().to_string() } }
fn say(r: &Sent) -> String { match r { Ok(_) => "ok".into(), Err(e) => short(e) } }
/// What Core has to say in the request: not active, or older than maxStaleness, or no price.
fn is_old(w: &World, m: Address) -> bool { w.of_market(m, "status") != ACTIVE || get_slot(&w.svm) > w.of_market(m, "lastOracleSlot") + w.of_market(m, "maxStaleness") || mark(w, m) == 0 }
fn is_cut(w: &World, m: Address) -> bool { w.of_market(m, "oiLong") != w.of_market(m, "rawBasisLong") || w.of_market(m, "oiShort") != w.of_market(m, "rawBasisShort") }
/// The position in contracts, short is negative, as the audit page counts it.
fn pos(w: &World, o: &Owner, m: Address) -> i128 {
    let (raw, side) = (w.of_position(o, m, "rawBasis") as i128, w.of_position(o, m, "side"));
    if raw == 0 || side == 0 { return 0; }
    let s = ["Long", "Short"][side as usize - 1];
    let (oi, all) = (w.of_market(m, &format!("oi{s}")) as i128, w.of_market(m, &format!("rawBasis{s}")) as i128);
    let c = if all <= oi { raw } else { raw * oi / all };
    if side == 1 { c } else { -c }
}
/// The bytes `oldPrice` of the last request, if the book was asked.
fn told_old(w: &World) -> Option<Vec<u8>> { w.inner.iter().find(|d| d.len() >= 64 && d[0] == 2).map(|d| d[16..].chunks(48).map(|r| r[1]).collect()) }
fn young(w: &mut World, skip: &[Address]) { w.wait(2); for m in w.markets.clone() { if !skip.contains(&m) && w.of_market(m, "status") == ACTIVE { let p = mark(w, m); w.price(m, p); } } }
fn fill1(w: &mut World, b: &Amm, t: &Owner, a: &[Ask]) -> Sent { fill(w, b, t, a) }
fn all_out(w: &mut World, o: &Owner) -> Sent { let x = w.of_portfolio(o.pfl, "capital"); w.withdraw(o, x) }
fn has(w: &World, o: &Owner) -> u64 { token_amount(&w.svm, &o.tok) }

/// Winds down every market, and everybody takes everything out. Returns what stays in the vault.
fn everybody_out(w: &mut World, who: &[&Owner]) -> Result<u64, String> {
    w.wait(100_000);
    for m in w.markets.clone() { if w.of_market(m, "status") == ACTIVE { w.send(w.market_ix(START_WIND_DOWN, m), &[]).map_err(|e| format!("wind down {e}"))?; } }
    for _ in 0..2 { for o in who { let r = w.send(w.whole_portfolio_ix(vec![10], o.pfl), &[]); if r.is_err() { w.send(w.whole_portfolio_ix(vec![12], o.pfl), &[]).map_err(|e| format!("refresh {r:?} and closing {e}"))?; } } }
    for o in who { for m in w.markets_of(o.pfl) { if w.units(o, m) != 0 { w.send(w.clear_ix(m, o.pfl), &[]).map_err(|e| format!("clear {e}"))?; } } }
    for m in w.markets.clone() { if w.of_market(m, "status") == WINDING_DOWN { w.send(w.market_ix(RESOLVE, m), &[]).map_err(|e| format!("resolve {e}"))?; } }
    for o in who { for m in w.markets_of(o.pfl) { w.send(w.claim_ix(m, o.pfl), &[]).map_err(|e| format!("claim {e}"))?; } }
    for o in who { if w.money(o) != w.of_portfolio(o.pfl, "capital") || !w.markets_of(o.pfl).is_empty() { return Err("a lock or a place is left".into()); } if w.money(o) > 0 { all_out(w, o).map_err(|e| format!("withdraw {e}"))?; } }
    w.check();
    let pots: u64 = w.markets.iter().map(|m| ["insurance", "rewardAccrued", "buffer"].iter().map(|p| w.of_market(*m, p)).sum::<u64>()).sum();
    Ok(token_amount(&w.svm, &w.vault) - pots)
}

// ---- 2. #430 ----

/// Every kind of order, every flag, both sides, at a price one slot too old and in a market that winds down. The taker
/// closes a losing position and takes all her money out in the same transaction. Each cell: OLD must do it (control).
#[test]
fn old_price_every_order() {
    let mut w = world();
    let btc = w.market();
    let bob = limit_book(&mut w, prog(), 1_000 * U);
    let ann = w.owner(100 * U); let sam = w.owner(1_000 * U);
    let base = w;
    for long in [true, false] {
        let mut w = twin(&base, 0);
        if long { w.trade(btc, &ann, &bob.owner, 10 * U).unwrap(); } else { w.trade(btc, &bob.owner, &ann, 10 * U).unwrap(); }
        for kind in 0..5u8 { for flags in 0..16u8 { for fired in [false, true] {
            if fired && !(1..=3).contains(&kind) { continue; }
            // Bob's order closes his position. A fired one: a first small fill while the price is young, then the mark goes back
            let mut r = ready(kind, long, flags & !AON | if fired { 0 } else { flags & AON }, PRICE, id(&w, btc), 10 * U);
            if fired { if flags & AON != 0 { continue; } r.rem = 10 * U; }
            let mut two = [twin(&w, 0), twin(&w, 1)];
            for x in &mut two {
                young(x, &[]);
                x.send(place(x, &bob, 3, &r), &[&bob.owner.kp]).unwrap();
                if fired { fill1(x, &bob, &sam, &[if long { sell(btc, U) } else { buy(btc, U) }]).unwrap(); assert_ne!(ord(&x.data(bob.context), 3).flags & 48, 0); }
            }
            for ending in [false, true] {
                let mut res = vec![];
                for x in &two {
                    let mut x = twin(x, res.len());
                    let units = if fired { 9 * U } else { 10 * U };
                    let close = [Ask { only_reduces: true, ..if long { sell(btc, units) } else { buy(btc, units) } }];
                    let last = x.of_market(btc, "lastOracleSlot");
                    let to = last + MAX_STALENESS; let d = to - get_slot(&x.svm); x.wait(d);
                    // at the limit the price is young: both fill
                    let mut y = twin(&x, res.len());
                    if fill1(&mut y, &bob, &ann, &close).is_err() { bad("refused at the limit", format!("{kind} {flags} {long}")); }
                    assert_eq!(told_old(&y), Some(vec![0]));
                    x.wait(1);
                    if ending { x.send(x.market_ix(START_WIND_DOWN, btc), &[]).unwrap(); }
                    let book = x.data(bob.context);
                    let ix = fill_ix(&x, &bob, &ann, &close);
                    // the same transaction takes the money out: all of it, if she is flat
                    let mut ixs = vec![ix]; if !fired { let mut p = x.pay_ix(WITHDRAW, ann.pfl, ann.kp.pubkey(), ann.tok, 100 * U); p.accounts.truncate(7); ixs.push(p); }
                    let sent = x.send_all(&ixs, &[&ann.kp]);
                    let out = has(&x, &ann);
                    if sent.is_err() { assert_eq!(told_old(&x), Some(vec![1])); if x.data(bob.context) != book { bad("the book changed", String::new()); } }
                    // Core alone (Op 11) still lets both out who sign
                    if sent.is_err() { let y = &mut twin(&x, res.len()); let t = if long { y.trade(btc, &bob.owner, &ann, units) } else { y.trade(btc, &ann, &bob.owner, units) }; if t.is_err() { bad("Op 11 refused", say(&t)); } else { count("after the refusal both sign Op 11 and are out"); }
                        let left = everybody_out(&mut twin(&x, res.len()), &[&ann, &bob.owner, &sam]); match left { Ok(n) if n < 10 => count("after the refusal the market ends and everybody takes everything out"), e => bad("not everybody gets out", format!("{e:?}")) } }
                    res.push((say(&sent), out));
                }
                let name = if ending { "winding down" } else { "one slot too old" };
                if res[0].0 != "ok" { bad("control: OLD refuses", format!("{kind} {flags} {long} fired {fired}: {}", res[0].0)); }
                if res[1].0 != "Custom(301)" { bad("NEW does not refuse with 301", format!("{kind} {flags} {long} fired {fired}: {}", res[1].0)); }
                if !fired && (res[0].1, res[1].1) != (100 * U, 0) { bad("money", format!("{res:?}")); }
                count(format!("{name}, {}{}: OLD {}{}, NEW {}", KINDS[kind as usize], if fired { " (fired)" } else { "" }, res[0].0, if fired { "" } else { " and the taker leaves with all her money" }, res[1].0));
            }
        } } }
    }
    finish("old_price_every_order");
}

/// The other shape of #430: a stranger without a position hands contracts of a market that winds down to a resting order,
/// off the mark, and is paid for it.
#[test]
fn winding_down_stranger() {
    let mut w = world(); let btc = w.market();
    let bob = limit_book(&mut w, prog(), 1_000 * U); let cat = w.owner(1_000 * U); let sam = w.owner(1_000 * U);
    w.trade(btc, &bob.owner, &cat, 10 * U).unwrap(); // Bob is long and sells below the mark
    young(&mut w, &[]);
    let r = Ord8 { limit: 96 * U, ..ready(LIMIT, false, 0, PRICE, id(&w, btc), 10 * U) };
    w.send(place(&w, &bob, 0, &r), &[&bob.owner.kp]).unwrap();
    w.wait(MAX_STALENESS + 1); w.send(w.market_ix(START_WIND_DOWN, btc), &[]).unwrap();
    println!();
    for v in 0..2 {
        let mut x = twin(&w, v);
        let before = [x.money(&sam), x.money(&bob.owner)];
        let r = fill1(&mut x, &bob, &sam, &[buy(btc, 10 * U)]);
        println!("A winding_down_stranger | {}: {} | stranger {:+} dollars, owner of the order {:+}", ["OLD", "NEW"][v], say(&r), (x.money(&sam) as i64 - before[0] as i64) / U as i64, (x.money(&bob.owner) as i64 - before[1] as i64) / U as i64);
        assert_eq!(say(&r), ["ok", "Custom(301)"][v]);
        assert!(everybody_out(&mut x, &[&sam, &cat, &bob.owner]).unwrap() < 10);
    }
}

/// The boundary for other limits, on every slot around it: the book, the trailing crank, the withdrawal, the wind-down.
#[test]
fn the_boundary() {
    println!();
    for stale in [1u64, 2, 50, 200] {
        let mut w = world(); let btc = w.market_with(&Terms { max_staleness: stale, ..w.terms() });
        let bob = limit_book(&mut w, prog(), 1_000 * U); let ann = w.owner(100 * U);
        // everything within the slot of one price
        w.wait(1); w.price(btc, PRICE);
        w.trade(btc, &ann, &bob.owner, U).unwrap();
        w.send(place(&w, &bob, 0, &ready(LIMIT, true, 0, PRICE, id(&w, btc), U)), &[&bob.owner.kp]).unwrap();
        w.send(place(&w, &bob, 1, &Ord8 { trig: 101 * U, ..ready(TRAILING, true, 0, PRICE, id(&w, btc), U) }), &[&bob.owner.kp]).unwrap();
        for late in [stale - 1, stale, stale + 1, stale + 2] { for v in 0..2 {
            let mut x = twin(&w, v); x.wait(late);
            let q = say(&fill1(&mut twin(&x, v), &bob, &ann, &[sell(btc, U)])); let c = say(&x.send(trail(&bob, btc, 1), &[]));
            let mut y = twin(&x, v); let out = say(&y.withdraw(&ann, 1)); let e = say(&y.send(y.market_ix(START_WIND_DOWN, btc), &[]));
            println!("A the_boundary | maxStaleness {stale}, price {late} slots old | {} | quote {q} | trailing crank {c} | withdraw {out} | wind down {e}", ["OLD", "NEW"][v]);
            let ok = late <= stale; assert_eq!(q == "ok", ok || v == 0); assert_eq!(c == "ok", ok); assert_eq!(e == "ok", !ok); assert_eq!(out == "ok", ok);
        } }
    }
}

/// Two to eight markets in one call, one of them old, in every place. Everybody closes at the mark.
#[test]
fn one_old_among_many() {
    let mut w = world();
    let ms: Vec<Address> = (0..8).map(|_| w.market()).collect();
    let bob = limit_book(&mut w, prog(), 5_000 * U); let ann = w.owner(1_000 * U);
    for (i, m) in ms.iter().enumerate() {
        if i % 2 == 0 { w.trade(*m, &ann, &bob.owner, U).unwrap(); } else { w.trade(*m, &bob.owner, &ann, U).unwrap(); }
        w.send(place(&w, &bob, i as u8, &ready(i as u8 % 5, i % 2 == 0, 0, PRICE, id(&w, *m), U)), &[&bob.owner.kp]).unwrap();
    }
    for old in 0..8 {
        let mut x = twin(&w, 0); for _ in 0..30 { young(&mut x, &[ms[old]]); }
        assert!((0..8).all(|i| is_old(&x, ms[i]) == (i == old)));
        for n in 2..=8usize { for first in 0..=8 - n {
            let asks: Vec<Ask> = (first..first + n).map(|i| if i % 2 == 0 { sell(ms[i], U) } else { buy(ms[i], U) }).collect();
            let inside = (first..first + n).contains(&old);
            let mut two = [twin(&x, 0), twin(&x, 1)];
            let r: Vec<String> = two.iter_mut().map(|y| say(&fill1(y, &bob, &ann, &asks))).collect();
            if r[0] != "ok" || r[1] != if inside { "Custom(301)" } else { "ok" } { bad("many", format!("{old} {first} {n} {r:?}")); }
            if inside {
                let t = told_old(&two[1]).unwrap(); assert_eq!(t.iter().map(|x| *x as usize).sum::<usize>(), 1); assert_eq!(t[old - first], 1);
                if two[1].data(bob.context) != x.data(bob.context) { bad("the young market's order was used up", String::new()); }
                // without the old one it goes through
                let rest: Vec<Ask> = asks.iter().copied().filter(|a| a.mkt != ms[old]).collect();
                if fill1(&mut two[1], &bob, &ann, &rest).is_err() { bad("the young ones alone are refused", String::new()); } else { count("NEW: the call without the old market goes through"); }
            }
            count(format!("{} market of the call is old: OLD {}, NEW {}", if inside { "one" } else { "no" }, r[0], r[1]));
        } }
    }
    finish("one_old_among_many");
}

// ---- 3. another way round ----

/// Calls of the book that do not come from Core, with a request that says the price is young while it is old. And the
/// marks that an order keeps (fired, watermark, last fill), after everything that is refused at an old price.
#[test]
fn not_from_core() {
    let mut w = world(); let btc = w.market();
    let fwd = Address::new_unique(); w.svm.add_program(fwd, &elf("fwd.so")).unwrap();
    let bob = limit_book(&mut w, prog(), 1_000 * U); let ann = w.owner(100 * U);
    w.trade(btc, &ann, &bob.owner, 5 * U).unwrap();
    let i = id(&w, btc);
    for (s, k) in [(0, LIMIT), (1, STOP), (2, TAKE), (4, TWAP)] { w.send(place(&w, &bob, s, &Ord8 { rem: 2 * U, ..ready(k, true, 0, PRICE, i, U) }), &[&bob.owner.kp]).unwrap(); }
    w.send(place(&w, &bob, 3, &Ord8 { trig: 105 * U, ..ready(TRAILING, true, 0, PRICE, i, U) }), &[&bob.owner.kp]).unwrap();
    println!();
    for v in 0..2 { for late in [0, MAX_STALENESS + 1] {
        let mut x = twin(&w, v); young(&mut x, &[]); x.wait(late);
        let book = x.data(bob.context);
        let lie = request(wd(&book, 8) + 1, &[Row { buys: 0, old: 0, cut: 0, side: 2, pad: 0, market: i, qty: U, mark: PRICE, band: 500, held: 5 * U }]);
        let (n, r) = (|k, w| if w { AccountMeta::new(k, false) } else { AccountMeta::new_readonly(k, false) }, |a: bool| a);
        let direct = Instruction { program_id: prog(), accounts: vec![n(bob.context, true), n(bob.owner.pfl, false), n(SYSIX, false)], data: lie.clone() };
        // the stand-in: first with Core's account list, so that the book finds everything in its place
        let mut fake = vec![23u8, 3, 5, 1, 3, 0, 6, 0]; fake.resize(20, 0); fake.extend(&lie);
        let fake = Instruction { program_id: fwd, accounts: vec![n(x.dex, false), n(ann.pfl, true), n(ann.kp.pubkey(), false), n(bob.owner.pfl, false), n(prog(), false), n(bob.context, true), n(SYSIX, false), n(btc, true)], data: fake };
        // Core's own trade, but called by another program
        let real = fill_ix(&x, &bob, &ann, &[sell(btc, U)]);
        let mut a = real.accounts.clone(); a.insert(4, n(x.core, false)); let mut d = vec![23u8, 8]; for (j, f) in [(0, 0), (1, 1), (2, 2), (3, 1), (5, 0), (6, 1), (7, 0), (8, 1)] { d.extend([j, f]); } d.resize(20, 0); d.extend(&real.data);
        let inside = Instruction { program_id: fwd, accounts: a, data: d };
        let mut tries: Vec<(&str, Vec<Instruction>)> = vec![("the book called at top level", vec![direct.clone()]), ("another program in Core's place", vec![fake]), ("Core's trade called by another program", vec![inside])];
        if late == 0 { tries.push(("a direct call next to a real trade", vec![real.clone(), direct.clone()])); tries.push(("a direct call before a real trade", vec![direct.clone(), real.clone()])); }
        if late != 0 { tries.push(("trailing crank", vec![trail(&bob, btc, 3)])); if v == 1 { tries.push(("a real trade", vec![real.clone()])); tries.push(("trailing crank, then a real trade", vec![trail(&bob, btc, 3), real])); } }
        for (what, ixs) in tries {
            let s = x.send_all(&ixs, &if ixs.iter().any(|i| i.accounts.iter().any(|a| a.is_signer)) { vec![&ann.kp] } else { vec![] });
            println!("A not_from_core | {} | price {} | {what}: {}", ["OLD", "NEW"][v], if r(late == 0) { "young" } else { "old" }, say(&s));
            assert!(s.is_err() && x.data(bob.context) == book, "{what}");
        }
    } }
}

/// Core refuses after the book has answered, for a reason of its own: the order is not used up.
#[test]
fn not_used_up_without_a_trade() {
    let mut w = world(); let (btc, eth) = (w.market(), w.market());
    let bob = limit_book(&mut w, prog(), 1_000 * U); let poor = limit_book(&mut w, prog(), 20 * U); let ann = w.owner(100 * U); let cat = w.owner(1_000 * U); let tiny = w.owner(U);
    w.trade(btc, &ann, &bob.owner, 2 * U).unwrap();
    for b in [&bob, &poor] { for k in 0..5u8 { w.send(place(&w, b, k, &ready(k, true, 0, PRICE, id(&w, btc), 5 * U)), &[&b.owner.kp]).unwrap(); } }
    println!();
    for v in 0..2 { for k in 0..5u8 {
        let mut x = twin(&w, v); for j in 0..5 { if j != k { for b in [&bob, &poor] { x.send(own(b, vec![3, j]), &[&b.owner.kp]).unwrap(); } } }
        let full = |a: Ask| Ask { units: 5 * U, ..a };
        for (what, b, t, a) in [("worse than the taker's limit", &bob, &cat, Ask { limit: PRICE + 1, ..full(sell(btc, U)) }), ("only reduce, and it would open", &bob, &ann, Ask { only_reduces: true, ..full(sell(btc, U)) }), ("the taker has no margin", &bob, &tiny, full(sell(btc, U))), ("the maker has no margin", &poor, &cat, full(sell(btc, U)))] {
            let book = x.data(b.context); let r = fill1(&mut x, b, t, &[a]);
            assert!(r.is_err() && !x.inner.is_empty() && x.data(b.context) == book, "{what}");
            println!("A not_used_up | {} | {} | {what}: {}, the book was asked, its bytes stay", ["OLD", "NEW"][v], KINDS[k as usize], say(&r));
        }
        let book = x.data(bob.context); let r = fill1(&mut x, &bob, &cat, &[full(sell(btc, U)), sell(eth, U)]); assert!(r.is_err() && x.data(bob.context) == book);
    } }
}

// ---- 3b. the price comes back in the same transaction ----
struct Feed { prog: Address, key: Address, auth: Address, base: Address, from: Address }
fn feed(price: u64, slot: u64) -> Account { let mut d = vec![0u8; 32]; d[..4].copy_from_slice(b"FEED"); sw(&mut d, 8, price); sw(&mut d, 24, slot); Account { lamports: 10_000_000, data: d, owner: Address::new_from_array([0xFE; 32]), executable: false, rent_epoch: 0 } }
fn show(w: &mut World, f: &Feed, price: u64) { let s = get_slot(&w.svm); w.svm.set_account(f.base, feed(price, s)).unwrap(); }
/// The two calls of the real oracle adapter that anybody can send.
fn cranks(w: &World, f: &Feed, m: Address) -> Vec<Instruction> {
    let r = AccountMeta::new_readonly;
    vec![Instruction { program_id: f.prog, accounts: vec![AccountMeta::new(f.key, false), r(f.base, false)], data: vec![2, 0] },
        Instruction { program_id: f.prog, accounts: vec![r(f.key, false), AccountMeta::new(m, false), r(f.auth, false), r(w.core, false)], data: vec![1] }]
}
fn fed_market(w: &mut World, t: &Terms) -> (Address, Feed) {
    let prog = Address::new_unique(); w.svm.add_program(prog, &elf("oracle_adapter.so")).unwrap();
    let k = create_prog_acc_kp(&mut w.svm, &prog, 472); let base = Address::new_unique();
    let auth = Address::find_program_address(&[b"orac", k.pubkey().as_ref()], &prog).0;
    let (core, dex, mint) = (w.core, w.dex, w.mint); let payer = w.payer.insecure_clone();
    let m = market_without_price(&mut w.svm, &payer, core, dex, mint, auth, t); w.markets.push(m);
    let f = Feed { prog, key: k.pubkey(), auth, base, from: core }; let _ = f.from;
    show(w, &f, PRICE);
    let mut d = vec![0u8; 109]; sw(&mut d, 4, 60); sw(&mut d, 12, 100);
    let r = AccountMeta::new_readonly;
    w.send(Instruction { program_id: prog, accounts: vec![AccountMeta::new(f.key, true), r(auth, false), r(core, false), r(m, false), r(base, false)], data: d }, &[&k]).unwrap();
    w.wait(1); show(w, &f, PRICE); let c = cranks(w, &f, m); w.send_all(&c, &[]).unwrap();
    (m, f)
}
/// Ann is long 10 at $100 with $100. The feed is silent, then it shows $50. In one transaction she cranks once, closes
/// against Bob's resting order and takes her money out. And the same without any silence.
#[test]
fn back_in_the_same_transaction() {
    let mut w = world(); let t = w.terms(); let (btc, f) = fed_market(&mut w, &t);
    let bob = limit_book(&mut w, prog(), 1_000 * U); let ann = w.owner(100 * U);
    w.trade(btc, &ann, &bob.owner, 10 * U).unwrap();
    println!();
    let orders: Vec<(&str, Ord8)> = vec![("limit at $100", ready(LIMIT, true, 0, PRICE, id(&w, btc), 10 * U)), ("limit at $100, post only", ready(LIMIT, true, POST, PRICE, id(&w, btc), 10 * U)), ("limit at $100, better price", ready(LIMIT, true, BETTER, PRICE, id(&w, btc), 10 * U)),
        ("stop buy, trigger $98", Ord8 { trig: 98 * U, ..ready(STOP, true, 0, PRICE, id(&w, btc), 10 * U) }), ("take-profit buy, trigger $99.50", Ord8 { trig: 99_500_000, ..ready(TAKE, true, 0, PRICE, id(&w, btc), 10 * U) }), ("trailing buy, low $98", Ord8 { trig: 98 * U, ..ready(TRAILING, true, 0, PRICE, id(&w, btc), 10 * U) }), ("TWAP", ready(TWAP, true, 0, PRICE, id(&w, btc), 10 * U)), ("limit at $60", Ord8 { limit: 60 * U, ..ready(LIMIT, true, 0, PRICE, id(&w, btc), 10 * U) })];
    for (what, r) in &orders { for silent in [MAX_STALENESS + 1, 2] { for v in 0..2 {
        let mut x = twin(&w, v); x.wait(1); show(&mut x, &f, PRICE); let c = cranks(&x, &f, btc); x.send_all(&c, &[]).unwrap();
        x.send(place(&x, &bob, 0, r), &[&bob.owner.kp]).unwrap();
        x.wait(silent); show(&mut x, &f, 50 * U);
        let alone = say(&fill1(&mut twin(&x, v), &bob, &ann, &[sell(btc, 10 * U)]));
        let mut ixs = cranks(&x, &f, btc); ixs.push(x.whole_portfolio_ix(vec![10], bob.owner.pfl)); ixs.push(fill_ix(&x, &bob, &ann, &[sell(btc, 10 * U)]));
        let s = x.send_all(&ixs, &[&ann.kp]);
        let line = match &s { Ok(_) => { x.refresh(bob.owner.pfl); let _ = all_out(&mut x, &ann); x.check(); assert!(everybody_out(&mut twin(&x, v), &[&ann, &bob.owner]).unwrap() < 10); format!("filled at {:.4} with the mark at {:.4}; she leaves with ${:.2}, Bob has ${:.2}", wd(&x.data(bob.context), 16) as f64 / 1e6, mark(&x, btc) as f64 / 1e6, has(&x, &ann) as f64 / 1e6, x.money(&bob.owner) as f64 / 1e6) } Err(e) => short(e) };
        println!("A back_in_the_same_tx | {what} | price {silent} slots old of {MAX_STALENESS} | {} | the trade alone: {alone} | with one crank of the adapter and a refresh of Bob before it, by herself: {line}", ["OLD", "NEW"][v]);
    } } }
    // the same against the other matcher, PropAmm (no limit book here)
    { let mut w = world(); let t = w.terms(); let (btc, f) = fed_market(&mut w, &t); let amm = prop_amm(&mut w, 1_000 * U, &[btc]); let ann = w.owner(100 * U);
      w.trade(btc, &ann, &amm.owner, 10 * U).unwrap();
      for silent in [MAX_STALENESS + 1, 2] { let mut x = twin(&w, 1); x.wait(1); show(&mut x, &f, PRICE); let c = cranks(&x, &f, btc); x.send_all(&c, &[]).unwrap(); x.wait(silent); show(&mut x, &f, 50 * U);
        let alone = say(&fill1(&mut twin(&x, 1), &amm, &ann, &[sell(btc, 10 * U)]));
        let mut ixs = cranks(&x, &f, btc); ixs.push(x.whole_portfolio_ix(vec![10], amm.owner.pfl)); ixs.push(fill_ix(&x, &amm, &ann, &[sell(btc, 10 * U)])); let r = say(&x.send_all(&ixs, &[&ann.kp])); if r == "ok" { x.refresh(amm.owner.pfl); all_out(&mut x, &ann).unwrap(); x.check(); }
        println!("A back_in_the_same_tx | PropAmm instead of a book | price {silent} slots old of {MAX_STALENESS} | the trade alone: {alone} | after one crank: {r}, she leaves with ${:.2}, the maker has ${:.2}", has(&x, &ann) as f64 / 1e6, x.money(&amm.owner) as f64 / 1e6); } }
    // how it would have gone if nobody had filled her: the mark walks down to $50
    let mut x = twin(&w, 1); let mut n = 0; while mark(&x, btc) != 50 * U { x.wait(2); show(&mut x, &f, 50 * U); let c = cranks(&x, &f, btc); x.send_all(&c, &[]).unwrap(); n += 1; if x.of_portfolio(ann.pfl, "capital") > 0 && x.send(x.whole_portfolio_ix(vec![10], ann.pfl), &[]).is_err() { break; } }
    println!("A back_in_the_same_tx | nobody fills her: after {n} cranks (one every two slots) the mark is at {:.4} and her $100 are gone", mark(&x, btc) as f64 / 1e6);
    // the price key instead of the adapter
    for v in 0..2 { let mut w = world(); let btc = w.market(); let bob = limit_book(&mut w, prog(), 1_000 * U); let ann = w.owner(100 * U); w.trade(btc, &ann, &bob.owner, U).unwrap(); let mut x = twin(&w, v); x.send(place(&x, &bob, 0, &ready(LIMIT, true, 0, PRICE, id(&x, btc), U)), &[&bob.owner.kp]).unwrap(); x.wait(MAX_STALENESS + 1); let a = x.admin.insecure_clone();
        let ixs = [ix_update_oracle(x.core, btc, a.pubkey(), PRICE, 0, 0), fill_ix(&x, &bob, &ann, &[sell(btc, U)])]; let r = x.send_all(&ixs, &[&a, &ann.kp]); println!("A back_in_the_same_tx | the price key's update and the trade in one transaction | {} | {}", ["OLD", "NEW"][v], say(&r)); assert!(r.is_ok()); }
}

// ---- 4. a side that was cut ----

/// A market whose short side was cut (or the long one): the loser's position of `x` of `total` was closed as broke.
/// Returns the world, the market, and Bob with a book on the cut side.
fn cut_world(x: u64, bobs: u64, others: u64, bob_long: bool, price: u64) -> Option<(World, Address, Amm, Owner, Vec<Owner>)> {
    let mut w = world(); let btc = w.market_with(&Terms { im_bps: 1_050, ..w.terms() });
    if price != PRICE { w.wait(1); w.price(btc, price); }
    let worth = |c: u64| (c as u128 * price as u128 / U as u128) as u64;
    w.donate(DEPOSIT_BUFFER, btc, worth(x) + U);
    let ann = w.owner((worth(x) as u128 * 115 / 1000) as u64 + 3); let bob = limit_book(&mut w, prog(), 4 * worth(bobs) + U); let (cat, dan) = (w.owner(4 * worth(x + bobs + others) + U), w.owner(4 * worth(x + bobs + others) + U));
    let tr = |w: &mut World, a: &Owner, b: &Owner, n: u64| if n > 0 { if bob_long { w.trade(btc, b, a, n).unwrap(); } else { w.trade(btc, a, b, n).unwrap(); } };
    // the winners' side: Bob and Dan. The losers' side: Ann, who breaks, and Cat
    let to_bob = x.min(bobs); tr(&mut w, &ann, &bob.owner, to_bob); tr(&mut w, &ann, &dan, x - to_bob); tr(&mut w, &cat, &bob.owner, bobs - to_bob); tr(&mut w, &cat, &dan, others);
    let goal = if bob_long { price / 100 * 113 } else { price / 100 * 87 };
    w.prices_without_keeper(&[(btc, goal)]);
    if w.send(w.whole_portfolio_ix(vec![12], ann.pfl), &[]).is_err() || w.of_market(btc, "status") != ACTIVE || !is_cut(&w, btc) { return None; }
    w.keeper();
    Some((w, btc, bob, cat, vec![ann, dan]))
}
/// Random cuts, then every order kind with random flags and sizes on the cut side. How far is the position from the
/// quoted quantity? Does "only reduce" hold? What does the fill cost?
#[test]
fn cut_sides() {
    let n = env("L_N", 40);
    threads(|seed| { let mut g = G(seed * 31); for c in 0..n {
        let bobs = g.of(&[1, 7, 1_000, 333_333, U, 3 * U + 1, 10 * U]); let x = g.of(&[1, 1_000, U / 3, U, 4 * U, 9 * U, 100 * U, 5_000 * U]); let others = g.of(&[0, 1, 5, U / 7, 3 * U]);
        let long = g.p(50); let price = g.of(&[PRICE, PRICE, U / 100, 100_000 * U]);
        if (bobs + x + others) as u128 * price as u128 / (U as u128) > 9_000_000 * U as u128 { continue; }
        let Some((w, btc, bob, cat, rest)) = cut_world(x, bobs, others, long, price) else { count(format!("no cut came out at price {price}")); continue };
        let (raw, oi) = if long { (w.of_market(btc, "rawBasisLong"), w.of_market(btc, "oiLong")) } else { (w.of_market(btc, "rawBasisShort"), w.of_market(btc, "oiShort")) };
        let left = if raw == 0 { 100.0 } else { 100.0 * oi as f64 / raw as f64 };
        count(format!("cut worlds, contracts left of the units: {}", if oi == 0 { "none" } else if left < 1.0 { "under 1%" } else if left < 50.0 { "1 to 50%" } else { "50 to 100%" }));
        let sam = &cat;
        for _ in 0..30 {
            let mut r = near(&mut g, mark(&w, btc), id(&w, btc), get_slot(&w.svm)); r.exp = 0;
            if g.p(60) { r = ready(r.kind, g.p(50), r.flags, mark(&w, btc), r.market, 1); }
            let had = pos(&w, &bob.owner, btc); let units = w.units(&bob.owner, btc);
            r.rem = g.of(&[1, 2, 1_000, units, had.unsigned_abs() as u64, had.unsigned_abs() as u64 + 1, U, 20 * U]).max(1); if r.kind == TWAP { r.trig = r.rem; }
            if g.p(40) { r.flags |= REDUCE; r.buys = (had < 0) as u8; }
            let ask = Ask { units: g.of(&[1, r.rem, r.rem, 40 * U]), limit: if r.buys != 0 { 1 } else { u64::MAX }, ..if r.buys != 0 { sell(btc, 1) } else { buy(btc, 1) } };
            let mut two = [twin(&w, 0), twin(&w, 1)]; let mut out = vec![];
            for y in &mut two { if y.send(place(y, &bob, 0, &r), &[&bob.owner.kp]).is_err() { break; } out.push(say(&fill1(y, &bob, sam, &[ask]))); }
            if out.len() < 2 { continue; }
            if out[0] != out[1] || out[1] == "ok" && (as_new(&two[0].data(bob.context)) != two[1].data(bob.context) || two[0].data(bob.owner.pfl) != two[1].data(bob.owner.pfl) || two[0].data(btc) != two[1].data(btc)) { bad("cut: OLD and NEW differ", format!("{out:?}")); }
            let flags = format!("{}{}", if r.flags & REDUCE != 0 { ", only reduce" } else { "" }, if r.flags & AON != 0 { ", all or nothing" } else { "" });
            if out[1] == "ArithmeticOverflow" && oi != 0 { count("overflow although the side has contracts"); }
            if out[1] != "ok" { count(format!("a fill in a cut market{flags}: {}", out[1])); continue; }
            let y = &mut two[1]; let b = y.data(bob.context); let (p, q) = (wd(&b, 16), wd(&b, 24) as i128);
            let sign = if r.buys != 0 { 1 } else { -1 };
            let off = [pos(y, &bob.owner, btc) - had - sign * q, pos(y, sam, btc) - pos(&w, sam, btc) + sign * q];
            count(format!("a fill in a cut market{flags}: ok, maker {:+}, taker {:+} smallest units off", off[0], off[1]));
            if off.iter().any(|o| o.abs() > 1) { bad("more than one unit off", format!("seed {seed} world {c} {off:?}")); }
            if r.flags & REDUCE != 0 && (pos(y, &bob.owner, btc) * had < 0 || q > had.abs()) { bad("only reduce turned the position", format!("{had} {q}")); }
            if r.limit != 0 && if r.buys != 0 { p > r.limit } else { p < r.limit } { bad("worse than the limit", format!("{p} {r:?}")); }
            // money: exactly the difference to the mark, apart from rounding
            let m = mark(&w, btc) as i128; y.check(); y.keeper_if(); let cost = y.money(&bob.owner) as i128 - w.money(&bob.owner) as i128; let want = sign * (m - p as i128) * q / 1_000_000;
            if (cost - want).abs() > 2 { bad("the maker's money", format!("seed {seed} world {c}: {cost} instead of {want}")); } else { count(format!("the maker's money after a fill in a cut market: {:+} millionths from the exact amount", cost - want)); }
        }
        // AON with only reduce, sized to the units he bought, and to the contracts he has
        let had = pos(&w, &bob.owner, btc).unsigned_abs() as u64;
        if had > 0 { for (what, q) in [("what he opened", w.units(&bob.owner, btc)), ("what he has now", had)] { for v in 0..2 { let mut y = twin(&w, v); y.send(place(&y, &bob, 0, &ready(LIMIT, !long, AON | REDUCE, mark(&w, btc), id(&w, btc), q)), &[&bob.owner.kp]).unwrap(); let r = say(&fill1(&mut y, &bob, sam, &[Ask { limit: if long { u64::MAX } else { 1 }, ..if long { buy(btc, 50 * U) } else { sell(btc, 50 * U) } }])); count(format!("{}: all or nothing and only reduce, for {what}: {r}", ["OLD", "NEW"][v])); } } }
        // one order eaten in smallest pieces
        if had > 60 && c % 4 == 0 { for v in 0..2 { let mut y = twin(&w, v); y.send(place(&y, &bob, 0, &ready(LIMIT, !long, 0, mark(&w, btc), id(&w, btc), 50)), &[&bob.owner.kp]).unwrap(); let mut worst = 0; for _ in 0..50 { if fill1(&mut y, &bob, sam, &[Ask { limit: if long { u64::MAX } else { 1 }, ..if long { buy(btc, 1) } else { sell(btc, 1) } }]).is_err() { break; } worst += 1; } let d = pos(&y, &bob.owner, btc).abs() - had as i128 + worst; count(format!("{}: 50 fills of one smallest unit ({worst} done): the maker's position is {d:+} units from the quoted sum", ["OLD", "NEW"][v])); y.check(); } }
        let who: Vec<&Owner> = vec![&bob.owner, &cat, &rest[0], &rest[1]];
        // the same with Core alone: Bob opens one unit more on his side, both sign
        if oi == 0 && raw != 0 { let mut y = twin(&w, 1); let r = if long { y.trade(btc, &bob.owner, &cat, 1) } else { y.trade(btc, &cat, &bob.owner, 1) }; count(format!("no contracts left on the side, both sign Op 11 to open there: {}", say(&r))); }
        match everybody_out(&mut twin(&w, 1), &who) { Ok(l) => { count("everybody gets out of the cut market"); if l > 100 { count(format!("left in the vault: {l}")); } } Err(e) => bad("stuck", e) }
    } });
    finish("cut_sides");
}

// ---- 6. after the refusal ----
/// The price comes back, or never does. OLD orders and NEW ones.
#[test]
fn after_the_refusal() {
    println!();
    for v in 0..2 { for back in [Some(PRICE), Some(97 * U), Some(103 * U), None] {
        let mut w = world(); let btc = w.market(); let bob = limit_book(&mut w, prog(), 1_000 * U); let ann = w.owner(100 * U); let cat = w.owner(500 * U); w.trade(btc, &ann, &bob.owner, 5 * U).unwrap(); w.trade(btc, &cat, &bob.owner, 5 * U).unwrap();
        w = twin(&w, v); w.send(place(&w, &bob, 0, &ready(TWAP, true, 0, PRICE, id(&w, btc), 5 * U)), &[&bob.owner.kp]).unwrap();
        w.wait(MAX_STALENESS + 1);
        let r = say(&fill1(&mut twin(&w, v), &bob, &ann, &[sell(btc, 5 * U)]));
        let bobs = { let mut y = twin(&w, v); say(&y.send(own(&bob, vec![4]), &[&bob.owner.kp])) };
        let then = match back { Some(p) => { w.prices(&[(btc, p)]); let r = say(&fill1(&mut w, &bob, &ann, &[sell(btc, 5 * U)])); assert_eq!(r, "ok"); assert_eq!(w.markets_of(ann.pfl).len(), 0); format!("the price comes back at {}: the same order fills, {r}", p / U) } None => "the price never comes back".into() };
        let left = everybody_out(&mut w, &[&ann, &bob.owner, &cat]).unwrap();
        println!("A after_the_refusal | {} | trade at the old price: {r} | the owner cancels at an old price: {bobs} | {then} | the end: Ann ${:.2}, Bob ${:.2}, Cat ${:.2}, left in the vault {left} millionths", ["OLD", "NEW"][v], has(&w, &ann) as f64 / 1e6, has(&w, &bob.owner) as f64 / 1e6, has(&w, &cat) as f64 / 1e6);
        assert_eq!(bobs, "ok"); assert!(left < 10);
    } }
}

// ---- compute units ----
/// The units of the book's own part, from the log.
fn book_units(w: &mut World, ix: Instruction, who: &[&Keypair]) -> (u64, u64) {
    w.svm.expire_blockhash(); let mut all = vec![&w.payer]; all.extend(who);
    let tx = Transaction::new(&all, Message::new(&[ix], Some(&w.payer.pubkey())), w.svm.latest_blockhash());
    let m = w.svm.send_transaction(tx).unwrap(); let key = format!("Program {} consumed ", prog());
    (m.logs.iter().find_map(|l| l.strip_prefix(&key).map(|x| x.split(' ').next().unwrap().parse().unwrap())).unwrap(), m.compute_units_consumed)
}
#[test]
fn units() {
    let mut w = world(); let ms: Vec<Address> = (0..8).map(|_| w.market()).collect(); let bob = limit_book(&mut w, prog(), 50_000 * U); let ann = w.owner(50_000 * U); let btc = ms[0];
    println!();
    let mut row = |what: String, orders: Vec<Ord8>, asks: Vec<Ask>| { let r: Vec<(u64, u64)> = (0..2).map(|v| { let mut x = twin(&w, v); for (s, o) in orders.iter().enumerate() { x.send(place(&x, &bob, s as u8, o), &[&bob.owner.kp]).unwrap(); } let ix = fill_ix(&x, &bob, &ann, &asks); book_units(&mut x, ix, &[&ann.kp]) }).collect(); println!("A units | {what} | the book: OLD {} NEW {} ({:+}) | whole trade: OLD {} NEW {}", r[0].0, r[1].0, r[1].0 as i64 - r[0].0 as i64, r[0].1, r[1].1); };
    let one = |k: u8| ready(k, true, 0, PRICE, id(&w, btc), U);
    for k in 0..5u8 { row(format!("one {} order, one market", KINDS[k as usize]), vec![one(k)], vec![sell(btc, U)]); }
    row("one limit order with all four flags off, seven empty places".into(), vec![one(LIMIT)], vec![sell(btc, U)]);
    row("eight limit orders, one market".into(), vec![one(LIMIT); 8], vec![sell(btc, U)]);
    row("eight stop orders, one market".into(), vec![one(STOP); 8], vec![sell(btc, U)]);
    row("eight trailing orders, one market".into(), vec![one(TRAILING); 8], vec![sell(btc, U)]);
    row("eight limit orders for eight markets, eight markets".into(), ms.iter().map(|m| ready(LIMIT, true, 0, PRICE, id(&w, *m), U)).collect(), ms.iter().map(|m| sell(*m, U)).collect());
}

// ---- 1. histories ----
/// Two worlds, OLD and NEW, three markets, two books, three takers. Random orders of every kind, trades through the
/// books (one to three markets), trades that both sign, prices, silence, refreshes, liquidations, withdrawals. After
/// every call the results and all accounts are compared. Where the two may differ (an old price; a cut market with the
/// old flag) the relation is checked, and OLD goes on from NEW's state. At the end everybody gets out.
#[test]
fn histories() {
    let (n, steps) = (env("L_N", 10), env("L_STEPS", 300));
    threads(|seed| for h in 0..n { history(G(seed * 104_729 + h), steps, &format!("seed {seed} history {h}")); });
    finish("histories");
}
fn everything(w: &World, books: &[&Amm], who: &[&Owner]) -> Vec<(Address, Vec<u8>)> {
    let mut v = vec![w.dex, w.vault]; v.extend(&w.markets); v.extend(&w.portfolios); v.extend(who.iter().map(|o| o.tok)); v.extend(books.iter().map(|b| b.context));
    v.into_iter().map(|a| (a, w.data(a))).collect()
}
fn history(mut g: G, steps: u64, name: &str) {
    let mut w = world();
    let ms: Vec<Address> = (0..3).map(|_| { let t = Terms { im_bps: g.of(&[1_000, 1_050]), trade_fee_bps: g.of(&[0, 0, 10]), ..w.terms() }; let m = w.market_with(&t); w.donate(DEPOSIT_BUFFER, m, 2_000 * U); w.donate(DEPOSIT_INSURANCE, m, 500 * U); m }).collect();
    let m1 = g.of(&[20u64, 60, 200, 1_000]); let books = [limit_book(&mut w, prog(), 1_000 * U), limit_book(&mut w, prog(), m1 * U)];
    let m2 = g.of(&[15u64, 40, 100]); let takers = [w.owner(1_000 * U), w.owner(100 * U), w.owner(m2 * U)];
    let bs: Vec<&Amm> = books.iter().collect(); let who: Vec<&Owner> = books.iter().map(|b| &b.owner).chain(takers.iter()).collect();
    let mut two = [twin(&w, 0), twin(&w, 1)];
    let mut drift = [0i64; 3]; let mut silent = [0u64; 3];
    // half of the histories: a taker with little margin and the price against him, so that a side gets cut
    if g.p(50) { let up = g.p(50); drift[0] = if up { 70 } else { -70 }; let u = m2 * U / 100 * 9; let (t, o) = (&takers[2], &books[0].owner); for x in &mut two { young(x, &[]); let r = if up { x.trade(ms[0], o, t, u) } else { x.trade(ms[0], t, o, u) }; r.unwrap(); let v = 2 * U; if up { x.trade(ms[0], o, &takers[0], v).unwrap(); } else { x.trade(ms[0], &takers[0], o, v).unwrap(); } } }
    for s in 0..steps {
        let now = get_slot(&two[1].svm);
        let k = g.n(3) as usize; let m = ms[k];
        let (mk, idm) = (mark(&two[1], m), id(&two[1], m));
        let b = &books[g.n(2) as usize]; let t = &takers[g.n(3) as usize];
        let mut signer: Vec<&Keypair> = vec![];
        let (what, ixs): (&str, Vec<Instruction>) = match g.n(100) {
            0..=21 => { let mut r = near(&mut g, mk, idm, now); r.exp = if r.exp == 0 { 0 } else { now + g.n(120) }; r.rem = g.of(&[1, 1_000, 333_333, U, 2 * U, 5 * U]); if r.kind == TWAP { r.trig = (r.rem / g.of(&[1, 2, 3])).max(1); }
                if g.p(12) { r.flags |= 16; } if g.p(2) { r.flags |= 0xE0; }
                let d = two[1].data(b.context); let free: Vec<u8> = (0..8).filter(|i| ord(&d, *i).on != 0 && ord(&d, *i).link == NO && ord(&d, *i).market == idm).map(|i| i as u8).collect();
                if g.p(35) && !free.is_empty() { r.link = g.of(&free); }
                signer.push(&b.owner.kp); let slot = g.n(8) as u8; ("place", vec![place(&w, b, slot, &r)]) }
            22..=23 => { signer.push(&b.owner.kp); ("cancel", vec![own(b, vec![3, g.n(8) as u8])]) }
            24..=29 => { let d = two[1].data(b.context); let tr: Vec<usize> = (0..8).filter(|i| ord(&d, *i).on != 0 && ord(&d, *i).kind == TRAILING).collect(); if tr.is_empty() { continue; } let i = g.of(&tr); let m = ms.iter().copied().find(|m| id(&two[1], *m) == ord(&d, i).market).unwrap(); ("trailing crank", vec![trail(b, m, i as u8)]) }
            30..=49 => { // time and prices
                let dt = if g.p(3) { 30 + g.n(40) } else { 1 + g.n(4) };
                if g.p(6) { silent[k] = now + 40 + g.n(60); } if g.p(6) { drift[k] = g.of(&[-70i64, -40, 0, 0, 40, 70]); }
                let mut moves = vec![];
                for (j, m) in ms.iter().enumerate() { if silent[j] > now || of(&two[1], *m) != ACTIVE { continue; } let p = mark(&two[1], *m); let most = if dt == 1 { 37 } else { 75 }; let d = (drift[j] + g.n(41) as i64 - 20).clamp(-most, most); moves.push((*m, (p as i64 + p as i64 / 10_000 * d).max(1) as u64)); }
                let mut r = vec![]; for x in &mut two { x.wait(dt); r.push(moves.iter().map(|(m, p)| say(&x.price_if(*m, *p))).collect::<Vec<_>>()); if g.0 % 3 != 0 { x.keeper_if(); } }
                if r[0] != r[1] { bad("prices differ", name.into()); } count("prices"); continue }
            50..=52 => { signer.push(&t.kp); let o = &takers[0]; if o.pfl == t.pfl { continue; } signer.push(&o.kp); let u = g.of(&[1, 1_000, U, 3 * U]); ("both sign Op 11", vec![if g.p(50) { two[1].trade_ix(m, t, o, u, 0) } else { two[1].trade_ix(m, o, t, u, 0) }]) }
            53..=54 => { signer.push(&t.kp); let c = two[1].of_portfolio(t.pfl, "capital"); if c == 0 { continue; } ("withdraw", vec![two[1].pay_ix(WITHDRAW, t.pfl, t.kp.pubkey(), t.tok, 1 + g.n(c / 5 + 1))]) }
            55..=60 => { let p = g.of(&who).pfl; let op = g.of(&[10u8, 12]); (if op == 10 { "refresh" } else { "closing the broke" }, vec![two[1].whole_portfolio_ix(vec![op], p)]) }
            61 => if s > steps * 2 / 3 { ("wind down", vec![two[1].market_ix(START_WIND_DOWN, m)]) } else { continue },
            _ => { signer.push(&t.kp); let d = two[1].data(b.context); let live: Vec<Ord8> = (0..8).map(|i| ord(&d, i)).filter(|r| r.on != 0).collect();
                let mut asks: Vec<Ask> = vec![];
                for _ in 0..g.of(&[1, 1, 1, 2, 3]) { let (m, buys, u) = if !live.is_empty() && g.p(85) { let r = g.of(&live); (ms.iter().copied().find(|m| id(&two[1], *m) == r.market).unwrap(), r.buys == 0, if g.p(70) { if r.kind == TWAP { r.trig } else { r.rem } } else { g.of(&[1, 1_000, 500_000]) }) } else { (m, g.p(50), U) };
                    if asks.iter().all(|a| a.mkt != m) { let p = mark(&two[1], m); asks.push(Ask { mkt: m, buys, units: u, limit: if g.p(85) { if buys { u64::MAX } else { 1 } } else { p }, only_reduces: g.p(15) }); } }
                let fresh = g.p(80); let mut ixs = vec![]; if fresh { for p in [t.pfl, b.owner.pfl] { ixs.push(two[1].whole_portfolio_ix(vec![10], p)); } for x in &mut two { for i in ixs.drain(..).collect::<Vec<_>>() { let _ = x.send(i.clone(), &[]); ixs.push(i); } } }
                let ix = fill_ix(&two[1], b, t, &asks);
                let old = asks.iter().any(|a| is_old(&two[1], a.mkt));
                let flag = asks.iter().any(|a| is_cut(&two[1], a.mkt)) && (0..8).any(|i| two[0].data(b.context)[259 + 80 * i] & 16 != 0);
                let cut = asks.iter().any(|a| is_cut(&two[1], a.mkt));
                let had: Vec<(i128, i128)> = asks.iter().map(|a| (pos(&two[1], &b.owner, a.mkt), pos(&two[1], t, a.mkt))).collect(); let before = two[1].data(b.context);
                let res: Vec<Sent> = two.iter_mut().map(|x| x.send(ix.clone(), &[&t.kp])).collect(); let r = [say(&res[0]), say(&res[1])];
                if res[1].is_ok() { let d = two[1].data(b.context); let rows = two[1].inner[0].clone();
                    for (j, row) in rows[16..].chunks(48).enumerate() { let a = asks.iter().find(|a| id(&two[1], a.mkt) == wd(row, 8)).unwrap(); let i = asks.iter().position(|x| x.mkt == a.mkt).unwrap(); let q = wd(&d, 24 + 16 * j) as i128 * if a.buys { 1 } else { -1 };
                        let off = [pos(&two[1], &b.owner, a.mkt) - had[i].0 + q, pos(&two[1], t, a.mkt) - had[i].1 - q]; let c = row[2] != 0; if off.iter().any(|x| x.abs() > c as i128) { bad("position off", format!("{name} step {s} {off:?}")); } }
                    for i in 0..8 { let (x, y) = (ord(&before, i), ord(&d, i)); if x.rem != y.rem { count(format!("NEW fills, {} {}{}{}", KINDS[x.kind as usize], if x.buys != 0 { "buy" } else { "sell" }, if x.link < 8 { ", linked" } else { "" }, if y.rem != 0 { ", a part" } else { "" })); } }
                }
                if old || flag {
                    count(format!("a trade through a book, {}: OLD {} NEW {}", if old { "a price is old" } else { "a market is cut and the old flag is there" }, r[0], r[1]));
                    if old && res[1].is_ok() { bad("NEW fills at an old price", format!("{name} step {s}")); }
                    if old && res[0].is_ok() && r[1] != "Custom(301)" { bad("NEW refuses for another reason", r[1].clone()); }
                    if old && two[1].data(b.context) != before { bad("the book changed", name.into()); }
                    // OLD goes on from NEW's state
                    for (a, d) in everything(&two[1], &bs, &who) { let mut x = two[0].svm.get_account(&a).unwrap(); x.data = if bs.iter().any(|b| b.context == a) { as_old(&d) } else { d }; two[0].svm.set_account(a, x).unwrap(); }
                    continue;
                }
                count(format!("a trade through a book, young{}: the same, {}", if cut { ", a market is cut" } else { "" }, r[1]));
                if r[0] != r[1] { bad("results differ", format!("{name} step {s}: {r:?}")); }
                compare(&two, &bs, &who, name, s, "trade"); continue }
        };
        let r: Vec<String> = two.iter_mut().map(|x| say(&x.send_all(&ixs, &signer))).collect();
        if r[0] != r[1] { bad("results differ", format!("{name} step {s} {what}: {r:?}")); }
        count(format!("{what}: the same, {}", r[1]));
        compare(&two, &bs, &who, name, s, what);
    }
    two[1].check();
    let left: Vec<Result<u64, String>> = two.iter_mut().map(|x| everybody_out(x, &who)).collect();
    if left[0] != left[1] { bad("the ends differ", format!("{name} {left:?}")); }
    match &left[1] { Ok(n) => { count("a history ends: everybody is out"); if *n > 1_000 { count(format!("left in the vault, dollars: {}", n / U)); } } Err(e) => bad("not everybody gets out", format!("{name} {e}")) }
}
fn of(w: &World, m: Address) -> u64 { w.of_market(m, "status") }
fn compare(two: &[World; 2], bs: &[&Amm], who: &[&Owner], name: &str, s: u64, what: &str) {
    let (x, y) = (everything(&two[0], bs, who), everything(&two[1], bs, who));
    for (i, (p, q)) in x.iter().zip(&y).enumerate() { let book = i >= x.len() - bs.len(); if if book { as_new(&p.1) != q.1 } else { p.1 != q.1 } { bad("accounts differ", format!("{name} step {s} {what}: {}", if book { "a book" } else { "Core's" })); return; } }
}
