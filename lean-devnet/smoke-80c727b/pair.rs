//! Two Core files, one world: every call goes to both, and everything that comes out is compared.
//! The callback counts which instructions and which ways of each jump the two files really took.
use super::*;
use litesvm::InvocationInspectCallback;
use solana_program_runtime::invoke_context::InvokeContext;
use solana_transaction::sanitized::SanitizedTransaction;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;

pub const N: usize = 33_000;
/// The stretch in which the two files differ, in instructions of the text section: old, new.
pub const STRETCH: [(u64, u64); 2] = [(3617, 6302), (3617, 6298)];
/// [file][2 * instruction + 1 if the next one is not the following one]: in how many calls.
pub static WAY: [[AtomicU64; 2 * N]; 2] = [const { [const { AtomicU64::new(0) }; 2 * N] }; 2];
pub static COUNT: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
pub fn count(k: String) { *COUNT.lock().unwrap().entry(k).or_default() += 1; }
thread_local! { static IN: RefCell<[u32; 2]> = const { RefCell::new([0; 2]) }; static SEEN: RefCell<Vec<u32>> = RefCell::new(vec![0; 2 * N]); static STAMP: RefCell<u32> = const { RefCell::new(0) }; }

pub struct Watch { pub which: usize, pub core: Address }
impl InvocationInspectCallback for Watch {
    fn before_invocation(&self, _: &LiteSVM, _: &SanitizedTransaction, _: &[u16], _: &mut InvokeContext, _: bool) {}
    fn after_invocation(&self, _: &LiteSVM, _: &SanitizedTransaction, _: &[u16], ctx: &InvokeContext, _: bool) {
        let (lo, hi) = STRETCH[self.which];
        ctx.iterate_vm_traces(&|ic, _, regs| {
            if ic.get_program_key().map_or(true, |k| *k != self.core) { return; }
            let stamp = STAMP.with(|s| { *s.borrow_mut() += 1; *s.borrow() });
            let mut inside = false;
            SEEN.with(|s| {
                let mut s = s.borrow_mut();
                for (i, r) in regs.iter().enumerate() {
                    let pc = r[11];
                    inside |= pc >= lo && pc < hi;
                    let far = regs.get(i + 1).map_or(false, |x| x[11] != pc + 1);
                    let k = 2 * pc as usize + far as usize;
                    if k < 2 * N && s[k] != stamp { s[k] = stamp; WAY[self.which][k].fetch_add(1, Relaxed); }
                }
            });
            if inside { IN.with(|x| x.borrow_mut()[self.which] += 1); }
        });
    }
}

/// Everything a transaction leaves behind, without the units in the log lines.
struct Out { res: String, units: u64, logs: Vec<String>, inner: String, ret: String }
fn go(svm: &mut LiteSVM, t: Transaction) -> (Out, Result<u64, String>) {
    let (res, m) = match svm.send_transaction(t) { Ok(m) => ("ok".to_string(), m), Err(e) => (format!("{:?}", e.err), e.meta) };
    let logs = m.logs.iter().map(|l| if l.contains(" consumed ") && l.contains("compute units") { l.split(" consumed ").next().unwrap().to_string() } else { l.clone() }).collect();
    let r = if res == "ok" { Ok(m.compute_units_consumed) } else { Err(res.clone()) };
    (Out { res, units: m.compute_units_consumed, logs, inner: format!("{:?}", m.inner_instructions), ret: format!("{:?}", m.return_data) }, r)
}

pub fn both(a: &mut LiteSVM, b: &mut LiteSVM, core: Address, t: Transaction, kind: &str) -> Result<u64, String> {
    IN.with(|x| *x.borrow_mut() = [0; 2]);
    let keys = t.message.account_keys.clone();
    let op = t.message.instructions.first().filter(|i| keys[i.program_id_index as usize] == core).and_then(|i| i.data.first().copied());
    let empty = op == Some(23) && keys.iter().any(|k| a.get_account(k).map_or(false, |x| x.data.len() == crate::new_market::MARKET_SIZE && &x.data[..4] == b"MKTP" && (0..2).any(|s| x.data[320 + 8 * s..328 + 8 * s] == [0; 8])));
    let (x, r) = go(a, t.clone());
    let (y, _) = go(b, t.clone());
    let say = |what: String| -> ! { eprintln!("PAIR BAD {kind} op {op:?}: {what}; data {:?}", t.message.instructions[0].data); panic!("PAIR BAD {what}") };
    if x.res != y.res { say(format!("result {} against {}", x.res, y.res)); }
    if x.logs != y.logs { say(format!("logs {:?} against {:?}", x.logs, y.logs)); }
    if x.inner != y.inner || x.ret != y.ret { say("inner calls or return data".into()); }
    for k in &keys {
        let (p, q) = (a.get_account(k), b.get_account(k));
        if p.as_ref().map_or(false, |p| p.executable) { continue; }
        if p != q { say(format!("account {k}")); }
    }
    let i = IN.with(|x| *x.borrow());
    let o = op.map_or("other programs".to_string(), |o| format!("op {o:02}"));
    if (i[0] > 0) != (i[1] > 0) { say(format!("the stretch was entered {i:?}")); }
    let class = if x.res == "ok" { "ok" } else { "refused" };
    count(format!("P1 {kind} {o}: calls, {class}"));
    if i[0] > 0 {
        count(format!("P1 {kind} {o}: entered the stretch, {class}"));
        count(format!("P1 entered, answer {}", x.res));
        if empty { count(format!("P1 {kind} {o}: entered with an empty side, {class}")); }
    }
    count(format!("P1 units {o} {}{class}: new - old = {:+}", if i[0] > 0 { "through the stretch, " } else { "" }, y.units as i64 - x.units as i64));
    r
}

pub fn report() {
    for (k, v) in COUNT.lock().unwrap().iter() { println!("{k}: {v}"); }
    if let Ok(f) = std::env::var("WAYS") {
        let mut s = String::new();
        for w in 0..2 { for k in 0..2 * N { let n = WAY[w][k].load(Relaxed); if n > 0 { s += &format!("{w} {} {} {n}\n", k / 2, k % 2); } } }
        std::fs::write(f, s).unwrap();
    }
}
