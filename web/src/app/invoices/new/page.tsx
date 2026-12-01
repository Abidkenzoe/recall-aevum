"use client";

import {
  encodeInvoiceLink,
  hashInvoice,
  invoiceTypedData,
  newInvoiceId,
  type Invoice,
} from "@aevum-kit/aevum";
import { useState } from "react";
import { isAddress, keccak256, parseUnits, toHex, type Address } from "viem";
import { useAccount, useConfig } from "wagmi";
import { signTypedData } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";

const RECALL_OPTIONS = [
  { label: "No recall window (instant)", secs: 0 },
  { label: "1 minute (demo)", secs: 60 },
  { label: "10 minutes", secs: 600 },
  { label: "1 hour", secs: 3600 },
  { label: "24 hours", secs: 86_400 },
  { label: "7 days", secs: 604_800 },
] as const;

export default function NewInvoicePage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const settler = net.settler;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [payer, setPayer] = useState("");
  const [amount, setAmount] = useState("0.25");
  const [recallSecs, setRecallSecs] = useState<number>(60);
  const [memo, setMemo] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function create() {
    if (!address || !settler) return;
    setBusy(true);
    setError(null);
    setLink(null);
    try {
      if (!isAddress(payer)) throw new Error("Enter a valid payer address (0x…).");
      const value = parseUnits(amount, token.decimals);
      if (value <= 0n) throw new Error("Amount must be more than zero.");
      const now = BigInt(Math.floor(Date.now() / 1000));
      const invoice: Invoice = {
        merchant: address,
        payer: payer as Address,
        amount: value,
        invoiceId: newInvoiceId(),
        // EIP-3009 requires now > validAfter strictly, and the settler caps the window at 7 days.
        validAfter: now - 60n,
        validBefore: now + 3600n,
        recallSecs: BigInt(recallSecs),
        memoHash: memo ? keccak256(toHex(memo)) : ("0x0000000000000000000000000000000000000000000000000000000000000000" as const),
      };
      const merchantSig = await signTypedData(config, { account: address, ...invoiceTypedData(appChain.id, settler, invoice) });
      const encoded = encodeInvoiceLink({ invoice, merchantSig });
      const hash = hashInvoice(appChain.id, settler, invoice);
      setLink(`${window.location.origin}/pay/${encoded}?chain=${appChain.id}&h=${hash}`);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <h1>New invoice</h1>
        <p className="lede">
          Sign an invoice as the merchant. The amount, payer, expiry and recall window are locked into your
          signature — nobody can change them, and the payer can recall the payment during the window.
        </p>
      </div>

      {!settler && (
        <p className="notice">
          No RecallSettler is configured for {net.label}. Set NEXT_PUBLIC_SETTLER_{net.key.toUpperCase()} in
          web/.env.local (the deploy script prints it).
        </p>
      )}

      <section className="card stack">
        <label className="stack">
          <span className="fine">Payer address (the only wallet that can pay this invoice)</span>
          <input value={payer} onChange={(e) => setPayer(e.target.value)} placeholder="0x…" spellCheck={false} />
        </label>
        <label className="stack">
          <span className="fine">Amount ({token.symbol})</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        </label>
        <label className="stack">
          <span className="fine">Recall window (payer can take the payment back during this time)</span>
          <select value={recallSecs} onChange={(e) => setRecallSecs(Number(e.target.value))}>
            {RECALL_OPTIONS.map((o) => (
              <option key={o.secs} value={o.secs}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="stack">
          <span className="fine">Memo (optional — only its hash goes on-chain)</span>
          <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={140} placeholder="Invoice #42 — design work" />
        </label>
        <button type="button" className="btn" disabled={!onChain || !settler || busy} onClick={create}>
          {busy ? "Signing…" : "Sign invoice"}
        </button>
        {!onChain && <p className="fine">Connect a wallet on {appChain.name} to sign as the merchant.</p>}
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
      </section>

      {link && (
        <section className="card stack" aria-live="polite">
          <h2>Payment link</h2>
          <p className="fine">Send this to the payer. It expires in 1 hour; the receipt will live at /receipt/&lt;invoiceHash&gt;.</p>
          <p className="num" style={{ wordBreak: "break-all" }}>
            {link}
          </p>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await navigator.clipboard.writeText(link);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </section>
      )}
    </main>
  );
}
