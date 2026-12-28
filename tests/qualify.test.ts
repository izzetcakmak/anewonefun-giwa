import { describe, expect, it } from "vitest";
import { ANEWONEFUN_POLICY } from "../src/anewonefun";
import { judgePolicy } from "../src/policy";
import { evidenceText, qualifiedEntry, type GraduationEvidence } from "../src/qualify";

const EVIDENCE: GraduationEvidence = {
  curve: "0x1ac3e714c4cEB0d4f366BC7374A381C722ebC78E",
  token: "0x23BD9fa65Afc04A650dA8C437BD9CC3398b75a65",
  creator: "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4",
  launchTx: `0x${"aa".repeat(32)}`,
  launchBlock: 100n,
  migrateTx: `0x${"bb".repeat(32)}`,
  migrateBlock: 200n,
  canonicalPool: "0x2C03AC4095a8D1A020B39dFAEAF8911088dcBD99",
  baseAmount: 1n,
  quoteAmount: 1n,
  liquidity: 1n,
  checkedAtBlock: 213n,
};

describe("qualification record", () => {
  it("names the launch, the migration and the pool", () => {
    const text = evidenceText(EVIDENCE);
    expect(text).toContain(EVIDENCE.launchTx);
    expect(text).toContain(EVIDENCE.migrateTx);
    expect(text).toContain(EVIDENCE.canonicalPool);
    expect(text).toContain("block 200");
  });

  it("produces an entry for exactly the Jangivillage policy", () => {
    const entry = qualifiedEntry(EVIDENCE);
    expect(entry).toContain(`configId: ${ANEWONEFUN_POLICY.configId}n`);
    expect(entry).toContain(ANEWONEFUN_POLICY.configHash);
    expect(entry).toContain(ANEWONEFUN_POLICY.registry);
  });

  it("an entry with that evidence qualifies the policy, and only that policy", () => {
    const entry = { ...ANEWONEFUN_POLICY, evidence: evidenceText(EVIDENCE) };
    const identity = { chainId: entry.chainId, registry: entry.registry, configId: entry.configId, configHash: entry.configHash };
    expect(judgePolicy(identity, true, [entry]).status).toBe("qualified");
    expect(judgePolicy({ ...identity, configId: 12n }, true, [entry]).status).toBe("unqualified");
    expect(judgePolicy(identity, false, [entry]).status).toBe("unqualified");
  });
});
