/** DEVNET ONLY. The last fund type of ours on the burned round-14 or round-15 devnet deployment: the shared liquidator takeover portfolio.
 *  Withdraws ALL its collateral with the LIQUIDATOR key (its owner; user-signed WithdrawCollateral, no admin), after the
 *  upgrade keys of that round were burned. Refuses while it holds a leg.  Env: LIQ_MANIFEST, LIQ_KEY, SOLANA_RPC_URL. */
import { PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { assertCluster, deriveDexVault, maskSecrets, parsePortfolio, withdrawCollateral } from "../../src/lean/index.js";
import { U, acct, loadKp, makeConn, programCodeHash, readManifest, sendTx } from "../../scripts/_lean-lib.js";

(async () => {
  const conn = makeConn(process.env.SOLANA_RPC_URL!); await assertCluster(conn, "devnet");
  const m = readManifest(process.env.LIQ_MANIFEST!), kp = loadKp(process.env.LIQ_KEY!);
  const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc), pk = new PublicKey(m.liquidator.portfolios.shared);
  const h = await programCodeHash(conn, P, Number(m.programs.percolator.len));
  console.log(`core ${P.toBase58()}: upgrade authority ${h?.authority ?? "NONE (burned)"}, code sha256 ${h?.sha256}`);
  const p = parsePortfolio((await acct(conn, pk))!), legs = p.legs.filter((l) => l.side !== 0 && l.rawBasis > 0n);
  if (!p.owner.equals(kp.publicKey)) throw new Error("the key is not the takeover portfolio's owner");
  if (legs.length) throw new Error(`takeover portfolio holds ${legs.length} leg(s): not withdrawing`);
  const dest = getAssociatedTokenAddressSync(MINT, kp.publicKey), b0 = BigInt((await conn.getTokenAccountBalance(dest).catch(() => ({ value: { amount: "0" } }))).value.amount);
  console.log(`takeover portfolio ${pk.toBase58()} (owner ${kp.publicKey.toBase58()}): capital $${U(p.capital)}, flat`);
  const sig = await sendTx(conn, kp, [createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, dest, kp.publicKey, MINT), withdrawCollateral(P, { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, { portfolio: pk, owner: kp.publicKey, destToken: dest, amount: p.capital })]);
  const b1 = BigInt((await conn.getTokenAccountBalance(dest)).value.amount), p1 = parsePortfolio((await acct(conn, pk))!);
  console.log(`WithdrawCollateral $${U(p.capital)} signed by the liquidator key only: ${sig} -> its ATA +$${U(b1 - b0)}; portfolio capital now $${U(p1.capital)} ${b1 - b0 === p.capital && p1.capital === 0n ? "OK" : "MISMATCH"}`);
  process.exit(0);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
