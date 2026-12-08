/**
 * Launches made on the AnewOneFun policy, found from the factory's LaunchCreated events.
 *
 * The factory is permissionless, so the event's config id AND hash must both match before a
 * launch is listed. Scans are chunked for the public RPC and cached per browser, so a return visit
 * only reads blocks it has not seen.
 */
import type { Address, Hex, PublicClient } from "viem";
import { ammoraLaunchFactoryV4Abi } from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY } from "./anewonefun";
import { launch } from "./chain";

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

/** Keep only complete V4 events for the exact AnewOneFun policy. Newest first. */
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

const CHUNK = 20_000n;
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

async function scan(client: PublicClient, fromBlock: bigint, toBlock: bigint, curve?: Address): Promise<LaunchRecord[]> {
  const found: LaunchRecord[] = [];
  for (let start = fromBlock; start <= toBlock; start += CHUNK) {
    const end = start + CHUNK - 1n < toBlock ? start + CHUNK - 1n : toBlock;
    const logs = await client.getContractEvents({
      address: launch.factory,
      abi: ammoraLaunchFactoryV4Abi,
      eventName: "LaunchCreated",
      ...(curve ? { args: { curve } } : {}),
      fromBlock: start,
      toBlock: end,
    });
    found.push(...toLaunchRecords(logs as unknown as LaunchCreatedLog[]));
  }
  return found;
}

/** Every AnewOneFun launch up to `toBlock`, newest first. */
export async function findPolicyLaunches(client: PublicClient, toBlock: bigint): Promise<LaunchRecord[]> {
  const cache = loadCache();
  const from = cache && cache.scannedTo >= ANEWONEFUN_POLICY.createdBlock ? cache.scannedTo + 1n : ANEWONEFUN_POLICY.createdBlock;
  const fresh = from <= toBlock ? await scan(client, from, toBlock) : [];
  const byCurve = new Map<string, LaunchRecord>();
  for (const record of [...fresh, ...(cache?.records ?? [])]) byCurve.set(record.curve.toLowerCase(), record);
  const records = toLaunchRecords(
    [...byCurve.values()].map((r) => ({ args: { ...r, protocolVersion: 4 }, blockNumber: r.block, transactionHash: r.tx })),
  );
  saveCache(toBlock > (cache?.scannedTo ?? 0n) ? toBlock : (cache?.scannedTo ?? toBlock), records);
  return records;
}

/** The creation event for one curve, if it was launched on the AnewOneFun policy. */
export async function findLaunch(client: PublicClient, curve: Address, toBlock: bigint): Promise<LaunchRecord | undefined> {
  const cached = loadCache()?.records.find((r) => same(r.curve, curve));
  if (cached) return cached;
  const [record] = await scan(client, ANEWONEFUN_POLICY.createdBlock, toBlock, curve);
  return record;
}
