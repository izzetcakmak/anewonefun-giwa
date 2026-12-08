import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Address, PublicClient } from "viem";
import { ANEWONEFUN_POLICY } from "../src/anewonefun";
import { recentSwaps } from "../src/market";

const CURVE = "0xA8b5D00bf8aeF1c792284f85150f757247dEf00D" as Address;
const TRADER = "0x3D28BaB585a1b6e2b582Ab3507A0dA07a009F8D6" as Address;
const base = ANEWONEFUN_POLICY.createdBlock;

/** A client whose Swap logs are fixed, recording every block range it is asked for. */
function fakeClient(swapBlocks: bigint[]) {
  const asked: Array<[bigint, bigint]> = [];
  const client = {
    getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      asked.push([fromBlock, toBlock]);
      return swapBlocks
        .filter((b) => b >= fromBlock && b <= toBlock)
        .map((b) => ({
          address: CURVE,
          blockNumber: b,
          logIndex: 0,
          args: { trader: TRADER, baseForQuote: false, amountIn: 10n ** 16n, amountOut: 1n, fee: 0n, nextSqrtPrice: ANEWONEFUN_POLICY.startSqrtPrice },
        }));
    },
  };
  return { client: client as unknown as PublicClient, asked };
}

describe("recentSwaps cache", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("scans only new blocks on a return visit", async () => {
    const { client, asked } = fakeClient([base + 10n, base + 20n]);
    expect(await recentSwaps(client, [CURVE], base + 100n)).toHaveLength(2);
    asked.length = 0;
    expect(await recentSwaps(client, [CURVE], base + 150n)).toHaveLength(2);
    expect(asked).toEqual([[base + 101n, base + 150n]]);
  });

  it("keeps swaps a lagging head cannot see yet, and shows them again once it catches up", async () => {
    const { client, asked } = fakeClient([base + 10n, base + 90n]);
    expect(await recentSwaps(client, [CURVE], base + 100n)).toHaveLength(2);
    asked.length = 0;
    const lagging = await recentSwaps(client, [CURVE], base + 50n);
    expect(lagging.map((p) => p.block)).toEqual([base + 10n]);
    expect(asked).toEqual([]);
    const caughtUp = await recentSwaps(client, [CURVE], base + 100n);
    expect(caughtUp.map((p) => p.block)).toEqual([base + 10n, base + 90n]);
    expect(asked).toEqual([]);
  });

  it("scans the whole day again when a new curve appears", async () => {
    const { client, asked } = fakeClient([base + 10n]);
    await recentSwaps(client, [CURVE], base + 100n);
    asked.length = 0;
    await recentSwaps(client, [CURVE, "0x00000000000000000000000000000000000000aa"], base + 120n);
    expect(asked[0]?.[0]).toBe(base);
  });
});
