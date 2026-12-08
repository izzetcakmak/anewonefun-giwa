import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { ANEWONEFUN_POLICY } from "../src/anewonefun";
import { CURVE_STATUS, spotPriceScaled } from "../src/curve";
import type { LaunchRecord } from "../src/launches";
import {
  age,
  BLOCKS_PER_DAY,
  dayStart,
  dayStats,
  marketView,
  sparkPath,
  swapQuoteVolume,
  toSwapPoint,
  withStats,
  type MarketRow,
  type SwapArgs,
} from "../src/market";

const CURVE = "0xA8b5D00bf8aeF1c792284f85150f757247dEf00D";
const BOT = "0x3D28BaB585a1b6e2b582Ab3507A0dA07a009F8D6" as Address;
const OWNER = "0xD4F1254C803662c46D9c21f80F4F3c15FF57e2c9" as Address;

// The real Noah Coin swaps on GIWA Sepolia (blocks 43411356 to 43414031).
const swap = (trader: Address, baseForQuote: boolean, amountIn: bigint, amountOut: bigint, fee: bigint, nextSqrtPrice: bigint): SwapArgs => ({
  trader,
  baseForQuote,
  amountIn,
  amountOut,
  fee,
  nextSqrtPrice,
});
const botBuy = swap(BOT, false, 10_000_000_000_000_000n, 332_175_496_573_575_975n, 150_000_000_000_000n, 3_867_883_299_756_168_141n);
const botSell = swap(BOT, true, 315_566_721_744_897_176n, 14_934_428_752_788_723n, 227_427_849_027_240n, 3_188_871_779_443_630_452n);
const finalBuy = swap(OWNER, false, 1_014_885_612_545_572_170n, 983_391_225_171_321_200n, 15_223_284_188_183_583n, 130_438_178_252_299_164_246n);

describe("swapQuoteVolume", () => {
  it("counts a buy's kept WETH, fee included, and leaves the refund out", () => {
    expect(swapQuoteVolume(botBuy)).toBe(10_000_000_000_000_000n);
    expect(swapQuoteVolume(finalBuy)).toBe(1_014_885_612_545_572_170n);
  });

  it("counts a sell's WETH out plus the fee taken from it", () => {
    expect(swapQuoteVolume(botSell)).toBe(14_934_428_752_788_723n + 227_427_849_027_240n);
  });
});

describe("dayStats", () => {
  const points = [
    toSwapPoint(CURVE, 43_414_031n, 0, finalBuy),
    toSwapPoint(CURVE, 43_411_356n, 3, botBuy),
    toSwapPoint(CURVE, 43_412_299n, 1, botSell),
  ];

  it("adds volume, counts trades and distinct traders", () => {
    const stats = dayStats(points, ANEWONEFUN_POLICY.startSqrtPrice, finalBuy.nextSqrtPrice, 9);
    expect(stats.volume).toBe(10_000_000_000_000_000n + 15_161_856_601_815_963n + 1_014_885_612_545_572_170n);
    expect(stats.trades).toBe(3);
    expect(stats.traders).toBe(2);
  });

  it("measures the change from the opening price, which spans 2500x on this policy", () => {
    const stats = dayStats(points, ANEWONEFUN_POLICY.startSqrtPrice, finalBuy.nextSqrtPrice, 9);
    const then = spotPriceScaled(ANEWONEFUN_POLICY.startSqrtPrice, 9);
    const now = spotPriceScaled(finalBuy.nextSqrtPrice, 9);
    expect(stats.changeBps).toBe(Number(((now - then) * 10_000n) / then));
    expect(stats.changeBps).toBeGreaterThan(24_000_000);
  });

  it("draws the sparkline in block order, from the opening price to now", () => {
    const stats = dayStats(points, ANEWONEFUN_POLICY.startSqrtPrice, finalBuy.nextSqrtPrice, 9);
    expect(stats.spark).toHaveLength(5);
    expect(stats.spark[1]).toBeCloseTo(Math.log10(Number(botBuy.nextSqrtPrice)));
    expect(stats.spark[2]).toBeCloseTo(Math.log10(Number(botSell.nextSqrtPrice)));
  });

  it("reports no change without an opening price, and zeros with no swaps", () => {
    expect(dayStats([], undefined, 5n, 9)).toMatchObject({ volume: 0n, trades: 0, traders: 0, changeBps: undefined });
    const start = ANEWONEFUN_POLICY.startSqrtPrice;
    expect(dayStats([], start, start, 9).changeBps).toBe(0);
  });
});

describe("sparkPath", () => {
  it("fits the series inside the box and draws a midline when flat", () => {
    const path = sparkPath([1, 3, 2], 100, 30);
    expect(path.startsWith("M2.0 28.0")).toBe(true);
    expect(path).toContain("L50.0 2.0");
    expect(sparkPath([4, 4], 100, 30)).toBe("M2.0 15.0 L98.0 15.0");
    expect(sparkPath([], 100, 30)).toBe("");
  });
});

const record = (curve: string, block: bigint): LaunchRecord => ({
  token: `0x${"1".repeat(39)}${curve.slice(-1)}` as Address,
  curve: curve as Address,
  creator: OWNER,
  configId: ANEWONEFUN_POLICY.configId,
  configHash: ANEWONEFUN_POLICY.configHash,
  metadataURI: "",
  block,
  tx: `0x${"0".repeat(64)}`,
});

const row = (curve: string, over: Partial<MarketRow> & { block?: bigint }): MarketRow => ({
  record: record(curve, over.block ?? 100n),
  name: "Token",
  symbol: "TKN",
  decimals: 9,
  totalSupply: 10n ** 18n,
  status: CURVE_STATUS.ACTIVE,
  sqrtPrice: ANEWONEFUN_POLICY.startSqrtPrice,
  progressBps: 0,
  canonicalPool: "0x0000000000000000000000000000000000000000",
  price: 1n,
  marketCap: 1n,
  sqrtThen: undefined,
  stats: { volume: 0n, trades: 0, traders: 0, changeBps: undefined, spark: [] },
  ...over,
});

describe("marketView", () => {
  const a = row("0x00000000000000000000000000000000000000aa", { name: "Alpha", symbol: "ALP", block: 10n, marketCap: 50n, progressBps: 9_000, stats: { volume: 5n, trades: 1, traders: 1, changeBps: 0, spark: [] } });
  const b = row("0x00000000000000000000000000000000000000bb", { name: "Beta", symbol: "BET", block: 30n, marketCap: 90n, progressBps: 2_000, stats: { volume: 9n, trades: 1, traders: 1, changeBps: 0, spark: [] } });
  const c = row("0x00000000000000000000000000000000000000cc", { name: "Noah Coin", symbol: "Noah", block: 20n, marketCap: 70n, status: CURVE_STATUS.MIGRATED, progressBps: 10_000 });
  const rows = [a, b, c];
  const names = (list: MarketRow[]) => list.map((r) => r.symbol);

  it("sorts each tab", () => {
    expect(names(marketView(rows, "trending", "", new Set()))).toEqual(["BET", "ALP", "Noah"]);
    expect(names(marketView(rows, "newest", "", new Set()))).toEqual(["BET", "Noah", "ALP"]);
    expect(names(marketView(rows, "mcap", "", new Set()))).toEqual(["BET", "Noah", "ALP"]);
    expect(names(marketView(rows, "graduating", "", new Set()))).toEqual(["ALP", "BET"]);
    expect(names(marketView(rows, "graduated", "", new Set()))).toEqual(["Noah"]);
  });

  it("keeps watched curves only on the watchlist tab", () => {
    expect(names(marketView(rows, "watchlist", "", new Set(["0x00000000000000000000000000000000000000aa"])))).toEqual(["ALP"]);
  });

  it("searches name, symbol and addresses, ignoring case", () => {
    expect(names(marketView(rows, "trending", "noah", new Set()))).toEqual(["Noah"]);
    expect(names(marketView(rows, "trending", " bet ", new Set()))).toEqual(["BET"]);
    expect(names(marketView(rows, "trending", "0x00000000000000000000000000000000000000CC", new Set()))).toEqual(["Noah"]);
    expect(marketView(rows, "trending", "zzz", new Set())).toEqual([]);
  });
});

describe("day window", () => {
  it("never starts before the policy existed", () => {
    expect(dayStart(ANEWONEFUN_POLICY.createdBlock + 10n)).toBe(ANEWONEFUN_POLICY.createdBlock);
    const head = ANEWONEFUN_POLICY.createdBlock + 2n * BLOCKS_PER_DAY;
    expect(dayStart(head)).toBe(head - BLOCKS_PER_DAY + 1n);
  });

  it("opens a young launch at the policy's start price and an older one at the price read then", () => {
    const head = ANEWONEFUN_POLICY.createdBlock + 2n * BLOCKS_PER_DAY;
    const young = row("0x00000000000000000000000000000000000000aa", { block: head - 10n });
    const old = row("0x00000000000000000000000000000000000000bb", { block: ANEWONEFUN_POLICY.createdBlock + 5n });
    const [y, o] = withStats([young, old], [], new Map([["0x00000000000000000000000000000000000000bb", 7n]]), head);
    expect(y?.sqrtThen).toBe(ANEWONEFUN_POLICY.startSqrtPrice);
    expect(o?.sqrtThen).toBe(7n);
  });
});

describe("age", () => {
  it("rounds down to the largest unit at one block per second", () => {
    expect(age(100n, 145n)).toBe("45s");
    expect(age(0n, 3_599n)).toBe("59m");
    expect(age(0n, 7_200n)).toBe("2h");
    expect(age(0n, 3n * 86_400n)).toBe("3d");
    expect(age(10n, 5n)).toBe("0s");
  });
});
