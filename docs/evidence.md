# On-chain evidence — Recall on Aevum testnet

Status: **pre-deploy draft** (2026-12-02). Transaction hashes are filled in
after the gated testnet deploy (target: 6 Dec 2026, behind a gas preview and
the deployer's explicit go-ahead). Nothing below is broadcast yet.

## Deployment

| Item | Value |
|---|---|
| Network | QDay Aevum Testnet (chain `44005`) |
| RPC | `https://rpc-test.qday.info` |
| Explorer | https://explorer-test.qday.info |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) (6 decimals) |
| RecallSettler | _TBD — filled at deploy_ |
| Deploy tx | _TBD_ |
| Deploy block | _TBD_ |
| Source commit | `contract-freeze-v1` tag (contract frozen 2026-12-02) |
| Deployer / owner | _TBD_ |
| Gas preview | deploy 1,771,725 gas ≈ 0.0018 tQDAY @ 1 gwei (fork-sim estimate w/ buffer 2,303,226 ≈ 0.0023) |

Explorer verification is not available yet (kit docs); the exact source
commit above is the verification reference. Local bytecode check:
`forge build` then compare `contracts/out/RecallSettler.sol/RecallSettler.json`
`deployedBytecode` against `eth_getCode` of the deployed address.

## Evidence transactions (fill after deploy)

Demo amounts are small and recyclable (merchant → payer) to stay within the
5 tUSD8 faucet budget.

| # | Flow | Tx hash | Explorer | Notes |
|---|---|---|---|---|
| 1 | Deploy RecallSettler | _TBD_ | | legacy tx, real tUSD8 |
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
