/**
 * End-to-end on a local anvil fork of GIWA Sepolia: launch on the Jangivillage policy, wrap ETH,
 * buy, sell, take the final buy and graduate, using the app's own planning modules.
 *
 *   anvil --fork-url https://sepolia-rpc.giwa.io --chain-id 91342 --port 8547
 *   FORK_RPC=http://127.0.0.1:8547 npx vitest run tests/fork-e2e.test.ts
 *
 * The test wallet is impersonated on the fork only. Nothing is sent to the real chain.
 */
import { describe, expect, it, vi } from "vitest";
import { createTestClient, createWalletClient, erc20Abi, http, parseEther, type Address, type PublicClient } from "viem";
import {
  getAmmoraV4ConfigAtBlock,
  parseAmmoraV4LaunchCreatedReceipt,
  parseAmmoraV4MigratedReceipt,
  parseAmmoraV4SwapReceipt,
  planERC20Approvals,
} from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY, TEST_WALLET } from "../src/anewonefun";
import { giwaSepolia, launch, reader, readBlockNumber } from "../src/chain";
import { toRow } from "../src/configs";
import { CURVE_STATUS, planMigration, planTrade, readCurve, type Side } from "../src/curve";
import { planRevoke, planWrap, WETH } from "../src/funding";
import { planLaunch } from "../src/launch";
import { findPolicyLaunches } from "../src/launches";
import { qualifiedEntry, verifyGraduation } from "../src/qualify";

const FORK_RPC = process.env.FORK_RPC;
const me = TEST_WALLET as Address;

describe.skipIf(!FORK_RPC)("Jangivillage on a GIWA Sepolia fork", () => {
  it("launches, trades, takes the final buy and graduates", { timeout: 900_000 }, async () => {
    // The fork fetches untouched contracts from GIWA on first use; graduation touches many of them.
    const transport = http(FORK_RPC, { retryCount: 2, timeout: 180_000 });
    const client: PublicClient = await reader(transport);
    const test = createTestClient({ chain: giwaSepolia, mode: "anvil", transport });
    const wallet = createWalletClient({ chain: giwaSepolia, transport });
    await test.impersonateAccount({ address: me });
    await test.setBalance({ address: me, value: parseEther("2") });

    const send = async (label: string, tx: { to: Address; data: `0x${string}`; value?: bigint }) => {
      await client.call({ account: me, to: tx.to, data: tx.data, value: tx.value ?? 0n });
      const hash = await wallet.sendTransaction({ account: me, chain: giwaSepolia, to: tx.to, data: tx.data, value: tx.value ?? 0n });
      const receipt = await client.waitForTransactionReceipt({ hash });
      expect(receipt.status, label).toBe("success");
      await test.mine({ blocks: 13 }); // head-12 must include the receipt before dependent reads
      // viem serves a block number up to 4 s old, which hides blocks mined in one jump.
      await vi.waitFor(async () => expect(await readBlockNumber(client)).toBeGreaterThanOrEqual(receipt.blockNumber), { timeout: 10_000, interval: 250 });
      return receipt;
    };
    const balance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [me] });
    const allowance = (token: Address, spender: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [me, spender] });
    const approveExact = async (requirement: { token: Address; spender: Address; amount: bigint }) => {
      for (const plan of await planERC20Approvals(client, me, [requirement])) {
        for (const tx of plan.transactions) await send("approve", { to: tx.to, data: tx.data, value: tx.value ?? 0n });
      }
      expect(await allowance(requirement.token, requirement.spender)).toBeGreaterThanOrEqual(requirement.amount);
    };
    const plan = async (curve: Address, side: Side, amountIn: bigint, finalBuyAccepted = false) => {
      const block = await readBlockNumber(client);
      const view = await readCurve(client, curve, block);
      const { timestamp } = await client.getBlock({ blockNumber: block });
      return { view, result: await planTrade(client, view, { side, amountIn, recipient: me, slippageBps: 100, finalBuyAccepted }, timestamp) };
    };

    // 1. Launch on the Jangivillage policy.
    const start = await readBlockNumber(client);
    const row = toRow(await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, ANEWONEFUN_POLICY.configId, start));
    const launchPlan = planLaunch({ name: "Jangivillage Fork Test", symbol: "ANFFORK", metadataURI: "" }, row, me);
    expect(launchPlan.ok).toBe(true);
    if (!launchPlan.ok) return;
    expect(launchPlan.plan.mode).toBe("live");
    const created = parseAmmoraV4LaunchCreatedReceipt(
      await send("create launch", { to: launchPlan.plan.to as Address, data: launchPlan.plan.data, value: launchPlan.plan.value }),
      launch.factory,
    );
    expect(created.configId).toBe(ANEWONEFUN_POLICY.configId);
    expect(created.configHash.toLowerCase()).toBe(ANEWONEFUN_POLICY.configHash.toLowerCase());
    const curve = created.curve;

    const listed = await findPolicyLaunches(client, await readBlockNumber(client));
    expect(listed.some((r) => r.curve.toLowerCase() === curve.toLowerCase())).toBe(true);

    // 2. Wrap enough ETH for the whole curve.
    const wrap = planWrap(parseEther("1.2"), await client.getBalance({ address: me }));
    expect(wrap.ok).toBe(true);
    if (!wrap.ok) return;
    const wethBefore = await balance(WETH);
    await send("wrap", wrap.tx);
    expect(await balance(WETH)).toBe(wethBefore + parseEther("1.2"));

    // 3. An ordinary buy fills completely and uses the whole exact approval.
    const buy = await plan(curve, "buy", parseEther("0.1"));
    expect(buy.view.state.status).toBe(CURVE_STATUS.ACTIVE);
    expect(buy.result.ok).toBe(true);
    if (!buy.result.ok) return;
    expect(buy.result.plan.fill.kind).toBe("full");
    await approveExact(buy.result.plan.approval);
    const bought = parseAmmoraV4SwapReceipt(await send("buy", buy.result.plan.transaction), curve, {
      trader: me, recipient: me, baseForQuote: false, requestedAmountIn: parseEther("0.1"), minimumAmountOut: buy.result.plan.minimumAmountOut,
    });
    expect(bought.amountOut).toBeGreaterThanOrEqual(buy.result.plan.minimumAmountOut);
    expect(await allowance(WETH, curve)).toBe(0n);
    const tokens = await balance(created.token);
    expect(tokens).toBe(bought.amountOut);

    // 4. Sell half back.
    const sell = await plan(curve, "sell", tokens / 2n);
    expect(sell.result.ok).toBe(true);
    if (!sell.result.ok) return;
    await approveExact(sell.result.plan.approval);
    const wethBeforeSell = await balance(WETH);
    const sold = parseAmmoraV4SwapReceipt(await send("sell", sell.result.plan.transaction), curve, {
      trader: me, recipient: me, baseForQuote: true, requestedAmountIn: tokens / 2n, minimumAmountOut: sell.result.plan.minimumAmountOut,
    });
    expect(await balance(WETH)).toBe(wethBeforeSell + sold.amountOut);
    expect(await allowance(created.token, curve)).toBe(0n);

    // 5. The final buy is held until accepted, then consumes only what it needs.
    const all = await balance(WETH);
    const held = await plan(curve, "buy", all);
    expect(held.result.ok).toBe(false);
    expect(!held.result.ok && held.result.needsFinalBuyConsent).toBe(true);
    const final = await plan(curve, "buy", all, true);
    expect(final.result.ok).toBe(true);
    if (!final.result.ok) return;
    expect(final.result.plan.finalBuy).toBe(true);
    await approveExact(final.result.plan.approval);
    const finished = parseAmmoraV4SwapReceipt(await send("final buy", final.result.plan.transaction), curve, {
      trader: me, recipient: me, baseForQuote: false, requestedAmountIn: all, minimumAmountOut: final.result.plan.minimumAmountOut,
    });
    expect(finished.amountLeft).toBeGreaterThan(0n);
    expect(await balance(WETH)).toBe(finished.amountLeft);

    // Leftover allowance is exactly what was returned, and the revoke clears it.
    expect(await allowance(WETH, curve)).toBe(finished.amountLeft);
    await send("revoke", planRevoke(WETH, curve));
    expect(await allowance(WETH, curve)).toBe(0n);

    // 6. Graduate in its own transaction.
    const ready = await readCurve(client, curve, await readBlockNumber(client));
    expect(ready.state.status).toBe(CURVE_STATUS.READY_TO_MIGRATE);
    const migration = await planMigration(client, ready, me);
    const migrated = parseAmmoraV4MigratedReceipt(await send("graduate", migration.transaction), curve);
    const done = await readCurve(client, curve, await readBlockNumber(client));
    expect(done.state.status).toBe(CURVE_STATUS.MIGRATED);
    expect(done.state.canonicalPool.toLowerCase()).toBe(migrated.canonicalPool.toLowerCase());
    expect(migrated.configId).toBe(ANEWONEFUN_POLICY.configId);

    // 7. The qualification evidence checker accepts this graduation.
    const evidence = await verifyGraduation(client, curve, start);
    expect(evidence.canonicalPool.toLowerCase()).toBe(migrated.canonicalPool.toLowerCase());
    expect(evidence.token.toLowerCase()).toBe(created.token.toLowerCase());
    console.log(qualifiedEntry(evidence));

    console.log(JSON.stringify({
      curve, token: created.token, pool: migrated.canonicalPool,
      bought: bought.amountOut.toString(), sold: sold.amountOut.toString(),
      finalConsumed: finished.consumedAmountIn.toString(), finalReturned: finished.amountLeft.toString(),
      migrationBase: migrated.baseAmount.toString(), migrationQuote: migrated.quoteAmount.toString(), liquidity: migrated.liquidity.toString(),
    }, null, 1));
  });
});
