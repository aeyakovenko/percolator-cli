/** How accounts and data of an instruction are put together, for all programs of the next round. */
import { AccountMeta, PublicKey, TransactionInstruction } from "@solana/web3.js";

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const U64_MAX = (1n << 64n) - 1n;

export const read = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
export const write = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
export const signs = (m: AccountMeta): AccountMeta => ({ ...m, isSigner: true });

export const u8 = (n: number): Buffer => Buffer.from([n]);
export function u64(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
export const call = (programId: PublicKey, keys: AccountMeta[], ...data: Buffer[]) =>
  new TransactionInstruction({ programId, keys, data: Buffer.concat(data) });

export const addressOf = (program: PublicKey, ...seeds: Buffer[]): PublicKey =>
  PublicKey.findProgramAddressSync(seeds, program)[0];
