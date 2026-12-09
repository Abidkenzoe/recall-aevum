# DoraHacks submission draft — Recall (Aevum Builder Challenge #1)

Copy-paste ready for submit day (target Tue 8 Dec 2026; deadline Fri 11 Dec
2026 15:00 WIB). Fields below match the usual DoraHacks BUIDL form; adjust
labels if the live form differs. Fill the two TBDs at rehearsal time.

## Project name

Recall — stablecoin payments with a payer recall window

## Tagline (one line)

Stablecoins have no chargeback. Recall adds one: every tUSD8 payment is held
by the contract for a merchant-chosen window during which the payer can take
it back in full, unilaterally and gaslessly.

## Description

**Problem.** On-chain stablecoin payments are instant and irreversible. Pay
the wrong address, get scammed, or fat-finger an amount and the money is gone.
Worse, the naive checkout pattern (pay any order id with any amount) lets an
attacker mark a 5 tUSD8 order as paid with 0.000001 tUSD8 and front-run the
real buyer.

**Solution.** Recall is a single-contract settlement layer for tUSD8 on Aevum:

1. The merchant signs an EIP-712 invoice (merchant, payer, amount, random
   32-byte invoice id, validity window, recall window, memo hash). The amount
   and the payer exist only inside that signature — they cannot be tampered
   with or squatted.
2. The payer pays gaslessly with EIP-3009 (`receiveWithAuthorization`), using
   the invoice hash as the nonce, so the authorization can only ever settle
   this exact invoice. Funds are HELD in the contract.
3. During the recall window the payer can recall the full amount
   unilaterally — also gaslessly via a signed recall intent. No merchant
   approval, no allowance games: the money is already in the contract, so a
   recall cannot fail.
4. After the window the merchant pulls the funds with `withdraw` /
   `withdrawMany`. Pull, not push, so settlement can never be bricked by a
   reverting receiver.

Receipts are read from contract storage by invoice hash — no indexer, no
trusting event logs. A relayer (allowlist: only pay + recall, simulate-first,
rate-limited, legacy transactions) makes both directions gasless, but it is a
convenience, not a trust root: anyone can submit the same signed calls
directly.

**Safety.** Balance invariant fuzz-tested (settler balance == sum of HELD at
every block, 128k random calls); 38/38 unit tests including a red/green pair
that exploits the starter-kit Checkout and shows Recall blocking the same
attack; 5/5 fork tests against the real tUSD8; Slither clean (0 High/Medium);
Shanghai-safe bytecode verified; contract frozen at tag `contract-freeze-v1`.

**Live on Aevum testnet.** Full evidence cycle already ran against the real
tUSD8: gasless pay → HELD → gasless recall → RECALLED → pay again → HELD →
merchant withdraw → SETTLED. Every transaction hash is in `docs/evidence.md`.

## Links

- GitHub: https://github.com/Abidkenzoe/recall-aevum
- Contract (Aevum testnet, chain 44005): `0x92E3Aa957f8D667AC114D2ed930dF8B1556Df415`
- Explorer: https://explorer-test.qday.info/address/0x92E3Aa957f8D667AC114D2ed930dF8B1556Df415
- Evidence: https://github.com/Abidkenzoe/recall-aevum/blob/master/docs/evidence.md
- Demo video: https://github.com/Abidkenzoe/recall-aevum/releases/download/demo-video/recall-backup-demo.mp4
- Live demo: run locally per README (`./verify-local.sh` for the full
  reproduction); live receipts are readable on-chain via
  `getRecord(invoiceHash)` on the contract above, evidence hashes in
  `docs/evidence.md`

## How to run locally

`./verify-local.sh` — clean-clone reproduction: build, Shanghai opcode scan,
full test suite, and the anvil end-to-end cycle. Details in README.

## Built with

Solidity 0.8.24 (Shanghai), Foundry, OpenZeppelin 5.1.0, Next.js + wagmi +
viem, EIP-712 / EIP-3009. Scaffolded from the Aevum starter kit (MIT, © 2026
PQA Labs) with credit kept.

## Team

Solo — Abidkenzoe (hacker7bec08d).
