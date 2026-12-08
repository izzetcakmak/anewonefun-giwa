/**
 * AnewOneFun's chosen launch policy settings.
 *
 * The Config owner is the wallet that sends the creation transaction (the registry requires the
 * direct caller to be the owner). Revenue roles go to the owner wallet below.
 */
export const REVENUE_WALLET = "0xD4F1254C803662c46D9c21f80F4F3c15FF57e2c9";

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
