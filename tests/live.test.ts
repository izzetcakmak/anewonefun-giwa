import { describe, expect, it } from "vitest";
import { getAmmoraV4ConfigAtBlock, getAmmoraV4NextConfigId } from "@ammora-protocol/sdk";
import { launch, reader, readBlockNumber } from "../src/chain";
import { loadConfigs, toRow } from "../src/configs";

/**
 * Reads the real GIWA Sepolia registry. Off by default so the normal test run stays offline:
 *
 *   LIVE=1 npm test
 *
 * The public RPC is paced to one call per 600 ms, so this takes a minute or two.
 */
describe.skipIf(!process.env.LIVE)("live GIWA Sepolia reads", () => {
  it("reads Config #6 directly and keeps it blocked", async () => {
    const client = await reader();
    const block = await readBlockNumber(client);
    const entry = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, 6n, block);
    const row = toRow(entry);

    // The published affected identity must match what the chain actually holds.
    expect(row.hash.toLowerCase()).toBe("0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667");
    expect(row.verdict.status).toBe("blocked");
  }, 120_000);

  it("offers nothing for real creation until a policy has been qualified", async () => {
    const client = await reader();
    const block = await readBlockNumber(client);
    const next = await getAmmoraV4NextConfigId(client, launch.configRegistry, block);
    expect(next).toBeGreaterThan(1n);

    const { rows } = await loadConfigs(client, 3);
    expect(rows.length).toBe(3);
    expect(rows.filter((row) => row.verdict.status === "qualified")).toHaveLength(0);
  }, 180_000);
});
