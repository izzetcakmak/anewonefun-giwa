import { describe, expect, it } from "vitest";
import {
  BLOCKED_POLICIES,
  checkGraduationBudget,
  isBlockedPolicy,
  judgePolicy,
  type GraduationBudget,
  type PolicyIdentity,
  type QualifiedPolicy,
} from "../src/policy";

const REGISTRY = "0x6d043014972b87406C4757a5f2d655A24e0b0aF9";
const BAD_HASH = "0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667";
const OTHER_HASH = "0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293";

const identity = (over: Partial<PolicyIdentity> = {}): PolicyIdentity => ({
  chainId: 91342,
  registry: REGISTRY,
  configId: 10n,
  configHash: OTHER_HASH,
  ...over,
});

describe("blocked policy identity", () => {
  it("blocks Config #6 on the GIWA Sepolia registry", () => {
    expect(isBlockedPolicy(identity({ configId: 6n, configHash: BAD_HASH }))).toBe(true);
  });

  it("blocks by id alone on that registry, even if the hash was altered", () => {
    expect(isBlockedPolicy(identity({ configId: 6n, configHash: OTHER_HASH }))).toBe(true);
  });

  it("blocks the bad hash republished under a new id", () => {
    expect(isBlockedPolicy(identity({ configId: 99n, configHash: BAD_HASH }))).toBe(true);
  });

  it("matches the registry address case-insensitively", () => {
    expect(isBlockedPolicy(identity({ registry: REGISTRY.toLowerCase(), configId: 6n }))).toBe(true);
  });

  it("does not block the same number on another chain or registry", () => {
    expect(isBlockedPolicy(identity({ chainId: 1, configId: 6n }))).toBe(false);
    expect(isBlockedPolicy(identity({ registry: "0x0000000000000000000000000000000000000001", configId: 6n }))).toBe(false);
  });

  it("does not block other configs on the registry", () => {
    expect(isBlockedPolicy(identity({ configId: 10n }))).toBe(false);
  });

  it("records exactly one blocked identity", () => {
    expect(BLOCKED_POLICIES).toHaveLength(1);
  });
});

// Figures from the published Config #6 investigation (9-decimal token, canonical block 41665456).
const INCIDENT: GraduationBudget = {
  totalSupply: 1_000_000_000_000_000_000n,
  worstCaseCurveBaseSold: 1_000_000_000_000_000_000n - 2n,
  grossMigrationBaseRequired: 333_333_333_342_095_747n,
  lockedBaseTotal: 0n,
  migrationBaseThreshold: 0n,
  quoteReserveAfterFees: 50_000_000_000_000_001n,
  grossMigrationQuoteRequired: 50_000_000_000_000_000n,
  baseReserveAtMigration: 2n,
};

describe("graduation budget", () => {
  it("rejects the Config #6 incident: all base sold, nothing left for the pool", () => {
    const result = checkGraduationBudget(INCIDENT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.join(" ")).toContain("short by 333333333342095745");
      expect(result.reasons.join(" ")).toContain("base held at migration 2");
    }
  });

  it("accepts a budget where the pool inventory is reserved", () => {
    const reserved: GraduationBudget = {
      ...INCIDENT,
      worstCaseCurveBaseSold: 600_000_000_000_000_000n,
      baseReserveAtMigration: 400_000_000_000_000_000n,
    };
    expect(checkGraduationBudget(reserved)).toEqual({ ok: true });
  });

  it("never treats a zero threshold as zero required base", () => {
    const zero: GraduationBudget = { ...INCIDENT, grossMigrationBaseRequired: 0n };
    const result = checkGraduationBudget(zero);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("never taken as zero");
  });

  it("rejects a nonzero threshold that disagrees with the derived amount", () => {
    const mismatch: GraduationBudget = {
      ...INCIDENT,
      worstCaseCurveBaseSold: 500_000_000_000_000_000n,
      baseReserveAtMigration: 500_000_000_000_000_000n,
      migrationBaseThreshold: 1n,
    };
    const result = checkGraduationBudget(mismatch);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("does not match the derived");
  });

  it("counts locked allocations against supply", () => {
    const locked: GraduationBudget = {
      ...INCIDENT,
      worstCaseCurveBaseSold: 600_000_000_000_000_000n,
      lockedBaseTotal: 100_000_000_000_000_000n,
      baseReserveAtMigration: 400_000_000_000_000_000n,
    };
    const result = checkGraduationBudget(locked);
    expect(result.ok).toBe(false);
  });

  it("is exact at the boundary and fails one unit below it", () => {
    const edge: GraduationBudget = {
      totalSupply: 1000n,
      worstCaseCurveBaseSold: 600n,
      grossMigrationBaseRequired: 400n,
      lockedBaseTotal: 0n,
      migrationBaseThreshold: 400n,
      quoteReserveAfterFees: 50n,
      grossMigrationQuoteRequired: 50n,
      baseReserveAtMigration: 400n,
    };
    expect(checkGraduationBudget(edge)).toEqual({ ok: true });
    expect(checkGraduationBudget({ ...edge, totalSupply: 999n }).ok).toBe(false);
    expect(checkGraduationBudget({ ...edge, quoteReserveAfterFees: 49n }).ok).toBe(false);
    expect(checkGraduationBudget({ ...edge, baseReserveAtMigration: 399n }).ok).toBe(false);
  });

  it("rejects negative inputs outright", () => {
    expect(checkGraduationBudget({ ...INCIDENT, lockedBaseTotal: -1n }).ok).toBe(false);
  });
});

describe("policy verdict", () => {
  const qualified: QualifiedPolicy[] = [{ ...identity({ configId: 12n, configHash: "0xc2f4" }), evidence: "test evidence" }];

  it("blocked wins over everything, including a qualified entry for the same identity", () => {
    const bad = identity({ configId: 6n, configHash: BAD_HASH });
    const verdict = judgePolicy(bad, true, [{ ...bad, evidence: "should never count" }]);
    expect(verdict.status).toBe("blocked");
  });

  it("keeps an enabled but unreviewed policy unqualified", () => {
    expect(judgePolicy(identity(), true, qualified).status).toBe("unqualified");
  });

  it("keeps a disabled policy unqualified", () => {
    expect(judgePolicy(qualified[0]!, false, qualified).status).toBe("unqualified");
  });

  it("qualifies only when id and hash both match a recorded entry", () => {
    const entry = qualified[0]!;
    const verdict = judgePolicy(entry, true, qualified);
    expect(verdict).toEqual({ status: "qualified", evidence: "test evidence" });
    expect(judgePolicy({ ...entry, configHash: "0xdead" }, true, qualified).status).toBe("unqualified");
  });
});
