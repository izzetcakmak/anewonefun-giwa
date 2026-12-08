import { describe, expect, it } from "vitest";
import { decodeFunctionData, formatUnits } from "viem";
import { ammoraLaunchPoolV4Abi, type AmmoraV4ExactInputFill } from "@ammora-protocol/sdk";
import {
  checkSlippage,
  classify,
  CURVE_STATUS,
  encodeSwap,
  fillVerdict,
  graduationBuyInput,
  migrationProgressBps,
  minimumOut,
  spotPriceScaled,
  statusLabel,
} from "../src/curve";

describe("migrationProgressBps", () => {
  const base = { status: CURVE_STATUS.ACTIVE, quoteReserve: 0n, migrationQuoteThreshold: 10n ** 18n, sqrtPrice: 1n };

  it("measures raised quote against the quote threshold, rounding down", () => {
    expect(migrationProgressBps({ ...base, quoteReserve: 337_600_000_000_000n })).toBe(3);
    expect(migrationProgressBps({ ...base, quoteReserve: 5n * 10n ** 17n })).toBe(5_000);
  });

  it("is complete once the curve is ready or migrated, or the threshold is met", () => {
    expect(migrationProgressBps({ ...base, status: CURVE_STATUS.READY_TO_MIGRATE })).toBe(10_000);
    expect(migrationProgressBps({ ...base, status: CURVE_STATUS.MIGRATED, quoteReserve: 0n })).toBe(10_000);
    expect(migrationProgressBps({ ...base, quoteReserve: 10n ** 18n })).toBe(10_000);
  });

  it("falls back to the migration price when there is no quote threshold", () => {
    expect(migrationProgressBps({ ...base, migrationQuoteThreshold: 0n, sqrtPrice: 25n, migrationSqrtPrice: 100n })).toBe(2_500);
    expect(migrationProgressBps({ ...base, migrationQuoteThreshold: 0n, sqrtPrice: 25n })).toBe(0);
  });
});

const fill = (kind: AmmoraV4ExactInputFill["kind"], allowPartialFill = false): AmmoraV4ExactInputFill => ({
  kind,
  requestedAmountIn: 100n,
  consumedAmountIn: kind === "full" ? 100n : 60n,
  refundableAmountIn: kind === "full" ? 0n : 40n,
  allowPartialFill,
});

describe("slippage", () => {
  it("rounds the floor down", () => {
    expect(minimumOut(1000n, 100)).toBe(990n);
    expect(minimumOut(999n, 100)).toBe(989n); // 989.01 -> 989
    expect(minimumOut(1000n, 0)).toBe(1000n);
  });

  it("refuses slippage outside 0..10%", () => {
    expect(() => checkSlippage(-1)).toThrow();
    expect(() => checkSlippage(1001)).toThrow();
    expect(() => checkSlippage(1.5)).toThrow();
    expect(() => minimumOut(1000n, 5000)).toThrow();
    expect(() => checkSlippage(1000)).not.toThrow();
  });
});

describe("fill verdict", () => {
  it("offers full buys and sells as ordinary strict orders", () => {
    expect(fillVerdict(fill("full"), "buy", false)).toEqual({ ok: true, allowPartialFill: false, finalBuy: false });
    expect(fillVerdict(fill("full"), "sell", false)).toEqual({ ok: true, allowPartialFill: false, finalBuy: false });
  });

  it("holds the final buy until the person accepts it", () => {
    const held = fillVerdict(fill("graduation-boundary", true), "buy", false);
    expect(held.ok).toBe(false);
    expect(held.ok === false && held.needsFinalBuyConsent).toBe(true);
    expect(fillVerdict(fill("graduation-boundary", true), "buy", true)).toEqual({ ok: true, allowPartialFill: true, finalBuy: true });
  });

  it("never offers a partial sell or a dust buy", () => {
    expect(fillVerdict(fill("partial"), "sell", true).ok).toBe(false);
    expect(fillVerdict(fill("terminal-dust"), "buy", true).ok).toBe(false);
    // A boundary classification on the sell side cannot be accepted either.
    expect(fillVerdict(fill("graduation-boundary", true), "sell", true).ok).toBe(false);
  });

  it("turns an unexecutable quote into a sentence", () => {
    expect(classify({ amountIn: 0n, amountOut: 0n, amountLeft: 0n, nextSqrtPrice: 0n, fee: 0n, asOfBlock: 1n }, false)).toMatch(/too small/);
    const boundary = classify({ amountIn: 60n, amountOut: 5n, amountLeft: 40n, nextSqrtPrice: 0n, fee: 0n, asOfBlock: 1n }, false);
    expect(typeof boundary !== "string" && boundary.kind).toBe("graduation-boundary");
    const partialSell = classify({ amountIn: 60n, amountOut: 5n, amountLeft: 40n, nextSqrtPrice: 0n, fee: 0n, asOfBlock: 1n }, true);
    expect(typeof partialSell !== "string" && partialSell.kind).toBe("partial");
  });
});

describe("swap calldata", () => {
  it("encodes exactly the reviewed arguments", () => {
    const recipient = "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4" as const;
    const data = encodeSwap({ amountIn: 10n ** 16n, minimumAmountOut: 123n, baseForQuote: false, allowPartialFill: true, recipient, deadline: 1_700_000_000n });
    const decoded = decodeFunctionData({ abi: ammoraLaunchPoolV4Abi, data });
    expect(decoded.functionName).toBe("swapExactInput");
    expect(decoded.args).toEqual([10n ** 16n, 123n, false, true, recipient, 1_700_000_000n]);
  });
});

describe("graduation buy input", () => {
  const WETH = 10n ** 18n;

  it("grosses up the remaining quote for the fee and a margin, rounded up", () => {
    // 0.98 WETH left at 1.5% fee: 0.98 / 0.985 = 0.99492..., +3% = 1.02477..., up to 1.0248.
    const input = graduationBuyInput({ migrationQuoteThreshold: WETH, quoteReserve: 2n * 10n ** 16n, currentFeeBps: 150 });
    expect(input).toBe(1_024_800_000_000_000_000n);
    // Never less than what the curve needs after the fee.
    expect((input * 9_850n) / 10_000n).toBeGreaterThan(WETH - 2n * 10n ** 16n);
  });

  it("is zero once the threshold is reached", () => {
    expect(graduationBuyInput({ migrationQuoteThreshold: WETH, quoteReserve: WETH, currentFeeBps: 150 })).toBe(0n);
    expect(graduationBuyInput({ migrationQuoteThreshold: WETH, quoteReserve: WETH + 1n, currentFeeBps: 150 })).toBe(0n);
  });

  it("rounds a tiny remainder up to one step", () => {
    expect(graduationBuyInput({ migrationQuoteThreshold: WETH, quoteReserve: WETH - 1n, currentFeeBps: 0 })).toBe(10n ** 14n);
  });
});

describe("display", () => {
  it("reads a Q64.64 sqrt price as quote per whole token", () => {
    // sqrt = 1.0 means 1 quote raw unit per base raw unit: 1e9 wei per 9-decimal token = 1e-9 WETH.
    expect(formatUnits(spotPriceScaled(1n << 64n, 9), 36)).toBe("0.000000001");
    // sqrt = 2.0 quadruples the price.
    expect(formatUnits(spotPriceScaled(2n << 64n, 9), 36)).toBe("0.000000004");
  });

  it("names every curve status", () => {
    expect(statusLabel(CURVE_STATUS.ACTIVE)).toBe("trading");
    expect(statusLabel(CURVE_STATUS.READY_TO_MIGRATE)).toBe("ready to graduate");
    expect(statusLabel(CURVE_STATUS.MIGRATED)).toBe("graduated");
    expect(statusLabel(9)).toMatch(/unknown/);
  });
});
