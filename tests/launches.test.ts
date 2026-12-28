import { describe, expect, it } from "vitest";
import { ANEWONEFUN_POLICY } from "../src/anewonefun";
import type { PublicClient } from "viem";
import { LAUNCH_HISTORY } from "../src/launch-history";
import { chunkRange, findPolicyLaunches, LOG_CHUNK, toLaunchRecords, type LaunchCreatedLog } from "../src/launches";

const TOKEN = "0x00000000000000000000000000000000000000a1" as const;
const CURVE = "0x00000000000000000000000000000000000000c1" as const;
const CREATOR = "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4" as const;
const TX = `0x${"11".repeat(32)}` as const;

const log = (over: Partial<LaunchCreatedLog["args"]> = {}, blockNumber: bigint | null = 100n): LaunchCreatedLog => ({
  args: {
    token: TOKEN,
    curve: CURVE,
    creator: CREATOR,
    configId: ANEWONEFUN_POLICY.configId,
    configHash: ANEWONEFUN_POLICY.configHash,
    protocolVersion: 4,
    metadataURI: "https://aggregator.walrus-testnet.walrus.space/v1/blobs/x",
    ...over,
  },
  blockNumber,
  transactionHash: TX,
});

describe("log windows", () => {
  it("never asks the RPC for more than 10,000 blocks at once", () => {
    const windows = chunkRange(43_409_543n, 43_409_543n + 50_000n);
    for (const [from, to] of windows) expect(to - from + 1n).toBeLessThanOrEqual(LOG_CHUNK);
    expect(LOG_CHUNK).toBeLessThanOrEqual(10_000n);
  });

  it("covers the range exactly, with no gap or overlap", () => {
    const windows = chunkRange(100n, 20_123n, 9_000n);
    expect(windows[0]?.[0]).toBe(100n);
    expect(windows.at(-1)?.[1]).toBe(20_123n);
    for (let i = 1; i < windows.length; i++) expect(windows[i]?.[0]).toBe((windows[i - 1]?.[1] ?? 0n) + 1n);
    expect(chunkRange(5n, 5n)).toEqual([[5n, 5n]]);
    expect(chunkRange(6n, 5n)).toEqual([]);
  });
});

describe("launch filter", () => {
  it("keeps launches on the exact JangiVillage policy", () => {
    const [record] = toLaunchRecords([log()]);
    expect(record).toMatchObject({ token: TOKEN, curve: CURVE, creator: CREATOR, configId: 177n, block: 100n, tx: TX });
  });

  it("drops other configs, lookalike hashes, other versions and pending logs", () => {
    expect(toLaunchRecords([log({ configId: 12n })])).toEqual([]);
    expect(toLaunchRecords([log({ configHash: `0x${"ab".repeat(32)}` })])).toEqual([]);
    expect(toLaunchRecords([log({ protocolVersion: 3 })])).toEqual([]);
    expect(toLaunchRecords([log({}, null)])).toEqual([]);
    expect(toLaunchRecords([log({ curve: undefined })])).toEqual([]);
  });

  it("matches the hash in any case and sorts newest first", () => {
    const records = toLaunchRecords([
      log({ configHash: ANEWONEFUN_POLICY.configHash.toUpperCase().replace("0X", "0x") as `0x${string}` }, 5n),
      log({ curve: "0x00000000000000000000000000000000000000c2" }, 9n),
    ]);
    expect(records.map((r) => r.block)).toEqual([9n, 5n]);
  });
});

describe("shipped launch history", () => {
  const client = (seen: Array<readonly [bigint, bigint]>, fail = false) =>
    ({
      getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        seen.push([fromBlock, toBlock]);
        if (fail) throw new Error("rpc down");
        return [];
      },
    }) as unknown as PublicClient;

  it("scans only blocks after the history and still lists what it holds", async () => {
    const seen: Array<readonly [bigint, bigint]> = [];
    const head = LAUNCH_HISTORY.scannedTo + 10_000n;
    const records = await findPolicyLaunches(client(seen), head);
    expect(seen).toEqual(chunkRange(LAUNCH_HISTORY.scannedTo + 1n, head));
    expect(records.map((r) => r.tx)).toEqual(LAUNCH_HISTORY.records.map((r) => r.tx));
  });

  it("holds only launches the policy filter accepts, inside the scanned range", () => {
    for (const r of LAUNCH_HISTORY.records) {
      expect(toLaunchRecords([{ args: { ...r, protocolVersion: 4 }, blockNumber: r.block, transactionHash: r.tx }])).toHaveLength(1);
      expect(r.block).toBeLessThanOrEqual(LAUNCH_HISTORY.scannedTo);
    }
  });

  it("fails instead of returning a partial list when a window cannot be read", async () => {
    await expect(findPolicyLaunches(client([], true), LAUNCH_HISTORY.scannedTo + 1n)).rejects.toThrow("rpc down");
  });
});
