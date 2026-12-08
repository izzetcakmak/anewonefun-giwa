/**
 * AnewOneFun's chosen launch policy settings.
 *
 * The Config owner is the wallet that sends the creation transaction (the registry requires the
 * direct caller to be the owner). Revenue roles go to the owner wallet below.
 */
export const REVENUE_WALLET = "0xD4F1254C803662c46D9c21f80F4F3c15FF57e2c9";

/**
 * AnewOneFun's policy as created on GIWA Sepolia from the operator panel. The owner wallet both
 * signed it and receives the revenue roles. Not yet qualified: that needs a test launch through
 * graduation (see qualified.ts).
 */
export const ANEWONEFUN_POLICY = {
  chainId: 91342,
  registry: "0x6d043014972b87406C4757a5f2d655A24e0b0aF9",
  configId: 177n,
  configHash: "0x50cca1516c8716a57e0adf0573c816de70c258062b73982f59a07ea86e803601",
  owner: "0xD4F1254C803662c46D9c21f80F4F3c15FF57e2c9",
  createdTx: "0x63aec08656ff744b5fc43337cbf5b8c2111a58ac16c28716f80d549d0ec8560e",
  createdBlock: 43409543n,
} as const;

export const POLICY_DEFAULTS = {
  /** Whole tokens sold on the curve; the graduation pool reserve is added on top. */
  saleTokens: "1000000000",
  /** WETH collected on the curve before graduation. */
  thresholdWeth: "1",
  /** Trading fee on the curve: 1.5%. */
  cliffFeeBps: 150,
  /** Creator 70% / AnewOneFun 30% of the non-protocol fee. */
  creatorShareOfNonProtocolBps: 7000,
} as const;
