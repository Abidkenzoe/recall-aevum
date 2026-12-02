# On-chain evidence — Recall on Aevum testnet

Status: **deployed + live evidence cycle complete 2026-12-02** (ahead of the
6 Dec gate, on the deployer's explicit risk-named go-ahead after the gas
preview). Full cycle ran on the real tUSD8: pay → HELD → gasless recall →
RECALLED → pay again → HELD → withdraw → SETTLED, funds recycled to the payer.
Merchant for the evidence run: throwaway `0xf36b59FD5a4C55242673e0f85867ae77B362D579` (funded 0.01 tQDAY
for withdraw gas; ~0.0099 tQDAY dust remains there, key deleted after the run).
Invoice hashes: cycle 1 `0xc837bbd4cd50a662bf39036648edc6ae3d19d725f4cf5be1e72a4c98064660aa`, cycle 2 `0x5a9c51bf9546033ebf6286a886d80bbf425e559a7770f5ebeb9b0acf550a652e`.

## Deployment

| Item | Value |
|---|---|
| Network | QDay Aevum Testnet (chain `44005`) |
| RPC | `https://rpc-test.qday.info` |
| Explorer | https://explorer-test.qday.info |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) (6 decimals) |
| RecallSettler | [`0x92E3Aa957f8D667AC114D2ed930dF8B1556Df415`](https://explorer-test.qday.info/address/0x92E3Aa957f8D667AC114D2ed930dF8B1556Df415) |
| Deploy tx | [`0x822e83c8d3b6facdb179afcdadd02b17af8af5e761961062757df5783919d287`](https://explorer-test.qday.info/tx/0x822e83c8d3b6facdb179afcdadd02b17af8af5e761961062757df5783919d287) |
| Deploy block | 4657465 |
| Source commit | `contract-freeze-v1` tag (contract frozen 2026-12-02) |
| Deployer / owner | `0x60c4E4b85172126E28066075eB07bC20cA1C0dd1` |
| Deploy gas used | 1,771,713 gas = 0.001771713 tQDAY @ 1 gwei (legacy type-0) |
| Gas preview | deploy 1,771,725 gas ≈ 0.0018 tQDAY @ 1 gwei (fork-sim estimate w/ buffer 2,303,226 ≈ 0.0023) |

Explorer verification is not available yet (kit docs); the exact source
commit above is the verification reference. Local bytecode check:
`forge build` then compare `contracts/out/RecallSettler.sol/RecallSettler.json`
`deployedBytecode` against `eth_getCode` of the deployed address.

## Evidence transactions

Demo amounts are small and recyclable (merchant → payer) to stay within the
5 tUSD8 faucet budget.

| # | Flow | Tx hash | Explorer | Notes |
|---|---|---|---|---|
| 1 | Deploy RecallSettler | `0x822e83c8d3b6facdb179afcdadd02b17af8af5e761961062757df5783919d287` | 4657465 | legacy tx, real tUSD8 |
| 2 | Gasless pay 0.25 tUSD8 → HELD | [`0x41f5288cef4d2607aa3e8d4185f9883f132a9c7238f01b74f40aa644f1eae0c9`](https://explorer-test.qday.info/tx/0x41f5288cef4d2607aa3e8d4185f9883f132a9c7238f01b74f40aa644f1eae0c9) | 4657682 | relayer submits; receipt page shows countdown |
| 3 | Gasless recall → RECALLED | [`0xf2404615645ca2f489f5cdfc58079a1c96941262cf2a41f56234ca760057b18c`](https://explorer-test.qday.info/tx/0xf2404615645ca2f489f5cdfc58079a1c96941262cf2a41f56234ca760057b18c) | 4657688 | payer balance restored in full |
| 4 | Gasless pay again → HELD | [`0x051e95ecd0ed5b1f413ca36b0bf4251ac50d2aee10e64038e6b474183a914ab6`](https://explorer-test.qday.info/tx/0x051e95ecd0ed5b1f413ca36b0bf4251ac50d2aee10e64038e6b474183a914ab6) | 4657694 | fresh invoiceId |
| 5 | Merchant withdraw after window → SETTLED | [`0x47148bba3ff8d5ea18d683c4b55796c8b860da2300abcf7008815aab867b3dfb`](https://explorer-test.qday.info/tx/0x47148bba3ff8d5ea18d683c4b55796c8b860da2300abcf7008815aab867b3dfb) | 4657760 | pull payment |
| 6 | (optional) `withdrawMany` batch | _not run live — covered by unit + invariant suites_ | | two invoices at once |

## How to verify without trusting us

1. `./verify-local.sh` — rebuilds everything, runs unit + fork tests and the
   local E2E from a clean clone.
2. Fork tests run against the **real** tUSD8: full pay → recall cycle and
   `cancelAuthorization` support, read-only via `--fork-url`.
3. Receipt pages read `getRecord(invoiceHash)` from storage — open any
   evidence invoice hash at `/receipt/<hash>` or call the contract directly.
4. Red/green pair: `contracts/test/CheckoutExploit.t.sol` — the starter-kit
   Checkout exploit succeeds (RED), the same attack reverts on Recall (GREEN).
5. Slither: 0 High / 0 Medium on `RecallSettler.sol` — `docs/slither-triage.md`.
