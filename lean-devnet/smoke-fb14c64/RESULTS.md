# smoke-fb14c64: devnet A/B of #35 (Core Op 19 silent close) + #266 (Insurance Op 2 minPayout by length)

2026-12-21 19:53Z..20:24Z, Helius devnet RPC, **DEVNET ONLY** (genesis EtWTRABZ.. asserted by every script / shell step). Nothing was sent to mainnet.

| side | dir | Core | Insurance |
|---|---|---|---|
| NEW | /home/ubuntu/build-tree/frozen-fb14c64 | percolator.so **69f85b93** 128,592 B | insurance_module.so **f452cbdc** 28,744 B |
| CONTROL | /home/ubuntu/build-tree/frozen-e9019d9 | percolator.so **d43c661b** 128,688 B | insurance_module.so **c4d66534** 28,672 B |

**Control check (step 0).** frozen-e9019d9 holds Core `d43c661b` (128,688 B), the pre-#35 upstream pin (REVIEW-ae2be8a: 128,688 d43c661b -> 128,592 69f85b93), and Insurance `c4d66534` (28,672 B), the pre-#266 pin (REVIEW-e7cbed2: c4d66534 -> f452cbdc). The other 6 ELFs (governance 327b50f7, incentives 4fc407a4, oracle_adapter 63d0b133, oracle_amm_matcher 2a227b13, percolator_vault 0030eca5, reward 166d9b2d) are byte-identical in the two trees, so the adapter / matcher are deployed once and shared. On-chain programdata == local ELF for all 7 deployed programs (logs/02-verify.txt; also row S0.code for both cores and I0.code for both insurance modules).

## Verdict: PASS (all three groups). No new acceptance, no unexpected difference.

**Deviation from the wind-down rule:** all 7 programs are closed and every buffer and funder is swept, but about **0.71 of the 0.99 SOL spent is rent left in data accounts owned by the closed programs**. Most of it sits in portfolios whose owners were ephemeral script keys, plus Dexes, markets with buckets, and the two by-design tombstones. It is unrecoverable now (see Deployment / funds).

| group | NEW | CTL | result |
|---|---|---|---|
| A Op 19 (C1-C17 + X1-X4) | 109 / 109 pass | 109 / 109 pass | **PASS**: every accept / reject / error code / tombstone byte / rent dest identical; the `0x0 x5` log is on ctl only (12 / 12 closes); Op 19 CU exactly **-106** on every successful close (portfolio 1259 -> 1153, dup-dest 1258 -> 1152, market 792/793 -> 686/687) |
| B Insurance Op 2 lengths | 35 / 35 pass | 35 / 35 pass | **PASS**: ctl reads minPayout only at 17 B (#266 reproduced: 10 / 16 B pay, 18 / 25 / 32 B pay below a 2^63 or payout+1 floor); NEW rejects 10..16 B with InvalidInstructionData and returns 515 at 17 / 18 / 25 / 32 B below the floor; 9 B OK both; 8 B InvalidInstructionData both; every reject writes nothing |
| C regression + T22 | 9 suites + t22p, 0 fail | same, 0 fail | **PASS**: 0 outcome differences beyond the known noise; every non-19 core op CU delta 0; Ops 9 / 25 / 21 to 170 B T22 ATAs OK with exact books on both |

### Unexpected differences: none. Expected / noise differences, all explained
- Op 19 `Program log: 0x0, 0x0, 0x0, 0x0, 0x0` on ctl only and -106 CU (log-diff.txt "WHITELISTED", cu-table.txt). It holds on the failed C4 / X1 rent-short re-fund txs too: the Op 19 ix ran and logged on ctl, then the tx failed on InsufficientFundsForRent.
- Insurance OK rows: NEW +2 (9 B) / +4 (17 B) / +5 (>= 18 B) CU, from the extra length gate and the `>= 17` read. The Withdraw event (0x35, burn 0x7a0ee = 499,950, payout 499,950) differs only in its last two words, the pool total shares after / before the burn (equal to I here). NEW L17.minPay is 9,000,100 / 9,500,050 and ctl is 7,500,250 / 8,000,200. Ctl is ahead by 3 / 5 / 7 / 9 extra paid vectors at L17 / L18 / L25 / L32, so the exact decode shows this is state only.
- simple X4.recreate.bytes: an info-style row (always true) with an un-normalized sha. The portfolio bytes embed the side's own Dex key (@24) and a fresh owner key (@56), so no byte identity is claimed. What matches: OK on both, core CU 1093 / 1093, core-owned 976 B, and the owner's Op 19 on it succeeds on both.
- journey (smoke.ts), same classes as smoke-b524fb4 / smoke-e9019d9: S0.code (the sha itself); M1 / M16 / M16b frame byte ranges skip a byte where the random matcherCtx key equals the old byte; M20 the Memo CU (core own CU 2072 on both). kpath: the CU-limit nonce (Op 4 827 / 827 / 920 / 753 / 491 / 464 identical) and the live Pyth price. keeper K0.ata: the ATA create CU (bump search of a random key; the core is not invoked). trade B3.effect: lastRefresh slot.
- Insurance `L8` InvalidInstructionData on both. `L10.00` is an extra vector (the new reject range starts at 10 B).

## Group A: Core Op 19 (#35), simple.ts C1-C17 + X1-X4 (rows-simple-*.json)
The kit's simple.ts (smoke-b524fb4) was run unchanged except: WK = Custom:100 on both sides (both cores are post-b524fb4), sha / lamports added to the C4 tombstone row, and block X (REVIEW-ae2be8a §1 (a) additions):
- **C4 (976 B)**: rent-1 re-fund -> InsufficientFundsForRent (account_index 2) on both; exact re-fund -> tombstone: core-owned, 976 B, MAGIC_CLOSED (`DEAD`) @0, rest zero, 2,842,800 lamports, sha **3b1bdb2f765db525 on both**; Op 5 on it AccountAlreadyInitialized, Op 19 on it Custom:100 on both.
- **X1 = C4m (464 B market)**: drained RESOLVED market close + re-fund: rent-1 -> InsufficientFundsForRent on both; exact -> tombstone core-owned 464 B, `DEAD` @0, rest zero, 1,524,400 lamports, sha **6eda2c9734e948b3 on both**; Op 2 CreateMarket on it AccountAlreadyInitialized, Op 19 on it Custom:100 on both.
- **X2 dest = the Dex** (program-owned, writable): OK on both, Dex lamports +2,842,800 (= the portfolio rent), Dex data unchanged, portfolio reaped.
- **X3 read-only dest** (a third wallet that is neither payer nor writable elsewhere): InvalidAccountData on both, portfolio bytes and lamports unchanged; then reclaimed (OK).
- **X4 reaped-key reuse**: C1's portfolio and C3's market keys are reaped (no account) on both. Op 5 / Op 19 / Op 2 on the reaped keys: IllegalOwner on both. The one deliberate exception to the fresh-keys rule: re-creating C1's key (976 B, core-owned) + Op 5 in one tx is OK on both, so a reaped portfolio key can be re-initialized. That is expected and not a regression. It was then closed again (OK). **NOT RUN:** re-creating the reaped MARKET key + Op 2 (only the portfolio key was re-created; the market key's reaped state and Op 2 on the reaped key were checked).
- C1 rent to a third account, C2 dest == authority, C3 stranger closes a drained RESOLVED market (stranger +1,519,400 net of its fee), C5-C16 rejects (119 / 119 / 111 / 101 / 119 / 109 / IAD / IllegalOwner / multi-fault IllegalOwner / IAD / NotEnoughAccountKeys / MissingRequiredSignature), C17: identical codes and effects on both.
- The P (Op 5, 17 rows) and R / S (Op 16, 8 authority-combo sweeps) blocks: identical on both (Op 5's `putPubkey` source move is delta 0, as predicted).

## Group B: Insurance Op 2 by length (ins.ts, rows-ins-*.json)
Bed: the lead3 setup on fresh keys (market insuranceAuth = the pool PDA, cooldown 0, delay 0, alice deposits $10 = 9,999,000 shares). Each vector burns the same 499,950 shares (shares / 20). The payout (floor(burn * I / totalShares) = 499,950 every time) is recomputed from chain before each tx. min = payout is "met", and payout + 1 or 2^63 is "not met". 25 / 32 B carry 0xAB tail bytes; 18 B is the exact lead3 W2 repro (17 B + one 00 byte). Every OK paid exactly the prediction (alice +, vault -, market insurance -, receipt and pool shares -burn). Every reject left the pool / receipt / market / dex bytes and the vault / alice balances unchanged. On ctl the 6 rows marked FLOOR IGNORED paid 0.49995 with minPayout 2^63 or 499,951 in the data (#266 confirmed); on NEW the same bytes give 515.

| len | min | NEW | CTL |
|---|---|---|---|
| 8 | (n/a) | InvalidInstructionData | InvalidInstructionData |
| 9 | (none) | OK | OK |
| 10 | tail 00 | InvalidInstructionData | OK (floor 0) |
| 16 | tail 00 x7 / FF x7 | InvalidInstructionData / InvalidInstructionData | OK / OK (floor 0) |
| 17 | 2^63 / payout+1 / payout | 515 / 515 / OK | 515 / 515 / OK |
| 18 | 2^63 / payout+1 / payout | 515 / 515 / OK | **OK (bug) / OK (bug)** / OK |
| 25 | 2^63 / payout+1 / payout | 515 / 515 / OK | **OK (bug) / OK (bug)** / OK |
| 32 | 2^63 / payout+1 / payout | 515 / 515 / OK | **OK (bug) / OK (bug)** / OK |

Insurance CU: rejects at the length gate 962 (NEW) vs a full 4,673 pay (ctl); 515 at 1,347 (NEW) / 1,343 (ctl, 17 B); OK +2..+5. After the vectors, both receipts were drained (9 B) and closed, and alice's lamports were swept back.

## Group C: regression on both sides + T22 payouts
regress.sh (kit suites, copied unchanged from smoke-b524fb4: smoke w0 trade payouts withdraw deposits liq keeper kpath), each side on its own funder, serially:

| suite | NEW | CTL | compare (compare-all.txt) |
|---|---|---|---|
| smoke (journey) | 115/115 | 115/115 | 110 identical; S0 sha, M1/M16/M16b key-byte ranges, M20 Memo CU (noise, see above) |
| w0 | 4/4 | 4/4 | identical |
| trade | 91/91 | 91/91 | identical (B3 info: slot) |
| payouts (= smoke-ee27982/payouts.ts, byte-identical file) | 100/100 | 100/100 | 100 identical (Ops 9 / 21 / 25, classic + its T22 165 B Op 9 row) |
| withdraw | 67/67 | 67/67 | identical (Op 7) |
| deposits | 89/89 | 89/89 | identical |
| liq | 54/54 | 54/54 | identical |
| keeper | 26/26 | 26/26 | identical |
| kpath (REAL keeper Op 4 via PythAdapterPusher + Hermes post, shard 7) | 8/8 | 8/8 | identical; Op 4 CU 827 / 827 / 920 / 753 / 491 / 464 on both (same arms) |
| **t22p** (new) | 25/25 | 25/25 | identical |

- **t22p** (Token-2022 Dex, base 82 B T22 mint, every dest a 170 B ATA read back as type 2 / state 1): Ops 9 / 25 / 21 to the auth's own ATA and to a third party's ATA are OK on both. Books are exact: only the market bucket word and the Dex bucket + vaultBalance words move, vault -amt, dest +amt. A 170 B ATA of another T22 mint gives Token-2022 Custom:3 on both, with no write. Core CU is identical (3,484 / 3,497 / 3,496). Conservation V == SPL holds.
- CU (cu-table.txt, every successful same-id pair across all suites): every non-Op-19 core CU delta is 0. The Op 19 closes in journey R6 / R7 are also -106.

## Deployment / funds (devnet; all programs closed)
Fresh ids, keys under ~/.config/solana/lean-fb14c64-smoke-devnet (never printed). NEW + aux by the main smoke funder 43mLgJQZ..; ctl by a fresh ctl funder JCNRfUHe.. (6 SOL from id.json on devnet, logs/00-funding.txt).
- core-new 6ib2aakCRk1VMEU7NiN4WVNUFUemdBT4DUhrWwcbL4Zy, ins-new HMYHRTzYSNVGzn1A6eUgVPiQrejfnz9AwBSRbHP9tgZH, adapter EH49Fj6c.., matcher 9WkN9JJy.., mock feed HYqS9K4j.. (the sbpfv3 build d046334c; the first attempt with the target/deploy build failed on devnet's sbpf version, and its buffer was closed and refunded)
- core-ctl CnwZGohCvdGHA25W27wDvFYhfnRVhNGqcMFW3QS4GZJZ, ins-ctl BiRXj17NsRvbigzVHPMAuzu82i7uhtKbwLqofBpLXWWF
- logs/99-close-programs.txt: all 7 programs "has been closed" (verified), no buffers left for either funder, ctl funder swept to the main funder (0 SOL left).
- **SOL spent: 0.9906 SOL net** (main funder 11.2810 -> 16.2905, id.json devnet 384.3425 -> 378.3424, ctl funder 0 -> 0: 395.6235 -> 394.6329).
- Of that, **~0.71 SOL is rent stranded in data accounts owned by the now-closed programs** (logs/98-stranded.txt, counted before the close): per core 151 accounts / 0.3375 SOL (87 portfolios whose owners were ephemeral script keys, 32 markets mostly with buckets, 21 Dexes, the 2 re-funded tombstones C4 / X1, which Op 19 refuses by design, and zero-filled probe accounts), plus insurance pools 2 x 0.00206, adapter / matcher / feed 0.031. This is the same class as earlier kit runs, and these accounts cannot be closed without their owners' keys. The rest is tx fees and SPL mint / token-account rent.

## Files
Scripts: run.sh, deploy.sh, deploy-all.sh, verify.sh, fund.sh, closebuf.sh, close.sh, regress.sh, chain.sh, cmpall.sh, keygen.mjs (writes mode-600 keypairs, prints pubkeys only), **simple.ts** (block X added), **ins.ts** and **t22p.ts** (new), cu.mjs (Op 19 whitelist flipped to ctl-only, plus ins / t22p sets), **table.mjs** (this per-vector table, rejects included), stranded.mjs, and the kit suites copied unchanged from smoke-b524fb4. Data: rows-*.json, bed-*.json, compare-all.txt, cu-table.txt / cu.json, log-diff.txt, vectors.json, logs/ (api-key masked).

## Per-vector NEW vs CONTROL table (groups A, B, T22): outcome, program CU (depth 1: core; insurance for `ins`), tx CU, log lines only one side has, full sigs

### simple

| row | NEW | CTL | same | prog CU new / ctl (delta) | tx CU new / ctl | log lines only on one side | sig new / sig ctl |
|---|---|---|---|---|---|---|---|
| C1.dest-other | OK | OK | yes | 1153 / 1259 (-106) | 1303 / 1409 | ctl: `0x0 x5 (Op 19 close log)` | 4BAqjmmXi8ahF1jdDS6N7EoDzE3s2x9MWUrqE4tJuqM4wosB24wyNLGcif7LFupq5iwZBBz8LS9hAgaPeovBtwjq / 3Yq36NWEEpYoDedJ7sypSvAp9MjJ8vQPmStcsjsKsct3mspjUfRgDqbmU1vHURfzMAp6qZw6zpWjX2bUGVNSxTt9 |
| C2.dest-auth | OK | OK | yes | 1152 / 1258 (-106) | 1302 / 1408 | ctl: `0x0 x5 (Op 19 close log)` | 3aU1p3UEnCk4QJYyUbXJuRpVEod3swtW9DLp2sm587QD7XMLzc9gndLCDd7VcwikhmD21PSjDTXHx8JWRsCJyj51 / 35rrBo3keXTkpZ5qEj16Vo2zeDFF1Awer8aaPcn5uTwnwZkkYg3xC1eujMGccJUKfaEkD6hyQPxJ4UNGpnpwt181 |
| C3.pre-resolve | OK | OK | yes | 474 / 474 (+0) | 624 / 624 | none | 5jKoGCcihwhqaWjsrNNz6fKjzHF23D45QifF6nbBFGiddjk5ykKMGc3DzpdSqYmY4hmo2Fw77EwwNDgaR8sAzwzA / 2Mys3oDTBwKVAWpD64UcJKd8NvjavWuRMX88ikyRbM481sXNHcwhQFXXQUY882Kr2iM5sdcrgVCk8QLfW3dQr4v1 |
| C3.stranger-market | OK | OK | yes | 686 / 792 (-106) | 836 / 942 | ctl: `0x0 x5 (Op 19 close log)` | fCjq34MfwamZ3kP3Jc1QzzM2x1xCJw4GoMWR5nNn7byEwaA2kd2CmwVK6obs2XcKgx6CyKouZEUbqW83dJnH1r3 / 2UCb3cweqBZsy73DpP8VopfGb8CTvR2YKhyyqnF6xdHMdbXAXBkbSzUKTsR1gvEaYHseKVkM5A4PCPc3NupjrKiC |
| C4.close-refund-short | {"InsufficientFundsForRent":{"account_index":2}} | {"InsufficientFundsForRent":{"account_index":2}} | yes | 1153 / 1259 (-106) | 1453 / 1559 | ctl: `0x0 x5 (Op 19 close log)` | 3ZyUBV9mqtSQN75KqDCzbBjCgfZijhzWatB8W3vfYT6DQh92c6eKUmY259f74JqiK8jsqzWpZ6h8eSbSArNuxzdg / 23htCJThyuzktT6v4YNMwTVEKmUr6mXEUWiawzWZt1wTgyavjRXQ2v2A3dDkFtyM4sXSbftZHkHVMhwPdnU2QnXT |
| C4.close-refund | OK | OK | yes | 1153 / 1259 (-106) | 1453 / 1559 | ctl: `0x0 x5 (Op 19 close log)` | 5gmByaRWxz38kBuLdWpcc4pK27TZRsoqhMYAJAJVJZHmYs6JFG9r6Wuztd72NFfQfLjLgxFfLvC2VnPjsjojjfdJ / 4qDxcdKZ2jUVkVs2BfFtJc1r1VKadBedSQvuGkEQZ9hpaVwgyUDYLoS2HP2f9NGddRWtoTHX5cNkyEjiryvzYscF |
| C4.op5-on-tomb | AccountAlreadyInitialized | AccountAlreadyInitialized | yes | 202 / 202 (+0) | 352 / 352 | none | 61rzGztumY1VwJwATfU1ncNrGqhWB1ZqtmKdwiWXenGxj43TgLeihVeRNM6R96TJVLKw1CevSuwvuCpqjFHnsR7q / 4eGtykk8thWEpNnqUuWJ2x9q97KMj2ex4zC49hRLLxho9FZPpc9eYQy6J3433eXzBovbfLatkBb4ihmhXd5ku1fU |
| C4.op19-on-tomb | Custom:100 | Custom:100 | yes | 219 / 219 (+0) | 369 / 369 | none | 3k1mkKg3w3QzBPtSVmDjJ5hUMTcdvKZwpe1UgrEFqS61vdXYNy6rMktGtTovsFmwV1Uasy7kCvpQBSVAs9rdsLMZ / qZwcLL9zsnRw5FxWVhvZQYmfm539T8jxBD5xtL6c3rEUVXKnxB4rJk4GadApDqaoxuCTMvHNzDGU92awXwVJ2Pz |
| C5.capital | Custom:119 | Custom:119 | yes | 248 / 248 (+0) | 398 / 398 | none | 5CrWYwhAnFYB2j9Bdu2Db6hFKQDde8E4Udh3bVUaN8AEBS4SrG3xDgJQTuEgqJEKd5TqDXEdibHu6VbLEVR9FyJZ / 4stCynbhRJNyzxdUj2JKrT5Y6vxFLZzLvAVQkHKjUH9xuoys7X66oVGQEmtntbqEHhSRLcZ3NHMm3FwT11hcm9fy |
| C6.open-leg | Custom:119 | Custom:119 | yes | 248 / 248 (+0) | 398 / 398 | none | 2inR9BQVV6JKcUaDjzV7VcN93ZQqMVpxdK3iQrtfB7vYBXRToMZiNo6TeZNvyn8jyAanoUEPMfum9eanMvXTFPPc / QVa8CEehVw7SbNGZqBL9Ek4iQHDHaTzehzEWZhcd6m6baifPSoZmXM1jgXYNjVYEUAD98d1MVHxPqbLVhCwTCYa |
| C7.stranger-pfl | Custom:111 | Custom:111 | yes | 234 / 234 (+0) | 384 / 384 | none | 58gjy3JV4RHzXSpnbZz81oPcQeizfpUtKz6fGZPXGtbmQ53U6WJsxAmpYkdYYRonm9cs9BUzYay6smu5QEBqyopb / 5xfRYBDC1YHqzrwTMmnHpRtFP782EGHhPALm4SLncpvidYm18QD9BZw9uVSDvevWHks7qP3a63ttfLZiuWDcjAFX |
| C8.active-market | Custom:101 | Custom:101 | yes | 227 / 227 (+0) | 377 / 377 | none | 59PqpUBi9b7UxjTEVJK9vdvrxkj2wA2S5W96uCBSuRardNr8EAaAii3GqZLasUVST51i37ShK8jb9G5XnjxkvztX / 4qoB3U5t19ZKVbsvPV2z2oJNYbimyzzu7NvkZq1vJnFaeNGiDMuDSmKeqDqaF2KNXdTUx3mVyadv7wfNL52vLiSz |
| C9.bucket | Custom:119 | Custom:119 | yes | 251 / 251 (+0) | 401 / 401 | none | 51NHqMAJa4df6EfUccPuoyZ3WqScQrGvqtxzzxVBFNZRmB8ZCxV2rix9WwoFq6CctqzBNQ2emqqzkcknwFXGXVdK / 3WkYAf1s58wZs3ujhvvxiYRrZoTsQtn93iPDREjE14k8ayVbp5CqMLdRqbLmchEbKmu6WiGZxGwqPtWz61hgqYAr |
| C10.acc-eq-dest | Custom:109 | Custom:109 | yes | 149 / 149 (+0) | 299 / 299 | none | 5LQsRtY3grh5FiLVdesJedUcLmT8E1ShLL9gXFE4roRNDtuR2bvEQJvo6rdLgsDWqJVZktj1HbURRPkKWSZTRkg9 / 3PTBy9VRe7aTvYCXL1FY1GJxBmdcKKVDKMz8PNvqFVNvL7iUyfVQr3Xx6hFc1yPRW5PZRXtu8Nzyx1f1r2j9E5Xi |
| C11.dex | InvalidAccountData | InvalidAccountData | yes | 183 / 183 (+0) | 333 / 333 | none | 3LsashoNU6p13oKQPcCS3e8XA24ZYxcaNEii1HzWtYKt2t1Hz3T4gVwVk5BRbhCSv3F8mbb2mWiN4aXcKPtkBX68 / wEeEa8inVCn3MT4mDw4QgZfnN4kGu1JgwtqZkwEpHHYLquvFyVvUxcUBf1LApg4zwjM51u6k4HXW9oK4xAus11J |
| C12.foreign | IllegalOwner | IllegalOwner | yes | 174 / 174 (+0) | 324 / 324 | none | 3Fk8vGfXVUmnDuypXsZG2ovQhmw6ABnf7hG1n2NDEzBRTvZok71Nk75joL7GMtqiDULAv7gPburKFKkf9Thzw744 / 2mz32VQW629hVg8nL2rwWRznREJ9TbBW9XSEBvZeorGWeiLv7xuVDShGhoCTBE79zjgHfydZnKG3kARyrvexB8KY |
| C13.multi | IllegalOwner | IllegalOwner | yes | 174 / 174 (+0) | 324 / 324 | none | 3CFq2Cjazh3dPBgGBn4WXEiVNBXH4T826qdvhiks4PZcfdVSt914qQ3ajY4e6iRLNHj3wZCrtRMPim8UmkyJvA46 / 4tX9JGZtu1JGaMQL1yvjceLTnbsMxo6YpkcSbPaR2X8WRgzw7arbxnouGHvAP2SYfrXcEYFv8BxjqnYajZtnut9x |
| C14.ro-acc | InvalidAccountData | InvalidAccountData | yes | 156 / 156 (+0) | 306 / 306 | none | 3A43R7nSAyFED8VM7nQ4YsiCjnBkLG2WECuiVtDdkiVompJVmrM8LkwJBuWMzAohELcnCv5jtvcsQmjU6doAJpTG / aAjwdfc5hHrw6dw3NUYWFEgLXgdfKa5wxqJx12o6YWy4DXYaoemHXWbALFNCs26sKCjtxtUMADSNAnFB6KcYfKS |
| C15.two-accounts | NotEnoughAccountKeys | NotEnoughAccountKeys | yes | 87 / 87 (+0) | 237 / 237 | none | 5ZHRmXHC9dcRS2vNPGneqnYGmqsKV49vHr6c2M7SqTjFJ9H4LwZDRUqs9mQMjyzAwJwQ5UKt9UVzVneBE2Bz6WMS / daUCMTWq422HiRMNFc5e6ijyFtdBSm5FVX8HPP9QVH7TjUwKPmocUbAzHEcAw6LvcxHfhSFEyjGDobR1H65P4NE |
| C16.unsigned | MissingRequiredSignature | MissingRequiredSignature | yes | 186 / 186 (+0) | 336 / 336 | none | 2w4TTbsTEPLLZDnV9REquw183bCKm2Fh8pv24WoebTUxVbJZMrdipHjMoj98gxTbpCL5x2jhV3NmBB4L48EmpyS8 / 2tqX9sz9bvYobLnoF4CRp8BybhBU4zk7KdhXbBhHf294kd1bKuYt2uVosAQi2JnrmGBehhqy2GY5ZVWFLj67BpFr |
| C17.close-dex2-pfl | OK | OK | yes | 1152 / 1258 (-106) | 1302 / 1408 | ctl: `0x0 x5 (Op 19 close log)` | 21Jgr1P8zWxgw7RarAXzX1XDo7Mo8vKFJcnHNHTRA5yKGsFY1GimWb7vDEUuUFpzfmD8bPGwAVJUoTyP1wUsN7o2 / 5CnvzvQYyNckfvrzS6wvZFX8hxZefkqmXNoCc8MdFYduzFYASb4WLobY1abZebxYdNNHBWzjLebvx3uK34XNo8mS |
| X1.resolve | OK | OK | yes | 474 / 474 (+0) | 624 / 624 | none | Cs5EWSCaCLoSgd9mTrJuhu6ttUs7YyPGhN91r1gY3RoGMW5AEhsLLhpMspF242NNLdzS3RPvNRUE95Vfz5H4Wb7 / GZ5sSo4ZavQZ3x5DbHCqY9VsJFV7Z2rZ8NB2WYnWe2ZfG1urTssdNKq64dnvkJMAA6cTVMyEsSAU2uTSfF2xWCF |
| X1.close-refund-short | {"InsufficientFundsForRent":{"account_index":2}} | {"InsufficientFundsForRent":{"account_index":2}} | yes | 687 / 793 (-106) | 987 / 1093 | ctl: `0x0 x5 (Op 19 close log)` | 2teCwNHSJfanUiJyzY8XCJVhQECp5Qxt72YYA6UxuGt37MNVkMtLYyeyn7NXMDQM4GdkGmeeEEHjuonnwoTZJBdD / 4CyEHJudo8HiyeBaT9sSpFkjmL4tx8typnipadEBcqUxZvWsBKeDaPXM3StAPU2cvfbkpvuZEqqdaRw6YPWxawpF |
| X1.close-refund | OK | OK | yes | 687 / 793 (-106) | 987 / 1093 | ctl: `0x0 x5 (Op 19 close log)` | 2paxKG4NqZvr92p7oC96y2tbp6g3dvMdBe19e8Af4p4RVTVyWS1NCMnVjoMyMRhn3tRBBVe4p3ABYVwxMoZJhgfZ / mswtdzNh496mpm5HTLTYswcfpYMgLnZwNeDDhczh5Ahf1TJcbFFYzhkPfLH8VHYxcMDN98Zim8TNG2cMtASu4sr |
| X1.op2-on-tomb | AccountAlreadyInitialized | AccountAlreadyInitialized | yes | 232 / 232 (+0) | 382 / 382 | none | 3G3HhK9U5tPZFrE4sJGve7JieELHtcfef4r5oh4psRYPppVqQZTZ3UpMn6gY4JEcLWu5MUGs5hZufZ6BoZKQs3Kn / euzAmrJzJbq3yD5kAg5SanE3z4djWVkVrW7Vf98KGoXGABaxXWbM9yyMBD1BtVJ9X8noWJPzFFtSeCS8vR6c4K3 |
| X1.op19-on-tomb | Custom:100 | Custom:100 | yes | 224 / 224 (+0) | 374 / 374 | none | 67XRNjXhEp5qW9S13sUr6FotwH7abbRGEuhsH5rjiUEiEdyydfuZcYDV3NW5vPoWEBiPaGLeKQzC4oQFzmLXD38F / 5MwBQLs2LRhgfXhDLNXms5MZPjSeGfLUqBnvgWRwBvUNZxwBB1VoCubafroAV86XvEFGEemdUT7qvFp9p443myTi |
| X2.dest-dex | OK | OK | yes | 1153 / 1259 (-106) | 1303 / 1409 | ctl: `0x0 x5 (Op 19 close log)` | 417iRuhVTeZVJeQ3DcBDfyeo7wk3RFJBEXWQbCKuKx6rUQR2bxNKF3XAqcPvc8TxpgwoXwsiv6Uxtwinwkj3Brsf / 4nY9N7NcjtLuYukRGDzV6raUFkvc5v5P6EyGQEL8eMe842hxBnZB9oNbWzD28cJh5c2ayXPRaCBujMJYGQmiMJvz |
| X3.ro-dest | InvalidAccountData | InvalidAccountData | yes | 188 / 188 (+0) | 338 / 338 | none | 3dAc335SynhmXsr2bVTMtLMHiKkJzNdv1aTa4kVxrZjCPH5LC8C5T34e67LL8mrZvsgE2DhgDnvVRXyUGN6fuTzS / oVzmbaAb9PyymtTRpUthkUNJV51mzjjMo2G5Pe8rCak1oSomQK1jbkSvbAkLyLj1U8AXZHyCDXY8twihMQkqBqk |
| X3.reclaim | OK | OK | yes | 1153 / 1259 (-106) | 1303 / 1409 | ctl: `0x0 x5 (Op 19 close log)` | 3ZKwvs1ZxwW7SKnRwapwFWwAomiFKZ6v7WEWUcLoMzPpbnnzs7k1B84XmhvZBDW3sqYgGKQiLhj1ZBZjqWcvXiEw / 3qoWQwUoM4ZYSSU1p6hNyd6CepRYp21jGnBAkMtzpR3RgUnGXi8Sfh7y7fL9QHoyGPj8N9BksBNwon7DRVpdSMfD |
| X4.op5-reaped | IllegalOwner | IllegalOwner | yes | 188 / 188 (+0) | 338 / 338 | none | 2M5aWodHbYyEwnZVqvxtrM2Xej251XKQDGwaS5WJHtCnmiw35kshR5LLrwRgA98kktyZgawoi9azVxkhoeuw6oav / 2dDmAkvxHvHQm7cy5JUzyW8nUUgjeLANwn5Y2YakixySXRu1bF2AJkgEw6T9PCSXNLGS8kVNVHKQp1soD6vaCXWW |
| X4.op19-reaped | IllegalOwner | IllegalOwner | yes | 174 / 174 (+0) | 324 / 324 | none | 2D3fQPnyc6gGwqJBZPYGDcdNwNoqULGzAriA76K3aKjRACKAps7B245rWPTyhwrfUeFF64Ro3PXGgDKzyvr2BHB5 / 3mZceJbj5smpFf7FKa5KY7ByQ4yVm3tx2PrkCLvmsAG3jpWJF9UWYqNaCE5YcuNF4pvBjYP8kprx2GA9wFHh5PQX |
| X4.op2-reaped-mkt | IllegalOwner | IllegalOwner | yes | 220 / 220 (+0) | 370 / 370 | none | 3uXgBGgidw6ZCjJFtMa36a4zpY237UAULPkSPm1wAeF35np1PrmgzA42F5K2nfRBTQYaez951viyUJLT6VUzkRgm / 5jtmCQhk3jpMs8yth9tbKFHodVeoagzCEHbQPActNo676qC16ZZTfy9ZthpALWf4VZrZs1bNavVXZWHSMnDWfM49 |
| X4.recreate | OK | OK | yes | 1093 / 1093 (+0) | 1393 / 1393 | none | 4hFSXJF7ZN8D79pFEfUCaodDJPJqKN7m8eQRj7igXd6PWZ6pJYQcXxFJ7TRjX3srGg68G7P724ZiCEqDLsXPRAbu / 3RdyM1UYnNuuNv7SA8KCsDPKQq1gXNX6KGR9VBRCUo5RjLzYZ8tXvPgWrgVoYF7qbiuzxzN27B4SsAedLqFoPF36 |
| X4.reclaim | OK | OK | yes | 1153 / 1259 (-106) | 1303 / 1409 | ctl: `0x0 x5 (Op 19 close log)` | 4JPrUKKLmZc3cVhjQHVQWPNHdoHx1eyDybBQqJiCP5vmgh72xr47tak6jN1AXtPkNTmAFgXt14amPA2kvzctVd8z / 2Hm64yjEwLMAy15kjL2RjMq2nFDcGYSAzr8x4V8eFVLHtHBYEWPJCGBUdHCdUAzRR4kcP4TrDTnQKw7Gj9wETHve |

### ins

| row | NEW | CTL | same | prog CU new / ctl (delta) | tx CU new / ctl | log lines only on one side | sig new / sig ctl |
|---|---|---|---|---|---|---|---|
| L8 | InvalidInstructionData | InvalidInstructionData | yes | 699 / 699 (+0) | 849 / 849 | none | 67Qsz4uki59GXUbpDnmPmDpSLdH7GEGAiKSZM1AdREox5Uzq2duz5wAzcJa6MSkxKyvad6ncXveqAxgDS5frH1rX / 3WyeBwoCRF7cnZN9fddZeQqERU1A7jjhxY2uAuRVCLtPak2gHE4BNwvaoZeAYXxiEFNWPEpj66CGZkMWMB2NDVfq |
| L9 | OK | OK | yes | 4675 / 4673 (+2) | 4825 / 4823 | none | 4bWvj8UCTxsgtwFbJSszaoiV9K8zeQJdz9PCoQooTHYrXVDMq6xdhKQqh8VbG4cmkX4p9ox2pGZC1CcM8DTMFGyK / 4DtoD7QeV5ZH9jX7y2BXPBrZDNRfnxzdWKVcHGP5VJZ3X6BrHELuveF3PMZ8yLEvuc32z3y6pwx3CUvSRoHawTLG |
| L10.00 | InvalidInstructionData | OK | **NO** | 962 / 4673 (-3711) | 1112 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 4Rrqh3TF5qkG5fPEzgw5Cvs9N5rhW4vGKjUbjhzhe2UKjq9Q5zAY3MHyK5sVp69E3GKXp4LWADUR4Sc6YBp9Jozd / 3ZJz6Q7o5h1PjvdxAX2jtUzUYDGjBbMxHGFRyTPSJMe2dayvWcy1i4enoZVYf1NQQsjhHYccgYsnJicGFX5pkPFY |
| L16.00 | InvalidInstructionData | OK | **NO** | 962 / 4673 (-3711) | 1112 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | E5WfUnJXSuqytwEPaTjbVVot2GrMi3xzjyxY2LLBRNaNkgJUcb85oz9CwCfgGp6FkWc1DFqKi7TH3ZWdznRZiZi / 2HfgreAtD9y9qjDwcW92XUE6qL5fNM6JCnswtMDWd9XFtfY4VLiz93rARDMMA1swVai6txs8ieXztXTeuvh9boir |
| L16.FF | InvalidInstructionData | OK | **NO** | 962 / 4673 (-3711) | 1112 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | Rz2dBZPV2YkmwyYpFrvxkYiKEa15XrCa66nWyG9Dhg2xFFPDMbNkTqMpoo3ZTxUckWJGpS1M2UETv1crxaj32Jv / 4iCMWh1Q15Ys3aQWNf1uy6dVZAxkemvntdBm5Uw8y1e28jpBJQFEoj1y9111DMTshkvR7FNb3M3r3BbTtVYfaAZW |
| L17.min2^63 | Custom:515 | Custom:515 | yes | 1347 / 1343 (+4) | 1497 / 1493 | none | 2YwGccfuc6hpxHdNCqpDvkNCtnPhcrHcSFZrMWvMEM7Jgo43yAt1CcWfzD17XUzUXujY9pqbR2mcnoViWcA2a2fj / 2mJwnNwmJDqaZ5fwqc8ExHgwGuXoegmGaGYx3h41DVgMZX6DPuABtNCDbkvNCMC85iVsRA5n6apv7ngpYmbc5dVA |
| L17.minPay+1 | Custom:515 | Custom:515 | yes | 1347 / 1343 (+4) | 1497 / 1493 | none | t3U5zZtGXccKPXmyiZZRyqDzsFa7GVC3yeBkrGqQXSSAULPUndghSw8XdLbmpUR5HFzqouaZX3MBuMg6cSGuTLg / 37fQWDWoutobkJCkDXTw1XTFBxmrK4wEWqAv1EmswuEiDFEFoRgkJsgZMCuJVfrsBbaBUgvqxHNXGNBxrgTukndL |
| L17.minPay | OK | OK | yes | 4678 / 4674 (+4) | 4828 / 4824 | ctl: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x7271da, 0x7a12c8`; new: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x8954a4, 0x90f592` | 5hxSPbePYrQcsaiv5wdLSCsMRk52VduYKQRcLn7Vv26NVa1EaWwDtXqhChFLRXukeuPYA4sSf2GwUcCFSWbGqTDz / 1pHwmrmx7NarDUeWH5g2Z8ph8ZpyrESqeJUdyJXAFA9chQrd2XwGFXkwoY5Gb4EX5F62fc7o8dLFreiuV5Uz9bZ |
| L18.min2^63 | Custom:515 | OK | **NO** | 1347 / 4673 (-3326) | 1497 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 26kfZ1j6mMyhTHbJX78EHYEU6RBkswS3N9XvN76RGDcYCNwrQ7WLFzQmFTT2gHSk4E8pVk149JpCG2VcQMASgY4x / 5pZcQXkCsXscdQ259fjEVZCYBsavHq7LKyAKEsgyaEgdJkyavpgjywvVUv4nr5fkjiQPuACJWWU9Pzfa8XaJWUJh |
| L18.minPay+1 | Custom:515 | OK | **NO** | 1347 / 4673 (-3326) | 1497 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 3CMEw5hMAmhL94K2zF2Ekqbj61RhWooXPYKYqdKAbzsKL1SuBpAmXHB9TdPPWpqx1eAGv2btWpMdFNPvX4e8Q4S5 / PfZP8wRuSHfK63hyozcUeLLNsuQmycDyXBFWfoK3fCX3f1GDTZxM2R2jm1KfewWFFEiVGPn2apCiFta95x4ndBT |
| L18.minPay | OK | OK | yes | 4678 / 4673 (+5) | 4828 / 4823 | ctl: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x5b8f10, 0x632ffe`; new: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x81b3b6, 0x8954a4` | 3p1FMuT8giGgTJMKuD5BYLJopnr689msB8zVQJjR3N29G8fBBwMLuBvBSUaf9r9dTGCGaxTPg4KKwLTWGqhjVNRj / 4cqfysUm3487bhHqCWBdKzNyBnRtPU7aSfuwL7BhxCUL6zWotSJwbk6H6ViPXFo8kJLs8yJ9kgk4Dkn6DwjLZiwP |
| L25.min2^63 | Custom:515 | OK | **NO** | 1347 / 4673 (-3326) | 1497 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 2Z3tjDVgny2ip2Z7z16SBXWBsFjqg6yU6LC5fYKoGUniy1fksqem5GVZRE4uxNCn1jcKxGMnKxtVgh9QzfPzcou7 / 46rNFXPZeSeo2jXCvUBEriJWsDwyXfhAnZEFHB77Xw28fq7uS4b1cL1VRdXFe5RhdgDP6kUemAjf8wDd8Q6CMtpB |
| L25.minPay+1 | Custom:515 | OK | **NO** | 1347 / 4673 (-3326) | 1497 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 3UfPu4porn4FSALX5zL5ZzHBrRoRmYVzmGqYfkGdDA9EjBw7fRTwqvSekR9FTSrtLEzYRqmR4ZGc6xMsTJuPNENG / 633sGvN6qhCWffMB8nVRtbqm7WkvuckvkMZoX2681KpZEXMAZbKkHLC7SoYHJPNoqsY2ChcSFASYuDdhN1PkKhMV |
| L25.minPay | OK | OK | yes | 4678 / 4673 (+5) | 4828 / 4823 | ctl: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x44ac46, 0x4c4d34`; new: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x7a12c8, 0x81b3b6` | 2XVnUp4C8J2o7ZgWcN3Ah1VBf26YQCsFYhvEnTK9KEo1hQnmqjuu9K2JPih95pQGz2QG1BvHgiUEKwDSZpAtaG6D / 3GuPLv5asTPPYhTf845hLju5SaogiZPj6UcGaRdTNVNiLoCDCTUe66spFvQ5RhufdEDBJDvpnjVaeUD6qFRiZtHe |
| L32.min2^63 | Custom:515 | OK | **NO** | 1347 / 4673 (-3326) | 1497 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 53xPMEaFA75ZDXSRfJMaXM9maDti15btc4eUibgWiRpMeApxDDYfwPEWeW8jugS2tYdnTTpDUb8UgFfXUBYVSApN / 4dSghDbZcPrDYgwLn58kG3EANxZX5x4Ndc2orqe6uDQF6iW7NYtwtZDTcjkuRrcqogX6maXDwnd6w7QQBt4ZFxeP |
| L32.minPay+1 | Custom:515 | OK | **NO** | 1347 / 4673 (-3326) | 1497 / 4823 | (outcome differs: 8 ctl-only / 1 new-only lines, e.g. ctl's core CPI + token transfer) | 4xYqsWDvQMbf4DMNrsBY6a6Eiaqc7c9YyMHXY1zNq8qpc7yFL5CFAeRgpxKfrJbsfYQMfXuKvhEcJaF6X8sMExzU / Eo27sh5tXqPB7Zi1LE82iubPTfZoqxx2DkaoD1sQRxvNcE7c4URUMbVqBwvYufb54Y4X1erigHfN7cN5zUaEX3f |
| L32.minPay | OK | OK | yes | 4678 / 4673 (+5) | 4828 / 4823 | ctl: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x2dc97c, 0x356a6a`; new: `Program log: 0x35, 0x7a0ee, 0x7a0ee, 0x7271da, 0x7a12c8` | 3nPocRGfSUvPYRYZ46YWnUZ621oGi5t8DJstBzMMbUCdUf9erRYULLGjYpNyLcLpTxzHXfUbJRHAhLbavohPecgX / 2vofus5kEyVFoZPv12WnYMHdqFjyBfNgLjoMEEoe3q8mYs66DxaeoK17B72UNGUWGEZ5Qw6QP87KT4SQ4Gdzy8gb |

### t22p

| row | NEW | CTL | same | prog CU new / ctl (delta) | tx CU new / ctl | log lines only on one side | sig new / sig ctl |
|---|---|---|---|---|---|---|---|
| S.trade | OK | OK | yes | 4626 / 4626 (+0) | 4776 / 4776 | none | 2ucAXBM9YUBLzEpTPdGeDNDFQRuznP3h7Wt97EPGTCGsYtododVVL9rrcvavA8qxc5qvNXmvBPS5RtKPj3r5u1xC / no4tL68rpAqLc846mQZRZzjcemuq2BrSodGQuzafFULDt5GPy7ahMnKoff2EvtLjzmHaTY9FAR5bkpW8fAsEK8V |
| T9.own-ata170 | OK | OK | yes | 3484 / 3484 (+0) | 3634 / 3634 | none | 3jiGqXFDhE7mbTR5Gy7jbAGThGTiSqFJy72aTV4mJLHengEQmvY7NAj4DtQEk1NvfbmggksEWZxyF1TryaRarcU8 / 4DXpbec5v1UjP3jWpJSZacHAVbEWzd5X4pepbaowaH2MYv3LuQ7QSZQnFoATBPvpRcTERzTeLRtyv4FDcyHSrJc3 |
| T9.third-ata170 | OK | OK | yes | 3484 / 3484 (+0) | 3634 / 3634 | none | z5WUZS4uxvjrTxZEjbsXx3a7mwsDHD7bxGQX9Cc4LLavREx7K71vd2ZgxzsEZ9BoVhcYCA2PG4QxXJGmPHufzL6 / 4J9YWXoZyn5NRUKUcZyCJugR3s9JGqo1sm7id6Xci98Dm5wwmcpMD1CoFuHfgLCMcgZTqwgZb7i3SAsK9fqu7VVN |
| T9.other-mint-ata | Custom:3 | Custom:3 | yes | 3390 / 3390 (+0) | 3540 / 3540 | none | 3p5m2em2FHqfYT1j4ezfKnx1p6uhZohXqeVVBbFoTj3kEXGr3ndQndHjHnnY7G24vappWqsRuUNgVJnucAg8dDr9 / 2pHNc46LbDzTDVdYjGWPDwo6Ln7qaXzPEs7zAZkKr6PDHvefg4QcY483Yd6bAzeGhTcnDdSWzr5PLDpc9zrBEcM7 |
| T25.own-ata170 | OK | OK | yes | 3497 / 3497 (+0) | 3647 / 3647 | none | 5gKiC1CNkNykYQUYQssC2UW6HZT1rnKgVVtKnKfccHHesvp7Bc4iZZu168Mrbx3TfkG7Aeod27ZNQoekfwwqFVRu / 47GBnipstEdibtKCowrckBFJNAoG8RgB6QjbfehKLLt26adctdcKKa487yiw1SyZ2uWVgeDpSac3ZbjiDhT8ATdR |
| T25.third-ata170 | OK | OK | yes | 3497 / 3497 (+0) | 3647 / 3647 | none | 32anbSDyrMwCTe2xJ6yAxhnsvqT8EnYTQVCQriBaYe17jgJY4t9xLByku2kmHVyqzaWNRL8uNYWzcYMSF7iGt9pv / 3UnCZgZYaEzbgQXzYfzvQxrmCSb9Mnu9aBJfJA5AnejPT1VYkktKxGWMg6fcBvBoU54B1uxC7FFUwKjLraFpDnLQ |
| T25.other-mint-ata | Custom:3 | Custom:3 | yes | 3403 / 3403 (+0) | 3553 / 3553 | none | 39ZAHbPtf1kdQ3DXChjB5CXjYxCohyHDE5FQLDzs174Lw2DvmZNtBXnArjNmkCesvM88naP87jN5yfHLSmVsVqkJ / P2ixRghvogATq4W95UbLreCiKsc65RDKBWXJr5SjbTbPLmqHotwYNfaew2iDQBLUrr5yYFjdYQNqV4UzyCtPiYz |
| T21.own-ata170 | OK | OK | yes | 3496 / 3496 (+0) | 3646 / 3646 | none | AXzzFAYPsAqhLLLSM6Vx95FgoENRWi87Kvw6rUFMigJ4LYhHyajfg1c4qq8Q3fnjnHntMSg51Wg8P4cGZeHwmDD / 3jD549MQAxyqxwuV3zUNofRG12BUw6bwwYHveR4eDkp3WzVW6rH2v3kHWqp9ebgTUAGTirdu4vSZdQpJoVgM8SyP |
| T21.third-ata170 | OK | OK | yes | 3496 / 3496 (+0) | 3646 / 3646 | none | X69z7ho2h46azSDoSNrajtD2uTsHMR6mi672deYuD5qrBVmsJLZ6kMRZYcRa7LRmXhWnp38foUtJbcye4kax3Nv / 5HGKjVywPmSoj3qqMTa35YQjVoCqGrQwirGmmkdVhveinipcs4SxrEr6vVEeA9F3fnEwYhtQQq8Lt8QYXJPiu7sh |
| T21.other-mint-ata | Custom:3 | Custom:3 | yes | 3402 / 3402 (+0) | 3552 / 3552 | none | 4snXihpDZ15hrUTW7oij2a19NU3ZP4HeJrPojzXCJWnhQoFqVmtHtX5DbHhsJcVbcKrVEL8tSijEBeppNi3aKpGn / 3gecvJr4DtctZG4QuGggiw54kxXBR94C1qWJYAhg8nbQuHgPYGWsMN1m3eN5uHj3wuZ5BMFGALrCTGRLtbjdsej2 |
