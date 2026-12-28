import { describe, expect, it } from "vitest";
import { ANEWONEFUN_POLICY, TEST_WALLET } from "../src/anewonefun";
import { launch } from "../src/chain";
import type { ConfigRow } from "../src/configs";
import { planLaunch, validateInput, type LaunchInput } from "../src/launch";
import type { PolicyVerdict } from "../src/policy";

const GOOD: LaunchInput = { name: "Noah Coin", symbol: "NOAH", metadataURI: "ipfs://bafy-example" };

function row(over: Partial<ConfigRow> & { verdict: PolicyVerdict }): ConfigRow {
  return {
    id: 10n,
    hash: "0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293",
    enabled: true,
    owner: "0x13cD27a6E337097dB858C9C4FA472FbAd2F2c637",
    segments: 1,
    totalSupply: 1_000_000_000_000_000_000n,
    tokenDecimals: 9,
    poolCreationFee: 1_000_000_000_000_000n,
    migrationQuoteThreshold: 50_000_000_000_000_000n,
    migrationBaseThreshold: 0n,
    cliffFeeBps: 100,
    migrationMode: 0,
    identity: {
      chainId: 91342,
      registry: launch.configRegistry,
      configId: over.id ?? 10n,
      configHash: "0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293",
    },
    ...over,
  };
}

const UNQUALIFIED: PolicyVerdict = { status: "unqualified", reason: "No reviewed graduation budget is recorded for this policy yet." };
const QUALIFIED: PolicyVerdict = { status: "qualified", evidence: "migration receipt 0xabc" };
const BLOCKED: PolicyVerdict = { status: "blocked", reason: "Config #6 cannot fund its graduation pool." };

describe("input validation", () => {
  it("accepts a normal token", () => {
    expect(validateInput(GOOD)).toEqual([]);
  });

  it("requires a name and a symbol", () => {
    expect(validateInput({ ...GOOD, name: "  " }).length).toBeGreaterThan(0);
    expect(validateInput({ ...GOOD, symbol: "" }).length).toBeGreaterThan(0);
  });

  it("rejects symbols with spaces or markup", () => {
    expect(validateInput({ ...GOOD, symbol: "NO AH" }).length).toBeGreaterThan(0);
    expect(validateInput({ ...GOOD, symbol: "<b>" }).length).toBeGreaterThan(0);
  });

  it("rejects a metadata URI that is not https, ipfs or ar", () => {
    expect(validateInput({ ...GOOD, metadataURI: "javascript:alert(1)" }).length).toBeGreaterThan(0);
    expect(validateInput({ ...GOOD, metadataURI: "https://example.com/meta.json" })).toEqual([]);
    expect(validateInput({ ...GOOD, metadataURI: "" })).toEqual([]);
  });
});

describe("launch plan", () => {
  it("never plans on a blocked policy, even with valid input", () => {
    const result = planLaunch(GOOD, row({ id: 6n, verdict: BLOCKED }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("Config #6");
  });

  it("plans an unqualified policy as demo only", () => {
    const result = planLaunch(GOOD, row({ verdict: UNQUALIFIED }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.mode).toBe("demo");
      expect(result.plan.to).toBe(launch.factory);
      expect(result.plan.value).toBe(1_000_000_000_000_000n);
      expect(result.plan.data.startsWith("0x")).toBe(true);
      expect(result.plan.notes.join(" ")).toContain("Signing is off");
    }
  });

  it("plans a qualified policy as live", () => {
    const result = planLaunch(GOOD, row({ verdict: QUALIFIED }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.plan.mode).toBe("live");
  });

  it("refuses a disabled config", () => {
    const result = planLaunch(GOOD, row({ enabled: false, verdict: UNQUALIFIED }));
    expect(result.ok).toBe(false);
  });

  it("refuses bad input before building calldata", () => {
    const result = planLaunch({ ...GOOD, symbol: "" }, row({ verdict: QUALIFIED }));
    expect(result.ok).toBe(false);
  });

  describe("operator test launch", () => {
    const OURS = row({
      id: ANEWONEFUN_POLICY.configId,
      hash: ANEWONEFUN_POLICY.configHash,
      identity: { chainId: 91342, registry: launch.configRegistry, configId: ANEWONEFUN_POLICY.configId, configHash: ANEWONEFUN_POLICY.configHash },
      verdict: UNQUALIFIED,
    });
    const STRANGER = "0x1111111111111111111111111111111111111111";

    it("gives an operator a test plan on the exact JangiVillage policy", () => {
      for (const operator of [TEST_WALLET, ANEWONEFUN_POLICY.owner, TEST_WALLET.toLowerCase()]) {
        const result = planLaunch(GOOD, OURS, operator);
        expect(result.ok && result.plan.mode).toBe("test");
        expect(result.ok && result.plan.operator).toBe(operator);
      }
    });

    it("keeps everyone else on demo", () => {
      const stranger = planLaunch(GOOD, OURS, STRANGER);
      expect(stranger.ok && stranger.plan.mode).toBe("demo");
      const noWallet = planLaunch(GOOD, OURS);
      expect(noWallet.ok && noWallet.plan.mode).toBe("demo");
      expect(noWallet.ok && noWallet.plan.operator).toBeUndefined();
    });

    it("does not open other policies to operators", () => {
      const other = planLaunch(GOOD, row({ verdict: UNQUALIFIED }), TEST_WALLET);
      expect(other.ok && other.plan.mode).toBe("demo");
      // Same id but a different hash is a different policy.
      const lookalike = row({
        id: ANEWONEFUN_POLICY.configId,
        identity: { chainId: 91342, registry: launch.configRegistry, configId: ANEWONEFUN_POLICY.configId, configHash: "0x" + "ab".repeat(32) },
        verdict: UNQUALIFIED,
      });
      const result = planLaunch(GOOD, lookalike, TEST_WALLET);
      expect(result.ok && result.plan.mode).toBe("demo");
    });

    it("never turns a blocked or disabled policy into a test plan", () => {
      expect(planLaunch(GOOD, { ...OURS, verdict: BLOCKED }, TEST_WALLET).ok).toBe(false);
      expect(planLaunch(GOOD, { ...OURS, enabled: false }, TEST_WALLET).ok).toBe(false);
    });

    it("stays live, not test, once the policy is qualified", () => {
      const result = planLaunch(GOOD, { ...OURS, verdict: QUALIFIED }, TEST_WALLET);
      expect(result.ok && result.plan.mode).toBe("live");
      expect(result.ok && result.plan.operator).toBeUndefined();
    });
  });

  it("binds the plan to the config id and hash it was built from", () => {
    const result = planLaunch(GOOD, row({ verdict: QUALIFIED }));
    expect(result.ok && result.plan.configId).toBe(10n);
    expect(result.ok && result.plan.configHash).toBe("0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293");
  });
});
