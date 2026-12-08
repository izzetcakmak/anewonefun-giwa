import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AmmoraV4ConfigSnapshot } from "@ammora-protocol/sdk";
import { planOwnPolicy, TEMPLATE, type OwnPolicyInput } from "../src/author";

// Config #12 as read from the GIWA Sepolia registry; bigints are stored as "123n" strings.
const fixturePath = fileURLToPath(new URL("./fixtures/config-12.json", import.meta.url));
const template = JSON.parse(readFileSync(fixturePath, "utf8"), (_, value: unknown) =>
  typeof value === "string" && /^-?\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value,
) as AmmoraV4ConfigSnapshot;

const WALLET = "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4";
const INPUT: OwnPolicyInput = {
  configOwner: WALLET,
  partnerRecipient: WALLET,
  liquidityPartner: WALLET,
  leftoverReceiver: WALLET,
  saleSupply: 1_000_000_000_000_000_000n, // 1,000,000,000 tokens at 9 decimals
  quoteThreshold: 100_000_000_000_000_000n, // 0.1 WETH
};

describe("AnewOneFun policy authoring", () => {
  it("uses the pinned template fixture", () => {
    expect(template.configId).toBe(TEMPLATE.configId);
    expect(template.configHash).toBe(TEMPLATE.configHash);
    expect(template.enabled).toBe(true);
  });

  it("reproduces the official CLI preview byte for byte (same reviewHash)", () => {
    // From: npm run launch:team-config -- preview <same roles> 1000000000000000000 100000000000000000
    const plan = planOwnPolicy(template, INPUT);
    expect(plan.reviewHash).toBe("0xc2f4b021ff9d8d4c6bfe6007a5516b5f5829542e5069abccb58181419fef5119");
    expect(plan.transaction.to).toBe(TEMPLATE.registry);
    expect(plan.transaction.value).toBe(0n);
  });

  it("reserves the graduation inventory instead of leaving it at zero", () => {
    const plan = planOwnPolicy(template, INPUT);
    expect(plan.config.migrationBaseThreshold).toBe(125_000_000_002_464_429n);
    expect(plan.economics.grossMigrationBaseRaw).toBe(plan.config.migrationBaseThreshold);
    expect(plan.config.totalSupply).toBe(INPUT.saleSupply + plan.economics.grossMigrationBaseRaw + plan.economics.lockedBaseRaw);
    expect(plan.budget).toEqual({ ok: true });
  });

  it("sets every role to the selected wallet and keeps the template's fees", () => {
    const plan = planOwnPolicy(template, INPUT);
    expect(plan.config.partnerRecipient).toBe(WALLET);
    expect(plan.config.leftoverReceiver).toBe(WALLET);
    expect(plan.config.liquidityDistribution.partner).toBe(WALLET);
    expect(plan.config.cliffFeeBps).toBe(template.config.cliffFeeBps);
    expect(plan.config.creatorShareOfNonProtocolBps).toBe(template.config.creatorShareOfNonProtocolBps);
  });

  it("refuses a template with a different hash", () => {
    const tampered = { ...template, configHash: "0x" + "11".repeat(32) } as AmmoraV4ConfigSnapshot;
    expect(() => planOwnPolicy(tampered, INPUT)).toThrow(/template must be Config #12/);
  });

  it("refuses the blocked Config #6 identity outright", () => {
    const six = {
      ...template,
      configId: 6n,
      configHash: "0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667",
    } as AmmoraV4ConfigSnapshot;
    expect(() => planOwnPolicy(six, INPUT)).toThrow(/blocked/);
  });

  it("refuses a disabled template and zero or invalid roles", () => {
    expect(() => planOwnPolicy({ ...template, enabled: false } as AmmoraV4ConfigSnapshot, INPUT)).toThrow(/disabled/);
    expect(() => planOwnPolicy(template, { ...INPUT, partnerRecipient: "0x0000000000000000000000000000000000000000" })).toThrow(/partnerRecipient/);
    expect(() => planOwnPolicy(template, { ...INPUT, configOwner: "not-an-address" })).toThrow(/configOwner/);
  });

  it("refuses an infeasible curve where the threshold is below the starting price", () => {
    expect(() => planOwnPolicy(template, { ...INPUT, quoteThreshold: 1n })).toThrow();
  });
});
