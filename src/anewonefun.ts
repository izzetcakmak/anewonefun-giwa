/**
 * Jangivillage's chosen launch policy settings.
 *
 * The Config owner is the wallet that sends the creation transaction (the registry requires the
 * direct caller to be the owner). Revenue roles go to the owner wallet below.
 */
export const REVENUE_WALLET = "0xD4F1254C803662c46D9c21f80F4F3c15FF57e2c9";

/**
 * Jangivillage's policy as created on GIWA Sepolia from the operator panel. The owner wallet both
 * signed it and receives the revenue roles. Qualified by the Noah Coin graduation (see
 * qualified.ts).
 */
export const ANEWONEFUN_POLICY = {
  chainId: 91342,
  registry: "0x6d043014972b87406C4757a5f2d655A24e0b0aF9",
  configId: 177n,
  configHash: "0x50cca1516c8716a57e0adf0573c816de70c258062b73982f59a07ea86e803601",
  owner: "0xD4F1254C803662c46D9c21f80F4F3c15FF57e2c9",
  createdTx: "0x63aec08656ff744b5fc43337cbf5b8c2111a58ac16c28716f80d549d0ec8560e",
  createdBlock: 43409543n,
  /** Every curve on this policy opens at this Q64.64 sqrt price (the registered startSqrtPrice). */
  startSqrtPrice: 2608763565087129600n,
} as const;

/** The team's test wallet on GIWA Sepolia. It holds test ETH for the graduation run. */
export const TEST_WALLET = "0x9b03cC56924a690D849309C8530d6dAcCbCDC3f4";

/**
 * Wallets that may run a test launch on the Jangivillage policy before it is qualified. The factory
 * itself is permissionless; this gate is the app's own, so the public form never offers signing on
 * a policy that has not been taken through graduation yet.
 */
export const OPERATORS: readonly string[] = [ANEWONEFUN_POLICY.owner, TEST_WALLET];

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function isOperator(account: string | undefined): boolean {
  return Boolean(account) && OPERATORS.some((operator) => same(operator, account ?? ""));
}

/** True only for the exact Jangivillage policy: same chain, registry, id and hash. */
export function isAnewOneFunPolicy(identity: { chainId: number; registry: string; configId: bigint; configHash: string }): boolean {
  return (
    identity.chainId === ANEWONEFUN_POLICY.chainId &&
    same(identity.registry, ANEWONEFUN_POLICY.registry) &&
    identity.configId === ANEWONEFUN_POLICY.configId &&
    same(identity.configHash, ANEWONEFUN_POLICY.configHash)
  );
}

export const POLICY_DEFAULTS = {
  /** Whole tokens sold on the curve; the graduation pool reserve is added on top. */
  saleTokens: "1000000000",
  /** WETH collected on the curve before graduation. */
  thresholdWeth: "1",
  /** Trading fee on the curve: 1.5%. */
  cliffFeeBps: 150,
  /** Creator 70% / Jangivillage 30% of the non-protocol fee. */
  creatorShareOfNonProtocolBps: 7000,
} as const;
