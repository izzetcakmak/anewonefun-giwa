/**
 * Funding helpers: the curve takes WETH, an ERC-20, so a buyer wraps ETH first. Unused WETH can be
 * unwrapped back. Plans only; nothing here signs.
 */
import { encodeFunctionData, erc20Abi, parseEther, type Address, type Hex } from "viem";
import {
  buildAmmoraPortableUnwrapTransaction,
  buildAmmoraPortableWrapTransaction,
  defineAmmoraNativeAssetModel,
} from "@ammora-protocol/sdk";
import { deployment } from "./chain";

export const WETH: Address = deployment.contracts.tokens.wrappedNative;

/** ETH left untouched by a wrap so the wallet can still pay gas for the buy and the cleanup. */
export const GAS_RESERVE_WEI = parseEther("0.0005");

const nativeModel = defineAmmoraNativeAssetModel({
  kind: "WRAPPED_ERC20",
  nativeDecimals: deployment.chain.nativeCurrency.decimals,
  wrappedToken: WETH,
  wrappedTokenDecimals: 18,
  nativeRouter: deployment.contracts.routers.native,
});

export interface PlainTx {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

export type FundingPlan = { readonly ok: true; readonly tx: PlainTx } | { readonly ok: false; readonly reason: string };

export function isWeth(token: string): boolean {
  return token.toLowerCase() === WETH.toLowerCase();
}

/** Wrap exactly `amount` ETH, refusing anything that would leave less than the gas reserve. */
export function planWrap(amount: bigint, nativeBalance: bigint, reserve: bigint = GAS_RESERVE_WEI): FundingPlan {
  if (amount <= 0n) return { ok: false, reason: "Enter an amount of ETH above zero." };
  if (amount + reserve > nativeBalance) {
    return { ok: false, reason: "Not enough ETH. Keep a little ETH unwrapped to pay gas." };
  }
  const tx = buildAmmoraPortableWrapTransaction(nativeModel, amount);
  return { ok: true, tx: { to: tx.to, data: tx.data, value: tx.value } };
}

export function planUnwrap(amount: bigint, wethBalance: bigint): FundingPlan {
  if (amount <= 0n) return { ok: false, reason: "Enter an amount of WETH above zero." };
  if (amount > wethBalance) return { ok: false, reason: "That is more WETH than the wallet holds." };
  const tx = buildAmmoraPortableUnwrapTransaction(nativeModel, amount);
  return { ok: true, tx: { to: tx.to, data: tx.data, value: tx.value } };
}

/** Set an allowance back to zero, for leftovers after a final buy or a cancelled trade. */
export function planRevoke(token: Address, spender: Address): PlainTx {
  return { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, 0n] }), value: 0n };
}
