"use client";

import {
  checkoutTypedData,
  decodeInvoiceLink,
  hashInvoice,
  invoiceTypedData,
  recallSettlerAbi,
  RecallStatus,
  type SignedInvoice,
} from "@aevum-kit/aevum";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { formatUnits, verifyTypedData, type Hash } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { signTypedData, waitForTransactionReceipt } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { networkByChainId } from "@/lib/env";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/order";

type Phase = "idle" | "working" | "done" | "error";

function fmtCountdown(secs: number): string {
  if (secs <= 0) return "expired";
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}m ${s}s left` : `${s}s left`;
}

export default function PayPage() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ link: string }>();
  const search = useSearchParams();
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const settler = net.settler;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const signed: SignedInvoice | null = useMemo(() => {
    try {
      return decodeInvoiceLink(params.link);
    } catch {
      return null;
    }
  }, [params.link]);

  const invoiceHash = signed && settler ? hashInvoice(appChain.id, settler, signed.invoice) : undefined;

  const [sigOk, setSigOk] = useState<boolean | null>(null);
  useEffect(() => {
    if (!signed || !settler) return;
    let live = true;
    verifyTypedData({
      address: signed.invoice.merchant,
      ...invoiceTypedData(appChain.id, settler, signed.invoice),
      signature: signed.merchantSig,
    })
      .then((ok) => live && setSigOk(ok))
      .catch(() => live && setSigOk(false));
    return () => {
      live = false;
    };
  }, [signed, settler, appChain.id]);

  const status = useReadContract({
    address: settler,
    abi: recallSettlerAbi,
    functionName: "statusOf",
    args: invoiceHash ? [invoiceHash] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(settler && invoiceHash), refetchInterval: 5000 },
  });

  if (!signed) {
    return (
      <main className="shell">
        <h1>Invalid payment link</h1>
        <p className="lede">This link doesn&apos;t decode to a signed invoice. Ask the merchant for a fresh link.</p>
      </main>
    );
  }

  const inv = signed.invoice;
  const isPayer = Boolean(address && address.toLowerCase() === inv.payer.toLowerCase());
  const expiresIn = Number(inv.validBefore) - nowSec;
  const settled = status.data !== undefined && status.data !== RecallStatus.None;
  const canPay = onChain && isPayer && sigOk === true && !settled && expiresIn > 0 && phase !== "working" && Boolean(settler && token.address);

  async function pay() {
    if (!address || !settler || !token.address || !invoiceHash) return;
    setPhase("working");
    setError(null);
    try {
      // 1. Sign the EIP-3009 authorization. Nonce = invoice hash, window = invoice window.
      const signature = await signTypedData(config, {
        account: address,
        ...checkoutTypedData(appChain.id, token.address, {
          from: address,
          to: settler,
          value: inv.amount,
          validAfter: inv.validAfter,
          validBefore: inv.validBefore,
          nonce: invoiceHash,
        }),
      });
      // 2. The relayer simulates, then submits payWithAuthorization and pays the gas.
      const res = await fetch("/api/relay-recall", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "pay",
          chainId: appChain.id,
          invoice: {
            merchant: inv.merchant,
            payer: inv.payer,
            amount: inv.amount.toString(),
            invoiceId: inv.invoiceId,
            validAfter: inv.validAfter.toString(),
            validBefore: inv.validBefore.toString(),
            recallSecs: inv.recallSecs.toString(),
            memoHash: inv.memoHash,
          },
          merchantSig: signed!.merchantSig,
          from: address,
          signature,
        }),
      });
      const data = (await res.json()) as { hash?: Hash; error?: string };
      if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
      setTxHash(data.hash);
      await waitForTransactionReceipt(config, { hash: data.hash, chainId: appChain.id });
      setPhase("done");
      status.refetch();
    } catch (e) {
      setPhase("error");
      setError(explain(e));
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <h1>Pay invoice</h1>
        <p className="lede">
          Gasless: you sign, the relayer pays the gas. Your payment is held by the contract for the recall
          window — you can take it back in full until it ends.
        </p>
      </div>

      <section className="card">
        <div className="lines">
          <div className="line">
            <span>Merchant</span>
            <span className="num">{short(inv.merchant, 10, 6)}</span>
          </div>
          <div className="line">
            <span>Payer (bound in the invoice)</span>
            <span className="num">{short(inv.payer, 10, 6)}</span>
          </div>
          <div className="line">
            <span>Recall window</span>
            <span>{inv.recallSecs === 0n ? "none (instant settlement)" : `${Number(inv.recallSecs)}s`}</span>
          </div>
          <div className="line">
            <span>Invoice expires</span>
            <span>{fmtCountdown(expiresIn)}</span>
          </div>
          <div className="line">
            <span>Merchant signature</span>
            <span>{sigOk === null ? "checking…" : sigOk ? "valid ✓" : "INVALID — do not pay"}</span>
          </div>
        </div>
        <div className="total">
          <span>Total</span>
          <span className="num">
            {formatUnits(inv.amount, token.decimals)} {token.symbol}
          </span>
        </div>
      </section>

      {settled ? (
        <p className="notice">
          This invoice was already settled.{" "}
          <Link href={`/receipt/${invoiceHash}?chain=${appChain.id}`}>View the receipt</Link>.
        </p>
      ) : (
        <section className="stack">
          <button type="button" className="btn" disabled={!canPay} onClick={pay}>
            {phase === "working" ? "Signing / submitting…" : `Pay ${formatUnits(inv.amount, token.decimals)} ${token.symbol} (gasless)`}
          </button>
          {!onChain && <p className="fine">Connect a wallet on {appChain.name} to pay.</p>}
          {onChain && !isPayer && (
            <p className="notice" role="alert">
              This invoice is bound to payer {short(inv.payer, 10, 6)}. Switch to that wallet to pay it.
            </p>
          )}
          {sigOk === false && (
            <p className="notice" role="alert">
              The merchant signature does not verify. Do not pay this invoice.
            </p>
          )}
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          {phase === "done" && invoiceHash && (
            <p className="notice">
              Paid and held. <Link href={`/receipt/${invoiceHash}?chain=${appChain.id}${txHash ? `&tx=${txHash}` : ""}`}>Open your receipt</Link>{" "}
              — you can recall it there during the window.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
