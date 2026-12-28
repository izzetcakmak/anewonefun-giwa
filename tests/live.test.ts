import { describe, expect, it } from "vitest";
import { getAmmoraV4ConfigAtBlock, getAmmoraV4NextConfigId } from "@ammora-protocol/sdk";
import { launch, reader, readBlockNumber } from "../src/chain";
import { loadConfigs, toRow } from "../src/configs";
import { planOwnPolicy, TEMPLATE } from "../src/author";
import { POLICY_DEFAULTS, REVENUE_WALLET } from "../src/anewonefun";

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

  it("simulates creating Jangivillage's own policy as the test wallet (no key, eth_call only)", async () => {
    const client = await reader();
    const block = await readBlockNumber(client);
    const template = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, TEMPLATE.configId, block);
    const wallet = "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4";
    const plan = planOwnPolicy(template, {
      configOwner: wallet,
      partnerRecipient: wallet,
      liquidityPartner: wallet,
      leftoverReceiver: wallet,
      saleSupply: 1_000_000_000_000_000_000n,
      quoteThreshold: 100_000_000_000_000_000n,
    });
    // Same bytes as the official CLI preview, now against the live template.
    expect(plan.reviewHash).toBe("0xc2f4b021ff9d8d4c6bfe6007a5516b5f5829542e5069abccb58181419fef5119");
    // Throws if the registry would revert for this caller.
    await client.call({ account: wallet, to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value });
  }, 180_000);

  it("simulates the chosen Jangivillage policy (1.5% fee, creator 70%, 1 WETH, revenue wallet)", async () => {
    const client = await reader();
    const block = await readBlockNumber(client);
    const template = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, TEMPLATE.configId, block);
    const owner = "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4";
    const plan = planOwnPolicy(template, {
      configOwner: owner,
      partnerRecipient: REVENUE_WALLET,
      liquidityPartner: REVENUE_WALLET,
      leftoverReceiver: REVENUE_WALLET,
      saleSupply: 1_000_000_000_000_000_000n,
      quoteThreshold: 1_000_000_000_000_000_000n,
      fees: { cliffFeeBps: POLICY_DEFAULTS.cliffFeeBps, creatorShareOfNonProtocolBps: POLICY_DEFAULTS.creatorShareOfNonProtocolBps },
    });
    expect(plan.reviewHash).toBe("0x02812509a5b2cf9fc54754444ece030d04e869673a08d08a8750e63527b5961c");
    await client.call({ account: owner, to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value });
  }, 180_000);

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
