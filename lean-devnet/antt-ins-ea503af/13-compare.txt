| step | lean | AnTT | CU lean / AnTT | events lean | events AnTT | receipt post-state | pool untouched | logs equal |
|---|---|---|---|---|---|---|---|---|
| k0 cancel nothing queued | ok | ok | 431 / 659 | 56(#k0 cancel nothing queued,0,0,0) | 56(#k0 cancel nothing queued,0,0,0) | same | true/true | yes |
| k0 close with shares left | err 509 | err 509 | 172 / 255 | - | - | same | true/true | yes |
| k0 request by stranger | err 111 | err 111 | 367 / 591 | - | - | same | true/true | yes |
| k0 request via M1 buf pool (kind 1) | err 504 | err 504 | 342 / 558 | - | - | same | true/true | yes |
| k0 request > shares | err 108 | err 108 | 418 / 704 | - | - | same | true/true | yes |
| k0 request 0 shares [hand] | err 103 | err 103 | 380 / 610 | - | - | same | true/true | yes |
| k0 request wrong market (M2) [hand] | err 502 | err 502 | 403 / 664 | - | - | same | true/true | yes |
| k0 request aliased mkt=receipt [hand] | err 109 | err 109 | 241 / 380 | - | - | same | true/true | yes |
| k0 request owner not signer [hand] | ok | ok | 763 / 1481 | 55(1,#k0 request owner not signer [hand]+delay,1,#k0 request owner not signer [hand]) | 55(1,#k0 request owner not signer [hand]+delay,1,#k0 request owner not signer [hand]) | same | true/true | yes |
| k0 request short data [hand] | err {"InstructionError":[1,"InvalidInstructionData"]} | err {"InstructionError":[1,"InvalidInstructionData"]} | 249 / 393 | - | - | same | true/true | yes |
| k0 S1 request half | err 514 | err 514 | 420 / 723 | - | - | same | true/true | yes |
| k0 double request | err 514 | err 514 | 420 / 723 | - | - | same | true/true | yes |
| k0 cancel by stranger | err 111 | err 111 | 160 / 250 | - | - | same | true/true | yes |
| k0 S2 cancel | ok | ok | 431 / 659 | 56(#k0 S2 cancel,0,0,0) | 56(#k0 S2 cancel,0,0,0) | same | true/true | yes |
| k0 S3 request all | ok | ok | 763 / 1481 | 55(5000000,#k0 S3 request all+delay,5000000,#k0 S3 request all) | 55(5000000,#k0 S3 request all+delay,5000000,#k0 S3 request all) | same | true/true | yes |
| k0 close while queued | err 509 | err 509 | 172 / 255 | - | - | same | true/true | yes |
| k1 request via M2 ins pool (kind 0) | err 504 | err 504 | 342 / 558 | - | - | same | true/true | yes |
| k1 S1 request half | ok | ok | 760 / 1448 | 55(2500000,#k1 S1 request half+delay,2500000,#k1 S1 request half) | 55(2500000,#k1 S1 request half+delay,2500000,#k1 S1 request half) | same | true/true | yes |
| k1 double request | err 514 | err 514 | 420 / 723 | - | - | same | true/true | yes |
| k1 S2 cancel | ok | ok | 431 / 659 | 56(#k1 S2 cancel,0,0,0) | 56(#k1 S2 cancel,0,0,0) | same | true/true | yes |
| k1 S3 request all | ok | ok | 760 / 1448 | 55(5000000,#k1 S3 request all+delay,5000000,#k1 S3 request all) | 55(5000000,#k1 S3 request all+delay,5000000,#k1 S3 request all) | same | true/true | yes |
| instant pool request (delay 0) | err 103 | err 103 | 386 / 631 | - | - | same | true/true | yes |
| unknown op 9 | err 123 | err 123 | 34 / 63 | - | - | same | null/null | yes |
| empty ix data | err {"InstructionError":[1,"InvalidInstructionData"]} | err {"InstructionError":[1,"InvalidInstructionData"]} | 28 / 24 | - | - | same | null/null | yes |
| withdraw L0 (op 2, lean) | ok | - | 4720 / - | 53(5000000,5000000,6000000,11000000) | - | (one side only) | | |
| withdraw A0 (op 2, lean) | ok | - | 4720 / - | 53(5000000,5000000,1000000,6000000) | - | (one side only) | | |
| withdraw L1 (op 2, lean) | ok | - | 4736 / - | 53(5000000,5000000,6000000,11000000) | - | (one side only) | | |
| withdraw A1 (op 2, lean) | ok | - | 4736 / - | 53(5000000,5000000,1000000,6000000) | - | (one side only) | | |
| withdraw XL instant (op 2, lean) | ok | - | 4535 / - | 53(2000000,2000000,3000000,5000000) | - | (one side only) | | |
| withdraw XA instant (op 2, lean) | ok | - | 4535 / - | 53(2000000,2000000,1000000,3000000) | - | (one side only) | | |
| k0 [close, cancel] same tx (tombstone) | err 100 | err 100 | 408/143 / 1162/217 | 54(679800,0,0,0) | 54(679800,0,0,0) | same | true/true | yes |
| k0 close by stranger | err 111 | err 111 | 162 / 236 | - | - | same | true/true | yes |
| k0 close owner read-only [hand] | ok | ok | 408 / 1162 | 54(679800,0,0,0) | 54(679800,0,0,0) | same | true/true | yes |
| k0 S5 close | err {"InstructionError":[1,"IllegalOwner"]} | err {"InstructionError":[1,"IllegalOwner"]} | 132 / 171 | - | - | same | true/true | yes |
| k1 [close, cancel] same tx (tombstone) | err 100 | err 100 | 408/143 / 1162/217 | 54(679800,0,0,0) | 54(679800,0,0,0) | same | true/true | yes |
| k1 close by stranger | err 111 | err 111 | 162 / 236 | - | - | same | true/true | yes |
| k1 close owner read-only [hand] | ok | ok | 408 / 1162 | 54(679800,0,0,0) | 54(679800,0,0,0) | same | true/true | yes |
| k1 S5 close | err {"InstructionError":[1,"IllegalOwner"]} | err {"InstructionError":[1,"IllegalOwner"]} | 132 / 171 | - | - | same | true/true | yes |
| x [close, cancel] same tx (tombstone) | err 100 | err 100 | 408/143 / 1162/217 | 54(679800,0,0,0) | 54(679800,0,0,0) | same | true/true | yes |
| x close by stranger | err 111 | err 111 | 162 / 236 | - | - | same | true/true | yes |
| x close owner read-only [hand] | ok | ok | 408 / 1162 | 54(679800,0,0,0) | 54(679800,0,0,0) | same | true/true | yes |
| x S5 close | err {"InstructionError":[1,"IllegalOwner"]} | err {"InstructionError":[1,"IllegalOwner"]} | 132 / 171 | - | - | same | true/true | yes |
| y request, owner NOT signer (stranger pays) | err {"InstructionError":[1,"MissingRequiredSignature"]} | err {"InstructionError":[1,"MissingRequiredSignature"]} | 254 / 404 | - | - | same | true/true | yes |
| y cancel, owner NOT signer (stranger pays) | err {"InstructionError":[1,"MissingRequiredSignature"]} | err {"InstructionError":[1,"MissingRequiredSignature"]} | 115 / 156 | - | - | same | true/true | yes |
| y close, owner NOT signer (stranger pays) | err {"InstructionError":[1,"MissingRequiredSignature"]} | err {"InstructionError":[1,"MissingRequiredSignature"]} | 115 / 142 | - | - | same | true/true | yes |
| y close, owner signs READ-ONLY (stranger pays) | err {"InstructionError":[1,"InvalidAccountData"]} | err {"InstructionError":[1,"InvalidAccountData"]} | 113 / 136 | - | - | same | true/true | yes |
| y request, receipt READ-ONLY | err {"InstructionError":[1,"InvalidAccountData"]} | err {"InstructionError":[1,"InvalidAccountData"]} | 251 / 398 | - | - | same | true/true | yes |
| z request all at odd NAV (128-bit product) | ok | ok | 927 / 6150 | 55(5000000000,#z request all at odd NAV (128-bit product)+delay,5000617283,#z request all at odd NAV (128-bit product)) | 55(5000000000,#z request all at odd NAV (128-bit product)+delay,5000617283,#z request all at odd NAV (128-bit product)) | same | true/true | yes |
| withdraw ZL (op 2, lean) | ok | - | 5071 / - | 53(5000000000,5000617283,5000001000,10001235567) | - | (one side only) | | |
| withdraw ZA (op 2, lean) | ok | - | 5072 / - | 53(5000000000,5000617283,1000,5000618284) | - | (one side only) | | |
| withdraw YL (op 2, lean) | ok | - | 4535 / - | 53(1000000,1000000,1001000,2001000) | - | (one side only) | | |
| withdraw YA (op 2, lean) | ok | - | 4535 / - | 53(1000000,1000000,1000,1001000) | - | (one side only) | | |
| op 2 Withdraw (not in AnTT) | - | err 123 | - / 233 | - |  | (one side only) | | |
| op 1 Deposit (not in AnTT) | - | err 123 | - / 233 | - |  | (one side only) | | |
| op 0 InitPool (not in AnTT) | - | err 123 | - / 182 | - |  | (one side only) | | |

0 mismatching step(s) of 42 paired

Notes:
- `k0 request owner not signer [hand]` and `k0/k1/x close owner read-only [hand]` are MIS-SPECIFIED: the owner is also the fee payer, so the runtime merges signer / writable into its meta. They ran as a 1-share request and a normal close (identically on both). Knock-ons: `k0 S1 request half` -> 514 (a request was pending), `S5 close` -> runtime IllegalOwner (the receipt was already closed). The real checks are the `y ... (stranger pays)` rows.
- `[close, cancel] same tx`: err index 2 (ComputeBudget is ix 0) = the cancel sees a non-INSR magic after the close in the same tx -> 100. It shows the close's writes are visible to the next instruction and both binaries agree; it does NOT distinguish which tombstone constant was written.
- RequestWithdraw rows other than `z ...` run at NAV 1:1 with a product < 2^64; `z request all at odd NAV` exercises floor + the 128-bit product.
