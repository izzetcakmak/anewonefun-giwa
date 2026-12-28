/**
 * Check a real graduation on GIWA Sepolia and print the qualified.ts entry it supports.
 *
 *   QUALIFY_CURVE=0x... npx vitest run tests/live-qualify.test.ts
 *
 * Reads only. The entry is copied into src/qualified.ts by hand after review.
 */
import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { reader } from "../src/chain";
import { qualifiedEntry, verifyGraduation } from "../src/qualify";

const CURVE = process.env.QUALIFY_CURVE as Address | undefined;

describe.skipIf(!CURVE)("real graduation on the JangiVillage policy", () => {
  it("is fully evidenced on chain", { timeout: 600_000 }, async () => {
    const evidence = await verifyGraduation(await reader(), CURVE as Address);
    expect(evidence.curve.toLowerCase()).toBe((CURVE as string).toLowerCase());
    console.log(qualifiedEntry(evidence));
  });
});
