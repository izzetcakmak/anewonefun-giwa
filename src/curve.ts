/**
 * Launch-curve reads and trade plans.
 *
 * Every read is pinned to one confirmed block chosen by readBlockNumber, never to "latest". A plan
 * is a quote plus the exact calldata and the exact allowance that calldata needs. Nothing in this
 * file signs or sends, and nothing retries a write.
 */
import { encodeFunctionData, erc20Abi, type Address, type Hex, type PublicClient } from "viem";
import {
  AMMORA_FEE_POLICY_VERSION,
  AmmoraV4LaunchCurveClient,
  ammoraLaunchFactoryV4Abi,
  ammoraLaunchPoolV4Abi,
  classifyAmmoraV4ExactInputFill,
  verifyAmmoraV4CoreAtBlock,
  type AmmoraV4ExactInputFill,
  type AmmoraV4ExactInputQuote,
  type AmmoraV4LaunchCurveState,
  type ERC20ApprovalRequirement,
} from "@ammora-protocol/sdk";
import { launch } from "./chain";

export const CURVE_STATUS = { ACTIVE: 1, READY_TO_MIGRATE: 2, MIGRATED: 3 } as const;

export function statusLabel(status: number): string {
  switch (status) {
    case CURVE_STATUS.ACTIVE:
      return "trading";
    case CURVE_STATUS.READY_TO_MIGRATE:
      return "ready to graduate";
    case CURVE_STATUS.MIGRATED:
      return "graduated";
    default:
      return `unknown status ${status}`;
  }
}

/** A buy or sell may move the price this much before the curve refuses it. */
export const DEFAULT_SLIPPAGE_BPS = 100;
export const MAX_SLIPPAGE_BPS = 1000;
/** A signed swap stays valid this long after the block it was planned at. */
export const DEADLINE_SECONDS = 20n * 60n;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function checkSlippage(slippageBps: number): void {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new Error(`Slippage must be a whole number of basis points from 0 to ${MAX_SLIPPAGE_BPS}.`);
  }
}

/** The least the curve may pay out before the swap reverts. Rounds down, like the examples. */
export function minimumOut(amountOut: bigint, slippageBps: number): bigint {
  checkSlippage(slippageBps);
  return (amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
}

/**
 * Spot price in quote raw units per whole base token, scaled by 1e18 so tiny launch prices keep
 * their digits. sqrtPrice is Q64.64 of sqrt(quoteRaw / baseRaw).
 */
export function spotPriceScaled(sqrtPrice: bigint, baseDecimals: number): bigint {
  return (sqrtPrice * sqrtPrice * 10n ** BigInt(baseDecimals) * 10n ** 18n) >> 128n;
}

/**
 * Graduation progress in basis points, the same rule as the SDK's getMigrationProgressAtBlock:
 * raised quote against the quote threshold, or price against the migration price when the
 * config has no quote threshold. Ready or migrated curves are complete.
 */
export function migrationProgressBps(state: {
  readonly status: number;
  readonly quoteReserve: bigint;
  readonly migrationQuoteThreshold: bigint;
  readonly sqrtPrice: bigint;
  readonly migrationSqrtPrice?: bigint;
}): number {
  const usesQuote = state.migrationQuoteThreshold !== 0n;
  const current = usesQuote ? state.quoteReserve : state.sqrtPrice;
  const target = usesQuote ? state.migrationQuoteThreshold : (state.migrationSqrtPrice ?? 0n);
  if (state.status >= CURVE_STATUS.READY_TO_MIGRATE || (target !== 0n && current >= target)) return 10_000;
  return target === 0n ? 0 : Number((current * 10_000n) / target);
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/**
 * A buy input that is sure to reach the end of the curve: the quote still to raise, grossed up for
 * the current trading fee, plus a margin, rounded up to `step`. Overshooting is safe because the
 * final buy consumes only what the curve can fill and returns the rest in the same transaction.
 */
export function graduationBuyInput(
  state: { readonly migrationQuoteThreshold: bigint; readonly quoteReserve: bigint; readonly currentFeeBps: number },
  marginBps = 300,
  step = 10n ** 14n,
): bigint {
  if (state.quoteReserve >= state.migrationQuoteThreshold) return 0n;
  const left = state.migrationQuoteThreshold - state.quoteReserve;
  const fee = BigInt(Math.min(Math.max(state.currentFeeBps, 0), 9_999));
  const gross = ceilDiv(left * 10_000n, 10_000n - fee);
  const padded = ceilDiv(gross * BigInt(10_000 + marginBps), 10_000n);
  return ceilDiv(padded, step) * step;
}

export type Side = "buy" | "sell";

export type FillVerdict =
  | { readonly ok: true; readonly allowPartialFill: boolean; readonly finalBuy: boolean }
  | { readonly ok: false; readonly reason: string; readonly needsFinalBuyConsent?: true };

/**
 * Decide whether a classified quote may be offered for signing.
 *
 * Ordinary orders must fill completely. The one exception is the buy that reaches the end of the
 * curve: it consumes only what is left and returns the rest, and it is offered only after the
 * person has explicitly accepted that this buy finishes the curve. A partial sell is never offered.
 */
export function fillVerdict(fill: AmmoraV4ExactInputFill, side: Side, finalBuyAccepted: boolean): FillVerdict {
  if (fill.kind === "full") return { ok: true, allowPartialFill: false, finalBuy: false };
  if (side === "buy" && fill.kind === "graduation-boundary") {
    if (!finalBuyAccepted) {
      return {
        ok: false,
        needsFinalBuyConsent: true,
        reason: "This buy finishes the curve. Only part of the input is used and the rest is returned. Confirm the final buy to continue.",
      };
    }
    return { ok: true, allowPartialFill: fill.allowPartialFill, finalBuy: true };
  }
  if (fill.kind === "terminal-dust") {
    return { ok: false, reason: "Only dust is left on the curve. This buy would pay without receiving tokens." };
  }
  return { ok: false, reason: "The curve cannot take this whole sell. Try a smaller amount." };
}

/** Classify, turning the SDK's "not executable" error into a sentence. */
export function classify(quote: AmmoraV4ExactInputQuote, baseForQuote: boolean): AmmoraV4ExactInputFill | string {
  try {
    return classifyAmmoraV4ExactInputFill(quote, baseForQuote);
  } catch {
    return "This amount is too small to trade. Try a larger amount.";
  }
}

export interface TokenInfo {
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface CurveView {
  readonly curve: Address;
  readonly block: bigint;
  readonly state: AmmoraV4LaunchCurveState;
  readonly base: TokenInfo;
  readonly quote: TokenInfo;
  readonly progressBps: number;
  readonly totalSupply: bigint;
}

/** Proof that the reviewed core contracts are bound together. Immutable, so one proof per session. */
let coreProof: Promise<unknown> | undefined;
function verifyCore(client: PublicClient, block: bigint): Promise<unknown> {
  coreProof ??= verifyAmmoraV4CoreAtBlock(
    client,
    {
      configRegistry: launch.configRegistry,
      launchFactory: launch.factory,
      graduationAdapter: launch.graduationAdapter,
      feePolicy: launch.feePolicy,
    },
    block,
  ).catch((error: unknown) => {
    coreProof = undefined;
    throw error;
  });
  return coreProof;
}

export function curveClient(client: PublicClient, curve: Address): AmmoraV4LaunchCurveClient {
  return new AmmoraV4LaunchCurveClient(client, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
}

/**
 * Remember a read that can never change, keyed by address. A failed read is forgotten so the
 * next call tries again instead of replaying the error.
 */
function onceFor<T>(cache: Map<string, Promise<T>>, key: Address, read: () => Promise<T>): Promise<T> {
  const id = key.toLowerCase();
  let entry = cache.get(id);
  if (!entry) {
    entry = read().catch((error: unknown) => {
      cache.delete(id);
      throw error;
    });
    cache.set(id, entry);
  }
  return entry;
}

/** Launch tokens and WETH fix their name, symbol and decimals at deployment. */
const tokenInfos = new Map<string, Promise<TokenInfo>>();
function tokenInfo(client: PublicClient, token: Address, blockNumber: bigint): Promise<TokenInfo> {
  return onceFor(tokenInfos, token, async () => {
    const read = <F extends "name" | "symbol" | "decimals">(functionName: F) =>
      client.readContract({ address: token, abi: erc20Abi, functionName, blockNumber });
    const [name, symbol, decimals] = await Promise.all([read("name"), read("symbol"), read("decimals")]);
    return { name, symbol, decimals: Number(decimals) };
  });
}

/** The factory writes curve → token once, when the launch is created. */
const curveTokens = new Map<string, Promise<Address>>();
function tokenForCurve(client: PublicClient, curve: Address, blockNumber: bigint): Promise<Address> {
  return onceFor(curveTokens, curve, async () => {
    const token = await client.readContract({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: "tokenForCurve", args: [curve], blockNumber });
    // Not cached: the launch may simply be newer than this block.
    if (BigInt(token) === 0n) throw new Error("The factory does not map this curve to a token at this block.");
    return token;
  });
}

/**
 * Read one launch at one block. The SDK proves the curve came from the reviewed factory with the
 * reviewed fee policy; this also checks the factory maps the curve to the same token. Reads that
 * cannot change are made once per session; everything else is read at `block` each time.
 */
export async function readCurve(client: PublicClient, curve: Address, block: bigint): Promise<CurveView> {
  await verifyCore(client, block);
  const sdk = curveClient(client, curve);
  const state = await sdk.getStateAtBlock(block);
  if (!same(state.feePolicy, launch.feePolicy) || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) {
    throw new Error("This curve is not bound to the reviewed fee policy.");
  }
  // Progress comes from this same state; the SDK's progress call would read all 18 fields again.
  const [token, base, quote, totalSupply] = await Promise.all([
    tokenForCurve(client, curve, block),
    tokenInfo(client, state.baseToken, block),
    tokenInfo(client, state.quoteToken, block),
    client.readContract({ address: state.baseToken, abi: erc20Abi, functionName: "totalSupply", blockNumber: block }),
  ]);
  if (!same(token, state.baseToken)) throw new Error("The factory does not map this curve to its token.");
  return { curve, block, state, base, quote, progressBps: migrationProgressBps(state), totalSupply };
}

export interface TradeRequest {
  readonly side: Side;
  /** Raw units of the input token: WETH for a buy, the launched token for a sell. */
  readonly amountIn: bigint;
  readonly recipient: Address;
  readonly slippageBps: number;
  /** Set only after the person has accepted that this buy finishes the curve. */
  readonly finalBuyAccepted: boolean;
}

export interface TradePlan {
  readonly side: Side;
  readonly block: bigint;
  readonly tokenIn: Address;
  readonly tokenOut: Address;
  readonly quote: AmmoraV4ExactInputQuote;
  readonly fill: AmmoraV4ExactInputFill;
  readonly finalBuy: boolean;
  readonly minimumAmountOut: bigint;
  readonly deadline: bigint;
  readonly transaction: { readonly to: Address; readonly data: Hex; readonly value: bigint };
  /** Exactly the requested input, to the curve. Never unlimited. */
  readonly approval: ERC20ApprovalRequirement;
}

export type TradePlanResult =
  | { readonly ok: true; readonly plan: TradePlan }
  | { readonly ok: false; readonly reason: string; readonly needsFinalBuyConsent?: true; readonly fill?: AmmoraV4ExactInputFill; readonly quote?: AmmoraV4ExactInputQuote };

/** Encode the curve's exact-input swap. Pure, so the calldata can be checked in tests. */
export function encodeSwap(args: {
  amountIn: bigint;
  minimumAmountOut: bigint;
  baseForQuote: boolean;
  allowPartialFill: boolean;
  recipient: Address;
  deadline: bigint;
}): Hex {
  return encodeFunctionData({
    abi: ammoraLaunchPoolV4Abi,
    functionName: "swapExactInput",
    args: [args.amountIn, args.minimumAmountOut, args.baseForQuote, args.allowPartialFill, args.recipient, args.deadline],
  });
}

/**
 * Quote and plan one swap against a view read at a confirmed block. The deadline counts from that
 * block's timestamp so a stale page cannot sign a swap that stays valid for long.
 */
export async function planTrade(client: PublicClient, view: CurveView, request: TradeRequest, blockTimestamp: bigint): Promise<TradePlanResult> {
  checkSlippage(request.slippageBps);
  if (request.amountIn <= 0n) return { ok: false, reason: "Enter an amount above zero." };
  if (view.state.status !== CURVE_STATUS.ACTIVE) {
    return { ok: false, reason: `The curve is ${statusLabel(view.state.status)}, so it no longer trades.` };
  }
  const baseForQuote = request.side === "sell";
  const tokenIn = baseForQuote ? view.state.baseToken : view.state.quoteToken;
  const tokenOut = baseForQuote ? view.state.quoteToken : view.state.baseToken;
  const quote = await curveClient(client, view.curve).quoteExactInputAtBlock(request.amountIn, baseForQuote, view.block);
  const fill = classify(quote, baseForQuote);
  if (typeof fill === "string") return { ok: false, reason: fill, quote };
  const verdict = fillVerdict(fill, request.side, request.finalBuyAccepted);
  if (!verdict.ok) return { ok: false, reason: verdict.reason, fill, quote, ...(verdict.needsFinalBuyConsent ? { needsFinalBuyConsent: true as const } : {}) };

  const minimumAmountOut = minimumOut(quote.amountOut, request.slippageBps);
  const deadline = blockTimestamp + DEADLINE_SECONDS;
  const data = encodeSwap({
    amountIn: request.amountIn,
    minimumAmountOut,
    baseForQuote,
    allowPartialFill: verdict.allowPartialFill,
    recipient: request.recipient,
    deadline,
  });
  return {
    ok: true,
    plan: {
      side: request.side,
      block: view.block,
      tokenIn,
      tokenOut,
      quote,
      fill,
      finalBuy: verdict.finalBuy,
      minimumAmountOut,
      deadline,
      transaction: { to: view.curve, data, value: 0n },
      approval: { token: tokenIn, spender: view.curve, amount: request.amountIn },
    },
  };
}

export interface MigrationPlan {
  readonly block: bigint;
  readonly transaction: { readonly to: Address; readonly data: Hex; readonly value: bigint };
}

/**
 * Plan the separate, permissionless graduation call. Only valid once a confirmed block shows the
 * curve as ready; it is simulated at that same block before it is offered.
 */
export async function planMigration(client: PublicClient, view: CurveView, caller: Address): Promise<MigrationPlan> {
  if (view.state.status === CURVE_STATUS.MIGRATED) throw new Error("Already graduated. Nothing to send.");
  if (view.state.status !== CURVE_STATUS.READY_TO_MIGRATE) {
    throw new Error(`Graduation needs the curve to be ready; it is ${statusLabel(view.state.status)}.`);
  }
  const plan = await curveClient(client, view.curve).planMigrateAtBlock(view.block);
  if (!same(plan.transaction.to, view.curve)) throw new Error("The graduation call does not target this curve.");
  const transaction = { to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value ?? 0n };
  await client.call({ account: caller, ...transaction, blockNumber: view.block });
  return { block: view.block, transaction };
}
