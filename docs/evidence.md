# On-chain evidence — Recall on Aevum testnet

Status: **deployed 2026-12-02** (ahead of the 6 Dec gate, on the deployer's
explicit risk-named go-ahead after the gas preview). Evidence transaction
hashes are filled in as the live demo cycle runs.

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
| 2 | Gasless pay 0.25 tUSD8 → HELD | _TBD_ | | relayer submits; receipt page shows countdown |
| 3 | Gasless recall → RECALLED | _TBD_ | | payer balance restored in full |
| 4 | Gasless pay again → HELD | _TBD_ | | fresh invoiceId |
| 5 | Merchant withdraw after window → SETTLED | _TBD_ | | pull payment |
| 6 | (optional) `withdrawMany` batch | _TBD_ | | two invoices at once |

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
