/**
 * Graduation safety gate.
 *
 * A launch config is immutable once tokens are created on it, so a bad policy cannot be repaired
 * afterwards. Ammora's graduation-safety notice documents one such policy: GIWA Sepolia Config #6
 * can sell every base token and then has nothing left to seed its post-graduation pool, so
 * migration reverts with MigrationNotReady. This module keeps that identity blocked and checks
 * the supply budget in exact integers before the app lets anyone sign a creation transaction.
 *
 * Source: https://docs.ammora.org/ai/launchpad-graduation-safety.md
 */

export interface PolicyIdentity {
  readonly chainId: number;
  readonly registry: string;
  readonly configId: bigint;
  readonly configHash: string;
}

/** Identities that must never be offered for a new launch, even when the registry reports enabled. */
export const BLOCKED_POLICIES: readonly PolicyIdentity[] = [
  {
    chainId: 91342,
    registry: "0x6d043014972b87406C4757a5f2d655A24e0b0aF9",
    configId: 6n,
    configHash: "0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667",
  },
];

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * A Config number on another registry or chain is a different identity, so a match needs all four
 * fields. A block on any one of id or hash alone is deliberately NOT enough to clear a policy:
 * `isBlockedPolicy` matches on registry + id, and also on registry + hash, so a copy of the bad
 * hash under a new id stays blocked.
 */
export function isBlockedPolicy(candidate: PolicyIdentity): boolean {
  return BLOCKED_POLICIES.some(
    (blocked) =>
      blocked.chainId === candidate.chainId &&
      same(blocked.registry, candidate.registry) &&
      (blocked.configId === candidate.configId || same(blocked.configHash, candidate.configHash)),
  );
}

export interface GraduationBudget {
  /** Config totalSupply, raw base units. */
  readonly totalSupply: bigint;
  /** Most base the curve can ever sell, counting maximum, partial and final fills plus rounding. */
  readonly worstCaseCurveBaseSold: bigint;
  /** Base the destination pool needs at migration. Derived from the destination math, never assumed. */
  readonly grossMigrationBaseRequired: bigint;
  /** Base held back for locked or vested allocations. */
  readonly lockedBaseTotal: bigint;
  /** Config migrationBaseThreshold as stored. Zero means "derive it", not "nothing is needed". */
  readonly migrationBaseThreshold: bigint;
  /** Quote left after surplus and migration fees. */
  readonly quoteReserveAfterFees: bigint;
  readonly grossMigrationQuoteRequired: bigint;
  /** Base the curve actually holds when it reaches the migration target. */
  readonly baseReserveAtMigration: bigint;
}

export type BudgetCheck = { readonly ok: true } | { readonly ok: false; readonly reasons: readonly string[] };

/** The three invariants from the graduation-safety notice, in exact raw integers. */
export function checkGraduationBudget(budget: GraduationBudget): BudgetCheck {
  const reasons: string[] = [];
  const values = Object.entries(budget);
  for (const [name, value] of values) {
    if (value < 0n) reasons.push(`${name} is negative`);
  }
  if (reasons.length > 0) return { ok: false, reasons };

  if (budget.grossMigrationBaseRequired === 0n) {
    reasons.push(
      "grossMigrationBaseRequired is zero; with migrationBaseThreshold = 0 the destination base amount must be derived, never taken as zero",
    );
  }
  if (budget.migrationBaseThreshold !== 0n && budget.migrationBaseThreshold !== budget.grossMigrationBaseRequired) {
    reasons.push("migrationBaseThreshold does not match the derived destination base amount");
  }

  const baseNeeded = budget.worstCaseCurveBaseSold + budget.grossMigrationBaseRequired + budget.lockedBaseTotal;
  if (budget.totalSupply < baseNeeded) {
    reasons.push(
      `supply ${budget.totalSupply} cannot cover curve sales ${budget.worstCaseCurveBaseSold}`
        + ` + migration base ${budget.grossMigrationBaseRequired} + locked ${budget.lockedBaseTotal}`
        + ` (short by ${baseNeeded - budget.totalSupply})`,
    );
  }
  if (budget.quoteReserveAfterFees < budget.grossMigrationQuoteRequired) {
    reasons.push(
      `quote after fees ${budget.quoteReserveAfterFees} is below the migration quote requirement ${budget.grossMigrationQuoteRequired}`,
    );
  }
  const baseAtMigrationNeeded = budget.grossMigrationBaseRequired + budget.lockedBaseTotal;
  if (budget.baseReserveAtMigration < baseAtMigrationNeeded) {
    reasons.push(
      `base held at migration ${budget.baseReserveAtMigration} is below the ${baseAtMigrationNeeded} the pool and locks need`,
    );
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/** Where a policy stands for the "Create" button. Only "qualified" lets a signature be requested. */
export type PolicyVerdict =
  | { readonly status: "blocked"; readonly reason: string }
  | { readonly status: "unqualified"; readonly reason: string }
  | { readonly status: "qualified"; readonly evidence: string };

export interface QualifiedPolicy extends PolicyIdentity {
  /** Where the qualification came from: a receipt, a block, a reviewed budget. */
  readonly evidence: string;
}

/**
 * Decide whether a policy may be offered for real creation.
 *
 * Enabled in the registry is not enough, and neither is passing SDK structural validation. A policy
 * has to be recorded in `qualified` with its evidence and match the live registry id AND hash.
 */
export function judgePolicy(
  candidate: PolicyIdentity,
  enabled: boolean,
  qualified: readonly QualifiedPolicy[],
): PolicyVerdict {
  if (isBlockedPolicy(candidate)) {
    return {
      status: "blocked",
      reason: "This policy can sell every base token and then cannot fund its graduation pool, so migration fails. It is blocked for new launches.",
    };
  }
  if (!enabled) {
    return { status: "unqualified", reason: "The registry reports this config as disabled." };
  }
  const match = qualified.find(
    (entry) =>
      entry.chainId === candidate.chainId &&
      same(entry.registry, candidate.registry) &&
      entry.configId === candidate.configId &&
      same(entry.configHash, candidate.configHash),
  );
  if (!match) {
    return {
      status: "unqualified",
      reason: "No reviewed graduation budget is recorded for this policy yet, so real creation stays off.",
    };
  }
  return { status: "qualified", evidence: match.evidence };
}
