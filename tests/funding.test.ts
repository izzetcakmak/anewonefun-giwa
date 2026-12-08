import { describe, expect, it } from "vitest";
import { decodeFunctionData, erc20Abi, parseEther } from "viem";
import { GAS_RESERVE_WEI, isWeth, planRevoke, planUnwrap, planWrap, WETH } from "../src/funding";

describe("wrap", () => {
  it("wraps exactly the amount through WETH deposit()", () => {
    const plan = planWrap(parseEther("1"), parseEther("2"));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.tx.to).toBe(WETH);
    expect(plan.tx.data).toBe("0xd0e30db0");
    expect(plan.tx.value).toBe(parseEther("1"));
  });

  it("keeps a gas reserve and refuses zero", () => {
    expect(planWrap(0n, parseEther("1")).ok).toBe(false);
    const balance = parseEther("1");
    expect(planWrap(balance, balance).ok).toBe(false);
    expect(planWrap(balance - GAS_RESERVE_WEI, balance).ok).toBe(true);
    expect(planWrap(balance - GAS_RESERVE_WEI + 1n, balance).ok).toBe(false);
  });
});

describe("unwrap", () => {
  it("calls withdraw(amount) with no value", () => {
    const plan = planUnwrap(parseEther("0.5"), parseEther("1"));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.tx.to).toBe(WETH);
    expect(plan.tx.data.startsWith("0x2e1a7d4d")).toBe(true);
    expect(plan.tx.value).toBe(0n);
  });

  it("refuses more than the balance", () => {
    expect(planUnwrap(parseEther("2"), parseEther("1")).ok).toBe(false);
    expect(planUnwrap(0n, parseEther("1")).ok).toBe(false);
  });
});

describe("revoke", () => {
  it("sets the allowance to zero", () => {
    const spender = "0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA" as const;
    const tx = planRevoke(WETH, spender);
    const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data });
    expect(decoded.functionName).toBe("approve");
    expect(decoded.args).toEqual([spender, 0n]);
    expect(tx.to).toBe(WETH);
  });

  it("recognises WETH in any case", () => {
    expect(isWeth(WETH.toLowerCase())).toBe(true);
    expect(isWeth("0x0000000000000000000000000000000000000001")).toBe(false);
  });
});
