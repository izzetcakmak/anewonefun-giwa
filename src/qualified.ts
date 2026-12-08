import type { QualifiedPolicy } from "./policy";

/**
 * Policies this app may offer for REAL token creation.
 *
 * An entry belongs here only after its graduation budget has been reconciled (see
 * checkGraduationBudget) and there is evidence behind it: a successful migration receipt, a
 * canonical block, or a reviewed calculation. "Enabled in the registry" is never enough.
 *
 * It starts empty on purpose. With no entries every policy is "unqualified", so the Create button
 * stays off and the local demo remains the only path until a policy has been qualified.
 */
export const QUALIFIED_POLICIES: readonly QualifiedPolicy[] = [];
