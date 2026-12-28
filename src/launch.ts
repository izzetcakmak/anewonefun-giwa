import type { Hex } from "viem";
import { buildCreateAmmoraV4Launch } from "@ammora-protocol/sdk";
import { isAnewOneFunPolicy, isOperator } from "./anewonefun";
import { launch } from "./chain";
import type { ConfigRow } from "./configs";

export interface LaunchInput {
  readonly name: string;
  readonly symbol: string;
  readonly metadataURI: string;
}

/**
 * "live"  - the policy is qualified; a wallet may be asked to sign.
 * "test"  - the JangiVillage policy before qualification, planned for an operator wallet only, to
 *           take it through graduation once.
 * "demo"  - the policy is not qualified; the plan is shown for review but signing stays off.
 */
export type PlanMode = "live" | "test" | "demo";

export interface LaunchPlan {
  readonly mode: PlanMode;
  /** For "test" plans: the operator wallet the plan was made for. Only that wallet may sign it. */
  readonly operator?: string;
  readonly to: string;
  readonly configId: bigint;
  readonly configHash: string;
  readonly tokenDecimals: number;
  /** Native value sent with the transaction (the Config's pool creation fee). */
  readonly value: bigint;
  readonly data: Hex;
  readonly input: LaunchInput;
  readonly notes: readonly string[];
}

export type PlanResult =
  | { readonly ok: true; readonly plan: LaunchPlan }
  | { readonly ok: false; readonly errors: readonly string[] };

const NAME_MAX = 64;
const SYMBOL_MAX = 12;
const URI_MAX = 512;

/** Plain, conservative checks. The contract and SDK enforce their own limits on top of these. */
export function validateInput(input: LaunchInput): readonly string[] {
  const errors: string[] = [];
  const name = input.name.trim();
  const symbol = input.symbol.trim();
  if (name.length === 0) errors.push("Give the token a name.");
  if (name.length > NAME_MAX) errors.push(`Name is longer than ${NAME_MAX} characters.`);
  if (!/^[A-Za-z0-9$._-]+$/.test(symbol)) errors.push("Symbol may use letters, digits and $ . _ - only.");
  if (symbol.length === 0 || symbol.length > SYMBOL_MAX) errors.push(`Symbol must be 1 to ${SYMBOL_MAX} characters.`);
  if (input.metadataURI.length > URI_MAX) errors.push(`Metadata URI is longer than ${URI_MAX} characters.`);
  if (input.metadataURI && !/^(https?:\/\/|ipfs:\/\/|ar:\/\/)\S+$/.test(input.metadataURI)) {
    errors.push("Metadata URI must start with https://, ipfs:// or ar://.");
  }
  return errors;
}

/**
 * Build the unsigned creation transaction for a launch, or say why not.
 *
 * Nothing here signs or sends. A blocked policy never produces a plan, so a stale draft or an
 * imported Config id cannot get around the picker. An unqualified policy produces a "demo" plan so
 * people can review exactly what would be sent, but the UI must not offer to sign it. The one
 * exception is an operator wallet on the exact JangiVillage policy, which gets a "test" plan.
 */
export function planLaunch(input: LaunchInput, config: ConfigRow, account?: string): PlanResult {
  const errors = [...validateInput(input)];

  if (config.verdict.status === "blocked") {
    return { ok: false, errors: [config.verdict.reason] };
  }
  if (!config.enabled) errors.push(`Config #${config.id} is disabled, so nothing can be launched on it.`);
  if (errors.length > 0) return { ok: false, errors };

  const name = input.name.trim();
  const symbol = input.symbol.trim();
  const metadataURI = input.metadataURI.trim();
  const tx = buildCreateAmmoraV4Launch(
    { name, symbol, metadataURI, creatorMetadataURI: metadataURI, tokenDecimals: config.tokenDecimals },
    config.id,
    config.poolCreationFee,
  );

  const live = config.verdict.status === "qualified";
  const test = !live && config.verdict.status === "unqualified" && isOperator(account) && isAnewOneFunPolicy(config.identity);
  const mode: PlanMode = live ? "live" : test ? "test" : "demo";
  const notes =
    mode === "live"
      ? [`Policy qualified: ${config.verdict.status === "qualified" ? config.verdict.evidence : ""}`]
      : mode === "test"
        ? ["Operator test launch on the JangiVillage policy. It takes the policy through graduation once before it is offered to everyone."]
        : [config.verdict.status === "unqualified" ? config.verdict.reason : "", "Signing is off until this policy is qualified."].filter(Boolean);

  return {
    ok: true,
    plan: {
      mode,
      ...(mode === "test" && account ? { operator: account } : {}),
      to: launch.factory,
      configId: config.id,
      configHash: config.hash,
      tokenDecimals: config.tokenDecimals,
      value: tx.value,
      data: tx.data,
      input: { name, symbol, metadataURI },
      notes,
    },
  };
}
