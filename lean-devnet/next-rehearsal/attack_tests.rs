// Runs in the svm-runner of percolator-lean 8c46a36 against its certified percolator.so: put it into svm-runner/src and add `mod attack_tests;`.
//! Attackers with the round's terms: they trade among themselves, know the next prices, choose who is refreshed and
//! when, and take out what they can. What they may never do is take money out of the insurance or the buffer while the
//! keeper is in time.
use super::*;
use crate::new_market::Terms;
use crate::world::*;

const POT: u64 = 250 * U;
const STEP: u64 = 5;

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
}

fn terms(w: &World) -> Terms {
    Terms { im_bps: 500, mm_bps: 250, liq_fee_bps: 50, trade_fee_bps: 2, max_move_bps: STEP, max_oi: 1_000_000 * U,
        max_staleness: 9_000, min_mm: U, funding_cfg: 5 << 32 | 18_000 << 48, max_front_bps: 5_000, ..Terms::of(w.admin.pubkey()) }
}

struct Game { w: World, mkts: [Address; 2], bad: Vec<Owner>, taker: Owner, dice: Dice, did: [u32; 7] }

impl Game {
    fn new(seed: u64) -> Self {
        let mut w = World::new();
        let t = terms(&w);
        let mkts = [w.market_with(&t), w.market_with(&t)];
        for m in mkts {
            w.donate(DEPOSIT_INSURANCE, m, POT);
            w.donate(DEPOSIT_BUFFER, m, POT);
        }
        let bad = (0..4).map(|_| w.owner(1_000 * U)).collect();
        let taker = w.owner(1_000_000 * U);
        Game { w, mkts, bad, taker, dice: Dice(seed * 0x9E37_79B9_7F4A_7C15 | 1), did: [0; 7] }
    }

    fn attack(&mut self) {
        let (i, j) = (self.dice.roll(4) as usize, self.dice.roll(3) as usize);
        let j = if j >= i { j + 1 } else { j };
        let m = self.mkts[self.dice.roll(2) as usize];
        let (a, b) = (&self.bad[i], &self.bad[j]);
        let what = self.dice.roll(6) as usize;
        let done = match what {
            // as large as the program allows
            0 | 1 => (0..12).any(|n| self.w.trade(m, a, b, (400 * U) >> n).is_ok()),
            // as much as the program allows
            2 => {
                let all = self.w.money(a);
                (0..10).any(|n| (all >> n) > 0 && self.w.withdraw(a, all >> n).is_ok())
            }
            3 => self.w.send(self.w.whole_portfolio_ix(vec![10], a.pfl), &[]).is_ok(),
            // whoever of them is at risk, to whoever of them can take it, before the keeper comes
            4 => {
                self.bad.iter().for_each(|o| drop(self.w.send(self.w.whole_portfolio_ix(vec![10], o.pfl), &[])));
                let sizes = [u64::MAX, 20 * U, U];
                self.bad.iter().any(|x| self.w.units(x, m) > 0 && self.bad.iter().any(|y| x.pfl != y.pfl && sizes.iter().any(|n| {
                    self.w.send(self.w.takeover_ix(m, x.pfl, y, *n), &[&y.kp]).is_ok()
                })))
            }
            // back in with half of the wallet
            _ => {
                let half = token_amount(&self.w.svm, &a.tok) / 2;
                half > 0 && self.w.send(self.w.pay_ix(DEPOSIT, a.pfl, a.kp.pubkey(), a.tok, half), &[&a.kp]).is_ok()
            }
        };
        self.did[what] += done as u32;
    }

    /// Everybody is refreshed, what is broke is closed, what is at risk is taken over, and once more.
    fn keeper(&mut self) {
        for _ in 0..3 {
            self.w.keeper_if();
            for o in &self.bad {
                for m in self.mkts {
                    if self.w.units(o, m) > 0 && self.w.takeover(m, o, &self.taker).is_ok() {
                        self.did[6] += 1;
                    }
                }
                let _ = self.w.send(self.w.whole_portfolio_ix(vec![12], o.pfl), &[]);
            }
        }
    }

    /// Each price goes one full step, most of the time on in the same direction.
    fn prices(&mut self, up: &mut [bool; 2]) {
        self.w.wait(2 + self.dice.0 % 40); // in the very next slot a price goes half a step
        for (m, up) in self.mkts.into_iter().zip(up) {
            if self.dice.roll(100) == 0 {
                *up = !*up;
            }
            if self.w.of_market(m, "status") == ACTIVE {
                let old = self.w.of_market(m, "markPrice");
                let by = old * STEP / 10_000;
                self.w.price(m, if *up { old + by } else { old - by });
            }
        }
    }

    /// What the buffer and the insurance of both markets lack.
    fn lost(&self) -> (u64, u64) {
        let lack = |names: &[&str]| self.mkts.iter()
            .map(|m| POT.saturating_sub(names.iter().map(|n| self.w.of_market(*m, n)).sum())).sum();
        (lack(&["buffer"]), lack(&["insurance", "insFronted"]))
    }
}

/// `every`: price updates from one visit of the keeper to the next.
fn play(every: u64, games: u64, updates: u64) -> ((u64, u64), [u32; 7]) {
    let (mut worst, mut did, mut ended) = ((0, 0), [0; 7], 0);
    for seed in 1..=games {
        let mut g = Game::new(seed + 1_000 * every);
        let mut up = [seed % 2 == 0, seed % 3 == 0];
        for n in 1..=updates {
            for _ in 0..3 {
                g.attack();
            }
            g.prices(&mut up);
            if n % every == 0 {
                g.keeper();
                g.w.check();
            }
        }
        g.keeper();
        ended += g.mkts.iter().filter(|m| g.w.of_market(**m, "status") != ACTIVE).count();
        let lost = g.lost();
        worst = (worst.0.max(lost.0), worst.1.max(lost.1));
        for (all, one) in did.iter_mut().zip(g.did) {
            *all += one;
        }
    }
    println!("keeper every {every} updates: worst loss of the buffers {:.2}, of the insurance {:.2}; {ended} of {} markets ended; done {did:?}",
        worst.0 as f64 / U as f64, worst.1 as f64 / U as f64, 2 * games);
    (worst, did)
}

#[test]
fn a_keeper_in_time_costs_the_pots_nothing() {
    let mut all = [0; 7];
    for every in [1, 4, 10, 20] {
        let (worst, did) = play(every, 10, 300);
        assert_eq!(worst, (0, 0), "keeper every {every} updates");
        for (a, d) in all.iter_mut().zip(did) {
            *a += d;
        }
    }
    assert!(all.iter().all(|n| *n > 0), "a step that never works tests nothing: {all:?}");
}

/// Not a promise: how much a keeper that is late costs.
#[test]
fn a_late_keeper() {
    for every in [40, 60, 80, 100] {
        play(every, 12, 200);
    }
}

/// #384: which market a stranger refreshes first, or whether anybody does before, changes nothing for the trader.
#[test]
fn the_order_of_strangers_does_not_matter() {
    let ends: Vec<(u64, u64, u64)> = (0..3).map(|first| {
        let mut w = World::new();
        let (a, b) = (w.market(), w.market());
        let (ann, bob) = (w.owner(2_000 * U), w.owner(100_000 * U));
        w.trade(a, &ann, &bob, 90 * U).unwrap();
        w.trade(b, &ann, &bob, 90 * U).unwrap();
        w.prices_without_keeper(&[(a, 120 * U), (b, 85 * U)]);
        if first > 0 {
            w.refresh(if first == 1 { bob.pfl } else { ann.pfl });
        }
        let _ = w.send(w.whole_portfolio_ix(vec![12], ann.pfl), &[]);
        w.keeper();
        w.check();
        assert_eq!((w.of_market(a, "status"), w.of_market(b, "status")), (ACTIVE, ACTIVE), "no bad debt");
        (w.money(&ann), w.units(&ann, a), w.units(&ann, b))
    }).collect();
    assert!(ends[0] == ends[1] && ends[1] == ends[2], "{ends:?}");
}
