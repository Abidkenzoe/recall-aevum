/**
 * Recall end-to-end demo on a LOCAL anvil (Shanghai): deploy MockUSD8 + RecallSettler,
 * then run the full cycle twice:
 *   pay (gasless, relayer submits) -> HELD -> payer recalls -> balance back
 *   pay again -> warp past the recall window -> merchant withdraws -> SETTLED
 *
 *   make anvil                                    # terminal 1 (chain 31337, port 8545)
 *   pnpm example recall-demo                      # terminal 2
 *
 * Uses anvil's public default keys. Local only — never use these keys anywhere real.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  keccak256,
  parseSignature,
  parseUnits,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  checkoutTypedData,
  erc20Abi,
  hashInvoice,
  invoiceTypedData,
  localAnvil,
  recallSettlerAbi,
  statusLabel,
  type Invoice,
} from "@aevum-kit/aevum";

const RPC = process.env.RPC_URL?.trim() || "http://127.0.0.1:8545";
const chain = localAnvil;
const transport = http(RPC);
const client = createPublicClient({ chain, transport });

// Anvil default accounts (public, local-only).
const relayer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const merchant = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const payer = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const relayerWallet = createWalletClient({ account: relayer, chain, transport });
const merchantWallet = createWalletClient({ account: merchant, chain, transport });
const payerWallet = createWalletClient({ account: payer, chain, transport });

function artifact(rel: string): { abi: unknown; bytecode: Hex } {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, "../../contracts/out", rel);
  const json = JSON.parse(readFileSync(path, "utf8")) as { abi: unknown; bytecode: { object: Hex } };
  return { abi: json.abi, bytecode: json.bytecode.object };
}

function assertEq(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) throw new Error(`FAIL ${label}: got ${String(actual)}, want ${String(expected)}`);
  console.log(`  ok ${label}`);
}

async function deploy(name: string, rel: string, args: unknown[] = []) {
  const { abi, bytecode } = artifact(rel);
  const hash = await relayerWallet.deployContract({ abi: abi as never, bytecode, args: args as never, type: "legacy" });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) throw new Error(`deploy ${name} failed`);
  console.log(`${name} deployed at ${receipt.contractAddress} (gas ${receipt.gasUsed})`);
  return receipt.contractAddress;
}

const token = await deploy("MockUSD8", "MockUSD8.sol/MockUSD8.json");
const settler = await deploy("RecallSettler", "RecallSettler.sol/RecallSettler.json", [token]);
const decimals = 6;
const amount = parseUnits("0.25", decimals);

await payerWallet.writeContract({
  address: token,
  abi: [{ type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] }] as const,
  functionName: "mint",
  args: [payer.address, parseUnits("10", decimals)],
  type: "legacy",
});
console.log(`Payer funded with 10 tUSD8 (mock)`);

async function payOnce(label: string): Promise<Hex> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const block = await client.getBlock();
  const base = block.timestamp > now ? block.timestamp : now;
  const invoice: Invoice = {
    merchant: merchant.address,
    payer: payer.address,
    amount,
    invoiceId: keccak256(toHex(`${label}-${Date.now()}`)),
    validAfter: base - 60n,
    validBefore: base + 3600n,
    recallSecs: 60n,
    memoHash: keccak256(toHex(label)),
  };
  const merchantSig = await merchant.signTypedData(invoiceTypedData(chain.id, settler, invoice));
  const h = hashInvoice(chain.id, settler, invoice);
  const signature = await payer.signTypedData(
    checkoutTypedData(chain.id, token, {
      from: payer.address,
      to: settler,
      value: amount,
      validAfter: invoice.validAfter,
      validBefore: invoice.validBefore,
      nonce: h,
    }),
  );
  const { v, r, s, yParity } = parseSignature(signature);
  const call = {
    account: relayer,
    address: settler,
    abi: recallSettlerAbi,
    functionName: "payWithAuthorization",
    args: [invoice, merchantSig, payer.address, v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s],
  } as const;
  await client.simulateContract(call);
  const hash = await relayerWallet.writeContract({ ...call, type: "legacy" });
  const receipt = await client.waitForTransactionReceipt({ hash });
  assertEq(receipt.status, "success", `${label}: pay tx success`);
  const rec = await client.readContract({ address: settler, abi: recallSettlerAbi, functionName: "getRecord", args: [h] });
  assertEq(statusLabel(rec.status), "Held", `${label}: status Held`);
  assertEq(await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [settler] }), amount, `${label}: settler holds ${formatUnits(amount, decimals)}`);
  return h;
}

console.log("\nCycle 1: pay -> recall");
const h1 = await payOnce("cycle-1");
const payerBefore = await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] });
const recallHash = await payerWallet.writeContract({ address: settler, abi: recallSettlerAbi, functionName: "recall", args: [h1], type: "legacy" });
await client.waitForTransactionReceipt({ hash: recallHash });
assertEq(await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] }), payerBefore + amount, "cycle-1: payer got full amount back");
assertEq(statusLabel((await client.readContract({ address: settler, abi: recallSettlerAbi, functionName: "getRecord", args: [h1] })).status), "Recalled", "cycle-1: status Recalled");

console.log("\nCycle 2: pay -> warp past window -> merchant withdraws");
const h2 = await payOnce("cycle-2");
await client.request({ method: "evm_increaseTime" as never, params: [61] as never });
await client.request({ method: "evm_mine" as never, params: [] as never });
const withdrawHash = await merchantWallet.writeContract({ address: settler, abi: recallSettlerAbi, functionName: "withdraw", args: [h2], type: "legacy" });
await client.waitForTransactionReceipt({ hash: withdrawHash });
assertEq(await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [merchant.address] }), amount, "cycle-2: merchant received amount");
assertEq(await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [settler] }), 0n, "cycle-2: settler empty (invariant holds)");

console.log("\nRECALL E2E: ALL PASS");
