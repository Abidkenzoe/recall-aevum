/**
 * Recall LIVE evidence cycle on Aevum testnet (chain 44005) against the deployed
 * RecallSettler and the real tUSD8:
 *   fund throwaway merchant -> gasless pay 0.25 -> HELD -> gasless recall -> RECALLED
 *   -> gasless pay again -> HELD -> wait out the 60s window -> merchant withdraw -> SETTLED
 *   -> merchant returns the 0.25 so funds stay recyclable.
 *
 * Keys: PAYER_KEY env (payer + relayer). The merchant key is generated fresh,
 * parked in /tmp/recall-merchant-key.txt (mode 600) during the run for crash
 * recovery, and deleted on success. Nothing secret is ever printed.
 *
 *   PAYER_KEY=0x... pnpm example recall-live
 */
import { chmodSync, unlinkSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  keccak256,
  parseGwei,
  parseSignature,
  parseUnits,
  toHex,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  aevumTestnet,
  checkoutTypedData,
  erc20Abi,
  hashInvoice,
  invoiceTypedData,
  recallSettlerAbi,
  recallTypedData,
  statusLabel,
  type Invoice,
} from "@aevum-kit/aevum";

const RPC = "https://rpc-test.qday.info";
const SETTLER = "0x92E3Aa957f8D667AC114D2ed930dF8B1556Df415" as const;
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483" as const;
const GAS_PRICE = parseGwei("1");
const AMOUNT = parseUnits("0.25", 6);
const KEY_PARK = "/tmp/recall-merchant-key.txt";
const EVIDENCE_OUT = "/tmp/recall-live-evidence.json";

const rawKey = process.env.PAYER_KEY?.trim();
if (!rawKey) throw new Error("PAYER_KEY env missing");
const payerKey = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
if (payerKey.length !== 66) throw new Error("PAYER_KEY malformed");

const chain = aevumTestnet;
const transport = http(RPC);
const client = createPublicClient({ chain, transport });
const payer = privateKeyToAccount(payerKey as Hex);
const payerWallet = createWalletClient({ account: payer, chain, transport });

const merchantKey = generatePrivateKey();
writeFileSync(KEY_PARK, merchantKey, { mode: 0o600 });
chmodSync(KEY_PARK, 0o600);
const merchant = privateKeyToAccount(merchantKey);
const merchantWallet = createWalletClient({ account: merchant, chain, transport });

type TxRec = { label: string; hash: Hex; block: string; gasUsed: string };
const txs: TxRec[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function assertEq(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) throw new Error(`FAIL ${label}: got ${String(actual)}, want ${String(expected)}`);
  console.log(`  ok ${label}`);
}

async function record(label: string, hash: Hex): Promise<void> {
  const receipt = await client.waitForTransactionReceipt({ hash });
  assertEq(receipt.status, "success", `${label}: tx success`);
  txs.push({ label, hash, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() });
  console.log(`  ${label}: ${hash} block ${receipt.blockNumber} gas ${receipt.gasUsed}`);
}

const payerStart = await client.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] });
console.log(`Payer ${payer.address} tUSD8 start: ${formatUnits(payerStart, 6)}`);
console.log(`Merchant (throwaway) ${merchant.address}`);

console.log("\nStep 0: fund merchant with 0.01 tQDAY for its withdraw gas");
await record("fund-merchant", await payerWallet.sendTransaction({ to: merchant.address, value: parseUnits("0.01", 18), type: "legacy", gasPrice: GAS_PRICE }));

async function payOnce(label: string): Promise<Hex> {
  const block = await client.getBlock();
  const invoice: Invoice = {
    merchant: merchant.address,
    payer: payer.address,
    amount: AMOUNT,
    invoiceId: keccak256(toHex(`${label}-${Date.now()}`)),
    validAfter: block.timestamp - 60n,
    validBefore: block.timestamp + 3600n,
    recallSecs: 60n,
    memoHash: keccak256(toHex(label)),
  };
  const merchantSig = await merchant.signTypedData(invoiceTypedData(chain.id, SETTLER, invoice));
  const h = hashInvoice(chain.id, SETTLER, invoice);
  const signature = await payer.signTypedData(
    checkoutTypedData(chain.id, TOKEN, {
      from: payer.address,
      to: SETTLER,
      value: AMOUNT,
      validAfter: invoice.validAfter,
      validBefore: invoice.validBefore,
      nonce: h,
    }),
  );
  const { v, r, s, yParity } = parseSignature(signature);
  const call = {
    account: payer,
    address: SETTLER,
    abi: recallSettlerAbi,
    functionName: "payWithAuthorization",
    args: [invoice, merchantSig, payer.address, v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s],
  } as const;
  await client.simulateContract(call);
  await record(label, await payerWallet.writeContract({ ...call, type: "legacy", gasPrice: GAS_PRICE }));
  const rec = await client.readContract({ address: SETTLER, abi: recallSettlerAbi, functionName: "getRecord", args: [h] });
  assertEq(statusLabel(rec.status), "Held", `${label}: status Held`);
  return h;
}

console.log("\nCycle 1: gasless pay -> gasless recall");
const h1 = await payOnce("pay-1-held");
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
const recallSig = await payer.signTypedData(recallTypedData(chain.id, SETTLER, h1, deadline));
await record("recall-1-gasless", await payerWallet.writeContract({
  address: SETTLER, abi: recallSettlerAbi, functionName: "recallBySig", args: [h1, deadline, recallSig], type: "legacy", gasPrice: GAS_PRICE,
}));
assertEq(statusLabel((await client.readContract({ address: SETTLER, abi: recallSettlerAbi, functionName: "getRecord", args: [h1] })).status), "Recalled", "cycle-1: status Recalled");
assertEq(await client.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] }), payerStart, "cycle-1: payer balance fully restored");

console.log("\nCycle 2: gasless pay -> wait out window -> merchant withdraw");
const h2 = await payOnce("pay-2-held");
const rec2 = await client.readContract({ address: SETTLER, abi: recallSettlerAbi, functionName: "getRecord", args: [h2] });
console.log(`  waiting until recallUntil=${rec2.recallUntil} ...`);
for (let i = 0; i < 60; i++) {
  const b = await client.getBlock();
  if (b.timestamp > rec2.recallUntil) break;
  await sleep(5000);
}
await record("withdraw-2-merchant", await merchantWallet.writeContract({
  address: SETTLER, abi: recallSettlerAbi, functionName: "withdraw", args: [h2], type: "legacy", gasPrice: GAS_PRICE,
}));
assertEq(statusLabel((await client.readContract({ address: SETTLER, abi: recallSettlerAbi, functionName: "getRecord", args: [h2] })).status), "Settled", "cycle-2: status Settled");
assertEq(await client.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [merchant.address] }), AMOUNT, "cycle-2: merchant received 0.25");

console.log("\nRecycle: merchant returns 0.25 tUSD8 to payer");
await record("recycle-refund", await merchantWallet.writeContract({
  address: TOKEN, abi: erc20Abi, functionName: "transfer", args: [payer.address, AMOUNT], type: "legacy", gasPrice: GAS_PRICE,
}));
assertEq(await client.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] }), payerStart, "final: payer tUSD8 back to start");
assertEq(await client.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [SETTLER] }), 0n, "final: settler empty (invariant holds)");

writeFileSync(EVIDENCE_OUT, JSON.stringify({ settler: SETTLER, token: TOKEN, payer: payer.address, merchant: merchant.address, invoiceHashes: { cycle1: h1, cycle2: h2 }, txs }, null, 2));
unlinkSync(KEY_PARK);
console.log("\nRECALL LIVE EVIDENCE CYCLE: ALL PASS");
console.log(`Evidence JSON: ${EVIDENCE_OUT}`);
