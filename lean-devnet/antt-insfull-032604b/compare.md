# AnTT InsFull (ops 0-5) vs lean 032604b insurance_module.so on devnet (test #3)

AnTT ELF: insfull.so sha256 92e2b3f84aa5c09c21179f168c186fe6e0d2b66c02cdb0d81c36c78571c44a7d (184,992 B); lean: frozen-032604b insurance_module.so sha256 d7bb33e107f13d1e366bbfb612ba0a8fa9a19d328720810e5bd19122e98bcba4 (29,352 B); Core: frozen-032604b percolator.so sha256 642e7ef273b8affe89242caf1aea61f7cf2b9dc5dd31dc156f96e3186b3cccdd (113,920 B).
Stack (test #1): percolator DCsAd2AniMtW6DDjAPPSmCpfgpgrhPxCKJpMa5pMRrao, insurance 4if5gPBCXRCXesaea75J76cGSHYwEwWeNTPaUxyCdufV; matrix DEX Gja8SpAkwFQLidrRSyPSz7k7TjpywtssJ7R6Sn1oLe2g (fresh, stack test mint 6qHhkSTXvza1Su48Z2xvNZ1QfaGGotC1Nq3jW3MeK83X). Withdraw delay D = 150 slots.
Upgrades: ["1:core(032604b)@534740691 sha 642e7ef2 (113920 B)","2:insurance(lean)@534740752 sha d7bb33e1 (29352 B)","3:insurance(antt)@534745067 sha 92e2b3f8 (184992 B)","4:insurance(lean)@534748241 sha d7bb33e1 (29352 B)"]. Extends: ["core(032604b) 113584->123824 (+0.026368 SOL)","insurance(lean) 27944->38184 (+0.026368 SOL)","insurance(antt) 29352->184992 (+0.400773 SOL)"].
Saturation state reached (before (a)/(b)): RH: I 18428173381757342595 + F 45148523418810000 = 18473321905176152595 (vault 18446504073712897295, supply 18446744073709551615, totalShares 1000003345680); ML: I 18428173381757342595 + F 45148523418810000 = 18473321905176152595 (vault 18446504073712897295, supply 18446744073709551615, totalShares 1000003345680); MA: I 18428173381757342595 + F 45148523418810000 = 18473321905176152595 (vault 18446504073712897295, supply 18446744073709551615, totalShares 1000003345680); MX1: I 18428173381757342595 + F 45148523418810000 = 18473321905176152595 (vault 18446504073712897295, supply 18446744073709551615, totalShares 1000003345680); MX2: I 18428173381757342595 + F 45148523418810000 = 18473321905176152595 (vault 18446504073712897295, supply 18446744073709551615, totalShares 1000003345680).

Columns as in test #2: status (impl), CU module / Core, events (slot -> <S>, slot + D -> <S+D>, marketId -> <MID>), account deltas (changed 8-byte words, keys symbolized, pool bump masked; matrix Dex / vault / funder ATA numeric, not compared) and the full log.
TOTAL: 4 mismatch(es) of 304 paired rows

## Matrix, lean control (ML, lean) vs AnTT (MA, AnTT)

| step | ML | MA | INS CU ML / MA | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |
|---|---|---|---|---|---|---|---|---|---|
| init Ma.ins: cooldown 7 (PDA != market.insuranceAuth) | err 506 (lean) | err 506 (antt) | 417 / 1303 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: percolatorProgram = token program [hand] | err [1,IllegalOwner] (lean) | err [1,IllegalOwner] (antt) | 355 / 1185 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: dex = Mb [hand] | err 501 (lean) | err 501 (antt) | 390 / 1261 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: quoteMint = MINT2 | err 503 (lean) | err 503 (antt) | 474 / 1400 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: market = Mb with Ma's PDA [hand] | err 506 (lean) | err 506 (antt) | 417 / 1303 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: cooldown 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 304 / 1090 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: withdrawDelay 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 306 / 1100 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,279 [hand] | err 103 (lean) | err 103 (antt) | 308 / 1110 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,280 (< rent-exempt 2,060,160) [hand] | err 103 (lean) | err 103 (antt) | 308 / 1110 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: bump + 1 [hand] | err [1,PrivilegeEscalation] (lean) | err [1,ProgramFailedToComplete] (antt) **DIFF** | 2760 / 3647 | - / - | - | - | same (none) | 0 / 0 | **DIFF** |
|  ↳ 5NgjsJB9fo1gYumyPeKNejWyrgkW7nD3a9ad2qjREAuLYNcp71uPvM1gJnXXTPkHKx9VrTeoAkDpUcKDZUzbB4Vs / 4ASAnfb2W97KJgpLBuHKH2PeSVP8z4JogbkxQReGuawTUaWsxdrycdVB2ryVWdhezaGC5XppiD7GAtcMqz8yaaTz | | | | | | |  | | ["#5: <Ma.ins>'s signer privilege escalated ≠ Program <INS> failed: Could not create program address with signer seeds: Provided seeds do not result in a valid address","#6: Program <INS> failed: Cross-program invocation with unauthorized signer or writable account ≠ -"] |
| init Ma.buf: poolKind 2 [hand] | err 103 (lean) | err 103 (antt) | 302 / 1089 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins PDA with kind byte 1 [hand] | err 506 (lean) | err 506 (antt) | 418 / 1313 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 17-byte data [hand] | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 252 / 925 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 26-byte data with delay 0 (PDA has D) [hand] | err [1,PrivilegeEscalation] (lean) | err [1,ProgramFailedToComplete] (antt) **DIFF** | 2756 / 3642 | - / - | - | - | same (none) | 0 / 0 | **DIFF** |
|  ↳ 29K3EXk1FHU8WZ4MYGwuSQSJFTPu6keX7Erxnsfkwot4z7vXLrSHQoHZ6A7QfXZFBTspWbmahzP5ofJdRca8qWMU / 4f3eBrauPzDEgbGA3o1wzz1vCX8LyTrnq1SE6A3pFtWaWW5MUgLaBLDZpMMTz5oNdCyu8pajMwntZGHRiQAKTRoj | | | | | | |  | | ["#5: <Ma.ins>'s signer privilege escalated ≠ Program <INS> failed: Could not create program address with signer seeds: Provided seeds do not result in a valid address","#6: Program <INS> failed: Cross-program invocation with unauthorized signer or writable account ≠ -"] |
| init Ma.ins: system program = token program [hand] | err [1,IncorrectProgramId] (lean) | err [1,IncorrectProgramId] (antt) | 278 / 1004 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init: market = wallet U1 (not a Core account) [hand] | err 109 (lean) | err 109 (antt) | 233 / 280 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: payer U1 not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 255 / 930 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| InitPool Ma.ins (kind 0, delay 150) | ok (lean) | ok (antt) | 4511 / 6356 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Ma.ins,U1) | 0 / 0 | same (11) |
| InitPool Ma.buf (kind 1, delay 0) | ok (lean) | ok (antt) | 4505 / 6353 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Ma.buf,U1) | 0 / 0 | same (11) |
| InitPool Mb.ins (kind 0, delay 0) | ok (lean) | ok (antt) | 4503 / 6335 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Mb.ins,U1) | 0 / 0 | same (11) |
| InitPool Mb.buf (kind 1, delay 150) | ok (lean) | ok (antt) | 4513 / 6365 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Mb.buf,U1) | 0 / 0 | same (11) |
| init Ma.ins again (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1141 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.buf again, rent 3,000,000 (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1150 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: first deposit 1000 atoms (<= dead shares) | err 103 (lean) | err 103 (antt) | 1041 / 2539 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: amount 0 [hand] | err 103 (lean) | err 103 (antt) | 819 / 2109 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: fresh receipt not signer | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 1058 / 2604 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: mint = MINT2 [hand] | err 503 (lean) | err 503 (antt) | 917 / 2251 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: source = U2's ATA | err 4 (lean) | err 4 (antt) | 4524 / 6897 | 1894 / 1894 | - | - | same (none) | 0 / 0 | same (9) |
| dep Ma.ins U1: owner not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 705 / 1883 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| dep Ma.ins U1: market = Mb [hand] | err 502 (lean) | err 502 (antt) | 892 / 2218 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: vault = U2's ATA [hand] | err 113 (lean) | err 113 (antt) | 3095 / 5468 | 465 / 465 | - | - | same (none) | 0 / 0 | same (6) |
| dep Ma.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4565 / 6921 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Ma.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4553 / 6848 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4565 / 6921 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4553 / 6848 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | 1000001 / 0 | same (9) |
| core op 8 DepositInsurance $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 8 DepositInsurance $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| dep Ma.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4621 / 7010 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4601 / 6938 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4621 / 7010 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4601 / 6938 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.ins U3: 1 atom (mints 0 shares) | err 103 (lean) | err 103 (antt) | 1099 / 2636 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U3: $0.500000 | ok (lean) | ok (antt) | 4621 / 7010 | 1809 / 1809 | 52(0x7a120,0x5b8d8,0x2fd335,0x382325) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | 500000 / 0 | same (9) |
| dep Ma.ins U2 onto U1's receipt | err 111 (lean) | err 111 (antt) | 1154 / 2765 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep U1's Ma.ins receipt via Ma.buf pool | err 504 (lean) | err 504 (antt) | 1095 / 2647 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted + 1 | err 510 (lean) | err 510 (antt) | 1112 / 2677 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted | ok (lean) | ok (antt) | 4520 / 6281 | 1809 / 1809 | 52(0x12d687,0xe20e5,0x3df41a,0x3fc445) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1234567 / 0 | same (9) |
| dep Mb.buf U3: $5,000 (for the > 2^64 products) | ok (lean) | ok (antt) | 4652 / 6938 | 1822 / 1822 | 52(0x12a05f200,0xdf847c22,0xdfae967f,0x382325) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | 5000000000 / 0 | same (9) |
| core op 24 DepositBuffer $1.234567 -> Mb (odd NAV) | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 1234567 / -1234567 | same (6) |
| unknown op 6 | err 123 (lean) | err 123 (antt) | 34 / 93 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| empty ix data | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 28 / 24 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.buf U1: 1 share on an instant pool | err 103 (lean) | err 103 (antt) | 386 / 661 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U1: all | ok (lean) | ok (antt) | 761 / 1368 | - / - | 55(0x1d5f3e,<S+D>,0x2729a7,<S>) | - | same (R.U1.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U3: all | ok (lean) | ok (antt) | 761 / 1368 | - / - | 55(0x5b8d8,<S+D>,0x7a11f,<S>) | - | same (R.U3.Ma.ins) | 0 / 0 | same (5) |
| req Mb.buf U3: all (shares x NAV > 2^64) | ok (lean) | ok (antt) | 919 / 2101 | - / - | 55(0xdf847c22,<S+D>,0x12a18c4fb,<S>) | - | same (R.U3.Mb.buf) | 0 / 0 | same (5) |
| p2 dep Mb.ins U1: $1.500000 onto the part-1 receipt, minShares = predicted + 1 (510?) | err 510 (lean) | err 510 (antt) | 1112 / 2677 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| p2 dep Mb.ins U1: $1.500000 onto the part-1 receipt, minShares = predicted | ok (lean) | ok (antt) | 4520 / 6281 | 1809 / 1809 | 52(0x16e360,0x112a88,0x3b44e5,0x382325) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | 1500000 / 0 | same (9) |
| p2 dep Ma.ins U2: $0.654321 onto the part-1 receipt (delayed pool) | ok (lean) | ok (antt) | 4517 / 6272 | 1809 / 1809 | 52(0x9fbf1,0x77cf4,0x45710e,0x529acc) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | 654321 / 0 | same (9) |
| p2 dep Mb.buf U2: $2.222222 onto the part-1 receipt (delayed buffer pool) | ok (lean) | ok (antt) | 4500 / 6209 | 1822 / 1822 | 52(0x21e88e,0x196cd0,0xdfc8034f,0x12a50ebac) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | 2222222 / 0 | same (9) |
| p2 dep Ma.buf U3: fresh receipt not signer | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 1080 / 2608 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| p2 dep Ma.buf U3: $0.750000 FRESH receipt in a part-1 pool | ok (lean) | ok (antt) | 4604 / 6947 | 1822 / 1822 | 52(0xb71b0,0x89544,0x32afa1,0x382325) | - | same (Ma,Ma.buf,R.U3.Ma.buf,U3.ata) | 750000 / 0 | same (9) |
| wd Ma.buf U2: burn > shares | err 108 (lean) | err 108 (antt) | 979 / 2268 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: half, minPayout = payout + 1 | err 515 (lean) | err 515 (antt) | 1344 / 2675 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: stranger as owner | err 111 (lean) | err 111 (antt) | 946 / 2197 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: burn 0 [hand] | err 103 (lean) | err 103 (antt) | 963 / 2226 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: dest = U1's ATA [hand] | ok (lean) | ok (antt) | 4758 / 6257 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0x254393,0x4394d5) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U1.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: half, minPayout = payout | ok (lean) | ok (antt) | 4756 / 6256 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0x17d785,0x31af6e) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: rest | err 108 (lean) | err 108 (antt) | 979 / 2268 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U1: all | ok (lean) | ok (antt) | 4755 / 6247 | 1964 / 1964 | 53(0xf3e59,0x145321,0x8992c,0x1fca07) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | -1332001 / 0 | same (9) |
| wd Ma.buf U3: all (the part-2 receipt) | ok (lean) | ok (antt) | 4755 / 6247 | 1964 / 1964 | 53(0x89544,0xb71b0,0x3e8,0xb76e6) | - | same (Ma,Ma.buf,R.U3.Ma.buf,U3.ata) | -750000 / 0 | same (9) |
| wd Mb.ins U1: all (instant kind 0) | ok (lean) | ok (antt) | 4739 / 6234 | 1951 / 1951 | 53(0x2068e1,0x2b3680,0x1adc04,0x4f0685) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | -2832000 / 0 | same (9) |
| wd Mb.ins U2: all (instant kind 0) | ok (lean) | ok (antt) | 4739 / 6234 | 1951 / 1951 | 53(0x1ad81c,0x23cacf,0x3e8,0x23d005) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | -2345679 / 0 | same (9) |
| wd Ma.ins U2: no request (511?) | err 511 (lean) | err 511 (antt) | 1291 / 2487 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U2: half | ok (lean) | ok (antt) | 761 / 1368 | - / - | 55(0x112a88,<S+D>,0x16e35f,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| wd Ma.ins U2: burn > pending (512?) | err 512 (lean) | err 512 (antt) | 1294 / 2497 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.ins U2: pending, before unlock (513?) | err 513 (lean) | err 513 (antt) | 1296 / 2516 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| cancel Ma.ins U2 | ok (lean) | ok (antt) | 431 / 689 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| cancel Ma.ins U2 again (nothing queued) | ok (lean) | ok (antt) | 431 / 689 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: all | ok (lean) | ok (antt) | 761 / 1368 | - / - | 55(0x225510,<S+D>,0x2dc6bf,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: again while pending (514?) | err 514 (lean) | err 514 (antt) | 420 / 753 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U2: shares left (509?) | err 509 (lean) | err 509 (antt) | 193 / 285 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| core op 8 DepositInsurance $0.500000 -> Ma (after the requests: the caps bind) | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ma) | 500000 / -500000 | same (6) |
| wd Ma.ins U1: a third of the matured request | ok (lean) | ok (antt) | 4789 / 6470 | 1951 / 1951 | 53(0x9ca6a,0xd0de2,0x3ba6a4,0x6437dd) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -855522 / 0 | same (9) |
| wd Ma.ins U1: the rest | ok (lean) | ok (antt) | 4780 / 6508 | 1951 / 1951 | 53(0x1394d4,0x1a1bc5,0x2811d0,0x5729fb) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -1711045 / 0 | same (9) |
| wd Ma.ins U3: all (matured) | ok (lean) | ok (antt) | 4780 / 6508 | 1951 / 1951 | 53(0x5b8d8,0x7a11f,0x2258f8,0x3d0e36) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | -499999 / 0 | same (9) |
| wd Mb.buf U3: all (burn x cap > 2^64) | ok (lean) | ok (antt) | 5123 / 8053 | 1964 / 1964 | 53(0xdf847c22,0x12a18c4fb,0x43872d,0x12a72d43a) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | -5001233659 / 0 | same (9) |
| req Mb.buf U1: all | ok (lean) | ok (antt) | 755 / 1335 | - / - | 55(0xf3e59,<S+D>,0x145469,<S>) | - | same (R.U1.Mb.buf) | 0 / 0 | same (5) |
| req Mb.buf U2: all | ok (lean) | ok (antt) | 755 / 1335 | - / - | 55(0x3444ec,<S+D>,0x45b59f,<S>) | - | same (R.U2.Mb.buf) | 0 / 0 | same (5) |
| core op 24 DepositBuffer $0.100000 -> Mb (caps bind) | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 100000 / -100000 | same (6) |
| wd Ma.ins U2: all (cap binds) | ok (lean) | ok (antt) | 4780 / 6508 | 1951 / 1951 | 53(0x225510,0x2dc6bf,0x3e8,0x356d17) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | -2999999 / 0 | same (9) |
| wd Mb.buf U1: all (cap binds) | ok (lean) | ok (antt) | 4796 / 6521 | 1964 / 1964 | 53(0xf3e59,0x145469,0x3448d4,0x5b95df) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | -1332329 / 0 | same (9) |
| wd Mb.buf U2: all (cap binds) | ok (lean) | ok (antt) | 4796 / 6521 | 1964 / 1964 | 53(0x3444ec,0x45b59f,0x3e8,0x474176) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | -4568479 / 0 | same (9) |
| close Ma.ins U1 by the stranger | err 111 (lean) | err 111 (antt) | 183 / 266 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U1 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.ins,U1) | 0 / 0 | same (5) |
| close Ma.buf U1 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.buf,U1) | 0 / 0 | same (5) |
| close Mb.ins U1 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.ins,U1) | 0 / 0 | same (5) |
| close Mb.buf U1 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.buf,U1) | 0 / 0 | same (5) |
| close Ma.ins U2 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.ins,U2) | 0 / 0 | same (5) |
| close Ma.buf U2 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.buf,U2) | 0 / 0 | same (5) |
| close Mb.ins U2 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.ins,U2) | 0 / 0 | same (5) |
| close Mb.buf U2 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.buf,U2) | 0 / 0 | same (5) |
| close Ma.ins U3 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Ma.ins,U3) | 0 / 0 | same (5) |
| close Mb.buf U3 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Mb.buf,U3) | 0 / 0 | same (5) |
| close Ma.buf U3 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Ma.buf,U3) | 0 / 0 | same (5) |
| snapshot after part 1 | | | | | | | same | | |
| snapshot after part 2 | | | | | | | same | | |

**2 mismatch(es) of 106 paired rows** (Matrix, lean control (ML, lean) vs AnTT (MA, AnTT))

## Matrix, cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean)

| step | MX2 | MX1 | INS CU MX2 / MX1 | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |
|---|---|---|---|---|---|---|---|---|---|
| init Ma.ins: cooldown 7 (PDA != market.insuranceAuth) | err 506 (lean) | err 506 (antt) | 417 / 1303 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: percolatorProgram = token program [hand] | err [1,IllegalOwner] (lean) | err [1,IllegalOwner] (antt) | 355 / 1185 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: dex = Mb [hand] | err 501 (lean) | err 501 (antt) | 390 / 1261 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: quoteMint = MINT2 | err 503 (lean) | err 503 (antt) | 474 / 1400 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: market = Mb with Ma's PDA [hand] | err 506 (lean) | err 506 (antt) | 417 / 1303 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: cooldown 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 304 / 1090 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: withdrawDelay 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 306 / 1100 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,279 [hand] | err 103 (lean) | err 103 (antt) | 308 / 1110 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,280 (< rent-exempt 2,060,160) [hand] | err 103 (lean) | err 103 (antt) | 308 / 1110 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: bump + 1 [hand] | err [1,ProgramFailedToComplete] (lean) | err [1,PrivilegeEscalation] (antt) **DIFF** | 2760 / 3647 | - / - | - | - | same (none) | 0 / 0 | **DIFF** |
|  ↳ 2UsFyAnihZCrFQyZZTag5RTPQmqVXFw4EhFYEBCagyu6jZXzEpMnS5CxajG1u1GUuDEPveuwDq5ZgYfTM3KYCxNh / 5t58r4phLUoFzkQD89vJjQBdMCX3zPWfDBu4Cah7CCRK3EEjUuHF4DqeNnq2GDZph5cNkzSM2sopexkt9cr2qtq8 | | | | | | |  | | ["#5: Program <INS> failed: Could not create program address with signer seeds: Provided seeds do not result in a valid address ≠ <Ma.ins>'s signer privilege escalated","#6: - ≠ Program <INS> failed: Cross-program invocation with unauthorized signer or writable account"] |
| init Ma.buf: poolKind 2 [hand] | err 103 (lean) | err 103 (antt) | 302 / 1089 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins PDA with kind byte 1 [hand] | err 506 (lean) | err 506 (antt) | 418 / 1313 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 17-byte data [hand] | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 252 / 925 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 26-byte data with delay 0 (PDA has D) [hand] | err [1,PrivilegeEscalation] (lean) | err [1,ProgramFailedToComplete] (antt) **DIFF** | 2756 / 3642 | - / - | - | - | same (none) | 0 / 0 | **DIFF** |
|  ↳ 4ei8qF4DyERsRYp6NEWWNr8QJXh2cYWJmD6mzA9CMhjv9jkoyUV2sRGQ4iRkY4KQLAbqmupKEdPZbQRoP1c3MWDU / 4MTgFEjBzuW8mAQZXytRV32K7EEtyfkksSRgEpaR2z5sSJjr9jSS5ZS3U4boiBPzkRMKgY5yt5uRu51NJ5EHemo1 | | | | | | |  | | ["#5: <Ma.ins>'s signer privilege escalated ≠ Program <INS> failed: Could not create program address with signer seeds: Provided seeds do not result in a valid address","#6: Program <INS> failed: Cross-program invocation with unauthorized signer or writable account ≠ -"] |
| init Ma.ins: system program = token program [hand] | err [1,IncorrectProgramId] (lean) | err [1,IncorrectProgramId] (antt) | 278 / 1004 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init: market = wallet U1 (not a Core account) [hand] | err 109 (lean) | err 109 (antt) | 233 / 280 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: payer U1 not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 255 / 930 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| InitPool Ma.ins (kind 0, delay 150) | ok (lean) | ok (antt) | 4511 / 6356 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Ma.ins,U1) | 0 / 0 | same (11) |
| InitPool Ma.buf (kind 1, delay 0) | ok (lean) | ok (antt) | 4505 / 6353 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Ma.buf,U1) | 0 / 0 | same (11) |
| InitPool Mb.ins (kind 0, delay 0) | ok (lean) | ok (antt) | 4503 / 6335 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Mb.ins,U1) | 0 / 0 | same (11) |
| InitPool Mb.buf (kind 1, delay 150) | ok (lean) | ok (antt) | 4513 / 6365 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Mb.buf,U1) | 0 / 0 | same (11) |
| init Ma.ins again (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1141 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.buf again, rent 3,000,000 (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1150 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: first deposit 1000 atoms (<= dead shares) | err 103 (lean) | err 103 (antt) | 1041 / 2539 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: amount 0 [hand] | err 103 (lean) | err 103 (antt) | 819 / 2109 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: fresh receipt not signer | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 1058 / 2604 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: mint = MINT2 [hand] | err 503 (lean) | err 503 (antt) | 917 / 2251 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: source = U2's ATA | err 4 (lean) | err 4 (antt) | 4524 / 6897 | 1894 / 1894 | - | - | same (none) | 0 / 0 | same (9) |
| dep Ma.ins U1: owner not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 705 / 1883 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| dep Ma.ins U1: market = Mb [hand] | err 502 (lean) | err 502 (antt) | 892 / 2218 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: vault = U2's ATA [hand] | err 113 (lean) | err 113 (antt) | 3095 / 5468 | 465 / 465 | - | - | same (none) | 0 / 0 | same (6) |
| dep Ma.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4565 / 6921 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Ma.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4553 / 6848 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4565 / 6921 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4553 / 6848 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | 1000001 / 0 | same (9) |
| core op 8 DepositInsurance $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 8 DepositInsurance $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| dep Ma.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4621 / 7010 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4601 / 6938 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4621 / 7010 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4601 / 6938 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.ins U3: 1 atom (mints 0 shares) | err 103 (lean) | err 103 (antt) | 1099 / 2636 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U3: $0.500000 | ok (lean) | ok (antt) | 4621 / 7010 | 1809 / 1809 | 52(0x7a120,0x5b8d8,0x2fd335,0x382325) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | 500000 / 0 | same (9) |
| dep Ma.ins U2 onto U1's receipt | err 111 (lean) | err 111 (antt) | 1154 / 2765 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep U1's Ma.ins receipt via Ma.buf pool | err 504 (lean) | err 504 (antt) | 1095 / 2647 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted + 1 | err 510 (lean) | err 510 (antt) | 1112 / 2677 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted | ok (lean) | ok (antt) | 4520 / 6281 | 1809 / 1809 | 52(0x12d687,0xe20e5,0x3df41a,0x3fc445) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1234567 / 0 | same (9) |
| dep Mb.buf U3: $5,000 (for the > 2^64 products) | ok (lean) | ok (antt) | 4652 / 6938 | 1822 / 1822 | 52(0x12a05f200,0xdf847c22,0xdfae967f,0x382325) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | 5000000000 / 0 | same (9) |
| core op 24 DepositBuffer $1.234567 -> Mb (odd NAV) | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 1234567 / -1234567 | same (6) |
| unknown op 6 | err 123 (lean) | err 123 (antt) | 34 / 93 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| empty ix data | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 28 / 24 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.buf U1: 1 share on an instant pool | err 103 (lean) | err 103 (antt) | 386 / 661 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U1: all | ok (lean) | ok (antt) | 761 / 1368 | - / - | 55(0x1d5f3e,<S+D>,0x2729a7,<S>) | - | same (R.U1.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U3: all | ok (lean) | ok (antt) | 761 / 1368 | - / - | 55(0x5b8d8,<S+D>,0x7a11f,<S>) | - | same (R.U3.Ma.ins) | 0 / 0 | same (5) |
| req Mb.buf U3: all (shares x NAV > 2^64) | ok (lean) | ok (antt) | 919 / 2101 | - / - | 55(0xdf847c22,<S+D>,0x12a18c4fb,<S>) | - | same (R.U3.Mb.buf) | 0 / 0 | same (5) |
| p2 dep Mb.ins U1: $1.500000 onto the part-1 receipt, minShares = predicted + 1 (510?) | err 510 (antt) | err 510 (lean) | 2677 / 1112 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| p2 dep Mb.ins U1: $1.500000 onto the part-1 receipt, minShares = predicted | ok (antt) | ok (lean) | 6281 / 4520 | 1809 / 1809 | 52(0x16e360,0x112a88,0x3b44e5,0x382325) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | 1500000 / 0 | same (9) |
| p2 dep Ma.ins U2: $0.654321 onto the part-1 receipt (delayed pool) | ok (antt) | ok (lean) | 6272 / 4517 | 1809 / 1809 | 52(0x9fbf1,0x77cf4,0x45710e,0x529acc) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | 654321 / 0 | same (9) |
| p2 dep Mb.buf U2: $2.222222 onto the part-1 receipt (delayed buffer pool) | ok (antt) | ok (lean) | 6209 / 4500 | 1822 / 1822 | 52(0x21e88e,0x196cd0,0xdfc8034f,0x12a50ebac) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | 2222222 / 0 | same (9) |
| p2 dep Ma.buf U3: fresh receipt not signer | err [1,MissingRequiredSignature] (antt) | err [1,MissingRequiredSignature] (lean) | 2608 / 1080 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| p2 dep Ma.buf U3: $0.750000 FRESH receipt in a part-1 pool | ok (antt) | ok (lean) | 6947 / 4604 | 1822 / 1822 | 52(0xb71b0,0x89544,0x32afa1,0x382325) | - | same (Ma,Ma.buf,R.U3.Ma.buf,U3.ata) | 750000 / 0 | same (9) |
| wd Ma.buf U2: burn > shares | err 108 (antt) | err 108 (lean) | 2268 / 979 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: half, minPayout = payout + 1 | err 515 (antt) | err 515 (lean) | 2675 / 1344 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: stranger as owner | err 111 (antt) | err 111 (lean) | 2197 / 946 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: burn 0 [hand] | err 103 (antt) | err 103 (lean) | 2226 / 963 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: dest = U1's ATA [hand] | ok (antt) | ok (lean) | 6257 / 4758 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0x254393,0x4394d5) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U1.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: half, minPayout = payout | ok (antt) | ok (lean) | 6256 / 4756 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0x17d785,0x31af6e) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: rest | err 108 (antt) | err 108 (lean) | 2268 / 979 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U1: all | ok (antt) | ok (lean) | 6247 / 4755 | 1964 / 1964 | 53(0xf3e59,0x145321,0x8992c,0x1fca07) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | -1332001 / 0 | same (9) |
| wd Ma.buf U3: all (the part-2 receipt) | ok (antt) | ok (lean) | 6247 / 4755 | 1964 / 1964 | 53(0x89544,0xb71b0,0x3e8,0xb76e6) | - | same (Ma,Ma.buf,R.U3.Ma.buf,U3.ata) | -750000 / 0 | same (9) |
| wd Mb.ins U1: all (instant kind 0) | ok (antt) | ok (lean) | 6234 / 4739 | 1951 / 1951 | 53(0x2068e1,0x2b3680,0x1adc04,0x4f0685) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | -2832000 / 0 | same (9) |
| wd Mb.ins U2: all (instant kind 0) | ok (antt) | ok (lean) | 6234 / 4739 | 1951 / 1951 | 53(0x1ad81c,0x23cacf,0x3e8,0x23d005) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | -2345679 / 0 | same (9) |
| wd Ma.ins U2: no request (511?) | err 511 (antt) | err 511 (lean) | 2487 / 1291 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U2: half | ok (antt) | ok (lean) | 1368 / 761 | - / - | 55(0x112a88,<S+D>,0x16e35f,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| wd Ma.ins U2: burn > pending (512?) | err 512 (antt) | err 512 (lean) | 2497 / 1294 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.ins U2: pending, before unlock (513?) | err 513 (antt) | err 513 (lean) | 2516 / 1296 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| cancel Ma.ins U2 | ok (antt) | ok (lean) | 689 / 431 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| cancel Ma.ins U2 again (nothing queued) | ok (antt) | ok (lean) | 689 / 431 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: all | ok (antt) | ok (lean) | 1368 / 761 | - / - | 55(0x225510,<S+D>,0x2dc6bf,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: again while pending (514?) | err 514 (antt) | err 514 (lean) | 753 / 420 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U2: shares left (509?) | err 509 (antt) | err 509 (lean) | 285 / 193 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| core op 8 DepositInsurance $0.500000 -> Ma (after the requests: the caps bind) | ok (antt) | ok (lean) | - / - | 1809 / 1809 | - | - | same (Ma) | 500000 / -500000 | same (6) |
| wd Ma.ins U1: a third of the matured request | ok (antt) | ok (lean) | 6470 / 4789 | 1951 / 1951 | 53(0x9ca6a,0xd0de2,0x3ba6a4,0x6437dd) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -855522 / 0 | same (9) |
| wd Ma.ins U1: the rest | ok (antt) | ok (lean) | 6508 / 4780 | 1951 / 1951 | 53(0x1394d4,0x1a1bc5,0x2811d0,0x5729fb) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -1711045 / 0 | same (9) |
| wd Ma.ins U3: all (matured) | ok (antt) | ok (lean) | 6508 / 4780 | 1951 / 1951 | 53(0x5b8d8,0x7a11f,0x2258f8,0x3d0e36) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | -499999 / 0 | same (9) |
| wd Mb.buf U3: all (burn x cap > 2^64) | ok (antt) | ok (lean) | 8053 / 5123 | 1964 / 1964 | 53(0xdf847c22,0x12a18c4fb,0x43872d,0x12a72d43a) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | -5001233659 / 0 | same (9) |
| req Mb.buf U1: all | ok (antt) | ok (lean) | 1335 / 755 | - / - | 55(0xf3e59,<S+D>,0x145469,<S>) | - | same (R.U1.Mb.buf) | 0 / 0 | same (5) |
| req Mb.buf U2: all | ok (antt) | ok (lean) | 1335 / 755 | - / - | 55(0x3444ec,<S+D>,0x45b59f,<S>) | - | same (R.U2.Mb.buf) | 0 / 0 | same (5) |
| core op 24 DepositBuffer $0.100000 -> Mb (caps bind) | ok (antt) | ok (lean) | - / - | 1822 / 1822 | - | - | same (Mb) | 100000 / -100000 | same (6) |
| wd Ma.ins U2: all (cap binds) | ok (antt) | ok (lean) | 6508 / 4780 | 1951 / 1951 | 53(0x225510,0x2dc6bf,0x3e8,0x356d17) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | -2999999 / 0 | same (9) |
| wd Mb.buf U1: all (cap binds) | ok (antt) | ok (lean) | 6521 / 4796 | 1964 / 1964 | 53(0xf3e59,0x145469,0x3448d4,0x5b95df) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | -1332329 / 0 | same (9) |
| wd Mb.buf U2: all (cap binds) | ok (antt) | ok (lean) | 6521 / 4796 | 1964 / 1964 | 53(0x3444ec,0x45b59f,0x3e8,0x474176) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | -4568479 / 0 | same (9) |
| close Ma.ins U1 by the stranger | err 111 (antt) | err 111 (lean) | 266 / 183 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U1 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.ins,U1) | 0 / 0 | same (5) |
| close Ma.buf U1 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.buf,U1) | 0 / 0 | same (5) |
| close Mb.ins U1 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.ins,U1) | 0 / 0 | same (5) |
| close Mb.buf U1 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.buf,U1) | 0 / 0 | same (5) |
| close Ma.ins U2 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.ins,U2) | 0 / 0 | same (5) |
| close Ma.buf U2 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.buf,U2) | 0 / 0 | same (5) |
| close Mb.ins U2 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.ins,U2) | 0 / 0 | same (5) |
| close Mb.buf U2 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.buf,U2) | 0 / 0 | same (5) |
| close Ma.ins U3 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Ma.ins,U3) | 0 / 0 | same (5) |
| close Mb.buf U3 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Mb.buf,U3) | 0 / 0 | same (5) |
| close Ma.buf U3 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Ma.buf,U3) | 0 / 0 | same (5) |
| snapshot after part 1 | | | | | | | same | | |
| snapshot after part 2 | | | | | | | same | | |

**2 mismatch(es) of 106 paired rows** (Matrix, cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean))

## Saturation (I + F > 2^64), lean control (ML) vs AnTT (MA)

| step | ML | MA | INS CU ML / MA | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |
|---|---|---|---|---|---|---|---|---|---|
| sat init Ms.ins: market from another DEX's quote mint = MINT [hand] | err 503 (lean) | err 503 (antt) | 474 / 1400 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat InitPool Ms.ins (kind 0, delay 150) | ok (lean) | ok (antt) | 4511 / 6356 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Ms.ins,U1) | 0 / 0 | same (11) |
| sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | ok (lean) | ok (antt) | 4565 / 6950 | 1809 / 1809 | 52(0xe8d4a51000,0xe8d4a50c18,0xe8d4a51000,0x0) | - | same (Ms,Ms.ins,SR.WH,WH.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U1: $1.000001 | ok (lean) | ok (antt) | 4731 / 7039 | 1809 / 1809 | 52(0xf4241,0xf4241,0xe8d4b45241,0xe8d4a51000) | - | same (Ms,Ms.ins,SR.U1,U1.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U2: $2.345679 | ok (lean) | ok (antt) | 4731 / 7039 | 1809 / 1809 | 52(0x23cacf,0x23cacf,0xe8d4d81d10,0xe8d4b45241) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat core op 8 DepositInsurance: the rest of u64::MAX -> Ms (funder) | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ms,F.sata,SV) | 0 / 0 | same (6) |
| sat core op 6 DepositCollateral 1.25e16 -> PW | ok (lean) | ok (antt) | - / - | 1800 / 1800 | - | - | same (PW,F.sata,SV) | 0 / 0 | same (6) |
| sat core op 6 DepositCollateral 1.25e16 -> PL | ok (lean) | ok (antt) | - / - | 1800 / 1800 | - | - | same (PL,F.sata,SV) | 0 / 0 | same (6) |
| sat core op 4 UpdateOracle p0 (fresh oracle, empty market) | ok (lean) | ok (antt) | - / - | 430 / 430 | - | - | same (Ms) | 0 / 0 | same (4) |
| sat core op 11 Trade OPEN qty 9e10 at mark (PL long / PW short, notional 9e16) | ok (lean) | ok (antt) | - / - | 7043 / 7043 | - | - | same (Ms,PW,PL) | 0 / 0 | same (4) |
| sat core op 10 RefreshLeg PW (the WINNER first: posPnl fronted from I -> F) | ok (lean) | ok (antt) | - / - | 2039 / 2039 | - | - | same (Ms,PW,SD) | 0 / 0 | same (4) |
| sat core op 7 WithdrawCollateral PW: all free capital (client withLegRefresh: RefreshLeg + the leg's market) | ok (lean) | ok (antt) | - / - | 1680+3419 / 1680+3419 | - | - | same (PW,OW.sata,SV) | 0 / 0 | same (8) |
| sat core op 8 DepositInsurance: OW donates the withdrawn capital back -> Ms (I + F > 2^64) | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ms,OW.sata,SV) | 0 / 0 | same (6) |
| sat dep Ms.ins U2: $1.000000 mints 0 at NAV/share ~1.8e7 (103?) | err 103 (lean) | err 103 (antt) | 1332 / 3498 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | ok (lean) | ok (antt) | 4955 / 8604 | 1809 / 1809 | 52(0x5af3107a4000,0x52996d,0xe8d52ab67d,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U2: share-boundary amount, minShares = client insDepositMint (unsaturated: one share too many) (510?) | err 510 (lean) | err 510 (antt) | 1447 / 4310 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1) | ok (lean) | ok (antt) | 4855 / 7914 | 1809 / 1809 | 52(0x45298fa21,0x3ec,0xe8d52aba69,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted + 1 (510?) | err 510 (lean) | err 510 (antt) | 1446 / 4271 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | ok (lean) | ok (antt) | 4854 / 7875 | 1809 / 1809 | 52(0x3081a263555,0x2c0d8,0xe8d52d7b41,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U1,U1.sata,SV) | 0 / 0 | same (9) |
| sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | ok (lean) | ok (antt) | 926 / 2143 | - / - | 55(0xe8d4a50c18,<S+D>,0xffff69fd864d260b,<S>) | - | same (SR.WH) | 0 / 0 | same (5) |
| sat req Ms.ins U1: all | ok (lean) | ok (antt) | 919 / 2119 | - / - | 55(0x120319,<S+D>,0x13cde900726f,<S>) | - | same (SR.U1) | 0 / 0 | same (5) |
| sat req Ms.ins U3: half | ok (lean) | ok (antt) | 926 / 2143 | - / - | 55(0x294cb6,<S+D>,0x2d68b6f58534,<S>) | - | same (SR.U3) | 0 / 0 | same (5) |
| sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | ok (lean) | ok (antt) | 4851 / 7866 | 1809 / 1809 | 52(0x12309ce54000,0x108515,0xe8d53e0056,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | ok (lean) | ok (antt) | 4851 / 7891 | 1809 / 1809 | 52(0x11f71fb0843,0x1050d,0xe8d53f0563,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U2: no request (511?) | err 511 (lean) | err 511 (antt) | 1291 / 2487 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat wd Ms.ins WH: all matured, minPayout = payout + 1 (515?) | err 515 (lean) | err 515 (antt) | 1706 / 4353 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | ok (lean) | ok (antt) | 5110 / 8077 | 1951 / 1951 | 53(0xe8d4a50c18,0xffbdce3d63ddca54,0x99f94b,0xffbe775d630e4b3c) | - | same (Ms,Ms.ins,SR.WH,WH.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U1: all matured | ok (lean) | ok (antt) | 5111 / 8096 | 1951 / 1951 | 53(0x120319,0x13c8d5a8c6c5,0x87f632,0xa91fff3080e8) | - | same (Ms,Ms.ins,SR.U1,U1.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U3: the requested half | ok (lean) | ok (antt) | 5113 / 8092 | 1951 / 1951 | 53(0x294cb6,0x2d5d13b7c3af,0x5ea97c,0x95572987ba23) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat req Ms.ins U2: all | ok (lean) | ok (antt) | 927 / 2162 | - / - | 55(0x3453d0,<S+D>,0x58e3f6cf6eb35f,<S>) | - | same (SR.U2) | 0 / 0 | same (5) |
| sat req Ms.ins U3: the rest | ok (lean) | ok (antt) | 927 / 2162 | - / - | 55(0x2a51c4,<S+D>,0x47e3b84e2f905c,<S>) | - | same (SR.U3) | 0 / 0 | same (5) |
| sat wd Ms.ins U2: all | ok (lean) | ok (antt) | 5111 / 8096 | 1951 / 1951 | 53(0x3453d0,0x3979f98cc27a,0x2a55ac,0x67fa15cff674) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U3: the rest | ok (lean) | ok (antt) | 5111 / 8096 | 1951 / 1951 | 53(0x2a51c4,0x2e7bd1dc875a,0x3e8,0x2e801c4333fa) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat close Ms.ins WH | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.WH,WH) | 0 / 0 | same (5) |
| sat close Ms.ins U1 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.U1,U1) | 0 / 0 | same (5) |
| sat close Ms.ins U2 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.U2,U2) | 0 / 0 | same (5) |
| sat close Ms.ins U3 | ok (lean) | ok (antt) | 319 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.U3,U3) | 0 / 0 | same (5) |
| sat core op 14 StartWindDown Ms (oracle stale) | ok (lean) | ok (antt) | - / - | 283 / 283 | - | - | same (Ms) | 0 / 0 | same (4) |
| sat core op 13 ClearDeadLeg PL (wind-down close) | ok (lean) | ok (antt) | - / - | 3199 / 3199 | - | - | same (Ms,PL,SD) | 0 / 0 | same (4) |
| sat core op 13 ClearDeadLeg PW (wind-down close) | ok (lean) | ok (antt) | - / - | 2035 / 2035 | - | - | same (Ms,PW) | 0 / 0 | same (4) |
| sat core op 16 ResolveMarket Ms | ok (lean) | ok (antt) | - / - | 313 / 313 | - | - | same (Ms) | 0 / 0 | same (4) |
| sat core op 17 ClaimResolved PW | err 125 (lean) | err 125 (antt) | - / - | 403 / 403 | - | - | same (none) | 0 / 0 | same (4) |
| sat core op 17 ClaimResolved PL | err 125 (lean) | err 125 (antt) | - / - | 403 / 403 | - | - | same (none) | 0 / 0 | same (4) |
| sat core op 7 WithdrawCollateral PW: all capital | ok (lean) | ok (antt) | - / - | 2225 / 2225 | - | - | same (PW,OW.sata,SV,SD) | 0 / 0 | same (6) |
| sat core op 19 CloseAccount PW | ok (lean) | ok (antt) | - / - | 1215 / 1215 | - | - | same (PW) | 0 / 0 | same (4) |
| sat core op 19 CloseAccount PL | ok (lean) | ok (antt) | - / - | 1215 / 1215 | - | - | same (PL) | 0 / 0 | same (4) |
| snapshot sat after trade | | | | | | | same | | |
| snapshot sat saturated | | | | | | | same | | |
| snapshot sat after part 1 | | | | | | | same | | |
| snapshot sat after part 2 | | | | | | | same | | |
| snapshot sat after unwind | | | | | | | same | | |

**0 mismatch(es) of 46 paired rows** (Saturation (I + F > 2^64), lean control (ML) vs AnTT (MA))

## Saturation, cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean)

| step | MX2 | MX1 | INS CU MX2 / MX1 | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |
|---|---|---|---|---|---|---|---|---|---|
| sat init Ms.ins: market from another DEX's quote mint = MINT [hand] | err 503 (lean) | err 503 (antt) | 474 / 1400 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat InitPool Ms.ins (kind 0, delay 150) | ok (lean) | ok (antt) | 4511 / 6356 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Ms.ins,U1) | 0 / 0 | same (11) |
| sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | ok (lean) | ok (antt) | 4565 / 6950 | 1809 / 1809 | 52(0xe8d4a51000,0xe8d4a50c18,0xe8d4a51000,0x0) | - | same (Ms,Ms.ins,SR.WH,WH.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U1: $1.000001 | ok (lean) | ok (antt) | 4731 / 7039 | 1809 / 1809 | 52(0xf4241,0xf4241,0xe8d4b45241,0xe8d4a51000) | - | same (Ms,Ms.ins,SR.U1,U1.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U2: $2.345679 | ok (lean) | ok (antt) | 4731 / 7039 | 1809 / 1809 | 52(0x23cacf,0x23cacf,0xe8d4d81d10,0xe8d4b45241) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat core op 8 DepositInsurance: the rest of u64::MAX -> Ms (funder) | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ms,F.sata,SV) | 0 / 0 | same (6) |
| sat core op 6 DepositCollateral 1.25e16 -> PW | ok (lean) | ok (antt) | - / - | 1800 / 1800 | - | - | same (PW,F.sata,SV) | 0 / 0 | same (6) |
| sat core op 6 DepositCollateral 1.25e16 -> PL | ok (lean) | ok (antt) | - / - | 1800 / 1800 | - | - | same (PL,F.sata,SV) | 0 / 0 | same (6) |
| sat core op 4 UpdateOracle p0 (fresh oracle, empty market) | ok (lean) | ok (antt) | - / - | 430 / 430 | - | - | same (Ms) | 0 / 0 | same (4) |
| sat core op 11 Trade OPEN qty 9e10 at mark (PL long / PW short, notional 9e16) | ok (lean) | ok (antt) | - / - | 7043 / 7043 | - | - | same (Ms,PW,PL) | 0 / 0 | same (4) |
| sat core op 10 RefreshLeg PW (the WINNER first: posPnl fronted from I -> F) | ok (lean) | ok (antt) | - / - | 2039 / 2039 | - | - | same (Ms,PW,SD) | 0 / 0 | same (4) |
| sat core op 7 WithdrawCollateral PW: all free capital (client withLegRefresh: RefreshLeg + the leg's market) | ok (lean) | ok (antt) | - / - | 1680+3419 / 1680+3419 | - | - | same (PW,OW.sata,SV) | 0 / 0 | same (8) |
| sat core op 8 DepositInsurance: OW donates the withdrawn capital back -> Ms (I + F > 2^64) | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ms,OW.sata,SV) | 0 / 0 | same (6) |
| sat dep Ms.ins U2: $1.000000 mints 0 at NAV/share ~1.8e7 (103?) | err 103 (lean) | err 103 (antt) | 1332 / 3498 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | ok (lean) | ok (antt) | 4955 / 8604 | 1809 / 1809 | 52(0x5af3107a4000,0x52996d,0xe8d52ab67d,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U2: share-boundary amount, minShares = client insDepositMint (unsaturated: one share too many) (510?) | err 510 (lean) | err 510 (antt) | 1447 / 4310 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1) | ok (lean) | ok (antt) | 4855 / 7914 | 1809 / 1809 | 52(0x45298fa21,0x3ec,0xe8d52aba69,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted + 1 (510?) | err 510 (lean) | err 510 (antt) | 1446 / 4271 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | ok (lean) | ok (antt) | 4854 / 7875 | 1809 / 1809 | 52(0x3081a263555,0x2c0d8,0xe8d52d7b41,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U1,U1.sata,SV) | 0 / 0 | same (9) |
| sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | ok (lean) | ok (antt) | 926 / 2143 | - / - | 55(0xe8d4a50c18,<S+D>,0xffff69fd864d260b,<S>) | - | same (SR.WH) | 0 / 0 | same (5) |
| sat req Ms.ins U1: all | ok (lean) | ok (antt) | 919 / 2119 | - / - | 55(0x120319,<S+D>,0x13cde900726f,<S>) | - | same (SR.U1) | 0 / 0 | same (5) |
| sat req Ms.ins U3: half | ok (lean) | ok (antt) | 926 / 2143 | - / - | 55(0x294cb6,<S+D>,0x2d68b6f58534,<S>) | - | same (SR.U3) | 0 / 0 | same (5) |
| sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | ok (antt) | ok (lean) | 7866 / 4851 | 1809 / 1809 | 52(0x12309ce54000,0x108515,0xe8d53e0056,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | ok (antt) | ok (lean) | 7891 / 4851 | 1809 / 1809 | 52(0x11f71fb0843,0x1050d,0xe8d53f0563,0xffffffffffffffff) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U2: no request (511?) | err 511 (antt) | err 511 (lean) | 2487 / 1291 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat wd Ms.ins WH: all matured, minPayout = payout + 1 (515?) | err 515 (antt) | err 515 (lean) | 4353 / 1706 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | ok (antt) | ok (lean) | 8077 / 5110 | 1951 / 1951 | 53(0xe8d4a50c18,0xffbdce3d63ddca54,0x99f94b,0xffbe775d630e4b3c) | - | same (Ms,Ms.ins,SR.WH,WH.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U1: all matured | ok (antt) | ok (lean) | 8096 / 5111 | 1951 / 1951 | 53(0x120319,0x13c8d5a8c6c5,0x87f632,0xa91fff3080e8) | - | same (Ms,Ms.ins,SR.U1,U1.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U3: the requested half | ok (antt) | ok (lean) | 8092 / 5113 | 1951 / 1951 | 53(0x294cb6,0x2d5d13b7c3af,0x5ea97c,0x95572987ba23) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat req Ms.ins U2: all | ok (antt) | ok (lean) | 2162 / 927 | - / - | 55(0x3453d0,<S+D>,0x58e3f6cf6eb35f,<S>) | - | same (SR.U2) | 0 / 0 | same (5) |
| sat req Ms.ins U3: the rest | ok (antt) | ok (lean) | 2162 / 927 | - / - | 55(0x2a51c4,<S+D>,0x47e3b84e2f905c,<S>) | - | same (SR.U3) | 0 / 0 | same (5) |
| sat wd Ms.ins U2: all | ok (antt) | ok (lean) | 8096 / 5111 | 1951 / 1951 | 53(0x3453d0,0x3979f98cc27a,0x2a55ac,0x67fa15cff674) | - | same (Ms,Ms.ins,SR.U2,U2.sata,SV) | 0 / 0 | same (9) |
| sat wd Ms.ins U3: the rest | ok (antt) | ok (lean) | 8096 / 5111 | 1951 / 1951 | 53(0x2a51c4,0x2e7bd1dc875a,0x3e8,0x2e801c4333fa) | - | same (Ms,Ms.ins,SR.U3,U3.sata,SV) | 0 / 0 | same (9) |
| sat close Ms.ins WH | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.WH,WH) | 0 / 0 | same (5) |
| sat close Ms.ins U1 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.U1,U1) | 0 / 0 | same (5) |
| sat close Ms.ins U2 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.U2,U2) | 0 / 0 | same (5) |
| sat close Ms.ins U3 | ok (antt) | ok (lean) | 1192 / 319 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (SR.U3,U3) | 0 / 0 | same (5) |
| sat core op 14 StartWindDown Ms (oracle stale) | ok (antt) | ok (lean) | - / - | 283 / 283 | - | - | same (Ms) | 0 / 0 | same (4) |
| sat core op 13 ClearDeadLeg PL (wind-down close) | ok (antt) | ok (lean) | - / - | 3199 / 3199 | - | - | same (Ms,PL,SD) | 0 / 0 | same (4) |
| sat core op 13 ClearDeadLeg PW (wind-down close) | ok (antt) | ok (lean) | - / - | 2035 / 2035 | - | - | same (Ms,PW) | 0 / 0 | same (4) |
| sat core op 16 ResolveMarket Ms | ok (antt) | ok (lean) | - / - | 313 / 313 | - | - | same (Ms) | 0 / 0 | same (4) |
| sat core op 17 ClaimResolved PW | err 125 (antt) | err 125 (lean) | - / - | 403 / 403 | - | - | same (none) | 0 / 0 | same (4) |
| sat core op 17 ClaimResolved PL | err 125 (antt) | err 125 (lean) | - / - | 403 / 403 | - | - | same (none) | 0 / 0 | same (4) |
| sat core op 7 WithdrawCollateral PW: all capital | ok (antt) | ok (lean) | - / - | 2225 / 2225 | - | - | same (PW,OW.sata,SV,SD) | 0 / 0 | same (6) |
| sat core op 19 CloseAccount PW | ok (antt) | ok (lean) | - / - | 1215 / 1215 | - | - | same (PW) | 0 / 0 | same (4) |
| sat core op 19 CloseAccount PL | ok (antt) | ok (lean) | - / - | 1215 / 1215 | - | - | same (PL) | 0 / 0 | same (4) |
| snapshot sat after trade | | | | | | | same | | |
| snapshot sat saturated | | | | | | | same | | |
| snapshot sat after part 1 | | | | | | | same | | |
| snapshot sat after part 2 | | | | | | | same | | |
| snapshot sat after unwind | | | | | | | same | | |

**0 mismatch(es) of 46 paired rows** (Saturation, cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean))

## Saturation checks against the port of lean's satAdd64 / depositMintShares / request cap (every side, incl. the RH rehearsal)

| side | step | kind | path / saturated | predicted (lean port) | on chain | client insDepositMint | match |
|---|---|---|---|---|---|---|---|
| RH | sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | deposit | exact | 999999999000 | 999999999000 | 999999999000 | **NO** |
| RH | sat dep Ms.ins U1: $1.000001 | deposit | exact | 1000001 | 1000001 | 1000001 | yes |
| RH | sat dep Ms.ins U2: $2.345679 | deposit | exact | 2345679 | 2345679 | 2345679 | yes |
| RH | sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | deposit | half | 5413229 | 5413229 | 5413229 | yes |
| RH | sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | deposit | half | 180440 | 180440 | 180440 | yes |
| RH | sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | request | saturated | 18446579154853886177 | 18446579154853886177 |  | yes |
| RH | sat req Ms.ins U1: all | request | saturated | 21775098365909 | 21775098365909 |  | yes |
| RH | sat req Ms.ins U3: half | request | saturated | 49927769442563 | 49927769442563 |  | yes |
| RH | sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | deposit | half | 1082645 | 1082645 | 1082645 | yes |
| RH | sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | deposit | half | 66829 | 66829 | 66829 | yes |
| RH | sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | withdraw | live 18428112013269942935 / cap 18446579154853886177, from cash, F unchanged | 18428112013269942935 | 18446579154853886177 |  | yes |
| RH | sat wd Ms.ins U1: all matured | withdraw | live 21753298994809 / cap 21775098365909, from cash, F unchanged | 21753298994809 | 21775098365909 |  | yes |
| RH | sat wd Ms.ins U3: the requested half | withdraw | live 49877786018562 / cap 49927769442563, from cash, F unchanged | 49877786018562 | 49927769442563 |  | yes |
| RH | sat req Ms.ins U2: all | request | fits | 25017160405961337 | 25017160405961337 |  | yes |
| RH | sat req Ms.ins U3: the rest | request | fits | 20238371118059738 | 20238371118059738 |  | yes |
| RH | sat wd Ms.ins U2: all | withdraw | live 63177538752959 / cap 25017160405961337, from cash, F unchanged | 63177538752959 | 25017160405961337 |  | yes |
| RH | sat wd Ms.ins U3: the rest | withdraw | live 51109336745642 / cap 20238371118059738, from cash, F unchanged | 51109336745642 | 20238371118059738 |  | yes |
| ML | sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | deposit | exact | 999999999000 | 999999999000 | 999999999000 | yes |
| ML | sat dep Ms.ins U1: $1.000001 | deposit | exact | 1000001 | 1000001 | 1000001 | yes |
| ML | sat dep Ms.ins U2: $2.345679 | deposit | exact | 2345679 | 2345679 | 2345679 | yes |
| ML | sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | deposit | half | 5413229 | 5413229 | 5413229 | yes |
| ML | sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1) | deposit | half | 1004 | 1004 | 1005 (≠) | yes |
| ML | sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | deposit | half | 180440 | 180440 | 180440 | yes |
| ML | sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | request | saturated | 18446579136333686283 | 18446579136333686283 |  | yes |
| ML | sat req Ms.ins U1: all | request | saturated | 21775098344047 | 21775098344047 |  | yes |
| ML | sat req Ms.ins U3: half | request | saturated | 49927769392436 | 49927769392436 |  | yes |
| MX2 | sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | deposit | exact | 999999999000 | 999999999000 | 999999999000 | yes |
| MX2 | sat dep Ms.ins U1: $1.000001 | deposit | exact | 1000001 | 1000001 | 1000001 | yes |
| MX2 | sat dep Ms.ins U2: $2.345679 | deposit | exact | 2345679 | 2345679 | 2345679 | yes |
| MX2 | sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | deposit | half | 5413229 | 5413229 | 5413229 | yes |
| MX2 | sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1) | deposit | half | 1004 | 1004 | 1005 (≠) | yes |
| MX2 | sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | deposit | half | 180440 | 180440 | 180440 | yes |
| MX2 | sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | request | saturated | 18446579136333686283 | 18446579136333686283 |  | yes |
| MX2 | sat req Ms.ins U1: all | request | saturated | 21775098344047 | 21775098344047 |  | yes |
| MX2 | sat req Ms.ins U3: half | request | saturated | 49927769392436 | 49927769392436 |  | yes |
| ML | sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | deposit | half | 1082645 | 1082645 | 1082645 | yes |
| ML | sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | deposit | half | 66829 | 66829 | 66829 | yes |
| ML | sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | withdraw | live 18428112013333744212 / cap 18446579136333686283, from cash, F unchanged | 18428112013333744212 | 18446579136333686283 |  | yes |
| ML | sat wd Ms.ins U1: all matured | withdraw | live 21753298994885 / cap 21775098344047, from cash, F unchanged | 21753298994885 | 21775098344047 |  | yes |
| ML | sat wd Ms.ins U3: the requested half | withdraw | live 49877786018735 / cap 49927769392436, from cash, F unchanged | 49877786018735 | 49927769392436 |  | yes |
| ML | sat req Ms.ins U2: all | request | fits | 25020447132136287 | 25020447132136287 |  | yes |
| ML | sat req Ms.ins U3: the rest | request | fits | 20235104071684188 | 20235104071684188 |  | yes |
| ML | sat wd Ms.ins U2: all | withdraw | live 63196040577658 / cap 25020447132136287, from cash, F unchanged | 63196040577658 | 25020447132136287 |  | yes |
| ML | sat wd Ms.ins U3: the rest | withdraw | live 51109336745818 / cap 20235104071684188, from cash, F unchanged | 51109336745818 | 20235104071684188 |  | yes |
| MA | sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | deposit | exact | 999999999000 | 999999999000 | 999999999000 | yes |
| MA | sat dep Ms.ins U1: $1.000001 | deposit | exact | 1000001 | 1000001 | 1000001 | yes |
| MA | sat dep Ms.ins U2: $2.345679 | deposit | exact | 2345679 | 2345679 | 2345679 | yes |
| MA | sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | deposit | half | 5413229 | 5413229 | 5413229 | yes |
| MA | sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1) | deposit | half | 1004 | 1004 | 1005 (≠) | yes |
| MA | sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | deposit | half | 180440 | 180440 | 180440 | yes |
| MA | sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | request | saturated | 18446579136333686283 | 18446579136333686283 |  | yes |
| MA | sat req Ms.ins U1: all | request | saturated | 21775098344047 | 21775098344047 |  | yes |
| MA | sat req Ms.ins U3: half | request | saturated | 49927769392436 | 49927769392436 |  | yes |
| MX1 | sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12) | deposit | exact | 999999999000 | 999999999000 | 999999999000 | yes |
| MX1 | sat dep Ms.ins U1: $1.000001 | deposit | exact | 1000001 | 1000001 | 1000001 | yes |
| MX1 | sat dep Ms.ins U2: $2.345679 | deposit | exact | 2345679 | 2345679 | 2345679 | yes |
| MX1 | sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint) | deposit | half | 5413229 | 5413229 | 5413229 | yes |
| MX1 | sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1) | deposit | half | 1004 | 1004 | 1005 (≠) | yes |
| MX1 | sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom) | deposit | half | 180440 | 180440 | 180440 | yes |
| MX1 | sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX) | request | saturated | 18446579136333686283 | 18446579136333686283 |  | yes |
| MX1 | sat req Ms.ins U1: all | request | saturated | 21775098344047 | 21775098344047 |  | yes |
| MX1 | sat req Ms.ins U3: half | request | saturated | 49927769392436 | 49927769392436 |  | yes |
| MX2 | sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | deposit | half | 1082645 | 1082645 | 1082645 | yes |
| MX2 | sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | deposit | half | 66829 | 66829 | 66829 | yes |
| MX2 | sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | withdraw | live 18428112013333744212 / cap 18446579136333686283, from cash, F unchanged | 18428112013333744212 | 18446579136333686283 |  | yes |
| MX2 | sat wd Ms.ins U1: all matured | withdraw | live 21753298994885 / cap 21775098344047, from cash, F unchanged | 21753298994885 | 21775098344047 |  | yes |
| MX2 | sat wd Ms.ins U3: the requested half | withdraw | live 49877786018735 / cap 49927769392436, from cash, F unchanged | 49877786018735 | 49927769392436 |  | yes |
| MX2 | sat req Ms.ins U2: all | request | fits | 25020447132136287 | 25020447132136287 |  | yes |
| MX2 | sat req Ms.ins U3: the rest | request | fits | 20235104071684188 | 20235104071684188 |  | yes |
| MX2 | sat wd Ms.ins U2: all | withdraw | live 63196040577658 / cap 25020447132136287, from cash, F unchanged | 63196040577658 | 25020447132136287 |  | yes |
| MX2 | sat wd Ms.ins U3: the rest | withdraw | live 51109336745818 / cap 20235104071684188, from cash, F unchanged | 51109336745818 | 20235104071684188 |  | yes |
| MA | sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | deposit | half | 1082645 | 1082645 | 1082645 | yes |
| MA | sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | deposit | half | 66829 | 66829 | 66829 | yes |
| MA | sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | withdraw | live 18428112013333744212 / cap 18446579136333686283, from cash, F unchanged | 18428112013333744212 | 18446579136333686283 |  | yes |
| MA | sat wd Ms.ins U1: all matured | withdraw | live 21753298994885 / cap 21775098344047, from cash, F unchanged | 21753298994885 | 21775098344047 |  | yes |
| MA | sat wd Ms.ins U3: the requested half | withdraw | live 49877786018735 / cap 49927769392436, from cash, F unchanged | 49877786018735 | 49927769392436 |  | yes |
| MA | sat req Ms.ins U2: all | request | fits | 25020447132136287 | 25020447132136287 |  | yes |
| MA | sat req Ms.ins U3: the rest | request | fits | 20235104071684188 | 20235104071684188 |  | yes |
| MA | sat wd Ms.ins U2: all | withdraw | live 63196040577658 / cap 25020447132136287, from cash, F unchanged | 63196040577658 | 25020447132136287 |  | yes |
| MA | sat wd Ms.ins U3: the rest | withdraw | live 51109336745818 / cap 20235104071684188, from cash, F unchanged | 51109336745818 | 20235104071684188 |  | yes |
| MX1 | sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint) | deposit | half | 1082645 | 1082645 | 1082645 | yes |
| MX1 | sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request | deposit | half | 66829 | 66829 | 66829 | yes |
| MX1 | sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap) | withdraw | live 18428112013333744212 / cap 18446579136333686283, from cash, F unchanged | 18428112013333744212 | 18446579136333686283 |  | yes |
| MX1 | sat wd Ms.ins U1: all matured | withdraw | live 21753298994885 / cap 21775098344047, from cash, F unchanged | 21753298994885 | 21775098344047 |  | yes |
| MX1 | sat wd Ms.ins U3: the requested half | withdraw | live 49877786018735 / cap 49927769392436, from cash, F unchanged | 49877786018735 | 49927769392436 |  | yes |
| MX1 | sat req Ms.ins U2: all | request | fits | 25020447132136287 | 25020447132136287 |  | yes |
| MX1 | sat req Ms.ins U3: the rest | request | fits | 20235104071684188 | 20235104071684188 |  | yes |
| MX1 | sat wd Ms.ins U2: all | withdraw | live 63196040577658 / cap 25020447132136287, from cash, F unchanged | 63196040577658 | 25020447132136287 |  | yes |
| MX1 | sat wd Ms.ins U3: the rest | withdraw | live 51109336745818 / cap 20235104071684188, from cash, F unchanged | 51109336745818 | 20235104071684188 |  | yes |

88 / 89 match.

## Notes

- **Mismatches = address-dependent PDA cases only (4 rows on 4 sides, 0 binary-dependent).** `init Ma.ins: bump + 1 [hand]` and `init Ma.ins: 26-byte data with delay 0 (PDA has D) [hand]` sign the System CPI with seeds + a bump that is NOT the canonical one for those seeds. The outcome depends only on the market address: an off-curve result gives a foreign valid address (PrivilegeEscalation), an on-curve one makes create_program_address fail (ProgramFailedToComplete). The prediction from each side's Ma address (PublicKey.createProgramAddressSync) is:
  - bump+1: ML off, MA on, MX1 off, MX2 on
  - delay-0 seeds with bump b: ML off, MA on, MX1 on, MX2 off

  All 8 recorded outcomes (lean on ML / MX2, AnTT on MA / MX1) match it. Unlike test #2, AnTT also took the PrivilegeEscalation path (MX1 bump+1), which closes test #2's coverage gap.
- **The two InitPool rows that showed DIFF in the first compare run were a recorder artifact, fixed in canon().** Every fresh DEX numbers its markets from 1. ML's matrix market Ma and its saturation market Ms both have marketId 1, so the normalizer labelled pool word @160 as `<MID:Ms>`. The raw bytes are equal (the pool stores its own market's id).
- **Cross-binary Deposits (test #2's gap) all agree.** Part 2 now deposits into receipts made by the other binary: Mb.ins (instant, minShares 510 then ok), Ma.ins (delayed), Mb.buf (delayed buffer). It also deposits into a FRESH receipt in a pool made by the other binary (Ma.buf, incl. the not-signer error). On the saturation market, part 2 deposits into part-1 receipts (half-amount path), one of them with a pending request.
- **The saturation path (#238) works the same way on every side.** Each side gets its own mint, with the whole u64 supply minted. Core caps a market's notional at MAX_MKT_NOTIONAL = 1e17, so one trade can front at most ~5e16. That is enough once all tokens but the margins and the users' spare are insurance. Sequence: front 45,148,523,418,810,000 from I to F, then the winner's 51,817,831,463,255,300 free capital goes back in as insurance. Result: I + F = 18,473,321,905,176,152,595 > u64::MAX, while the vault holds 18,446,504,073,712,897,295 and supply = u64::MAX. The state was identical on RH / ML / MA / MX1 / MX2.
  - (a) RequestWithdraw prices at satAdd64 = u64::MAX. WH's exit cap is 18,446,579,154,853,886,177 (= shares x u64::MAX / totalShares). ea503af's checked add would have failed here.
  - (b) Deposits use the half-amount mint: floor((amount >> 1) x totSh / ceil((I+F)/2)). Every on-chain mint equals the lean port. At a share-boundary amount (18,565,626,401 atoms) the half path mints 1004, while the unsaturated formula (client insDepositMint) says 1005. So minShares taken from the client predictor fails 510 on both binaries, and minShares = 1004 lands. $1.00 mints 0 shares (103).
  - (c) Matured withdraws pay min(floor(burn x I / totSh), cap) from cash I (live < cap, F unchanged). WH's payout was 18,428,112,013,269,942,935 atoms, and the minPayout = payout + 1 attempt fails 515.
- **Saturation checks.** 88 of the 89 checks match. The one "NO" is the rehearsal's first-deposit WH row. It minted 999,999,999,000 as predicted; the old check compared totalShares against += minted instead of nav + amount for a first deposit. The check was fixed before the four compared sides ran, and every first deposit on ML / MA / MX1 / MX2 matches.
- **CLI changes needed: none for the instruction builders** (same unchanged client, no ABI change). Finding: the predictor `insDepositMint` (src/lean/insurance-module.ts) is unsaturated and also has no request-cap saturation. Above I + F = 2^64 it can overstate the mint by 1 share, so a minShares derived from it can fail 510. Suggested: port satAdd64 / depositMintShares into insDepositMint and add a request-cap helper.
- **Unwind and what remains.**
  - Each saturation market was wound down: StartWindDown after the oracle went stale, then op 13 on both legs, ResolveMarket, WithdrawCollateral by the winner, and CloseAccount on both portfolios.
  - The loser's 12,500,000,000,000,000 atoms of capital repaid F into the RESOLVED market's insurance. That amount plus the 1000-dead-share residue (18,428,112,032) stays in each saturation vault for good. These are throwaway-mint test tokens: after the burns the mint supply equals the vault.
  - ClaimResolved returns 125 (the op 13 close already freed the legs), the same on all sides.
  - Matrix: every receipt is closed; each pool holds only its 1000 dead shares; the users' test USDC went back to the funder and their ATAs were closed; all created wallets were swept.
  - Market / DEX / mint / pool accounts keep their rent, as in test #2.
