# Recall — stablecoin payments with a payer recall window

**Aevum Builder Challenge #1** (DoraHacks) · QDay Aevum testnet, chain `44005` · tUSD8

Stablecoins have no chargeback. Pay the wrong address, pay a scammer, or pay
for goods that never arrive, and the money is gone. **Recall** adds the
missing piece: every payment is held by one contract for a merchant-chosen
window, during which the payer can take it back in full — unilaterally, with
no merchant cooperation and no trusted third party. After the window, the
merchant pulls the funds.

Think of it as the card-network dispute window, rebuilt for stablecoins with
two signatures and one contract.

> Based on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit)
> (MIT, © 2026 PQA Labs). The kit's `Checkout`, web shell, chain config and
> tooling are kept; `RecallSettler`, the invoice/recall pages, the relayer
> route and the tests are new. Full starter-kit docs: [`docs/starter-kit-readme.md`](docs/starter-kit-readme.md).
> Licenses: [`LICENSE`](LICENSE), [`NOTICE.md`](NOTICE.md).

---

## How it works

```
1. Merchant signs an EIP-712 Invoice {merchant, payer, amount, invoiceId,
   validAfter, validBefore, recallSecs, memoHash}  →  payment link / QR
2. Payer signs an EIP-3009 ReceiveWithAuthorization whose nonce IS the
   invoice hash, `to` = the settler. Anyone (a relayer) submits it.
   The settler verifies the merchant signature and every bound field,
   pulls the funds and HOLDS them.            Status: HELD
3. During the recall window the payer calls recall() — or signs a gasless
   Recall intent that anyone relays — and gets the full amount back.
                                                Status: RECALLED
4. After the window the merchant pulls with withdraw() (batchable).
                                                Status: SETTLED
```

Receipts are read from contract storage by invoice hash (`getRecord`) — no
indexer, no event-log trust in the critical path.

### Why this fixes the starter-kit Checkout flaw

The kit's own docs warn: *"Anyone can pay any order, with any amount"* —
paying 0.000001 tUSD8 marks an order paid and front-runs the real buyer.
Recall makes that attack inexpressible:

- The amount and payer come **only** from the merchant-signed invoice.
- The EIP-3009 nonce is the invoice hash, so a payer signature cannot be
  redirected to another invoice, amount, or recipient.
- There is no `isPaid(orderId)` to trust; the record binds merchant + payer
  + amount at payment time.
- `contracts/test/CheckoutExploit.t.sol` proves both directions: the exploit
  succeeds against `Checkout` (RED) and reverts against `RecallSettler` (GREEN).

### Design choices

- **One contract, no attestor, no registry, no off-chain trust.** Funds are
  structurally held, so a recall cannot fail for lack of merchant balance.
- **Pull payments** for merchants: a reverting merchant wallet cannot brick
  settlement of other invoices.
- **Pause blocks new payments only.** Recall and withdraw always work, so
  the owner can never trap HELD funds.
- **Caps:** per-invoice amount (default 1 tUSD8), max validity (7 days),
  max recall window (30 days). Owner-adjustable, events emitted.
- **Gasless both ways:** EIP-3009 for payment, EIP-712 `Recall` intent for
  recall — the payer needs no tQDAY for either.
- **Invariant:** settler token balance == sum of HELD amounts, proven by a
  handler-based invariant suite (256 runs / ~128k calls).
- **Shanghai-safe:** `evm_version = "shanghai"`, opcode scan in `make build`,
  legacy (type-0) transactions in scripts and relayer.

## Threat model (summary)

Full version in the app at `/security` and in [`docs/slither-triage.md`](docs/slither-triage.md).

| Threat | Control |
|---|---|
| Dust payment marks an order paid | Amount + payer bound in merchant-signed invoice; nonce = invoice hash |
| Front-running the real buyer | Invoice binds one payer; second pay reverts (`AlreadySettled`) |
| Relayer redirects a payer signature | `receiveWithAuthorization` with `to` = settler; nonce binds invoice |
| Merchant refuses a refund | Refund is structural: funds never left the contract during the window |
| Reverting merchant bricks settlement | Pull-based `withdraw` / `withdrawMany` |
| Owner traps funds | Pause/caps never gate recall or withdraw |
| Replay of a gasless recall | Status leaves `Held` permanently on first success |
| Reentrancy | `nonReentrant` everywhere; checks-effects-interactions; `SafeERC20` |

Known limitations (v1): tokens sent directly to the settler by plain
`transfer` are stuck (no sweep); `withdrawMany` reverts atomically if any
hash is not withdrawable by the caller; timestamp-based windows assume
validator drift of seconds against minute-to-day windows.

## Run it locally (no funds needed)

Prerequisites: Node 22+, pnpm, Foundry (`foundryup`).

```bash
git clone --recursive <this-repo> && cd recall
make install        # Solidity libs + JS packages
make check          # build + Shanghai scan + unit tests + fork tests + typecheck
./verify-local.sh   # same, from scratch, with a pass/fail summary
```

End-to-end demo on a local chain (MockUSD8, anvil default keys):

```bash
make anvil                    # terminal 1: chain 31337, Shanghai
pnpm example recall-demo      # terminal 2: pay → recall, pay → withdraw
```

Against a local fork of real Aevum (real tUSD8, free test balances):

```bash
make fork                     # terminal 1: 127.0.0.1:8555, chain 440050
make deploy-fork-recall       # prints the RecallSettler address
make deal TO=<your wallet>    # 100 tUSD8 + 10 tQDAY on the fork
cp web/.env.example web/.env.local   # set NEXT_PUBLIC_NETWORKS=fork,aevum
                                     # and NEXT_PUBLIC_SETTLER_FORK=<address>
make dev                      # http://localhost:3000
```

Pages: `/invoices/new` (merchant creates + signs an invoice),
`/pay/<link>` (payer reviews + signs gasless), `/receipt/<hash>` (storage
receipt with recall countdown, gasless recall, merchant withdraw),
`/security` (threat model). The gasless relayer is `/api/relay-recall`
(allowlist: only `payWithAuthorization` + `recallBySig` on the settler,
simulate-first, rate/daily/gas caps, legacy tx).

## Test evidence

| Suite | Result |
|---|---|
| Unit (`forge test`, no network) | **38/38 pass** — 21 Recall + 4 red/green Checkout-exploit pair + 11 kit Checkout + 2 invariant |
| Invariants | `balance == sum(HELD)`, no HELD record exceeds cap — 256 runs, ~128k calls |
| Fork vs real tUSD8 (`--fork-url https://rpc-test.qday.info`) | **5/5 pass** — full recall cycle on the real token; `cancelAuthorization` confirmed supported |
| Shanghai opcode scan | 6/6 bytecode blobs clean (no MCOPY/TSTORE/TLOAD/blob ops) |
| Slither 0.11.6 | **0 High / 0 Medium** on `RecallSettler.sol` (4 Low `timestamp`, by design) — [`docs/slither-triage.md`](docs/slither-triage.md) |
| Typecheck | examples + web clean |
| E2E demo (anvil) | `RECALL E2E: ALL PASS` — both cycles, invariant holds |
| Runtime size | 7,448 bytes |

Gas (measured locally, 1 gwei on Aevum):

| Action | Gas | Cost @ 1 gwei |
|---|---|---|
| Deploy `RecallSettler` | 1,771,725 | ~0.0018 tQDAY (forge fork-sim estimate with buffer: 2,303,226 ≈ 0.0023) |
| `payWithAuthorization` | ~199,000 | ~0.0002 tQDAY |
| `recallBySig` | 56,798 | ~0.00006 tQDAY |
| `withdrawMany` (2) | 81,450 | ~0.00008 tQDAY |

## Deploy to Aevum testnet

```bash
cast wallet import aevum-deployer --interactive   # TEST wallet only
make deploy-aevum-recall ACCOUNT=aevum-deployer   # legacy tx, real tUSD8
```

Then set `NEXT_PUBLIC_SETTLER_AEVUM` in `web/.env.local`. Deployed addresses
and evidence transaction hashes are recorded in [`docs/evidence.md`](docs/evidence.md).

## Project layout

```
contracts/
  src/RecallSettler.sol     the Recall contract (frozen: tag contract-freeze-v1)
  src/Checkout.sol          starter-kit example (kept for the red/green pair)
  test/                     unit + invariant + exploit pair; test/fork = real tUSD8
  script/DeployRecall.s.sol Recall deploy (anvil / fork / Aevum)
packages/aevum/src/recall.ts  ABI, EIP-712 typed data, invoice link codec
web/src/app/                invoices/new, pay/[link], receipt/[hash], security,
                            api/relay-recall (gasless relayer)
examples/src/recall-demo.ts local E2E demo
docs/                       slither-triage.md, evidence.md, starter-kit-readme.md
verify-local.sh             stranger-reproduction script (build + tests + E2E)
```

## Licenses and credit

- This project: MIT (see [`LICENSE`](LICENSE)).
- Based on Aevum Starter Kit (MIT, © 2026 PQA Labs) — boilerplate and
  scaffolding used under its license, with the original `LICENSE` and
  `NOTICE.md` kept.
- OpenZeppelin Contracts v5.1.0 (MIT), forge-std v1.9.6 (MIT/Apache-2.0),
  and the JS dependencies listed in [`NOTICE.md`](NOTICE.md).
