/**
 * Sending, the only place a wallet is asked to sign trades.
 *
 * Each send: refuse while another transaction from the same wallet is pending, simulate the exact
 * call, hand it to the wallet, then wait until the receipt is inside the reviewed confirmation
 * window and still on the canonical chain. A send is never retried. If anything after the
 * signature fails, the hash is reported so the person can reconcile it before doing anything else.
 */
import { erc20Abi, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { giwaSepoliaAutoRoute, planERC20Approvals, type ERC20ApprovalRequirement } from "@ammora-protocol/sdk";
import { sendReviewed } from "./wallet";
import type { PlainTx } from "./funding";

/** Head-12 must include the receipt before reads that depend on it, so wait for 13. */
export const CONFIRMATIONS =
  giwaSepoliaAutoRoute.finality.kind === "confirmations" ? giwaSepoliaAutoRoute.finality.confirmations + 1 : 13;

export type SendStep =
  | { readonly kind: "simulating"; readonly label: string }
  | { readonly kind: "signing"; readonly label: string }
  | { readonly kind: "sent"; readonly label: string; readonly hash: Hex }
  | { readonly kind: "confirmed"; readonly label: string; readonly hash: Hex; readonly block: bigint };

/** Raised after a signature, so the caller knows a transaction exists and must not be resent. */
export class SentButUnconfirmed extends Error {
  constructor(
    readonly hash: Hex,
    message: string,
  ) {
    super(message);
    this.name = "SentButUnconfirmed";
  }
}

export async function assertNoPending(client: PublicClient, account: Address): Promise<void> {
  const latest = await client.getTransactionCount({ address: account, blockTag: "latest" });
  const pending = await client.getTransactionCount({ address: account, blockTag: "pending" });
  if (latest !== pending) {
    throw new Error("This wallet has a transaction still pending. Wait for it to confirm or be dropped before sending another.");
  }
}

export async function sendAndConfirm(
  client: PublicClient,
  account: Address,
  tx: PlainTx,
  label: string,
  onStep: (step: SendStep) => void = () => undefined,
): Promise<TransactionReceipt> {
  await assertNoPending(client, account);
  onStep({ kind: "simulating", label });
  await client.call({ account, to: tx.to, data: tx.data, value: tx.value });
  onStep({ kind: "signing", label });
  const hash = await sendReviewed(account, tx);
  onStep({ kind: "sent", label, hash });
  try {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      confirmations: CONFIRMATIONS,
      timeout: 240_000,
      pollingInterval: 2_000,
    });
    if (receipt.status !== "success") throw new Error(`${label} reverted on chain.`);
    const canonical = await client.getBlock({ blockNumber: receipt.blockNumber });
    if (canonical.hash !== receipt.blockHash) throw new Error(`${label} was mined in a block that is no longer canonical.`);
    onStep({ kind: "confirmed", label, hash, block: receipt.blockNumber });
    return receipt;
  } catch (error) {
    throw new SentButUnconfirmed(hash, `${label} was sent but could not be confirmed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function allowanceAt(client: PublicClient, token: Address, owner: Address, spender: Address, blockNumber?: bigint): Promise<bigint> {
  return client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender], ...(blockNumber === undefined ? {} : { blockNumber }) });
}

/**
 * Grant exactly the allowance a plan needs, only if the current one is short. The SDK's planner
 * never asks for an unlimited approval. Returns how many approval transactions were sent.
 */
export async function approveExact(
  client: PublicClient,
  account: Address,
  requirement: ERC20ApprovalRequirement,
  onStep: (step: SendStep) => void = () => undefined,
): Promise<number> {
  const plans = await planERC20Approvals(client, account, [requirement]);
  let sent = 0;
  for (const plan of plans) {
    let last: TransactionReceipt | undefined;
    for (const transaction of plan.transactions) {
      last = await sendAndConfirm(client, account, { to: transaction.to, data: transaction.data, value: transaction.value ?? 0n }, "Approve", onStep);
      sent += 1;
    }
    if (last) {
      const granted = await allowanceAt(client, plan.requirement.token, account, plan.requirement.spender, last.blockNumber);
      if (granted < plan.requirement.amount) throw new Error("The approval confirmed, but the allowance is below what the trade needs.");
    }
  }
  return sent;
}
