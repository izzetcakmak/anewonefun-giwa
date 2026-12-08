import { describe, expect, it } from "vitest";
import { ANEWONEFUN_POLICY } from "../src/anewonefun";
import { toLaunchRecords, type LaunchCreatedLog } from "../src/launches";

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

describe("launch filter", () => {
  it("keeps launches on the exact AnewOneFun policy", () => {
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
