import { describe, expect, it } from "vitest";
import { fmtSig, fmtUnits, parseAmount } from "../src/dom";

describe("parseAmount", () => {
  it("parses exactly, without floating point", () => {
    expect(parseAmount("1", 18)).toBe(10n ** 18n);
    expect(parseAmount("0.1", 18)).toBe(10n ** 17n);
    expect(parseAmount(" 1.000000001 ", 9)).toBe(1_000_000_001n);
    expect(parseAmount("0.3", 18)).toBe(300_000_000_000_000_000n);
  });

  it("refuses anything that is not a plain decimal", () => {
    for (const bad of ["", ".5", "1.", "-1", "1e18", "0x10", "1,5", "Infinity"]) {
      expect(() => parseAmount(bad, 18)).toThrow();
    }
    expect(() => parseAmount("0.0000000001", 9)).toThrow(/decimal places/);
  });
});

describe("fmtSig", () => {
  it("keeps significant digits for tiny values", () => {
    expect(fmtSig(1_234n, 12)).toBe("0.000000001234");
    expect(fmtSig(1_000n, 12)).toBe("0.000000001");
    expect(fmtSig(123_456_789n, 9, 3)).toBe("0.123");
  });

  it("falls back to grouped formatting at one and above", () => {
    expect(fmtSig(12_345n * 10n ** 18n, 18)).toBe(fmtUnits(12_345n * 10n ** 18n, 18, 4));
    expect(fmtSig(0n, 18)).toBe("0");
  });
});
