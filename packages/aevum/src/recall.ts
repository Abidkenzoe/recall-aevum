import { hashTypedData, parseAbi, type Address, type Hex } from "viem";

/**
 * Recall: stablecoin payments with a payer-side recall window.
 *
 * The merchant signs an EIP-712 Invoice (merchant, payer, exact amount, random id,
 * validity window, recall window, memo hash). The payer signs an EIP-3009
 * ReceiveWithAuthorization whose nonce is the invoice hash. The settler holds the
 * funds during the recall window; the payer can recall in full, then the merchant
 * pulls with withdraw. See contracts/src/RecallSettler.sol.
 */

export const recallSettlerAbi = parseAbi([
  "function token() view returns (address)",
  "function maxInvoiceAmount() view returns (uint256)",
  "function maxValidity() view returns (uint64)",
  "function maxRecallSecs() view returns (uint64)",
  "function invoiceHash((address merchant,address payer,uint256 amount,bytes32 invoiceId,uint64 validAfter,uint64 validBefore,uint64 recallSecs,bytes32 memoHash) inv) view returns (bytes32)",
  "function payWithAuthorization((address merchant,address payer,uint256 amount,bytes32 invoiceId,uint64 validAfter,uint64 validBefore,uint64 recallSecs,bytes32 memoHash) inv, bytes merchantSig, address from, uint8 v, bytes32 r, bytes32 s)",
  "function recall(bytes32 invoiceHash)",
  "function recallBySig(bytes32 invoiceHash, uint64 deadline, bytes payerSig)",
  "function withdraw(bytes32 invoiceHash)",
  "function withdrawMany(bytes32[] hashes)",
  "function getRecord(bytes32 invoiceHash) view returns ((address merchant,address payer,uint256 amount,uint64 paidAt,uint64 recallUntil,uint8 status))",
  "function statusOf(bytes32 invoiceHash) view returns (uint8)",
  "event InvoicePaid(bytes32 indexed invoiceHash, bytes32 indexed invoiceId, address indexed merchant, address payer, uint256 amount, uint64 recallUntil, bytes32 memoHash)",
  "event PaymentRecalled(bytes32 indexed invoiceHash, address indexed payer, uint256 amount)",
  "event InvoiceSettled(bytes32 indexed invoiceHash, address indexed merchant, uint256 amount)",
  "error BadMerchantSig()",
  "error BadRecallSig()",
  "error PayerMismatch()",
  "error AmountOutOfRange()",
  "error NotYetValid()",
  "error Expired()",
  "error ValidityTooLong()",
  "error RecallTooLong()",
  "error AlreadySettled(bytes32 invoiceHash)",
  "error NotHeld(bytes32 invoiceHash)",
  "error NotPayer()",
  "error NotMerchant()",
  "error RecallWindowClosed()",
  "error RecallWindowOpen()",
  "error RecallSigExpired()",
]);

export interface Invoice {
  merchant: Address;
  payer: Address;
  amount: bigint;
  invoiceId: Hex;
  validAfter: bigint;
  validBefore: bigint;
  recallSecs: bigint;
  memoHash: Hex;
}

export const invoiceTypes = {
  Invoice: [
    { name: "merchant", type: "address" },
    { name: "payer", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "invoiceId", type: "bytes32" },
    { name: "validAfter", type: "uint64" },
    { name: "validBefore", type: "uint64" },
    { name: "recallSecs", type: "uint64" },
    { name: "memoHash", type: "bytes32" },
  ],
} as const;

export const recallIntentTypes = {
  Recall: [
    { name: "invoiceHash", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export function recallDomain(chainId: number, settler: Address) {
  return { name: "Recall", version: "1", chainId, verifyingContract: settler } as const;
}

/** Typed data for the merchant to sign an invoice. Pass straight to signTypedData. */
export function invoiceTypedData(chainId: number, settler: Address, invoice: Invoice) {
  return {
    domain: recallDomain(chainId, settler),
    types: invoiceTypes,
    primaryType: "Invoice" as const,
    message: invoice,
  };
}

/** Typed data for the payer to sign a gasless recall intent. */
export function recallTypedData(chainId: number, settler: Address, invoiceHash: Hex, deadline: bigint) {
  return {
    domain: recallDomain(chainId, settler),
    types: recallIntentTypes,
    primaryType: "Recall" as const,
    message: { invoiceHash, deadline },
  };
}

/** The invoice hash — also the EIP-3009 nonce the payer must sign. Matches RecallSettler.invoiceHash. */
export function hashInvoice(chainId: number, settler: Address, invoice: Invoice): Hex {
  return hashTypedData(invoiceTypedData(chainId, settler, invoice));
}

export const RecallStatus = { None: 0, Held: 1, Recalled: 2, Settled: 3 } as const;
export type RecallStatusValue = (typeof RecallStatus)[keyof typeof RecallStatus];

export function statusLabel(status: number): string {
  return ["None", "Held", "Recalled", "Settled"][status] ?? `Unknown(${status})`;
}

// ---------- invoice link codec (base64url JSON, bigints as decimal strings) ----------

export interface SignedInvoice {
  invoice: Invoice;
  merchantSig: Hex;
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(text, "utf8").toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(data: string): string {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  if (typeof atob === "function") {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(b64, "base64").toString("utf8");
}

export function encodeInvoiceLink(signed: SignedInvoice): string {
  const { invoice, merchantSig } = signed;
  return toBase64Url(
    JSON.stringify({
      merchant: invoice.merchant,
      payer: invoice.payer,
      amount: invoice.amount.toString(),
      invoiceId: invoice.invoiceId,
      validAfter: invoice.validAfter.toString(),
      validBefore: invoice.validBefore.toString(),
      recallSecs: invoice.recallSecs.toString(),
      memoHash: invoice.memoHash,
      merchantSig,
    }),
  );
}

export function decodeInvoiceLink(data: string): SignedInvoice {
  const raw = JSON.parse(fromBase64Url(data)) as Record<string, string>;
  return {
    invoice: {
      merchant: raw.merchant as Address,
      payer: raw.payer as Address,
      amount: BigInt(raw.amount),
      invoiceId: raw.invoiceId as Hex,
      validAfter: BigInt(raw.validAfter),
      validBefore: BigInt(raw.validBefore),
      recallSecs: BigInt(raw.recallSecs),
      memoHash: raw.memoHash as Hex,
    },
    merchantSig: raw.merchantSig as Hex,
  };
}

/** A fresh random invoice id (32 bytes). Unguessable ids are part of the security model. */
export function newInvoiceId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
}
