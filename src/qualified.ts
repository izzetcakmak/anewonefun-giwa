import type { QualifiedPolicy } from "./policy";

/**
 * Policies this app may offer for REAL token creation.
 *
 * An entry belongs here only after its graduation budget has been reconciled (see
 * checkGraduationBudget) and there is evidence behind it: a successful migration receipt, a
 * canonical block, or a reviewed calculation. "Enabled in the registry" is never enough.
 *
 * Each entry is written by `qualifiedEntry` from `verifyGraduation`, which reads the launch and
 * migration receipts at canonical blocks. Re-run tests/live-qualify.test.ts to check one again.
 */
export const QUALIFIED_POLICIES: readonly QualifiedPolicy[] = [
  {
    chainId: 91342,
    registry: "0x6d043014972b87406C4757a5f2d655A24e0b0aF9",
    configId: 177n,
    configHash: "0x50cca1516c8716a57e0adf0573c816de70c258062b73982f59a07ea86e803601",
    evidence:
      "Graduated on GIWA Sepolia: launch 0xdf8be474ed699b8edfa129ae91f81c88d817124ad54fd572f9abfbdf02087442 (block 43411296), migration 0x27e0f85e5023329d59ccd9ec4412ab57ad92340699af9ab5b9731734778310aa (block 43414148), pool 0xA74bd5Be393B0FA62FD67174C774EaC827C6E8Ab.",
  },
];
