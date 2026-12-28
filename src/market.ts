/**
 * The market: every launch on the Jangivillage policy with its price, progress and last-day activity.
 *
 * Everything here is for display. Trading always goes through the token page, which proves the
 * curve again at a confirmed block before anything is signed. The launch list comes from the
 * factory's own LaunchCreated events (exact policy id and hash); the curve and token fields of every
 * launch are read in one Multicall3 call; activity comes from the curves' Swap events.
 */
import { erc20Abi, type Address, type ContractFunctionParameters, type PublicClient } from "viem";
import { ammoraLaunchPoolV4Abi } from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY } from "./anewonefun";
import { CURVE_STATUS, migrationProgressBps, spotPriceScaled } from "./curve";
import { chunkRange, type LaunchRecord } from "./launches";

/** Multicall3, predeployed on OP Stack chains including GIWA Sepolia. */
export const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** GIWA Sepolia makes one block per second, so a day is 86,400 blocks. */
export const BLOCKS_PER_DAY = 86_400n;

const lower = (value: string): string => value.toLowerCase();

// ---- swaps --------------------------------------------------------------------------------------

export interface SwapPoint {
  readonly curve: string;
  readonly block: bigint;
  readonly logIndex: number;
  readonly trader: string;
  readonly side: "buy" | "sell";
  /** WETH that changed hands, fee included. */
  readonly quote: bigint;
  /** The curve's sqrt price right after this swap. */
  readonly sqrtPrice: bigint;
}

export interface SwapArgs {
  readonly trader: Address;
  readonly baseForQuote: boolean;
  readonly amountIn: bigint;
  readonly amountOut: bigint;
  readonly fee: bigint;
  readonly nextSqrtPrice: bigint;
}

/**
 * WETH volume of one swap. A buy's amountIn is the WETH the curve kept, fee included (any refund
 * is reported apart as amountLeft). A sell pays the fee out of the WETH, so the gross is out + fee.
 */
export function swapQuoteVolume(args: Pick<SwapArgs, "baseForQuote" | "amountIn" | "amountOut" | "fee">): bigint {
  return args.baseForQuote ? args.amountOut + args.fee : args.amountIn;
}

export function toSwapPoint(curve: string, block: bigint, logIndex: number, args: SwapArgs): SwapPoint {
  return {
    curve: lower(curve),
    block,
    logIndex,
    trader: lower(args.trader),
    side: args.baseForQuote ? "sell" : "buy",
    quote: swapQuoteVolume(args),
    sqrtPrice: args.nextSqrtPrice,
  };
}

const byOrder = (a: SwapPoint, b: SwapPoint): number =>
  a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1;

export interface DayStats {
  /** WETH traded in the window, fees included. */
  readonly volume: bigint;
  readonly trades: number;
  /** Distinct wallets that traded in the window. */
  readonly traders: number;
  /** Price change across the window in basis points, or undefined when there is no start price. */
  readonly changeBps: number | undefined;
  /** log10 of the sqrt price through the window, oldest first: the sparkline's shape. */
  readonly spark: readonly number[];
}

/**
 * One curve's activity over the window. `sqrtThen` is the price when the window opened (or at
 * launch, for a younger curve); `sqrtNow` is the price at the window's end.
 */
export function dayStats(points: readonly SwapPoint[], sqrtThen: bigint | undefined, sqrtNow: bigint, baseDecimals: number): DayStats {
  const ordered = [...points].sort(byOrder);
  let volume = 0n;
  const traders = new Set<string>();
  for (const point of ordered) {
    volume += point.quote;
    traders.add(point.trader);
  }
  let changeBps: number | undefined;
  if (sqrtThen !== undefined && sqrtThen > 0n) {
    const then = spotPriceScaled(sqrtThen, baseDecimals);
    const now = spotPriceScaled(sqrtNow, baseDecimals);
    changeBps = then === 0n ? undefined : Number(((now - then) * 10_000n) / then);
  }
  const series = [sqrtThen ?? ordered[0]?.sqrtPrice ?? sqrtNow, ...ordered.map((p) => p.sqrtPrice), sqrtNow];
  return {
    volume,
    trades: ordered.length,
    traders: traders.size,
    changeBps,
    spark: series.map((sqrt) => Math.log10(Number(sqrt > 0n ? sqrt : 1n))),
  };
}

/** An SVG path for a sparkline in a `width` × `height` box. A flat series draws a midline. */
export function sparkPath(values: readonly number[], width: number, height: number): string {
  if (values.length === 0) return "";
  const series = values.length === 1 ? [values[0] as number, values[0] as number] : values;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min;
  const pad = 2;
  const step = (width - pad * 2) / (series.length - 1);
  return series
    .map((value, i) => {
      const x = pad + i * step;
      const y = span === 0 ? height / 2 : pad + (1 - (value - min) / span) * (height - pad * 2);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

// ---- rows ---------------------------------------------------------------------------------------

export interface MarketRow {
  readonly record: LaunchRecord;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly totalSupply: bigint;
  readonly status: number;
  readonly sqrtPrice: bigint;
  readonly progressBps: number;
  readonly canonicalPool: Address;
  /** WETH per whole token, scaled by 1e18 (format with 18 + 18 decimals). */
  readonly price: bigint;
  /** price × total supply, same scale as price. */
  readonly marketCap: bigint;
  /** The price when the day window opened: read at that block, or the launch price if younger. */
  readonly sqrtThen: bigint | undefined;
  readonly stats: DayStats;
}

export const marketCapOf = (price: bigint, totalSupply: bigint, decimals: number): bigint =>
  (price * totalSupply) / 10n ** BigInt(decimals);

const CURVE_FIELDS = ["configId", "baseToken", "status", "sqrtPrice", "quoteReserve", "migrationQuoteThreshold", "canonicalPool"] as const;
const TOKEN_FIELDS = ["name", "symbol", "decimals", "totalSupply"] as const;

type Snapshot = Omit<MarketRow, "sqrtThen" | "stats">;

async function multicall(client: PublicClient, calls: ContractFunctionParameters[], blockNumber: bigint) {
  return client.multicall({ contracts: calls, allowFailure: true, multicallAddress: MULTICALL3, blockNumber, batchSize: 16_384 });
}

/**
 * Curve and token fields for every launch at `block`, in one call. A launch whose reads fail, or
 * whose curve does not report this policy and the launch's own token, is left out.
 */
export async function readSnapshots(client: PublicClient, records: readonly LaunchRecord[], block: bigint): Promise<Snapshot[]> {
  if (records.length === 0) return [];
  const calls: ContractFunctionParameters[] = records.flatMap((record) => [
    ...CURVE_FIELDS.map((functionName) => ({ address: record.curve, abi: ammoraLaunchPoolV4Abi, functionName })),
    ...TOKEN_FIELDS.map((functionName) => ({ address: record.token, abi: erc20Abi, functionName })),
  ]);
  const results = await multicall(client, calls, block);
  const width = CURVE_FIELDS.length + TOKEN_FIELDS.length;
  const rows: Snapshot[] = [];
  records.forEach((record, i) => {
    const slice = results.slice(i * width, (i + 1) * width);
    if (slice.some((r) => r.status !== "success")) return;
    const [configId, baseToken, status, sqrtPrice, quoteReserve, threshold, canonicalPool, name, symbol, decimals, totalSupply] = slice.map(
      (r) => r.result,
    ) as [bigint, Address, number, bigint, bigint, bigint, Address, string, string, number, bigint];
    if (configId !== ANEWONEFUN_POLICY.configId || lower(baseToken) !== lower(record.token)) return;
    const price = spotPriceScaled(sqrtPrice, Number(decimals));
    rows.push({
      record,
      name,
      symbol,
      decimals: Number(decimals),
      totalSupply,
      status: Number(status),
      sqrtPrice,
      progressBps: migrationProgressBps({ status: Number(status), quoteReserve, migrationQuoteThreshold: threshold, sqrtPrice }),
      canonicalPool,
      price,
      marketCap: marketCapOf(price, totalSupply, Number(decimals)),
    });
  });
  return rows;
}

/** Each curve's sqrt price at `block`, for the curves that existed then. Missing reads are skipped. */
export async function readSqrtPricesAt(client: PublicClient, curves: readonly Address[], block: bigint): Promise<Map<string, bigint>> {
  const prices = new Map<string, bigint>();
  if (curves.length === 0) return prices;
  const calls = curves.map((curve) => ({ address: curve, abi: ammoraLaunchPoolV4Abi, functionName: "sqrtPrice" as const }));
  const results = await multicall(client, calls, block);
  results.forEach((result, i) => {
    const curve = curves[i];
    if (curve && result.status === "success") prices.set(lower(curve), result.result as bigint);
  });
  return prices;
}

// ---- swap scan with a per-browser cache ----------------------------------------------------------

const SWAP_CACHE = "anewonefun.swaps.v1";

interface SwapCache {
  readonly scannedTo: string;
  readonly curves: readonly string[];
  readonly points: ReadonlyArray<{ c: string; b: string; i: number; t: string; s: "buy" | "sell"; q: string; p: string }>;
}

function loadSwapCache(): { scannedTo: bigint; curves: Set<string>; points: SwapPoint[] } | undefined {
  try {
    const raw = localStorage.getItem(SWAP_CACHE);
    if (!raw) return undefined;
    const cache = JSON.parse(raw) as SwapCache;
    return {
      scannedTo: BigInt(cache.scannedTo),
      curves: new Set(cache.curves),
      points: cache.points.map((p) => ({ curve: p.c, block: BigInt(p.b), logIndex: p.i, trader: p.t, side: p.s, quote: BigInt(p.q), sqrtPrice: BigInt(p.p) })),
    };
  } catch {
    return undefined;
  }
}

function saveSwapCache(scannedTo: bigint, curves: readonly string[], points: readonly SwapPoint[]): void {
  try {
    const cache: SwapCache = {
      scannedTo: scannedTo.toString(),
      curves,
      points: points.map((p) => ({ c: p.curve, b: p.block.toString(), i: p.logIndex, t: p.trader, s: p.side, q: p.quote.toString(), p: p.sqrtPrice.toString() })),
    };
    localStorage.setItem(SWAP_CACHE, JSON.stringify(cache));
  } catch {
    /* storage full or blocked: the next visit scans the day again */
  }
}

/** The first block of the day window that ends at `head`. */
export const dayStart = (head: bigint): bigint => {
  const start = head - BLOCKS_PER_DAY + 1n;
  return start > ANEWONEFUN_POLICY.createdBlock ? start : ANEWONEFUN_POLICY.createdBlock;
};

/**
 * Swaps on these curves in the day ending at `head`. A return visit scans only new blocks; a curve
 * the cache has not seen makes it scan the whole day again, so no launch is missing swaps.
 */
export async function recentSwaps(client: PublicClient, curves: readonly Address[], head: bigint): Promise<SwapPoint[]> {
  if (curves.length === 0) return [];
  const from = dayStart(head);
  const wanted = curves.map(lower);
  const cache = loadSwapCache();
  const reusable = cache !== undefined && wanted.every((c) => cache.curves.has(c)) && cache.scannedTo >= from - 1n;
  const kept = reusable ? cache.points : [];
  const scanFrom = reusable ? cache.scannedTo + 1n : from;
  const found: SwapPoint[] = [];
  for (const [start, end] of scanFrom <= head ? chunkRange(scanFrom, head) : []) {
    const logs = await client.getContractEvents({ address: [...curves], abi: ammoraLaunchPoolV4Abi, eventName: "Swap", fromBlock: start, toBlock: end });
    for (const log of logs) {
      if (log.blockNumber === null || log.logIndex === null) continue;
      found.push(toSwapPoint(log.address, log.blockNumber, log.logIndex, log.args as SwapArgs));
    }
  }
  const unique = new Map<string, SwapPoint>();
  for (const point of [...kept, ...found]) {
    if (point.block >= from) unique.set(`${point.block}:${point.logIndex}`, point);
  }
  const points = [...unique.values()].sort(byOrder);
  // A lagging RPC replica can report a head below what the cache already covers. Keep the newer
  // swaps in the cache (they were scanned) and only hide them from this answer.
  const scannedTo = reusable && cache.scannedTo > head ? cache.scannedTo : head;
  saveSwapCache(scannedTo, wanted, points);
  return points.filter((point) => point.block <= head);
}

/** Join snapshots with the day's swaps and the price the day opened at. */
export function withStats(snapshots: readonly Snapshot[], swaps: readonly SwapPoint[], pricesThen: ReadonlyMap<string, bigint>, head: bigint): MarketRow[] {
  const windowStart = dayStart(head);
  return snapshots.map((row) => {
    const curve = lower(row.record.curve);
    // A launch younger than the window opened at the policy's start price.
    const sqrtThen = row.record.block >= windowStart ? ANEWONEFUN_POLICY.startSqrtPrice : pricesThen.get(curve);
    const mine = swaps.filter((p) => p.curve === curve);
    return { ...row, sqrtThen, stats: dayStats(mine, sqrtThen, row.sqrtPrice, row.decimals) };
  });
}

// ---- views --------------------------------------------------------------------------------------

export type MarketSort = "trending" | "newest" | "mcap" | "graduating" | "graduated" | "watchlist";

const desc = (a: bigint, b: bigint): number => (a === b ? 0 : a > b ? -1 : 1);

/** Rows for one tab, filtered by a search over name, symbol, token and curve address. */
export function marketView(rows: readonly MarketRow[], sort: MarketSort, query: string, watch: ReadonlySet<string>): MarketRow[] {
  const q = query.trim().toLowerCase();
  const matches = (row: MarketRow): boolean =>
    q === "" ||
    row.name.toLowerCase().includes(q) ||
    row.symbol.toLowerCase().includes(q) ||
    lower(row.record.token).includes(q) ||
    lower(row.record.curve).includes(q);
  const newest = (a: MarketRow, b: MarketRow): number => desc(a.record.block, b.record.block);
  const trending = (a: MarketRow, b: MarketRow): number => desc(a.stats.volume, b.stats.volume) || desc(a.marketCap, b.marketCap) || newest(a, b);
  const list = rows.filter(matches);
  switch (sort) {
    case "newest":
      return list.sort(newest);
    case "mcap":
      return list.sort((a, b) => desc(a.marketCap, b.marketCap) || newest(a, b));
    case "graduating":
      return list.filter((r) => r.status !== CURVE_STATUS.MIGRATED).sort((a, b) => b.progressBps - a.progressBps || trending(a, b));
    case "graduated":
      return list.filter((r) => r.status === CURVE_STATUS.MIGRATED).sort(newest);
    case "watchlist":
      return list.filter((r) => watch.has(lower(r.record.curve))).sort(trending);
    default:
      return list.sort(trending);
  }
}

// ---- watchlist -----------------------------------------------------------------------------------

const WATCH_KEY = "anewonefun.watchlist.v1";

export function loadWatchlist(): Set<string> {
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string" && /^0x[0-9a-f]{40}$/.test(x)) : []);
  } catch {
    return new Set();
  }
}

export function saveWatchlist(watch: ReadonlySet<string>): void {
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify([...watch]));
  } catch {
    /* storage blocked: the star lasts for this visit only */
  }
}

/** "3m", "5h", "12d": how long ago a block was, at one block per second. */
export function age(block: bigint, head: bigint): string {
  const seconds = Number(head > block ? head - block : 0n);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}
