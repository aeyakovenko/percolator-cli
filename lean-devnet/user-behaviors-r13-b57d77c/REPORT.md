# Devnet user behaviours vs proofs: round-13 ELFs (1fe22d9 bytes) against percolator-lean b57d77c

The frozen round-13 ELFs were deployed to fresh devnet ids (38 ok, 0 failed; hashes match the pins), together with the governance and incentives modules. 104 journey rows ran, and the vault balance check (vault == token balance == sum of buckets) held after every row. Theorem statements were read at b57d77c. Matrix: `MATRIX.txt`; rows: `journey/rows.jsonl`.

Matrix (17 flows): PROVEN 1 | PARTIAL 8 | GAP 4 rows (3 gaps) | EXCLUDED 3 | n/a 1.

Filed:
- #172: a winner whose gain Op 23 cannot realise (market underfunded at close) has no close→realise→withdraw theorem. bd627d7 restricted the deferred chain to long takers, but on chain a short taker was left with posPnl 7.464474 on a slot Op 23 did not free; the long side over the front budget fails hPost1.
- #173: a winner on the same side as the AMM's inventory must close by a NETTED (mode 4), LP-growing fill, since mode 1 is refused with 121. Both #168 chains need mode 1.
- #174: an insurance LP who requests a withdrawal AFTER ResolveMarket has no exit theorem; every insurance exit theorem requires the request on a non-RESOLVED market.

Checked, not filed:
- A buffer LP charged by a bankruptcy during the delay: excluded from the #167 floor, and the exclusion is documented in INVARIANTS row 20 (by design).
- Incentives LP principal paid cash-only while fronted: documented, and waiting avoids it.
- A passed governance proposal can't be closed: rent only.
- Vault LPs across bankruptcies and a resolve each got their cap; marked PARTIAL as a duplicate of #150/#152.

Not run on this bed: reward claimers, partial or takeover liquidation, close after ADL, cancel→requeue, and the ETH wind-down/resolve.
