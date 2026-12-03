/**
 * The shared secret-masking helper (src/lean/mask.ts) and its users that must never leak: the cluster guard's refusal
 * message (src/lean/cluster.ts) and keypair files (src/lean/secret-file.ts). Pure / local-filesystem only.
 *
 *   npx -y tsx --test tests/lean/mask.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { maskSecrets, errText } from "../../src/lean/mask.js";
import { maskSecrets as fromQuoteKeeper } from "../../src/lean/quote-keeper.js";
import { GENESIS, assertCluster, assertDevnet, assertMainnet, clusterOfGenesis, manifestCluster } from "../../src/lean/cluster.js";
import { writeSecretFile } from "../../src/lean/secret-file.js";

const KEY = "0123abcd-4567-89ef-0123-456789abcdef";   // made up
const URL_ = `https://mainnet.helius-rpc.com/?api-key=${KEY}`;
const MASKED = "https://mainnet.helius-rpc.com/?api-key=***";

test("maskSecrets: api-key query values are masked wherever the URL appears, the rest of the text is kept", () => {
  assert.equal(maskSecrets(URL_), MASKED);
  assert.equal(maskSecrets(`${URL_}&x=1 and api-key=zzz`), `${MASKED}&x=1 and api-key=***`);
  // the shapes web3.js / fetch errors take: bare, quoted, in parentheses, in JSON
  assert.equal(maskSecrets(`failed to get slot: FetchError: request to ${URL_} failed, reason: ETIMEDOUT`), `failed to get slot: FetchError: request to ${MASKED} failed, reason: ETIMEDOUT`);
  assert.equal(maskSecrets(`(url: "${URL_}")`), `(url: "${MASKED}")`);
  assert.equal(maskSecrets(`(${URL_})`), `(${MASKED})`);
  assert.equal(maskSecrets(JSON.stringify({ rpc: URL_, n: 1 })), `{"rpc":"${MASKED}","n":1}`);
  // spelling variants and case
  assert.equal(maskSecrets("a?API-KEY=k1&b=2 c?api_key=k2 d?apikey=k3"), "a?API-KEY=***&b=2 c?api_key=*** d?apikey=***");
  for (const s of [URL_, `x ${URL_} y`, `'${URL_}'`, `${URL_}\nnext`, `\`${URL_}\``]) assert.ok(!maskSecrets(s).includes(KEY));
});

test("maskSecrets: Bearer tokens are masked; non-strings are stringified; text without secrets is unchanged", () => {
  assert.equal(maskSecrets("Authorization: Bearer tok.en_123-ABC=="), "Authorization: Bearer ***");
  assert.equal(maskSecrets(`401 {"authorization":"bearer abc123"} from hermes`), `401 {"authorization":"Bearer ***"} from hermes`);
  assert.equal(maskSecrets(`Bearer tok123 ${URL_}`), `Bearer *** ${MASKED}`);
  assert.equal(maskSecrets(new Error(`boom ${URL_}`)), `Error: boom ${MASKED}`);
  assert.equal(maskSecrets(undefined), "undefined");
  assert.equal(maskSecrets("feed move: 60000.00->60018.00 gap 3.00 bps"), "feed move: 60000.00->60018.00 gap 3.00 bps");
  assert.equal(fromQuoteKeeper, maskSecrets, "quote-keeper re-exports THE helper, not a copy");
});

test("errText: the masked message of anything thrown", () => {
  assert.equal(errText(new Error(`request to ${URL_} failed`)), `request to ${MASKED} failed`);
  assert.equal(errText(`plain ${URL_}`), `plain ${MASKED}`);
  assert.equal(errText({ message: "Bearer abc" }), "Bearer ***");
  assert.equal(errText(null), "null");
});

const conn = (genesis: string, rpcEndpoint = URL_) => ({ getGenesisHash: async () => genesis, rpcEndpoint });

test("cluster guard: decided by the genesis hash, and the refusal never prints the RPC key", async () => {
  await assertDevnet(conn(GENESIS.devnet));
  await assertMainnet(conn(GENESIS.mainnet));
  await assertCluster(conn(GENESIS.testnet), "testnet");
  // a URL that is NAMED devnet but serves mainnet is refused (and the other way round)
  await assert.rejects(assertDevnet(conn(GENESIS.mainnet, `https://devnet.helius-rpc.com/?api-key=${KEY}`)), (e: Error) => {
    assert.equal(e.message, "refusing to sign: RPC https://devnet.helius-rpc.com/?api-key=*** is mainnet (genesis 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d), not devnet");
    assert.ok(!String(e.stack).includes(KEY));
    return true;
  });
  await assert.rejects(assertMainnet(conn(GENESIS.devnet)), (e: Error) => /is devnet .*not mainnet/.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(assertDevnet(conn("11111111111111111111111111111111")), /is unknown \(genesis 1{32}\), not devnet/);
  assert.equal(GENESIS.devnet, "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  assert.equal(GENESIS.mainnet, "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
  assert.equal(clusterOfGenesis(GENESIS.mainnet), "mainnet");
  assert.equal(clusterOfGenesis("x"), "unknown");
});

test("manifestCluster: the cluster a manifest claims (network / cluster), null when it claims none", () => {
  assert.equal(manifestCluster({ network: "devnet" }), "devnet");
  assert.equal(manifestCluster({ cluster: "devnet-rehearsal" }), "devnet");
  assert.equal(manifestCluster({ network: "mainnet-beta" }), "mainnet");
  assert.equal(manifestCluster({ cluster: "Mainnet" }), "mainnet");
  assert.equal(manifestCluster({ network: "devnet", cluster: "mainnet" }), "devnet", "network wins");
  for (const m of [{}, { commit: "e3e534d", round: 4 }, { network: 7 }, { cluster: "localnet" }, null, undefined]) assert.equal(manifestCluster(m as any), null);
});

test("writeSecretFile: 0600 for a new file AND for one that already existed group/world-readable", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "secret-file-"));
  try {
    const fresh = path.join(dir, "new.json");
    writeSecretFile(fresh, "[1,2,3]");
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(fresh, "utf8"), "[1,2,3]");
    const old = path.join(dir, "old.json");
    fs.writeFileSync(old, "previous content, longer than the new one");
    fs.chmodSync(old, 0o664);
    writeSecretFile(old, "[4,5,6]");
    assert.equal(fs.statSync(old).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(old, "utf8"), "[4,5,6]");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
