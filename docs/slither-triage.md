# Slither triage — RecallSettler (2026-12-02)

Tool: Slither 0.11.6 (pip, local venv), Foundry framework, `--foundry-ignore-compile`
after `forge build --build-info`. Scope: `contracts/src/RecallSettler.sol`
(plus whole-project run for context).

## Result for RecallSettler.sol

**0 High, 0 Medium.** Four Low findings, all the same detector:

| Finding | Location | Verdict |
|---|---|---|
| `timestamp` (Low) | `payWithAuthorization` — `block.timestamp <= inv.validAfter`, `>= inv.validBefore` | False positive by design. EIP-3009 validity windows are timestamp-based in the token itself (USDC lineage); windows are minutes-to-days, validator drift is seconds. |
| `timestamp` (Low) | `_recall` — `block.timestamp >= rec.recallUntil` | False positive by design. The recall window is the product; same reasoning. |
| `timestamp` (Low) | `_withdraw` — `block.timestamp < rec.recallUntil` | False positive by design. Mirror of the above. |
| `timestamp` (Low) | `recallBySig` — `block.timestamp > deadline` | False positive by design. Standard signature-deadline pattern. |

No reentrancy, unchecked-transfer, arbitrary-send, suicidal, delegatecall,
or access-control findings on the contract. Checks-effects-interactions holds:
`payWithAuthorization` writes the record before the token call (plus
`nonReentrant`), `_recall`/`_withdraw` flip status before `safeTransfer`.

## Whole-project context (not our code)

706 findings total across 67 contracts; every High/Medium sits in
`lib/openzeppelin-contracts`, `lib/forge-std`, or test files (e.g.
`incorrect-equality` on `hashes.length == 0` in the invariant handler,
`unused-return` on test `approve` calls). None require action; libraries are
pinned upstream releases (OpenZeppelin v5.1.0, forge-std v1.9.6).

## Manual review notes (beyond Slither)

- `withdrawMany` reverts the whole batch if any hash belongs to another
  merchant or is not HELD/expired. Impact: the merchant's own batch fails
  atomically; no funds at risk. Documented behavior, acceptable for v1.
- `setCaps` has no bounds; setting `maxInvoiceAmount = 0` blocks new
  payments only. Recall/withdraw are never gated by caps or pause, so the
  owner cannot trap HELD funds.
- Tokens sent directly to the settler (plain `transfer`) are stuck; there is
  no sweep. The balance invariant is `balance >= sum(HELD)`, with equality
  absent stray transfers. Documented limitation.
- `recallBySig` has no nonce; replay is impossible because a successful
  recall moves the record out of `Held` permanently.
- Signature checks use OpenZeppelin `SignatureChecker` (EOA + EIP-1271).
  EIP-712 domain is `("Recall", "1")` via OpenZeppelin `EIP712`.

## Conclusion

No code change required. Contract frozen as-is (see `contract-freeze-v1` tag).
Full suite re-run green after this pass: unit 38/38, fork 5/5 (real tUSD8),
Shanghai opcode scan clean, runtime 7,448 bytes.
