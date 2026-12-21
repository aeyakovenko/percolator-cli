//! DEVNET-ONLY scripted / hostile matcher for the percolator-lean Op 23 (TradeWithMatcher) smoke.
//! It owns its ctx (CTX_LEN bytes). Core reads the reply at ctx[0..16+16k]: magic u32 @0, status u32 @4,
//! seq u64 @8, then per leg j (execPrice u64, fillQty u64) @16+16j.
//!
//! ix 0xA0 POKE    accounts [ctx (W, owned), auth (S)], data [0xA0, off u16, bytes..]: writes bytes at ctx[off..];
//!                 the first poke claims ctx[AUTH..AUTH+32] for `auth`, later pokes must come from it.
//! ix 2   QUOTE    (what core CPIs: [ctx (W)] or [ctx (W), extra (R), lpPfl (R)], data [2, k, .., seq u64 @24,
//!                 legs @32+48j: mode, takerIsLong, flags, .., marketId @8, maxQty @16, limit @24, mark @32, band @40])
//!                 acts by ctx[BEHAVIOUR]:
//!   0 TEMPLATE  copy the staged reply ctx[TPL..TPL+144] to ctx[0..144], stamp seq = request seq
//!   1 RAW       copy the staged reply verbatim (its seq stays whatever was staged)
//!   2 NOOP      write nothing (stale seq)
//!   3 AUTO      per leg: price = mark * (10000 + off) / 10000 (off = i16 @OFF), fill = maxQty * fillBps / 10000
//!               (u16 @FILLBPS) + fillAdd (i16 @FILLADD); magic MRET, status 0, seq stamped
//!   4 SHRINK    TEMPLATE, then shrink the ctx to u16 @SHRINK bytes (post-CPI length change)
//!   5 WRITE_RO  TEMPLATE, then flip a byte of the LAST account passed (read-only for the matcher)
//!   6 GARBAGE   fill ctx[0..144] with xorshift bytes seeded by the request seq
//!   7 FAIL      return Custom(777)
//!   8 ECHO      sol_log_data([n accounts], request bytes), then TEMPLATE (lets the smoke diff the request core sends)
use solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, log::sol_log_data, program_error::ProgramError, pubkey::Pubkey,
};

entrypoint!(process);

const REPLY: usize = 144;
const TPL: usize = 256;
const BEHAVIOUR: usize = 400;
const SHRINK: usize = 402;
const FILLBPS: usize = 404;
const OFF: usize = 406;
const FILLADD: usize = 408;
const AUTH: usize = 448;
const MRET: u32 = 0x5445_524d;

fn rd64(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }
fn rd16(d: &[u8], o: usize) -> u16 { u16::from_le_bytes(d[o..o + 2].try_into().unwrap()) }

fn template(ctx: &AccountInfo, seq: u64, stamp: bool) -> ProgramResult {
    let mut d = ctx.try_borrow_mut_data()?;
    if d.len() < TPL + REPLY { return Err(ProgramError::AccountDataTooSmall); }
    let (lo, hi) = d.split_at_mut(TPL);
    lo[..REPLY].copy_from_slice(&hi[..REPLY]);
    if stamp { d[8..16].copy_from_slice(&seq.to_le_bytes()); }
    Ok(())
}

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let ctx = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if ctx.owner != program_id { return Err(ProgramError::IllegalOwner); }
    match data.first() {
        Some(0xA0) => {
            let auth = accounts.get(1).ok_or(ProgramError::NotEnoughAccountKeys)?;
            if !auth.is_signer { return Err(ProgramError::MissingRequiredSignature); }
            if data.len() < 3 { return Err(ProgramError::InvalidInstructionData); }
            let off = rd16(data, 1) as usize;
            let bytes = &data[3..];
            let mut d = ctx.try_borrow_mut_data()?;
            if d.len() < AUTH + 32 || off + bytes.len() > AUTH { return Err(ProgramError::InvalidArgument); }
            if d[AUTH..AUTH + 32].iter().all(|b| *b == 0) {
                d[AUTH..AUTH + 32].copy_from_slice(auth.key.as_ref());
            } else if &d[AUTH..AUTH + 32] != auth.key.as_ref() {
                return Err(ProgramError::IllegalOwner);
            }
            d[off..off + bytes.len()].copy_from_slice(bytes);
            Ok(())
        }
        Some(2) => {
            if data.len() < 32 { return Err(ProgramError::InvalidInstructionData); }
            let k = data[1] as usize;
            let seq = rd64(data, 24);
            let (beh, shrink, fill_bps, off, fill_add) = {
                let d = ctx.try_borrow_data()?;
                if d.len() < AUTH { return Err(ProgramError::AccountDataTooSmall); }
                (d[BEHAVIOUR], rd16(&d, SHRINK) as usize, rd16(&d, FILLBPS) as u128, rd16(&d, OFF) as i16 as i128, rd16(&d, FILLADD) as i16 as i128)
            };
            match beh {
                0 => template(ctx, seq, true),
                1 => template(ctx, seq, false),
                2 => Ok(()),
                3 => {
                    if data.len() < 32 + 48 * k || k > 8 { return Err(ProgramError::InvalidInstructionData); }
                    let mut d = ctx.try_borrow_mut_data()?;
                    d[0..4].copy_from_slice(&MRET.to_le_bytes());
                    d[4..8].copy_from_slice(&0u32.to_le_bytes());
                    d[8..16].copy_from_slice(&seq.to_le_bytes());
                    for j in 0..k {
                        let o = 32 + 48 * j;
                        let max_qty = rd64(data, o + 16) as u128;
                        let mark = rd64(data, o + 32) as i128;
                        let price = (mark * (10_000 + off) / 10_000) as u64;
                        let fill = ((max_qty * fill_bps / 10_000) as i128 + fill_add).max(0) as u64;
                        d[16 + 16 * j..24 + 16 * j].copy_from_slice(&price.to_le_bytes());
                        d[24 + 16 * j..32 + 16 * j].copy_from_slice(&fill.to_le_bytes());
                    }
                    Ok(())
                }
                4 => { template(ctx, seq, true)?; ctx.realloc(shrink, false) }
                5 => {
                    template(ctx, seq, true)?;
                    let last = accounts.last().unwrap();
                    let mut d = last.try_borrow_mut_data()?;
                    if let Some(b) = d.get_mut(0) { *b ^= 0xff; }
                    Ok(())
                }
                6 => {
                    let mut d = ctx.try_borrow_mut_data()?;
                    let mut x = seq ^ 0x9e37_79b9_7f4a_7c15;
                    for b in d[..REPLY].iter_mut() { x ^= x << 13; x ^= x >> 7; x ^= x << 17; *b = x as u8; }
                    Ok(())
                }
                7 => Err(ProgramError::Custom(777)),
                8 => { sol_log_data(&[&[accounts.len() as u8], data]); template(ctx, seq, true) }
                _ => Err(ProgramError::InvalidArgument),
            }
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
