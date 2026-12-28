import { describe, expect, it } from "vitest";
import { buildCreateAmmoraV4Config, getAmmoraV4ConfigAtBlock, parseAmmoraV4ConfigCreatedReceipt } from "@ammora-protocol/sdk";
import { launch, reader, readBlockNumber } from "../src/chain";
import { planOwnPolicy, TEMPLATE } from "../src/author";
import { ANEWONEFUN_POLICY, POLICY_DEFAULTS, REVENUE_WALLET } from "../src/anewonefun";

/**
 * Checks JangiVillage's policy on the real registry against what our planner would have sent.
 *
 *   LIVE=1 npx vitest run tests/live-policy.test.ts
 */
describe.skipIf(!process.env.LIVE)("JangiVillage policy on GIWA Sepolia", () => {
  it("is stored exactly as planned, byte for byte", async () => {
    const client = await reader();
    const block = await readBlockNumber(client);
    const template = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, TEMPLATE.configId, block);
    const stored = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, ANEWONEFUN_POLICY.configId, block);

    expect(stored.enabled).toBe(true);
    expect(stored.configHash).toBe(ANEWONEFUN_POLICY.configHash);
    expect(stored.identity.owner).toBe(ANEWONEFUN_POLICY.owner);

    const plan = planOwnPolicy(template, {
      configOwner: ANEWONEFUN_POLICY.owner,
      partnerRecipient: REVENUE_WALLET,
      liquidityPartner: REVENUE_WALLET,
      leftoverReceiver: REVENUE_WALLET,
      saleSupply: 1_000_000_000_000_000_000n,
      quoteThreshold: 1_000_000_000_000_000_000n,
      fees: { cliffFeeBps: POLICY_DEFAULTS.cliffFeeBps, creatorShareOfNonProtocolBps: POLICY_DEFAULTS.creatorShareOfNonProtocolBps },
    });
    // Re-encode what the chain holds and compare it with the planned calldata.
    expect(buildCreateAmmoraV4Config(stored.config, stored.segments, stored.identity.owner).data).toBe(plan.transaction.data);

    const receipt = await client.getTransactionReceipt({ hash: ANEWONEFUN_POLICY.createdTx });
    expect(receipt.status).toBe("success");
    const created = parseAmmoraV4ConfigCreatedReceipt(receipt, launch.configRegistry);
    expect(created.configId).toBe(ANEWONEFUN_POLICY.configId);
    expect(created.configHash).toBe(ANEWONEFUN_POLICY.configHash);
  }, 240_000);
});
