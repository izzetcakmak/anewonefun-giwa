/**
 * Read the market from GIWA Sepolia: LIVE=1 npx vitest run tests/live-market.test.ts
 */
import { describe, expect, it } from "vitest";
import { reader, readBlockNumber } from "../src/chain";
import { CURVE_STATUS } from "../src/curve";
import { findPolicyLaunches } from "../src/launches";
import { dayStart, readSnapshots, readSqrtPricesAt, recentSwaps, withStats } from "../src/market";

describe.skipIf(!process.env.LIVE)("live market", () => {
  it("reads every launch in one multicall and the day's swaps", { timeout: 600_000 }, async () => {
    const client = await reader();
    const head = await readBlockNumber(client);
    const launches = await findPolicyLaunches(client, head);
    expect(launches.length).toBeGreaterThan(0);
    const snapshots = await readSnapshots(client, launches, head);
    expect(snapshots).toHaveLength(launches.length);
    const older = launches.filter((l) => l.block < dayStart(head)).map((l) => l.curve);
    const then = await readSqrtPricesAt(client, older, dayStart(head) - 1n);
    const swaps = await recentSwaps(client, launches.map((l) => l.curve), head);
    const rows = withStats(snapshots, swaps, then, head);
    const noah = rows.find((r) => r.record.curve.toLowerCase() === "0xa8b5d00bf8aef1c792284f85150f757247def00d");
    expect(noah?.status).toBe(CURVE_STATUS.MIGRATED);
    expect(noah?.symbol).toBe("Noah");
    for (const r of rows) console.log(r.symbol, r.status, r.progressBps, r.stats.trades, r.stats.volume, r.stats.changeBps);
  });
});
