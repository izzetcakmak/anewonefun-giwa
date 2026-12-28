/**
 * Launches made on the JangiVillage policy, found from the factory's LaunchCreated events.
 *
 * The factory is permissionless, so the event's config id AND hash must both match before a
 * launch is listed. Scans are chunked for the public RPC and start after the history shipped in
 * launch-history.ts or this browser's cache, whichever reaches further.
 */
import type { Address, Hex, PublicClient } from "viem";
import { ammoraLaunchFactoryV4Abi } from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY } from "./anewonefun";
import { launch } from "./chain";
import { LAUNCH_HISTORY } from "./launch-history";

export interface LaunchRecord {
  readonly token: Address;
  readonly curve: Address;
  readonly creator: Address;
  readonly configId: bigint;
  readonly configHash: Hex;
  readonly metadataURI: string;
  readonly block: bigint;
  readonly tx: Hex;
}

export interface LaunchCreatedLog {
  readonly args: {
    readonly token?: Address;
    readonly curve?: Address;
    readonly creator?: Address;
    readonly configId?: bigint;
    readonly configHash?: Hex;
    readonly protocolVersion?: number;
    readonly metadataURI?: string;
  };
  readonly blockNumber: bigint | null;
  readonly transactionHash: Hex | null;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Keep only complete V4 events for the exact JangiVillage policy. Newest first. */
export function toLaunchRecords(logs: readonly LaunchCreatedLog[]): LaunchRecord[] {
  const records: LaunchRecord[] = [];
  for (const { args, blockNumber, transactionHash } of logs) {
    if (!args.token || !args.curve || !args.creator || args.configId === undefined || !args.configHash) continue;
    if (blockNumber === null || transactionHash === null) continue;
    if (args.protocolVersion !== 4) continue;
    if (args.configId !== ANEWONEFUN_POLICY.configId || !same(args.configHash, ANEWONEFUN_POLICY.configHash)) continue;
    records.push({
      token: args.token,
      curve: args.curve,
      creator: args.creator,
      configId: args.configId,
      configHash: args.configHash,
      metadataURI: args.metadataURI ?? "",
      block: blockNumber,
      tx: transactionHash,
    });
  }
  return records.sort((a, b) => (a.block === b.block ? 0 : a.block > b.block ? -1 : 1));
}

/** The public GIWA Sepolia RPC refuses eth_getLogs over 10,000 blocks; stay well inside it. */
export const LOG_CHUNK = 9_000n;
const CHUNK = LOG_CHUNK;
const CACHE_KEY = "anewonefun.launchScan.v1";

interface ScanCache {
  readonly scannedTo: string;
  readonly records: ReadonlyArray<Omit<LaunchRecord, "configId" | "block"> & { configId: string; block: string }>;
}

function loadCache(): { scannedTo: bigint; records: LaunchRecord[] } | undefined {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return undefined;
    const cache = JSON.parse(raw) as ScanCache;
    return {
      scannedTo: BigInt(cache.scannedTo),
      records: cache.records.map((r) => ({ ...r, configId: BigInt(r.configId), block: BigInt(r.block) })),
    };
  } catch {
    return undefined;
  }
}

function saveCache(scannedTo: bigint, records: readonly LaunchRecord[]): void {
  try {
    const cache: ScanCache = {
      scannedTo: scannedTo.toString(),
      records: records.map((r) => ({ ...r, configId: r.configId.toString(), block: r.block.toString() })),
    };
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* storage full or blocked: the next visit just scans again */
  }
}

/** Inclusive [from, to] windows of at most `size` blocks. */
export function chunkRange(fromBlock: bigint, toBlock: bigint, size: bigint = CHUNK): Array<readonly [bigint, bigint]> {
  const windows: Array<readonly [bigint, bigint]> = [];
  for (let start = fromBlock; start <= toBlock; start += size) {
    windows.push([start, start + size - 1n < toBlock ? start + size - 1n : toBlock]);
  }
  return windows;
}

/**
 * Read every window or fail: one lost window rejects the whole scan, so a partial list is never
 * cached as complete. The client's paced transport caps how many windows are in flight.
 */
export async function scanLaunches(client: PublicClient, fromBlock: bigint, toBlock: bigint): Promise<LaunchRecord[]> {
  const windows = await Promise.all(
    chunkRange(fromBlock, toBlock).map(([start, end]) =>
      client.getContractEvents({
        address: launch.factory,
        abi: ammoraLaunchFactoryV4Abi,
        eventName: "LaunchCreated",
        fromBlock: start,
        toBlock: end,
      }),
    ),
  );
  return toLaunchRecords(windows.flat() as unknown as LaunchCreatedLog[]);
}

/** Every JangiVillage launch up to `toBlock`, newest first. */
export async function findPolicyLaunches(client: PublicClient, toBlock: bigint): Promise<LaunchRecord[]> {
  const cache = loadCache();
  const covered = cache && cache.scannedTo > LAUNCH_HISTORY.scannedTo ? cache.scannedTo : LAUNCH_HISTORY.scannedTo;
  const fresh = covered < toBlock ? await scanLaunches(client, covered + 1n, toBlock) : [];
  const byCurve = new Map<string, LaunchRecord>();
  for (const record of [...fresh, ...(cache?.records ?? []), ...LAUNCH_HISTORY.records]) byCurve.set(record.curve.toLowerCase(), record);
  const records = toLaunchRecords(
    [...byCurve.values()].map((r) => ({ args: { ...r, protocolVersion: 4 }, blockNumber: r.block, transactionHash: r.tx })),
  );
  saveCache(toBlock > covered ? toBlock : covered, records);
  return records;
}
