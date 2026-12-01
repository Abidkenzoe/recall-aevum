export default function SecurityPage() {
  return (
    <main className="shell">
      <div className="page-head">
        <h1>Security model</h1>
        <p className="lede">
          Stablecoins have no chargeback. Recall adds one: every payment is held by the contract for a
          merchant-chosen window, during which the payer can take it back in full, unilaterally.
        </p>
      </div>

      <section className="card stack">
        <h2>What can go wrong with a plain checkout</h2>
        <p>
          The starter-kit Checkout lets <strong>anyone pay any order id with any amount</strong>: paying
          0.000001 tUSD8 marks a 5 tUSD8 order as paid, and front-runs the real buyer. Any app that trusts{" "}
          <code>isPaid(orderId)</code> ships goods for dust. Recall is built so that attack cannot be expressed.
        </p>
      </section>

      <section className="card stack">
        <h2>Controls</h2>
        <div className="table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Threat</th>
                <th>Control</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Amount tampering / dust payment</td>
                <td>
                  The amount exists only inside the merchant-signed EIP-712 invoice. The EIP-3009 value is that
                  amount, and the nonce is the invoice hash, which commits to every field.
                </td>
              </tr>
              <tr>
                <td>Wrong payer / invoice squatting</td>
                <td>The payer is bound in the signed invoice and must equal the authorization signer. No open invoices.</td>
              </tr>
              <tr>
                <td>Replay / double-pay</td>
                <td>
                  The token burns nonce = invoiceHash; the settler record flips from None to Held before the token
                  call, so a second settlement reverts.
                </td>
              </tr>
              <tr>
                <td>Front-running a signature</td>
                <td>
                  <code>receiveWithAuthorization</code> requires the caller to be the settler, so the authorization
                  can only ever settle this exact invoice. Copying the calldata produces the identical outcome.
                </td>
              </tr>
              <tr>
                <td>Expired or not-yet-valid authorization</td>
                <td>
                  The invoice window is the EIP-3009 window: <code>validAfter &lt; now &lt; validBefore</code>,
                  enforced on-chain with a 7-day maximum.
                </td>
              </tr>
              <tr>
                <td>Wrong merchant / fat-finger payment</td>
                <td>
                  The recall window: funds sit in the contract, so the payer&apos;s recall cannot fail for lack of
                  merchant balance or allowance. No merchant cooperation needed.
                </td>
              </tr>
              <tr>
                <td>Merchant contract that reverts on receive</td>
                <td>Pull, don&apos;t push: the merchant withdraws after the window, so settlement can never be bricked.</td>
              </tr>
              <tr>
                <td>Relayer abuse</td>
                <td>
                  Allowlist (only the settler, only pay/recall), simulate-first, per-IP and per-payer rate limits,
                  daily cap, gas-price ceiling, legacy transactions.
                </td>
              </tr>
              <tr>
                <td>Key compromise</td>
                <td>
                  Least privilege: the relayer key cannot move funds (every payment needs the merchant&apos;s invoice
                  signature and the payer&apos;s authorization). Pause blocks new payments only — recalls and
                  withdrawals always work.
                </td>
              </tr>
              <tr>
                <td>Guessable order ids</td>
                <td>Invoice ids are random 32-byte values; everything is keyed by the invoice hash.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="card stack">
        <h2>Known limitations (honest list)</h2>
        <ul>
          <li>
            The merchant waits out the recall window before withdrawing. That delay is the price of payer
            protection; merchants choose the window per invoice (including zero).
          </li>
          <li>
            Recall is all-or-nothing per invoice. Partial refunds are out of scope.
          </li>
          <li>
            Block timestamps decide the window edges; a validator can shift them by seconds, not by window-sized
            amounts.
          </li>
          <li>
            The relayer is a convenience, not a trust root: anyone can submit a signed payment or recall
            themselves, and the payer can always recall directly on-chain.
          </li>
        </ul>
      </section>

      <section className="card stack">
        <h2>Invariant</h2>
        <p>
          At every block, the settler&apos;s tUSD8 balance equals the sum of amounts in Held records. This is
          fuzz-tested with a handler-based invariant suite (random pay / recall / withdraw / warp sequences).
        </p>
      </section>
    </main>
  );
}
