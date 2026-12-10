// DEVNET, read only: the startup hash-check labels (scripts/_lean-lib.ts detectLeanCode, branch liquidator-clear-dead-leg) for the six mirror-3 programs
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { detectLeanCode, makeConn } from "../../../../scripts/_lean-lib.js";
import { assertCluster } from "../../../../src/lean/index.js";
(async () => {
  const m = JSON.parse(fs.readFileSync(process.env.R9_MANIFEST!, "utf8")), conn = makeConn(process.env.SOLANA_RPC_URL!);
  await assertCluster(conn, "devnet");
  const ids: [any, string][] = [["percolator", m.percolator], ["oracle_adapter", m.oracleAdapter], ["reward_module", m.rewardModule], ["insurance_module", m.insuranceModule], ["oracle_amm_matcher", m.oracleAmmMatcher], ["percolator_vault", m.percolatorVault]];
  for (const [which, id] of ids) { const d = await detectLeanCode(conn, which, new PublicKey(id)); console.log(`${d.pinned ? "" : "ALARM "}${which} ${id}: ${d.label}`); }
  console.log("the liquidator prints the percolator line as `core <id>: <label>`, the quote keeper the oracle_adapter line as `oracle adapter: <label>`");
  process.exit(0);
})();
