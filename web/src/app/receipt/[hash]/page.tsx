"use client";

import {
  addressUrl,
  recallSettlerAbi,
  recallTypedData,
  RecallStatus,
  statusLabel,
  txUrl,
} from "@aevum-kit/aevum";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatUnits, isHash, isHex, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { signTypedData, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { networkByChainId } from "@/lib/env";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/order";

const ZERO = "0x0000000000000000000000000000000000000000";

export default function RecallReceiptPage() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ hash: string }>();
  const search = useSearchParams();
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const settler = net.settler;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const hash = params.hash;
  const valid = isHex(hash) && hash.length === 66;
  const rawTx = search.get("tx");
  const tx = rawTx && isHash(rawTx) ? rawTx : undefined;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const record = useReadContract({
    address: settler,
    abi: recallSettlerAbi,
    functionName: "getRecord",
    args: valid ? [hash as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: valid && Boolean(settler), refetchInterval: 5000 },
  });

  if (!valid) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That invoice hash isn&apos;t valid. Invoice hashes are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const rec = record.data;
  const exists = Boolean(rec && rec.payer !== ZERO);
  const held = rec?.status === RecallStatus.Held;
  const recallLeft = rec ? Number(rec.recallUntil) - nowSec : 0;
  const isPayer = Boolean(address && rec && address.toLowerCase() === rec.payer.toLowerCase());
  const isMerchant = Boolean(address && rec && address.toLowerCase() === rec.merchant.toLowerCase());

  async function recallGasless() {
    if (!address || !settler) return;
    setBusy(true);
    setError(null);
    try {
      const deadline = BigInt(nowSec + 600);
      const signature = await signTypedData(config, {
        account: address,
        ...recallTypedData(appChain.id, settler, hash as Hex, deadline),
      });
      const res = await fetch("/api/relay-recall", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "recall", chainId: appChain.id, invoiceHash: hash, deadline: deadline.toString(), signature }),
      });
      const data = (await res.json()) as { hash?: Hash; error?: string };
      if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the recall.");
      await waitForTransactionReceipt(config, { hash: data.hash, chainId: appChain.id });
      record.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function recallDirect() {
    if (!address || !settler) return;
    setBusy(true);
    setError(null);
    try {
      const h = await writeContract(config, {
        account: address,
        address: settler,
        abi: recallSettlerAbi,
        functionName: "recall",
        args: [hash as Hex],
        chainId: appChain.id,
      });
      await waitForTransactionReceipt(config, { hash: h, chainId: appChain.id });
      record.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || !settler) return;
    setBusy(true);
    setError(null);
    try {
      const h = await writeContract(config, {
        account: address,
        address: settler,
        abi: recallSettlerAbi,
        functionName: "withdraw",
        args: [hash as Hex],
        chainId: appChain.id,
      });
      await waitForTransactionReceipt(config, { hash: h, chainId: appChain.id });
      record.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <h1>Receipt</h1>
        <p className="lede">
          Read straight from RecallSettler storage by invoice hash — no indexer, no trusting an event log.
        </p>
      </div>

      {!settler && <p className="notice">No RecallSettler is configured for {net.label}.</p>}
      {settler && !exists && !record.isLoading && (
        <p className="notice">No payment exists for this invoice hash yet. It may not have been paid.</p>
      )}

      {exists && rec && (
        <>
          <section className="card">
            <div className="receipt-amount">
              {formatUnits(rec.amount, token.decimals)} {token.symbol}
            </div>
            <p>
              <span className="status-pill">{statusLabel(rec.status)}</span>{" "}
              {held && recallLeft > 0 && <span className="fine">recall window: {recallLeft}s left</span>}
              {held && recallLeft <= 0 && <span className="fine">recall window closed — merchant can withdraw</span>}
            </p>
            <div className="lines">
              <div className="line">
                <span>Merchant</span>
                <span className="num">
                  {hasExplorer ? <a href={addressUrl(rec.merchant)} target="_blank" rel="noreferrer">{short(rec.merchant, 10, 6)}</a> : short(rec.merchant, 10, 6)}
                </span>
              </div>
              <div className="line">
                <span>Payer</span>
                <span className="num">
                  {hasExplorer ? <a href={addressUrl(rec.payer)} target="_blank" rel="noreferrer">{short(rec.payer, 10, 6)}</a> : short(rec.payer, 10, 6)}
                </span>
              </div>
              <div className="line">
                <span>Paid at</span>
                <span>{new Date(Number(rec.paidAt) * 1000).toLocaleString()}</span>
              </div>
              <div className="line">
                <span>Recall until</span>
                <span>{new Date(Number(rec.recallUntil) * 1000).toLocaleString()}</span>
              </div>
              <div className="line">
                <span>Invoice hash</span>
                <span className="num">{short(hash, 10, 6)}</span>
              </div>
              {tx && hasExplorer && (
                <div className="line">
                  <span>Payment transaction</span>
                  <a href={txUrl(tx)} target="_blank" rel="noreferrer">
                    {short(tx, 10, 6)}
                  </a>
                </div>
              )}
            </div>
          </section>

          {held && isPayer && recallLeft > 0 && (
            <section className="card stack">
              <h2>Recall this payment</h2>
              <p className="fine">
                Sent it to the wrong merchant, or changed your mind? Take the full amount back now — no merchant
                approval needed. This cannot be undone.
              </p>
              <button type="button" className="btn" disabled={!onChain || busy} onClick={recallGasless}>
                {busy ? "Working…" : "Recall (gasless)"}
              </button>
              <button type="button" className="btn" disabled={!onChain || busy} onClick={recallDirect}>
                Recall (pay gas myself)
              </button>
            </section>
          )}

          {held && isMerchant && recallLeft <= 0 && (
            <section className="card stack">
              <h2>Withdraw</h2>
              <p className="fine">The recall window has closed. Pull the held amount to your wallet.</p>
              <button type="button" className="btn" disabled={!onChain || busy} onClick={withdraw}>
                {busy ? "Working…" : `Withdraw ${formatUnits(rec.amount, token.decimals)} ${token.symbol}`}
              </button>
            </section>
          )}

          {held && isMerchant && recallLeft > 0 && (
            <p className="notice">You&apos;re the merchant. Withdrawal unlocks in {recallLeft}s, when the recall window ends.</p>
          )}

          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}

          <section className="card stack">
            <h2>Verify independently</h2>
            <p className="fine">
              Anyone can check this receipt without this app: call <code>getRecord(invoiceHash)</code> on the
              settler{settler ? <> at <span className="num">{short(settler, 10, 6)}</span></> : null}. The record
              above is that call&apos;s result.
            </p>
            <p className="fine">
              <Link href="/security">How Recall protects payers and merchants →</Link>
            </p>
          </section>
        </>
      )}
    </main>
  );
}
