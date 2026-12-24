/** The reward program: it sells a market's fees for a token and burns the token. Pages: `Percolator/Reward/Audit`. */
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { NATIVE_MINT, createCloseAccountInstruction, createInitializeAccount3Instruction } from "@solana/spl-token";
import type { DexKeys } from "./core.js";
import { TOKEN_PROGRAM, addressOf, call, read, signs, u64, u8, write } from "./wire.js";

/** One reward. The market names `authority` as its `rewardRecipient`. */
export interface RewardKeys {
  program: PublicKey; config: PublicKey; market: PublicKey; quoteVault: PublicKey; targetMint: PublicKey;
  escrow: PublicKey;
}
export const authorityOf = (program: PublicKey, config: PublicKey) =>
  addressOf(program, Buffer.from("rewm"), config.toBuffer());
const authority = (k: RewardKeys) => read(authorityOf(k.program, k.config));

/** Rates are smallest units of the target token for one of the quote token, times 10^6. The lowest rate is for ever. */
export const initReward = (k: RewardKeys, d: DexKeys, a: {
  epochSlots: bigint; minBatch: bigint; rate: bigint; lowestRate: bigint;
}) => call(k.program,
  [signs(write(k.config)), read(d.program), read(d.dex), read(k.market), authority(k), read(d.mint),
    read(k.quoteVault), read(k.targetMint), read(k.escrow), read(TOKEN_PROGRAM)],
  u8(0), u64(a.epochSlots), u64(a.minBatch), u64(a.rate), u64(a.lowestRate));

/** `epoch` is a new, empty account of the reward program. */
export const startEpoch = (k: RewardKeys, d: DexKeys, epoch: PublicKey) => call(k.program,
  [write(k.config), signs(write(epoch)), write(d.dex), write(k.market), authority(k), read(d.mint), write(d.vault),
    write(k.quoteVault), read(TOKEN_PROGRAM), read(d.program)],
  u8(1));

/** A bid cannot be taken back. The receipt signs its first bid. */
export function submitBid(k: RewardKeys, a: {
  epoch: PublicKey; receipt: PublicKey; newReceipt: boolean; bidder: PublicKey; tokens: PublicKey; amount: bigint;
}) {
  const receipt = write(a.receipt);
  return call(k.program,
    [read(k.config), write(a.epoch), a.newReceipt ? signs(receipt) : receipt, signs(read(a.bidder)), write(a.tokens),
      write(k.escrow), read(TOKEN_PROGRAM)],
    u8(2), u64(a.amount));
}
/** `burnTo` is the target mint. For wrapped SOL that was bid it is an account as in `settleInSol`. */
export const settleEpoch = (k: RewardKeys, epoch: PublicKey, burnTo = k.targetMint) => call(k.program,
  [write(k.config), write(epoch), authority(k), write(k.escrow), write(burnTo), read(TOKEN_PROGRAM)], u8(3));

/** Nobody has this key. What an account of it holds is destroyed. */
export const INCINERATOR = new PublicKey("1nc1nerator11111111111111111111111111111111");
const TOKEN_ACCOUNT_SIZE = 165;

/**
 * Settles an epoch with bids in wrapped SOL, which cannot be burned: the bids go to a new wrapped SOL account of the
 * incinerator, and closing that destroys the SOL. All in one transaction, because anybody may close the account.
 * `burnTo` is a new key and signs. Its rent, `rent` lamports, is destroyed too.
 */
export function settleInSol(k: RewardKeys, a: {
  epoch: PublicKey; payer: PublicKey; burnTo: PublicKey; rent: number;
}): TransactionInstruction[] {
  if (!k.targetMint.equals(NATIVE_MINT)) throw new Error("settleInSol: this reward does not buy wrapped SOL");
  return [
    SystemProgram.createAccount({ fromPubkey: a.payer, newAccountPubkey: a.burnTo, lamports: a.rent,
      space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM }),
    createInitializeAccount3Instruction(a.burnTo, NATIVE_MINT, INCINERATOR, TOKEN_PROGRAM),
    settleEpoch(k, a.epoch, a.burnTo),
    createCloseAccountInstruction(a.burnTo, INCINERATOR, a.payer, [], TOKEN_PROGRAM),
  ];
}

export const claimQuote = (k: RewardKeys, quoteMint: PublicKey, a: {
  epoch: PublicKey; receipt: PublicKey; bidder: PublicKey; tokens: PublicKey;
}) => call(k.program,
  [write(k.config), read(a.epoch), write(a.receipt), signs(write(a.bidder)), authority(k), write(k.quoteVault),
    write(a.tokens), read(quoteMint), read(TOKEN_PROGRAM)],
  u8(4));
