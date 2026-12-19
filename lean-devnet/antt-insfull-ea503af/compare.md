# AnTT InsFull (ops 0-5) vs lean ea503af insurance_module.so on devnet

AnTT ELF: svm-antt b689e55 `insFullElf` sha256 74d8793fdfab5d5eeecbb8d2e8d90fe0698700cb87cdd9ed117150cede1ccf45 (180,592 B); lean: insurance_module.so ea503af sha256 2e5dab4759f2358113e4dbe277ad58fc48fb53a8768af8d14371ad714ccec40b (27,944 B).
Stack (test #1): percolator DCsAd2AniMtW6DDjAPPSmCpfgpgrhPxCKJpMa5pMRrao, insurance 4if5gPBCXRCXesaea75J76cGSHYwEwWeNTPaUxyCdufV, dex 3Fe12WfBr5TpjqHWkUszKPVNZ2axkZ21mCxgwkLWx2y7. Withdraw delay D = 150 slots.
Extend: 27944 -> 180592 B, programdata rent +0.3930686 SOL; after the swap back the programdata is 27944 B / 72401275 lamports (before the extend 27944 B / 72401275): the lean redeploy shrank it and returned the rent, so every future swap to AnTT needs the extend again. Swaps: ["1:antt@534655935","2:lean@534657317"].

Columns: status (impl that ran it), CU of the module / of Core (inner CPIs; + joins several), events (module sol_log_64 / Core sol_log_64; slot -> <S>, slot + D -> <S+D>, marketId -> <MID>), account deltas (every tracked account's changed 8-byte words, keys symbolized, pool bump masked; Dex / vault / funder ATA as numeric deltas) and the full log (consumed lines stripped, keys symbolized).
TOTAL: 1 mismatch(es)

## Lean control (ML, lean) vs AnTT (MA, AnTT): part 1 InitPool / Deposit / requests and part 2 Withdraw / queue / close

| step | ML | MA | INS CU ML / MA | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |
|---|---|---|---|---|---|---|---|---|---|
| init Ma.ins: cooldown 7 (PDA != market.insuranceAuth) | err 506 (lean) | err 506 (antt) | 417 / 1282 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: percolatorProgram = token program [hand] | err [1,IllegalOwner] (lean) | err [1,IllegalOwner] (antt) | 355 / 1164 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: dex = Mb [hand] | err 501 (lean) | err 501 (antt) | 390 / 1240 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: quoteMint = MINT2 | err 503 (lean) | err 503 (antt) | 474 / 1379 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: market = Mb with Ma's PDA [hand] | err 506 (lean) | err 506 (antt) | 417 / 1282 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: cooldown 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 304 / 1069 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: withdrawDelay 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 306 / 1079 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,279 [hand] | err 103 (lean) | err 103 (antt) | 308 / 1089 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,280 (< rent-exempt 2,060,160) [hand] | err 103 (lean) | err 103 (antt) | 308 / 1089 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: bump + 1 [hand] | err [1,ProgramFailedToComplete] (lean) | err [1,ProgramFailedToComplete] (antt) | 2760 / 3626 | - / - | - | - | same (none) | 0 / 0 | same (6) |
| init Ma.buf: poolKind 2 [hand] | err 103 (lean) | err 103 (antt) | 302 / 1068 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins PDA with kind byte 1 [hand] | err 506 (lean) | err 506 (antt) | 418 / 1292 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 17-byte data [hand] | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 252 / 925 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 26-byte data with delay 0 (PDA has D) [hand] | err [1,ProgramFailedToComplete] (lean) | err [1,ProgramFailedToComplete] (antt) | 2756 / 3621 | - / - | - | - | same (none) | 0 / 0 | same (6) |
| init Ma.ins: system program = token program [hand] | err [1,IncorrectProgramId] (lean) | err [1,IncorrectProgramId] (antt) | 278 / 980 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init: market = wallet U1 (not a Core account) [hand] | err 109 (lean) | err 109 (antt) | 233 / 280 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: payer U1 not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 255 / 930 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| InitPool Ma.ins (kind 0, delay 150) | ok (lean) | ok (antt) | 4511 / 6335 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Ma.ins,U1) | 0 / 0 | same (11) |
| InitPool Ma.buf (kind 1, delay 0) | ok (lean) | ok (antt) | 4505 / 6332 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Ma.buf,U1) | 0 / 0 | same (11) |
| InitPool Mb.ins (kind 0, delay 0) | ok (lean) | ok (antt) | 4503 / 6314 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Mb.ins,U1) | 0 / 0 | same (11) |
| InitPool Mb.buf (kind 1, delay 150) | ok (lean) | ok (antt) | 4513 / 6344 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Mb.buf,U1) | 0 / 0 | same (11) |
| init Ma.ins again (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1120 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.buf again, rent 3,000,000 (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1129 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: first deposit 1000 atoms (<= dead shares) | err 103 (lean) | err 103 (antt) | 1036 / 2486 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: amount 0 [hand] | err 103 (lean) | err 103 (antt) | 819 / 2064 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: fresh receipt not signer | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 1053 / 2551 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: mint = MINT2 [hand] | err 503 (lean) | err 503 (antt) | 917 / 2206 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: source = U2's ATA | err 4 (lean) | err 4 (antt) | 4519 / 6844 | 1894 / 1894 | - | - | same (none) | 0 / 0 | same (9) |
| dep Ma.ins U1: owner not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 705 / 1883 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| dep Ma.ins U1: market = Mb [hand] | err 502 (lean) | err 502 (antt) | 892 / 2173 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: vault = U2's ATA [hand] | err 113 (lean) | err 113 (antt) | 3090 / 5415 | 465 / 465 | - | - | same (none) | 0 / 0 | same (6) |
| dep Ma.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4560 / 6868 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Ma.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4551 / 6803 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4560 / 6868 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4551 / 6803 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | 1000001 / 0 | same (9) |
| core op 8 DepositInsurance $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 8 DepositInsurance $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| dep Ma.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4587 / 6922 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4577 / 6857 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4587 / 6922 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4577 / 6857 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.ins U3: 1 atom (mints 0 shares) | err 103 (lean) | err 103 (antt) | 1065 / 2548 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U3: $0.500000 | ok (lean) | ok (antt) | 4587 / 6922 | 1809 / 1809 | 52(0x7a120,0x5b8d8,0x2fd335,0x382325) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | 500000 / 0 | same (9) |
| dep Ma.ins U2 onto U1's receipt | err 111 (lean) | err 111 (antt) | 1120 / 2677 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep U1's Ma.ins receipt via Ma.buf pool | err 504 (lean) | err 504 (antt) | 1071 / 2566 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted + 1 | err 510 (lean) | err 510 (antt) | 1078 / 2589 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted | ok (lean) | ok (antt) | 4486 / 6193 | 1809 / 1809 | 52(0x12d687,0xe20e5,0x3df41a,0x3fc445) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1234567 / 0 | same (9) |
| dep Mb.buf U3: $5,000 (for the > 2^64 products) | ok (lean) | ok (antt) | 4628 / 6857 | 1822 / 1822 | 52(0x12a05f200,0xdf847c22,0xdfae967f,0x382325) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | 5000000000 / 0 | same (9) |
| core op 24 DepositBuffer $1.234567 -> Mb (odd NAV) | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 1234567 / -1234567 | same (6) |
| unknown op 6 | err 123 (lean) | err 123 (antt) | 34 / 93 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| empty ix data | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 28 / 24 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.buf U1: 1 share on an instant pool | err 103 (lean) | err 103 (antt) | 386 / 661 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U1: all | ok (lean) | ok (antt) | 763 / 1360 | - / - | 55(0x1d5f3e,<S+D>,0x2729a7,<S>) | - | same (R.U1.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U3: all | ok (lean) | ok (antt) | 763 / 1360 | - / - | 55(0x5b8d8,<S+D>,0x7a11f,<S>) | - | same (R.U3.Ma.ins) | 0 / 0 | same (5) |
| req Mb.buf U3: all (shares x NAV > 2^64) | ok (lean) | ok (antt) | 924 / 2093 | - / - | 55(0xdf847c22,<S+D>,0x12a18c4fb,<S>) | - | same (R.U3.Mb.buf) | 0 / 0 | same (5) |
| wd Ma.buf U2: burn > shares | err 108 (lean) | err 108 (antt) | 951 / 2270 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: half, minPayout = payout + 1 | err 515 (lean) | err 515 (antt) | 1053 / 2669 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: stranger as owner | err 111 (lean) | err 111 (antt) | 921 / 2199 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: burn 0 [hand] | err 103 (lean) | err 103 (antt) | 938 / 2228 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: dest = U1's ATA [hand] | ok (lean) | ok (antt) | 4536 / 6206 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0x1cae4f,0x382325) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U1.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: half, minPayout = payout | ok (lean) | ok (antt) | 4536 / 6205 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0xf4241,0x263dbe) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: rest | err 108 (lean) | err 108 (antt) | 951 / 2270 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U1: all | ok (lean) | ok (antt) | 4535 / 6196 | 1964 / 1964 | 53(0xf3e59,0x145321,0x3e8,0x145857) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | -1332001 / 0 | same (9) |
| wd Mb.ins U1: all (instant kind 0) | ok (lean) | ok (antt) | 4519 / 6183 | 1951 / 1951 | 53(0xf3e59,0x145320,0x1adc04,0x382325) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | -1332000 / 0 | same (9) |
| wd Mb.ins U2: all (instant kind 0) | ok (lean) | ok (antt) | 4519 / 6183 | 1951 / 1951 | 53(0x1ad81c,0x23cacf,0x3e8,0x23d005) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | -2345679 / 0 | same (9) |
| wd Ma.ins U2: no request (511?) | err 511 (lean) | err 511 (antt) | 982 / 2489 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U2: half | ok (lean) | ok (antt) | 763 / 1360 | - / - | 55(0xd6c0e,<S+D>,0x11e567,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| wd Ma.ins U2: burn > pending (512?) | err 512 (lean) | err 512 (antt) | 983 / 2499 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.ins U2: pending, before unlock (513?) | err 513 (lean) | err 513 (antt) | 1141 / 2518 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| cancel Ma.ins U2 | ok (lean) | ok (antt) | 431 / 689 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| cancel Ma.ins U2 again (nothing queued) | ok (lean) | ok (antt) | 431 / 689 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: all | ok (lean) | ok (antt) | 763 / 1360 | - / - | 55(0x1ad81c,<S+D>,0x23cacf,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: again while pending (514?) | err 514 (lean) | err 514 (antt) | 420 / 753 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U2: shares left (509?) | err 509 (lean) | err 509 (antt) | 172 / 285 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| core op 8 DepositInsurance $0.500000 -> Ma (after the requests: the caps bind) | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ma) | 500000 / -500000 | same (6) |
| wd Ma.ins U1: a third of the matured request | ok (lean) | ok (antt) | 4724 / 6411 | 1951 / 1951 | 53(0x9ca6a,0xd0de2,0x3429b0,0x5a3bec) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -855522 / 0 | same (9) |
| wd Ma.ins U1: the rest | ok (lean) | ok (antt) | 4722 / 6449 | 1951 / 1951 | 53(0x1394d4,0x1a1bc5,0x2094dc,0x4d2e0a) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -1711045 / 0 | same (9) |
| wd Ma.ins U3: all (matured) | ok (lean) | ok (antt) | 4722 / 6449 | 1951 / 1951 | 53(0x5b8d8,0x7a11f,0x1adc04,0x331245) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | -499999 / 0 | same (9) |
| wd Mb.buf U3: all (burn x cap > 2^64) | ok (lean) | ok (antt) | 5064 / 7994 | 1964 / 1964 | 53(0xdf847c22,0x12a18c4fb,0x2a1a5d,0x12a50ebac) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | -5001233659 / 0 | same (9) |
| req Mb.buf U1: all | ok (lean) | ok (antt) | 760 / 1327 | - / - | 55(0xf3e59,<S+D>,0x145469,<S>) | - | same (R.U1.Mb.buf) | 0 / 0 | same (5) |
| req Mb.buf U2: all | ok (lean) | ok (antt) | 760 / 1327 | - / - | 55(0x1ad81c,<S+D>,0x23cd11,<S>) | - | same (R.U2.Mb.buf) | 0 / 0 | same (5) |
| core op 24 DepositBuffer $0.100000 -> Mb (caps bind) | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 100000 / -100000 | same (6) |
| wd Ma.ins U2: all (cap binds) | ok (lean) | ok (antt) | 4722 / 6449 | 1951 / 1951 | 53(0x1ad81c,0x23cacf,0x3e8,0x2b7126) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | -2345679 / 0 | same (9) |
| wd Mb.buf U1: all (cap binds) | ok (lean) | ok (antt) | 4738 / 6462 | 1964 / 1964 | 53(0xf3e59,0x145469,0x1adc04,0x39ad51) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | -1332329 / 0 | same (9) |
| wd Mb.buf U2: all (cap binds) | ok (lean) | ok (antt) | 4738 / 6462 | 1964 / 1964 | 53(0x1ad81c,0x23cd11,0x3e8,0x2558e8) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | -2346257 / 0 | same (9) |
| close Ma.ins U1 by the stranger | err 111 (lean) | err 111 (antt) | 162 / 266 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U1 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.ins,U1) | 0 / 0 | same (5) |
| close Ma.buf U1 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.buf,U1) | 0 / 0 | same (5) |
| close Mb.ins U1 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.ins,U1) | 0 / 0 | same (5) |
| close Mb.buf U1 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.buf,U1) | 0 / 0 | same (5) |
| close Ma.ins U2 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.ins,U2) | 0 / 0 | same (5) |
| close Ma.buf U2 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.buf,U2) | 0 / 0 | same (5) |
| close Mb.ins U2 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.ins,U2) | 0 / 0 | same (5) |
| close Mb.buf U2 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.buf,U2) | 0 / 0 | same (5) |
| close Ma.ins U3 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Ma.ins,U3) | 0 / 0 | same (5) |
| close Mb.buf U3 | ok (lean) | ok (antt) | 408 / 1192 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Mb.buf,U3) | 0 / 0 | same (5) |
| snapshot after part 1 (pools / markets / receipts / users' USDC) | | | | | | | same | | |
| snapshot after part 2 (pools / markets / receipts / users' USDC) | | | | | | | same | | |

**0 mismatch(es) of 98 paired rows** (Lean control (ML, lean) vs AnTT (MA, AnTT): part 1 InitPool / Deposit / requests and part 2 Withdraw / queue / close)

## Cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean)

| step | MX2 | MX1 | INS CU MX2 / MX1 | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |
|---|---|---|---|---|---|---|---|---|---|
| init Ma.ins: cooldown 7 (PDA != market.insuranceAuth) | err 506 (lean) | err 506 (antt) | 417 / 1282 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: percolatorProgram = token program [hand] | err [1,IllegalOwner] (lean) | err [1,IllegalOwner] (antt) | 355 / 1164 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: dex = Mb [hand] | err 501 (lean) | err 501 (antt) | 390 / 1240 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: quoteMint = MINT2 | err 503 (lean) | err 503 (antt) | 474 / 1379 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: market = Mb with Ma's PDA [hand] | err 506 (lean) | err 506 (antt) | 417 / 1282 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: cooldown 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 304 / 1069 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: withdrawDelay 1,512,001 > max (own PDA) [hand] | err 103 (lean) | err 103 (antt) | 306 / 1079 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,279 [hand] | err 103 (lean) | err 103 (antt) | 308 / 1089 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: rentLamports 2,039,280 (< rent-exempt 2,060,160) [hand] | err 103 (lean) | err 103 (antt) | 308 / 1089 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: bump + 1 [hand] | err [1,PrivilegeEscalation] (lean) | err [1,ProgramFailedToComplete] (antt) **DIFF** | 2760 / 3626 | - / - | - | - | same (none) | 0 / 0 | **DIFF** |
|  ↳ 32JgSSmYV9jVfwJAcTnqYDQqTtneynZaAzGr8FbSp2LPZ9xsVKA5aZcMFKnwG3Q6Aw5fPVXuNTpSaAXdBa4NHcrF / ZHaBtVT2K9F3TtYJskUfkA5Q3oYnNDXPqicPdFy2BzNimb7AW17V5pD9CgzXgZwCbG8xL4xzgrJG7ZsWsTALZ8e | | | | | | |  | | ["#5: <Ma.ins>'s signer privilege escalated ≠ Program <INS> failed: Could not create program address with signer seeds: Provided seeds do not result in a valid address","#6: Program <INS> failed: Cross-program invocation with unauthorized signer or writable account ≠ -"] |
| init Ma.buf: poolKind 2 [hand] | err 103 (lean) | err 103 (antt) | 302 / 1068 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins PDA with kind byte 1 [hand] | err 506 (lean) | err 506 (antt) | 418 / 1292 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 17-byte data [hand] | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 252 / 925 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: 26-byte data with delay 0 (PDA has D) [hand] | err [1,ProgramFailedToComplete] (lean) | err [1,ProgramFailedToComplete] (antt) | 2756 / 3621 | - / - | - | - | same (none) | 0 / 0 | same (6) |
| init Ma.ins: system program = token program [hand] | err [1,IncorrectProgramId] (lean) | err [1,IncorrectProgramId] (antt) | 278 / 980 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init: market = wallet U1 (not a Core account) [hand] | err 109 (lean) | err 109 (antt) | 233 / 280 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.ins: payer U1 not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 255 / 930 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| InitPool Ma.ins (kind 0, delay 150) | ok (lean) | ok (antt) | 4511 / 6335 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Ma.ins,U1) | 0 / 0 | same (11) |
| InitPool Ma.buf (kind 1, delay 0) | ok (lean) | ok (antt) | 4505 / 6332 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Ma.buf,U1) | 0 / 0 | same (11) |
| InitPool Mb.ins (kind 0, delay 0) | ok (lean) | ok (antt) | 4503 / 6314 | - / - | 51(0x0,<bump>,0x0,0x0) | - | same (Mb.ins,U1) | 0 / 0 | same (11) |
| InitPool Mb.buf (kind 1, delay 150) | ok (lean) | ok (antt) | 4513 / 6344 | - / - | 51(0x0,<bump>,0x96,0x0) | - | same (Mb.buf,U1) | 0 / 0 | same (11) |
| init Ma.ins again (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1120 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| init Ma.buf again, rent 3,000,000 (double init) | err [1,AccountAlreadyInitialized] (lean) | err [1,AccountAlreadyInitialized] (antt) | 326 / 1129 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: first deposit 1000 atoms (<= dead shares) | err 103 (lean) | err 103 (antt) | 1036 / 2486 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: amount 0 [hand] | err 103 (lean) | err 103 (antt) | 819 / 2064 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: fresh receipt not signer | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 1053 / 2551 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: mint = MINT2 [hand] | err 503 (lean) | err 503 (antt) | 917 / 2206 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: source = U2's ATA | err 4 (lean) | err 4 (antt) | 4519 / 6844 | 1894 / 1894 | - | - | same (none) | 0 / 0 | same (9) |
| dep Ma.ins U1: owner not signer (stranger pays) [hand] | err [1,MissingRequiredSignature] (lean) | err [1,MissingRequiredSignature] (antt) | 705 / 1883 | - / - | - | - | same (S) | 0 / 0 | same (4) |
| dep Ma.ins U1: market = Mb [hand] | err 502 (lean) | err 502 (antt) | 892 / 2173 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: vault = U2's ATA [hand] | err 113 (lean) | err 113 (antt) | 3090 / 5415 | 465 / 465 | - | - | same (none) | 0 / 0 | same (6) |
| dep Ma.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4560 / 6868 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Ma.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4551 / 6803 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.ins U1: $1.000001 (first) | ok (lean) | ok (antt) | 4560 / 6868 | 1809 / 1809 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | 1000001 / 0 | same (9) |
| dep Mb.buf U1: $1.000001 (first) | ok (lean) | ok (antt) | 4551 / 6803 | 1822 / 1822 | 52(0xf4241,0xf3e59,0xf4241,0x0) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | 1000001 / 0 | same (9) |
| core op 8 DepositInsurance $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Ma | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Ma) | 333333 / -333333 | same (6) |
| core op 8 DepositInsurance $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1809 / 1809 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| core op 24 DepositBuffer $0.333333 -> Mb | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 333333 / -333333 | same (6) |
| dep Ma.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4587 / 6922 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4577 / 6857 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.ins U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4587 / 6922 | 1809 / 1809 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | 2345679 / 0 | same (9) |
| dep Mb.buf U2: $2.345679 (NAV != 1) | ok (lean) | ok (antt) | 4577 / 6857 | 1822 / 1822 | 52(0x23cacf,0x1ad81c,0x2a1a5d,0x145856) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | 2345679 / 0 | same (9) |
| dep Ma.ins U3: 1 atom (mints 0 shares) | err 103 (lean) | err 103 (antt) | 1065 / 2548 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U3: $0.500000 | ok (lean) | ok (antt) | 4587 / 6922 | 1809 / 1809 | 52(0x7a120,0x5b8d8,0x2fd335,0x382325) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | 500000 / 0 | same (9) |
| dep Ma.ins U2 onto U1's receipt | err 111 (lean) | err 111 (antt) | 1120 / 2677 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep U1's Ma.ins receipt via Ma.buf pool | err 504 (lean) | err 504 (antt) | 1071 / 2566 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted + 1 | err 510 (lean) | err 510 (antt) | 1078 / 2589 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| dep Ma.ins U1: $1.234567 minShares = predicted | ok (lean) | ok (antt) | 4486 / 6193 | 1809 / 1809 | 52(0x12d687,0xe20e5,0x3df41a,0x3fc445) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | 1234567 / 0 | same (9) |
| dep Mb.buf U3: $5,000 (for the > 2^64 products) | ok (lean) | ok (antt) | 4628 / 6857 | 1822 / 1822 | 52(0x12a05f200,0xdf847c22,0xdfae967f,0x382325) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | 5000000000 / 0 | same (9) |
| core op 24 DepositBuffer $1.234567 -> Mb (odd NAV) | ok (lean) | ok (antt) | - / - | 1822 / 1822 | - | - | same (Mb) | 1234567 / -1234567 | same (6) |
| unknown op 6 | err 123 (lean) | err 123 (antt) | 34 / 93 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| empty ix data | err [1,InvalidInstructionData] (lean) | err [1,InvalidInstructionData] (antt) | 28 / 24 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.buf U1: 1 share on an instant pool | err 103 (lean) | err 103 (antt) | 386 / 661 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U1: all | ok (lean) | ok (antt) | 763 / 1360 | - / - | 55(0x1d5f3e,<S+D>,0x2729a7,<S>) | - | same (R.U1.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U3: all | ok (lean) | ok (antt) | 763 / 1360 | - / - | 55(0x5b8d8,<S+D>,0x7a11f,<S>) | - | same (R.U3.Ma.ins) | 0 / 0 | same (5) |
| req Mb.buf U3: all (shares x NAV > 2^64) | ok (lean) | ok (antt) | 924 / 2093 | - / - | 55(0xdf847c22,<S+D>,0x12a18c4fb,<S>) | - | same (R.U3.Mb.buf) | 0 / 0 | same (5) |
| wd Ma.buf U2: burn > shares | err 108 (antt) | err 108 (lean) | 2270 / 951 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: half, minPayout = payout + 1 | err 515 (antt) | err 515 (lean) | 2669 / 1053 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: stranger as owner | err 111 (antt) | err 111 (lean) | 2199 / 921 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: burn 0 [hand] | err 103 (antt) | err 103 (lean) | 2228 / 938 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U2: dest = U1's ATA [hand] | ok (antt) | ok (lean) | 6206 / 4536 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0x1cae4f,0x382325) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U1.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: half, minPayout = payout | ok (antt) | ok (lean) | 6205 / 4536 | 1964 / 1964 | 53(0xd6c0e,0x11e567,0xf4241,0x263dbe) | - | same (Ma,Ma.buf,R.U2.Ma.buf,U2.ata) | -1172839 / 0 | same (9) |
| wd Ma.buf U2: rest | err 108 (antt) | err 108 (lean) | 2270 / 951 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.buf U1: all | ok (antt) | ok (lean) | 6196 / 4535 | 1964 / 1964 | 53(0xf3e59,0x145321,0x3e8,0x145857) | - | same (Ma,Ma.buf,R.U1.Ma.buf,U1.ata) | -1332001 / 0 | same (9) |
| wd Mb.ins U1: all (instant kind 0) | ok (antt) | ok (lean) | 6183 / 4519 | 1951 / 1951 | 53(0xf3e59,0x145320,0x1adc04,0x382325) | - | same (Mb,Mb.ins,R.U1.Mb.ins,U1.ata) | -1332000 / 0 | same (9) |
| wd Mb.ins U2: all (instant kind 0) | ok (antt) | ok (lean) | 6183 / 4519 | 1951 / 1951 | 53(0x1ad81c,0x23cacf,0x3e8,0x23d005) | - | same (Mb,Mb.ins,R.U2.Mb.ins,U2.ata) | -2345679 / 0 | same (9) |
| wd Ma.ins U2: no request (511?) | err 511 (antt) | err 511 (lean) | 2489 / 982 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| req Ma.ins U2: half | ok (antt) | ok (lean) | 1360 / 763 | - / - | 55(0xd6c0e,<S+D>,0x11e567,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| wd Ma.ins U2: burn > pending (512?) | err 512 (antt) | err 512 (lean) | 2499 / 983 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| wd Ma.ins U2: pending, before unlock (513?) | err 513 (antt) | err 513 (lean) | 2518 / 1141 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| cancel Ma.ins U2 | ok (antt) | ok (lean) | 689 / 431 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| cancel Ma.ins U2 again (nothing queued) | ok (antt) | ok (lean) | 689 / 431 | - / - | 56(<S>,0x0,0x0,0x0) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: all | ok (antt) | ok (lean) | 1360 / 763 | - / - | 55(0x1ad81c,<S+D>,0x23cacf,<S>) | - | same (R.U2.Ma.ins) | 0 / 0 | same (5) |
| req Ma.ins U2: again while pending (514?) | err 514 (antt) | err 514 (lean) | 753 / 420 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U2: shares left (509?) | err 509 (antt) | err 509 (lean) | 285 / 172 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| core op 8 DepositInsurance $0.500000 -> Ma (after the requests: the caps bind) | ok (antt) | ok (lean) | - / - | 1809 / 1809 | - | - | same (Ma) | 500000 / -500000 | same (6) |
| wd Ma.ins U1: a third of the matured request | ok (antt) | ok (lean) | 6411 / 4724 | 1951 / 1951 | 53(0x9ca6a,0xd0de2,0x3429b0,0x5a3bec) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -855522 / 0 | same (9) |
| wd Ma.ins U1: the rest | ok (antt) | ok (lean) | 6449 / 4722 | 1951 / 1951 | 53(0x1394d4,0x1a1bc5,0x2094dc,0x4d2e0a) | - | same (Ma,Ma.ins,R.U1.Ma.ins,U1.ata) | -1711045 / 0 | same (9) |
| wd Ma.ins U3: all (matured) | ok (antt) | ok (lean) | 6449 / 4722 | 1951 / 1951 | 53(0x5b8d8,0x7a11f,0x1adc04,0x331245) | - | same (Ma,Ma.ins,R.U3.Ma.ins,U3.ata) | -499999 / 0 | same (9) |
| wd Mb.buf U3: all (burn x cap > 2^64) | ok (antt) | ok (lean) | 7994 / 5064 | 1964 / 1964 | 53(0xdf847c22,0x12a18c4fb,0x2a1a5d,0x12a50ebac) | - | same (Mb,Mb.buf,R.U3.Mb.buf,U3.ata) | -5001233659 / 0 | same (9) |
| req Mb.buf U1: all | ok (antt) | ok (lean) | 1327 / 760 | - / - | 55(0xf3e59,<S+D>,0x145469,<S>) | - | same (R.U1.Mb.buf) | 0 / 0 | same (5) |
| req Mb.buf U2: all | ok (antt) | ok (lean) | 1327 / 760 | - / - | 55(0x1ad81c,<S+D>,0x23cd11,<S>) | - | same (R.U2.Mb.buf) | 0 / 0 | same (5) |
| core op 24 DepositBuffer $0.100000 -> Mb (caps bind) | ok (antt) | ok (lean) | - / - | 1822 / 1822 | - | - | same (Mb) | 100000 / -100000 | same (6) |
| wd Ma.ins U2: all (cap binds) | ok (antt) | ok (lean) | 6449 / 4722 | 1951 / 1951 | 53(0x1ad81c,0x23cacf,0x3e8,0x2b7126) | - | same (Ma,Ma.ins,R.U2.Ma.ins,U2.ata) | -2345679 / 0 | same (9) |
| wd Mb.buf U1: all (cap binds) | ok (antt) | ok (lean) | 6462 / 4738 | 1964 / 1964 | 53(0xf3e59,0x145469,0x1adc04,0x39ad51) | - | same (Mb,Mb.buf,R.U1.Mb.buf,U1.ata) | -1332329 / 0 | same (9) |
| wd Mb.buf U2: all (cap binds) | ok (antt) | ok (lean) | 6462 / 4738 | 1964 / 1964 | 53(0x1ad81c,0x23cd11,0x3e8,0x2558e8) | - | same (Mb,Mb.buf,R.U2.Mb.buf,U2.ata) | -2346257 / 0 | same (9) |
| close Ma.ins U1 by the stranger | err 111 (antt) | err 111 (lean) | 266 / 162 | - / - | - | - | same (none) | 0 / 0 | same (4) |
| close Ma.ins U1 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.ins,U1) | 0 / 0 | same (5) |
| close Ma.buf U1 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Ma.buf,U1) | 0 / 0 | same (5) |
| close Mb.ins U1 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.ins,U1) | 0 / 0 | same (5) |
| close Mb.buf U1 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U1.Mb.buf,U1) | 0 / 0 | same (5) |
| close Ma.ins U2 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.ins,U2) | 0 / 0 | same (5) |
| close Ma.buf U2 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Ma.buf,U2) | 0 / 0 | same (5) |
| close Mb.ins U2 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.ins,U2) | 0 / 0 | same (5) |
| close Mb.buf U2 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U2.Mb.buf,U2) | 0 / 0 | same (5) |
| close Ma.ins U3 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Ma.ins,U3) | 0 / 0 | same (5) |
| close Mb.buf U3 | ok (antt) | ok (lean) | 1192 / 408 | - / - | 54(0xa5f78,0x0,0x0,0x0) | - | same (R.U3.Mb.buf,U3) | 0 / 0 | same (5) |
| snapshot after part 1 (pools / markets / receipts / users' USDC) | | | | | | | same | | |
| snapshot after part 2 (pools / markets / receipts / users' USDC) | | | | | | | same | | |

**1 mismatch(es) of 98 paired rows** (Cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean))

## Notes

- `init Ma.ins: bump + 1 [hand]` is ADDRESS-dependent, not binary-dependent: with the canonical bump b the seeds + [b+1 mod 256] are a valid off-curve address only for MX2's pool (then the System CPI is signed for another address -> PrivilegeEscalation); for ML / MA / MX1 it is on the curve (create_program_address fails -> ProgramFailedToComplete). Lean gave both outcomes (ML vs MX2) and AnTT matched lean on ML vs MA; the cross pair MX2 (lean) vs MX1 (AnTT) is the only mismatch and it is this one.
- `wd Ma.buf U2: dest = U1's ATA [hand]` SUCCEEDS on both binaries (by design: the owner signs, the payout goes to any token account of the mint) and burns half of U2's shares; the next rows therefore see half the shares (`rest` -> 108 on both, U2's receipt is empty, U1's ATA ends $2.50 richer on every side).
- `cancel Ma.ins U2 again (nothing queued)` succeeds on both (CancelWithdraw is idempotent).
- Recorder normalization limits (applied at compare time, see canon()): receipt word @0 = magic | lastDepositBucket = floor(slot / 16) -> <S/16>; event 51's bump -> <bump>; the byte deltas of Dex / vault / funder ATA are not compared (the SPL vault and funder ATA amounts ARE, from each transaction's meta.pre/postTokenBalances: column 'SPL vault / funder ATA'; the Dex is display-only) (the System program id = 32 zero bytes is in the symbolized key set, so in accounts whose absolute values differ between sides the first 32-byte zero run lands at a different offset). Token movements are covered by the users' ATAs and the market words (absolute, compared) and conservation() (V == C + I + R + Rew + B == SPL after every part).
- Coverage gaps: AnTT only met the ON-curve bump+1 case (MA, MX1): its PrivilegeEscalation path (bump+1 a valid foreign address) was exercised by lean only (MX2). Part 2 has no Deposit, so a Deposit into a pool / receipt made by the OTHER binary was not exercised cross-binary (Withdraw, RequestWithdraw, CancelWithdraw, CloseReceipt and matured requests were).
- Client doc finding: `rentLamports 2,039,280` fails 103 on BOTH binaries (same CU as 2,039,279), so the program's floor is above 2,039,280; src/lean/insurance-module.ts (INS_POOL_MIN_RENT_LAMPORTS doc) says the program only rejects < 2,039,280 and that 2,039,280 would fail later in Allocate. The client default 2,060,160 is unaffected.
- Checked from the row notes on all four sides: the RequestWithdraw of U3 on Mb.buf has shares x NAV = 18,768,434,423,343,258,840 >= 2^64 and its Withdraw burn x cap = 18,754,634,713,344,752,982 >= 2^64; every 'cap binds' / matured withdraw has live > cap (left in pool 36,205 .. 499,717 atoms); the payouts are equal on all sides (users' ATAs compared).
- Every side ends with the same parsed pools / markets / receipts / users' USDC (snapshot rows); after cleanup no live receipt exists in the whole insurance program and each pool holds only its 1000 dead shares.

