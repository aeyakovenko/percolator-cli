import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as rec from "../../src/next/records.js";

// LEAN_REPO=<clone> LEAN_REV=<commit>: the tables are the ones of the programs.
const { LEAN_REPO, LEAN_REV } = process.env;
const FILES = {
  "Records.lean": { Dex: rec.DEX, Market: rec.MARKET, Portfolio: rec.PORTFOLIO, Leg: rec.LEG },
  "Insurance/Impl/Records.lean": { Pool: rec.POOL, Receipt: rec.RECEIPT },
  "Reward/Records.lean": { Reward: rec.REWARD, Epoch: rec.EPOCH, Bid: rec.BID },
  "Oracle/Records.lean": { Adapter: rec.ADAPTER },
  "PropAmm/Records.lean": { Context: rec.PROP_AMM },
};
for (const [file, tables] of Object.entries(FILES)) {
  test(`the tables are the ones in ${file}`, { skip: !LEAN_REPO || !LEAN_REV }, () => {
    const text = execFileSync("git", ["-C", LEAN_REPO!, "show", `${LEAN_REV}:Percolator/${file}`], { encoding: "utf8" });
    for (const [name, table] of Object.entries(tables)) {
      const body = text.split(`svm_struct ${name} `)[1].split("\n\n")[0];
      const fields = [...body.matchAll(/\| (\w+)\s*: (\w+)(?:\s*@ (\d+))?/g)];
      // a field without an offset follows the one before it, after the 8 bytes that the marker takes
      let next = 8;
      const expected = fields.map(([, field, type, at]) => {
        const start = at === undefined ? next : Number(at);
        next = start + (type === "pubkey" ? 32 : 8);
        return [field, [type, start]];
      });
      assert.deepEqual(Object.entries(table), expected, name);
    }
  });
}

test("the sizes that the pages name", () => {
  assert.deepEqual([rec.sizeOf(rec.POOL), rec.RECEIPT_SIZE, rec.REWARD_SIZE, rec.EPOCH_SIZE, rec.BID_SIZE, rec.PROP_AMM_SIZE],
    [168, 128, 336, 96, 120, 776]);
});
