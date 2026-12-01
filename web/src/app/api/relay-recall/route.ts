import { NextResponse } from "next/server";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  http,
  isAddress,
  isHex,
  parseSignature,
  type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  aevumFork,
  hashInvoice,
  isAnvilAccount,
  localAnvil,
  recallSettlerAbi,
  RecallStatus,
  type Invoice,
} from "@aevum-kit/aevum";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";

/**
 * The Recall relayer. Payers only sign; this route submits two calls and pays the gas
 * from RELAYER_PRIVATE_KEY:
 *   - action "pay":    RecallSettler.payWithAuthorization (merchant-signed invoice +
 *                      payer's EIP-3009 authorization, nonce = invoice hash)
 *   - action "recall": RecallSettler.recallBySig (payer's EIP-712 recall intent)
 *
 * Rails, in order:
 *  1. Allowlist: only YOUR RecallSettler, only those two functions. Never arbitrary calls.
 *  2. The invoice must hash to an unsettled record on-chain (status None for pay,
 *     Held for recall) — checked against contract storage, not logs.
 *  3. Simulated first, so a bad/expired signature costs no gas.
 *  4. Rate limits per IP and per payer, a daily tx cap, and a gas-price ceiling.
 *  5. Legacy (type-0) transactions only, as Aevum requires.
 *
 * Limits live in process memory (fine for one `next start` server; move to a shared
 * store before running multiple instances).
 */
export const runtime = "nodejs";

const PER_IP_PER_MINUTE = 10;
const PER_PAYER_PER_MINUTE = 3;
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);
const MAX_GAS_PRICE = BigInt(process.env.RELAYER_MAX_GAS_PRICE_GWEI ?? "5") * 1_000_000_000n;
const IN_FLIGHT_MS = 120_000;
const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);
const isDev = process.env.NODE_ENV !== "production";

let cachedAccount: PrivateKeyAccount | null | undefined;
function relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedAccount ?? undefined;
}

function usable(account: PrivateKeyAccount | undefined, net: Network): PrivateKeyAccount | undefined {
  if (!account) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(net.chain.id)) return undefined;
  return account;
}

const hits = new Map<string, number[]>();
function limited(bucket: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  return recent.length > max;
}

let day = "";
let sentToday = 0;
function overDailyLimit(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sentToday = 0;
  }
  return sentToday >= DAILY_TX_LIMIT;
}

const inFlight = new Map<string, number>();
function claimInFlight(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > IN_FLIGHT_MS) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}

function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 66;
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

function parseInvoice(raw: unknown): Invoice | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (
    !(typeof o.merchant === "string" && isAddress(o.merchant)) ||
    !(typeof o.payer === "string" && isAddress(o.payer)) ||
    !isUint(o.amount) || !isBytes32(o.invoiceId) ||
    !isUint(o.validAfter) || !isUint(o.validBefore) || !isUint(o.recallSecs) ||
    !isBytes32(o.memoHash)
  ) {
    return undefined;
  }
  return {
    merchant: o.merchant,
    payer: o.payer,
    amount: BigInt(o.amount),
    invoiceId: o.invoiceId,
    validAfter: BigInt(o.validAfter),
    validBefore: BigInt(o.validBefore),
    recallSecs: BigInt(o.recallSecs),
    memoHash: o.memoHash,
  };
}

/** GET /api/relay-recall?chainId=… tells the app whether the Recall relayer is available. */
export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? usable(relayer(), net) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.settler), relayer: account?.address ?? null });
}

export async function POST(req: Request) {
  if (limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }

  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't enabled in the app.");
  const account = usable(relayer(), net);
  const settler = net.settler;
  if (!account || !settler) {
    return fail(
      isDev
        ? `Recall relayer is off on ${net.label}. Set RELAYER_PRIVATE_KEY (not an anvil key, except on local chains) and NEXT_PUBLIC_SETTLER_${net.key.toUpperCase()} in web/.env.local.`
        : "Gasless mode isn't available right now.",
      503,
    );
  }

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });

  // Build the exact call for this action. Anything else is refused.
  let payCall:
    | {
        account: PrivateKeyAccount;
        address: typeof settler;
        abi: typeof recallSettlerAbi;
        functionName: "payWithAuthorization";
        args: readonly [Invoice, Hex, Invoice["payer"], number, Hex, Hex];
      }
    | undefined;
  let recallCall:
    | {
        account: PrivateKeyAccount;
        address: typeof settler;
        abi: typeof recallSettlerAbi;
        functionName: "recallBySig";
        args: readonly [Hex, bigint, Hex];
      }
    | undefined;
  let flightKey: string;
  let payerForLimit: string;

  if (body.action === "pay") {
    const invoice = parseInvoice(body.invoice);
    const { merchantSig, from, signature } = body;
    if (
      !invoice ||
      !(typeof merchantSig === "string" && isHex(merchantSig)) ||
      !(typeof from === "string" && isAddress(from)) ||
      !(typeof signature === "string" && isHex(signature))
    ) {
      return fail("Malformed payment request.");
    }
    if (from.toLowerCase() !== invoice.payer.toLowerCase()) {
      return fail("This invoice is bound to a different payer.");
    }
    const h = hashInvoice(net.chain.id, settler, invoice);
    let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
    try {
      ({ v, r, s, yParity } = parseSignature(signature));
    } catch {
      return fail("Invalid signature.");
    }
    const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);
    payCall = {
      account,
      address: settler,
      abi: recallSettlerAbi,
      functionName: "payWithAuthorization",
      args: [invoice, merchantSig, from, vNum, r, s],
    };
    flightKey = `${net.chain.id}:pay:${h.toLowerCase()}`;
    payerForLimit = from.toLowerCase();
    const status = await client.readContract({ address: settler, abi: recallSettlerAbi, functionName: "statusOf", args: [h] });
    if (status !== RecallStatus.None) return fail("This invoice was already settled. Its receipt is final.", 409);
  } else if (body.action === "recall") {
    const { invoiceHash, deadline, signature } = body;
    if (!isBytes32(invoiceHash) || !isUint(deadline) || !(typeof signature === "string" && isHex(signature))) {
      return fail("Malformed recall request.");
    }
    recallCall = {
      account,
      address: settler,
      abi: recallSettlerAbi,
      functionName: "recallBySig",
      args: [invoiceHash, BigInt(deadline), signature],
    };
    flightKey = `${net.chain.id}:recall:${invoiceHash.toLowerCase()}`;
    const record = await client.readContract({ address: settler, abi: recallSettlerAbi, functionName: "getRecord", args: [invoiceHash] });
    if (record.status !== RecallStatus.Held) return fail("This payment is not in its recall window anymore.", 409);
    payerForLimit = record.payer.toLowerCase();
  } else {
    return fail("Unknown action.");
  }

  if (limited(`payer:${payerForLimit}`, PER_PAYER_PER_MINUTE)) return fail("Too many requests from this address. Wait a minute.", 429);
  if (!claimInFlight(flightKey)) return fail("This request is already being submitted.", 409);
  try {
    if (overDailyLimit()) {
      inFlight.delete(flightKey);
      return fail("The relayer reached its daily limit.", 503);
    }
    const gasPrice = await client.getGasPrice();
    if (gasPrice > MAX_GAS_PRICE) {
      inFlight.delete(flightKey);
      return fail("Gas price is above the relayer's ceiling right now. Try again shortly.", 503);
    }
    let hash: Hex;
    if (payCall) {
      await client.simulateContract(payCall);
      hash = await wallet.writeContract({ ...payCall, type: "legacy", gasPrice });
    } else if (recallCall) {
      await client.simulateContract(recallCall);
      hash = await wallet.writeContract({ ...recallCall, type: "legacy", gasPrice });
    } else {
      return fail("Unknown action.");
    }
    sentToday++;
    return NextResponse.json({ hash });
  } catch (e) {
    inFlight.delete(flightKey);
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[relay-recall] relayer is out of gas", account.address);
      return fail("The relayer is out of gas right now.", 503);
    }
    return fail(explain(e));
  }
}
