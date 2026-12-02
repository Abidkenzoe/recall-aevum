# Recall — Demo Day runbook (3–5 min live)

Solo entry: the deployer presents. Demo Day 15 Dec 2026, top 5 only.
Everything below already ran live on 2026-12-02 (see `docs/evidence.md`) —
the demo is a replay with fresh invoices, not a first attempt.

## Setup (before the call)
- [ ] Web app running (`make dev` or hosted demo), network = Aevum testnet (44005)
- [ ] `NEXT_PUBLIC_SETTLER_AEVUM=0x92E3Aa957f8D667AC114D2ed930dF8B1556Df415`
- [ ] Relayer env set (`RELAYER_PRIVATE_KEY`, key funded with a little tQDAY)
- [ ] Two wallets ready: merchant + payer, payer holding ≥ 0.5 tUSD8
- [ ] Explorer tab open on the settler address; evidence.md open in a tab
- [ ] Backup video recorded and linked in the submission (in case live fails)

## Script
1. **Hook (30s).** "Stablecoins have no chargeback. Send to the wrong address
   and it's gone. Recall adds one: every payment is held by the contract for a
   window the merchant chooses, and the payer can take it back in full."
   Show the red/green pair: starter-kit Checkout accepts a dust payment for
   any order; Recall cannot express that attack (amount + payer live inside
   the merchant-signed invoice; the EIP-3009 nonce is the invoice hash).
2. **Create invoice (45s).** Merchant fills payer + 0.25 tUSD8 + 60s recall
   window, signs. Point out: only the memo *hash* goes on-chain.
3. **Pay gasless (45s).** Payer opens the link, sees merchant signature
   verified, signs once. Relayer submits; receipt page shows **Held** with a
   live countdown, read from contract storage — no indexer.
4. **Recall (45s).** "Wrong merchant? Changed your mind?" One gasless click →
   **Recalled**, full amount back, no merchant cooperation needed.
5. **Settle (45s).** Pay again, let the window lapse, merchant withdraws →
   **Settled**. Pull, don't push: settlement can't be bricked by a reverting
   merchant contract.
6. **Close (30s).** Invariant (settler balance == sum of Held, fuzz-tested),
   Slither 0 High/Medium, Shanghai-safe, `verify-local.sh` reproduces
   everything from a clean clone. Honest limits: all-or-nothing recall,
   merchant waits out the window.

## Fallbacks
- Live tx slow → show the 2026-12-02 evidence txs on the explorer.
- Wallet/relayer hiccup → play the backup video, narrate over it.
- Asked "why not just refunds?" → refunds need merchant balance + allowance
  + cooperation; recall works because funds never left the contract.
