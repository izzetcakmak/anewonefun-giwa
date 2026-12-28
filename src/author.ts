/**
 * Author JangiVillage's own launch policy (a NEW immutable Ammora Config) from a reviewed template.
 *
 * Adapted from AmmoraLabs/ammora-examples (MIT): src/launch/config-from-template.ts and
 * src/launch/team/policy.ts. The derivation and the reviewHash encoding are kept identical so a
 * plan built here can be checked against the official CLI preview byte for byte.
 *
 * What this adds on top: the template identity is pinned, blocked identities are refused, and the
 * derived budget must pass checkGraduationBudget before a transaction is returned.
 */
import {
  AmmoraV4MigrationMode,
  assertAmmoraV4Config,
  buildCreateAmmoraV4Config,
  buildSingleSegmentCurve,
  concentratedDepositQuote,
  type AmmoraV4Config,
  type AmmoraV4ConfigSnapshot,
  type AmmoraV4Segment,
} from "@ammora-protocol/sdk";
import { encodeAbiParameters, getAddress, isAddress, keccak256, zeroAddress, type Address, type Hex } from "viem";
import { checkGraduationBudget, isBlockedPolicy, type BudgetCheck, type PolicyIdentity } from "./policy";

/**
 * The template JangiVillage derives from: GIWA Sepolia Config #12, owned by the Ammora operator wallet.
 * It is concentrated, enabled, and stores a NONZERO migrationBaseThreshold, i.e. its graduation
 * inventory is reserved, unlike the quarantined Config #6.
 */
export const TEMPLATE: PolicyIdentity = {
  chainId: 91342,
  registry: "0x6d043014972b87406C4757a5f2d655A24e0b0aF9",
  configId: 12n,
  configHash: "0xc2f40255ee580e5867d103bbbfa52b13d40b97bdf7bbf55c3f37530bc3ed308b",
};

export interface OwnPolicyInput {
  readonly configOwner: string;
  readonly partnerRecipient: string;
  readonly liquidityPartner: string;
  readonly leftoverReceiver: string;
  /** Base sold on the curve, raw units of the template's token decimals. */
  readonly saleSupply: bigint;
  /** Quote (WETH, raw wei) collected when the curve graduates. */
  readonly quoteThreshold: bigint;
  /**
   * Optional fee overrides. Unset fields keep the template's values.
   * creatorShareOfNonProtocolBps is the official fee-config knob; cliffFeeBps is applied to the full
   * config document the same way and was checked with the official `launch:config-json preview`.
   */
  readonly fees?: {
    readonly cliffFeeBps?: number;
    readonly creatorShareOfNonProtocolBps?: number;
  };
}

/** Upper bound we allow for the curve's trading fee. The registry has its own checks on top. */
export const MAX_CLIFF_FEE_BPS = 1000;

function checkFees(fees: OwnPolicyInput["fees"]): void {
  if (!fees) return;
  const { cliffFeeBps, creatorShareOfNonProtocolBps } = fees;
  if (cliffFeeBps !== undefined && (!Number.isInteger(cliffFeeBps) || cliffFeeBps <= 0 || cliffFeeBps > MAX_CLIFF_FEE_BPS)) {
    throw new Error(`cliffFeeBps must be an integer from 1 to ${MAX_CLIFF_FEE_BPS}`);
  }
  if (
    creatorShareOfNonProtocolBps !== undefined &&
    (!Number.isInteger(creatorShareOfNonProtocolBps) || creatorShareOfNonProtocolBps < 0 || creatorShareOfNonProtocolBps > 10_000)
  ) {
    throw new Error("creatorShareOfNonProtocolBps must be an integer from 0 to 10000");
  }
}

export interface Economics {
  readonly saleAllocationRaw: bigint;
  readonly grossMigrationBaseRaw: bigint;
  readonly grossMigrationQuoteRaw: bigint;
  readonly migrationQuoteFeeRaw: bigint;
  readonly quoteSurplusToProtocolRaw: bigint;
  readonly lockedBaseRaw: bigint;
  readonly totalSupplyRaw: bigint;
}

export interface OwnPolicyPlan {
  readonly config: AmmoraV4Config;
  readonly curve: readonly AmmoraV4Segment[];
  readonly economics: Economics;
  readonly budget: BudgetCheck;
  readonly transaction: { readonly to: Address; readonly data: Hex; readonly value: bigint };
  /** Binds chain, registry, value and exact calldata. Same encoding as the official CLI. */
  readonly reviewHash: Hex;
  readonly owner: Address;
}

const sameText = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function role(name: string, value: string): Address {
  if (!isAddress(value, { strict: false }) || value.toLowerCase() === zeroAddress) {
    throw new Error(`${name} must be a nonzero address`);
  }
  return getAddress(value.toLowerCase());
}

/** Same derivation as the official example: the destination base is computed, then reserved. */
export function deriveFromTemplate(
  template: Pick<AmmoraV4ConfigSnapshot, "config">,
  saleSupply: bigint,
  quoteThreshold: bigint,
): { config: AmmoraV4Config; curve: readonly AmmoraV4Segment[]; economics: Economics } {
  if (saleSupply <= 0n || quoteThreshold <= 0n) throw new RangeError("sale supply and quote threshold must be positive");
  if (template.config.migrationMode !== AmmoraV4MigrationMode.Concentrated) {
    throw new RangeError("only concentrated graduation templates are supported");
  }
  const curve = buildSingleSegmentCurve(template.config.startSqrtPrice, saleSupply, quoteThreshold);
  const segment = curve[0];
  if (!segment) throw new Error("single-segment curve construction returned no segment");

  const range = {
    sqrtPriceX64: segment.upperSqrtPrice,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice * 2n,
  };
  const quoteFee = (quoteThreshold * BigInt(template.config.migrationQuoteFeeBps)) / 10_000n;
  const quoteAfterFee = quoteThreshold - quoteFee;
  const destination = concentratedDepositQuote(range, { quoteAmount: quoteAfterFee });
  const vesting = template.config.lockedBaseVesting;
  const lockedBase = vesting.cliffUnlockAmount + vesting.amountPerPeriod * BigInt(vesting.numberOfPeriods);
  const config: AmmoraV4Config = {
    ...template.config,
    totalSupply: saleSupply + destination.baseAmount + lockedBase,
    migrationQuoteThreshold: quoteThreshold,
    migrationBaseThreshold: destination.baseAmount,
    postMigrationSqrtMinPrice: range.sqrtMinPriceX64,
    postMigrationSqrtMaxPrice: range.sqrtMaxPriceX64,
    postMigrationLiquidity: destination.liquidity,
  };
  assertAmmoraV4Config(config, curve);
  return {
    config,
    curve,
    economics: {
      saleAllocationRaw: saleSupply,
      grossMigrationBaseRaw: destination.baseAmount,
      grossMigrationQuoteRaw: destination.quoteAmount,
      migrationQuoteFeeRaw: quoteFee,
      quoteSurplusToProtocolRaw: quoteAfterFee - destination.quoteAmount,
      lockedBaseRaw: lockedBase,
      totalSupplyRaw: config.totalSupply,
    },
  };
}

/** Budget for a derived policy, in the invariant form the safety notice asks for. */
export function budgetOf(economics: Economics, config: AmmoraV4Config): BudgetCheck {
  const quoteAfterFees = config.migrationQuoteThreshold - economics.migrationQuoteFeeRaw - economics.quoteSurplusToProtocolRaw;
  return checkGraduationBudget({
    totalSupply: economics.totalSupplyRaw,
    worstCaseCurveBaseSold: economics.saleAllocationRaw,
    grossMigrationBaseRequired: economics.grossMigrationBaseRaw,
    lockedBaseTotal: economics.lockedBaseRaw,
    migrationBaseThreshold: config.migrationBaseThreshold,
    quoteReserveAfterFees: quoteAfterFees,
    grossMigrationQuoteRequired: economics.grossMigrationQuoteRaw,
    baseReserveAtMigration: economics.totalSupplyRaw - economics.saleAllocationRaw,
  });
}

/**
 * Plan the creation of JangiVillage's own Config. Throws rather than return anything signable when the
 * template is not the pinned one, is blocked or disabled, or the derived budget does not reconcile.
 */
export function planOwnPolicy(template: AmmoraV4ConfigSnapshot, input: OwnPolicyInput): OwnPolicyPlan {
  const identity: PolicyIdentity = {
    chainId: TEMPLATE.chainId,
    registry: TEMPLATE.registry,
    configId: template.configId,
    configHash: template.configHash,
  };
  if (isBlockedPolicy(identity)) throw new Error("this template is blocked for new launches");
  if (template.configId !== TEMPLATE.configId || !sameText(template.configHash, TEMPLATE.configHash)) {
    throw new Error(`template must be Config #${TEMPLATE.configId} with hash ${TEMPLATE.configHash}`);
  }
  if (!template.enabled) throw new Error("template Config is disabled");

  const owner = role("configOwner", input.configOwner);
  const partner = role("partnerRecipient", input.partnerRecipient);
  const lpPartner = role("liquidityPartner", input.liquidityPartner);
  const leftover = role("leftoverReceiver", input.leftoverReceiver);

  checkFees(input.fees);

  const derived = deriveFromTemplate(template, input.saleSupply, input.quoteThreshold);
  const config: AmmoraV4Config = {
    ...derived.config,
    partnerRecipient: partner,
    leftoverReceiver: leftover,
    liquidityDistribution: { ...derived.config.liquidityDistribution, partner: lpPartner },
    ...(input.fees?.cliffFeeBps !== undefined ? { cliffFeeBps: input.fees.cliffFeeBps } : {}),
    ...(input.fees?.creatorShareOfNonProtocolBps !== undefined
      ? { creatorShareOfNonProtocolBps: input.fees.creatorShareOfNonProtocolBps }
      : {}),
  };
  assertAmmoraV4Config(config, derived.curve);

  const budget = budgetOf(derived.economics, config);
  if (!budget.ok) throw new Error(`graduation budget does not reconcile: ${budget.reasons.join("; ")}`);

  const built = buildCreateAmmoraV4Config(config, derived.curve, owner);
  const to = getAddress(TEMPLATE.registry);
  const value = 0n;
  const reviewHash = keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "bytes" }],
      [BigInt(TEMPLATE.chainId), to, value, built.data],
    ),
  );
  return { config, curve: derived.curve, economics: derived.economics, budget, transaction: { to, data: built.data, value }, reviewHash, owner };
}
