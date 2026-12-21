/** percolator-lean d37b2e85+ (#223): RewardCfg grew 400 → 408 B (+marketId u64 at 400). The frozen r16 reward module
 *  keeps 400 B. Both layouts must parse; marketId is read only from 408 B configs. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRewardCfg, accountKind, REWARD_CFG_SIZE, REWARD_CFG_SIZE_V1, RewOff, MAGIC_REWARD } from "../../src/lean/index.js";

test("RewardCfg: 400 B (r16) and 408 B (d37b2e85+) both parse; marketId only on 408 B", () => {
  assert.equal(REWARD_CFG_SIZE, 408);
  assert.equal(REWARD_CFG_SIZE_V1, 400);
  for (const size of [REWARD_CFG_SIZE_V1, REWARD_CFG_SIZE]) {
    const b = Buffer.alloc(size);
    b.writeUInt32LE(MAGIC_REWARD, 0);
    b.writeBigUInt64LE(7n, RewOff.activeEpochId);
    if (size === REWARD_CFG_SIZE) b.writeBigUInt64LE(42n, RewOff.marketId);
    const c = parseRewardCfg(b);
    assert.equal(c.activeEpochId, 7n);
    assert.equal(c.marketId, size === REWARD_CFG_SIZE ? 42n : null);
    assert.equal(accountKind(b), "rewardCfg");
  }
  const bad = Buffer.alloc(404); bad.writeUInt32LE(MAGIC_REWARD, 0);
  assert.throws(() => parseRewardCfg(bad));
  assert.equal(accountKind(bad), null);
});
