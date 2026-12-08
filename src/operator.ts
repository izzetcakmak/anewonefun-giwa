/**
 * One-time operator setup: create AnewOneFun's own launch policy from template #12.
 *
 * Flow: connect wallet -> preview (live template read, derived budget, reviewHash) -> on-chain
 * simulation as the connected owner -> the person approves in their wallet -> receipt is decoded
 * and the stored Config is compared field by field with the plan. A sent transaction is never
 * resent; if a later read fails, the hash stays on screen to reconcile.
 */
import { formatEther, parseEther, parseUnits, type Address, type Hex, type PublicClient } from "viem";
import { getAmmoraV4ConfigAtBlock, parseAmmoraV4ConfigCreatedReceipt } from "@ammora-protocol/sdk";
import { planOwnPolicy, TEMPLATE, type OwnPolicyPlan } from "./author";
import { giwaSepolia, launch, reader, readBlockNumber, txUrl } from "./chain";
import { badge, errorText, fmtUnits, h, short } from "./dom";
import { connect, onWalletChange, readState, sendReviewed, type WalletState } from "./wallet";

const STORAGE_KEY = "anewonefun.ownPolicy";

export interface CreatedPolicy {
  readonly configId: string;
  readonly configHash: string;
  readonly txHash: string;
  readonly block: string;
  readonly owner: string;
}

export function savedPolicy(): CreatedPolicy | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as CreatedPolicy) : undefined;
  } catch {
    return undefined;
  }
}

export function mountOperator(container: HTMLElement): void {
  let wallet: WalletState | undefined;
  let plan: OwnPolicyPlan | undefined;
  let simulated = false;
  let sentHash: Hex | undefined;
  let client: PublicClient | undefined;

  const getClient = async (): Promise<PublicClient> => (client ??= await reader());

  const walletLine = h("p", { class: "status", role: "status" }, "Wallet not connected.");
  const connectButton = h("button", { type: "button" }, "Connect wallet");
  const supplyInput = h("input", { type: "text", inputmode: "numeric", value: "1000000000", "aria-describedby": "supply-hint" });
  const thresholdInput = h("input", { type: "text", inputmode: "decimal", value: "0.1", "aria-describedby": "thr-hint" });
  const previewButton = h("button", { type: "button", class: "primary", disabled: true }, "Preview policy");
  const createButton = h("button", { type: "button", disabled: true }, "Create policy in wallet");
  const status = h("p", { class: "status", role: "status" }, "");
  const errors = h("div", { class: "errors", role: "alert", hidden: true });
  const planBox = h("div", { class: "plan", "aria-live": "polite", hidden: true });
  const resultBox = h("div", { class: "plan", "aria-live": "polite", hidden: true });

  const saved = savedPolicy();
  if (saved) {
    resultBox.hidden = false;
    resultBox.replaceChildren(
      h("h3", {}, "Policy created ", badge("live", `#${saved.configId}`)),
      h("p", { class: "status" }, `Hash ${short(saved.configHash, 10, 8)} · block ${saved.block} · `, h("a", { href: txUrl(saved.txHash), rel: "noopener noreferrer" }, "transaction")),
      h("p", { class: "status" }, "Next: a test launch through graduation qualifies it for real creation."),
    );
  }

  container.append(
    h("h2", { id: "op-h" }, "Operator: create the AnewOneFun policy"),
    h(
      "p",
      { class: "sub" },
      `One-time setup. Derives AnewOneFun's own launch policy from reviewed template #${TEMPLATE.configId}, so the partner fees and LP go to our wallet. Review it here, then approve it in your wallet.`,
    ),
    h(
      "div",
      { class: "launch" },
      h("label", {}, "Tokens sold on the curve", supplyInput, h("span", { class: "hint", id: "supply-hint" }, "Whole tokens. The graduation pool reserve is added on top.")),
      h("label", {}, "Graduates at (WETH)", thresholdInput, h("span", { class: "hint", id: "thr-hint" }, "Quote collected on the curve before it moves to a pool.")),
      h("p", { class: "hint full" }, "Owner, partner fee recipient, LP partner and leftover receiver all use the connected wallet."),
      h("div", { class: "actions full" }, connectButton, previewButton, createButton),
    ),
    walletLine,
    status,
    errors,
    planBox,
    resultBox,
  );

  const showErrors = (list: readonly string[]): void => {
    errors.replaceChildren(h("ul", {}, ...list.map((e) => h("li", {}, e))));
    errors.hidden = list.length === 0;
  };

  const refreshButtons = (): void => {
    const onGiwa = wallet?.chainId === giwaSepolia.id;
    previewButton.disabled = !wallet || Boolean(sentHash);
    const ownerMatches = Boolean(plan && wallet && plan.owner.toLowerCase() === wallet.account.toLowerCase());
    createButton.disabled = !(plan && simulated && ownerMatches && !sentHash);
    connectButton.textContent = wallet ? "Wallet connected" : "Connect wallet";
    connectButton.disabled = Boolean(wallet);
    walletLine.textContent = wallet
      ? `Connected ${short(wallet.account)} on chain ${wallet.chainId}${onGiwa ? "" : " (the wallet will be asked to switch to GIWA Sepolia)"}.`
      : "Wallet not connected.";
  };

  const invalidatePlan = (): void => {
    if (sentHash) return;
    plan = undefined;
    simulated = false;
    planBox.hidden = true;
    refreshButtons();
  };

  const syncWallet = async (): Promise<void> => {
    try {
      const next = await readState();
      const changed = next?.account !== wallet?.account || next?.chainId !== wallet?.chainId;
      wallet = next;
      if (changed) invalidatePlan();
      refreshButtons();
    } catch {
      /* a locked wallet simply reads as disconnected */
    }
  };

  supplyInput.addEventListener("input", invalidatePlan);
  thresholdInput.addEventListener("input", invalidatePlan);
  onWalletChange(() => void syncWallet());
  void syncWallet();

  connectButton.addEventListener("click", async () => {
    showErrors([]);
    try {
      wallet = await connect();
      refreshButtons();
    } catch (error) {
      showErrors([errorText(error)]);
    }
  });

  previewButton.addEventListener("click", async () => {
    if (!wallet) return;
    showErrors([]);
    invalidatePlan();
    let saleSupply: bigint;
    let quoteThreshold: bigint;
    try {
      if (!/^\d+$/.test(supplyInput.value.trim())) throw new Error("Tokens sold must be a whole number.");
      if (!/^\d+(\.\d+)?$/.test(thresholdInput.value.trim())) throw new Error("Graduation threshold must be a number like 0.1.");
      quoteThreshold = parseEther(thresholdInput.value.trim());
      saleSupply = 0n; // set after the template's decimals are known
    } catch (error) {
      showErrors([errorText(error)]);
      return;
    }
    previewButton.disabled = true;
    status.textContent = `Reading template #${TEMPLATE.configId} from the registry…`;
    try {
      const c = await getClient();
      const block = await readBlockNumber(c);
      const template = await getAmmoraV4ConfigAtBlock(c, launch.configRegistry, TEMPLATE.configId, block);
      saleSupply = parseUnits(supplyInput.value.trim(), Number(template.config.tokenDecimals));
      const account = wallet.account;
      plan = planOwnPolicy(template, {
        configOwner: account,
        partnerRecipient: account,
        liquidityPartner: account,
        leftoverReceiver: account,
        saleSupply,
        quoteThreshold,
      });
      renderPlan(plan, Number(template.config.tokenDecimals), block);

      status.textContent = "Simulating the exact transaction as the connected wallet…";
      await c.call({ account, to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value });
      simulated = true;
      status.textContent = "Simulation passed. Review every line, then approve in your wallet.";
      planBox.append(h("p", { class: "status" }, badge("live", "simulation passed"), " The registry accepts this call from the connected wallet."));
    } catch (error) {
      simulated = false;
      status.textContent = "";
      showErrors([errorText(error)]);
    } finally {
      refreshButtons();
    }
  });

  function renderPlan(p: OwnPolicyPlan, decimals: number, block: bigint): void {
    const e = p.economics;
    const lp = p.config.liquidityDistribution;
    const rows: Array<[string, string]> = [
      ["Template", `#${TEMPLATE.configId} ${short(TEMPLATE.configHash, 10, 8)} (read at block ${block})`],
      ["Owner and all recipients", p.owner],
      ["Total supply", `${fmtUnits(e.totalSupplyRaw, decimals)} tokens`],
      ["Sold on the curve", `${fmtUnits(e.saleAllocationRaw, decimals)} tokens`],
      ["Reserved for the graduation pool", `${fmtUnits(e.grossMigrationBaseRaw, decimals)} tokens`],
      ["Graduates at", `${formatEther(p.config.migrationQuoteThreshold)} WETH`],
      ["Cliff fee (from template)", `${p.config.cliffFeeBps / 100}%`],
      ["Creator share of non-protocol fees", `${p.config.creatorShareOfNonProtocolBps / 100}%`],
      ["Pool fee after graduation", `${p.config.postMigrationFeeBps / 100}%`],
      ["LP locked forever", `partner ${lp.partnerPermanentLockedBps / 100}% · creator ${lp.creatorPermanentLockedBps / 100}%`],
      ["Budget check", p.budget.ok ? "passes: supply covers curve sales plus the reserved pool inventory" : "FAILS"],
      ["Sends to", p.transaction.to],
      ["Value", `${formatEther(p.transaction.value)} ETH`],
      ["Review hash", p.reviewHash],
    ];
    planBox.replaceChildren(
      h("h3", {}, "Policy plan ", badge("demo", "not sent")),
      h("dl", {}, ...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
    );
    planBox.hidden = false;
  }

  createButton.addEventListener("click", async () => {
    if (!plan || !wallet || !simulated || sentHash) return;
    const reviewed = plan;
    showErrors([]);
    createButton.disabled = true;
    previewButton.disabled = true;
    status.textContent = "Waiting for your approval in the wallet…";
    try {
      sentHash = await sendReviewed(wallet.account as Address, reviewed.transaction);
    } catch (error) {
      status.textContent = "";
      showErrors([`Not sent: ${errorText(error)}`]);
      refreshButtons();
      return;
    }
    const link = h("a", { href: txUrl(sentHash), rel: "noopener noreferrer" }, short(sentHash, 10, 8));
    status.replaceChildren("Sent ", link, ". Waiting for the receipt. Do not send it again.");
    try {
      const c = await getClient();
      const receipt = await c.waitForTransactionReceipt({ hash: sentHash, timeout: 240_000 });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      const created = parseAmmoraV4ConfigCreatedReceipt(receipt, launch.configRegistry);
      if (created.owner.toLowerCase() !== reviewed.owner.toLowerCase()) throw new Error("Receipt owner does not match the reviewed owner.");
      const stored = await getAmmoraV4ConfigAtBlock(c, launch.configRegistry, created.configId, receipt.blockNumber);
      const mismatches = (
        [
          ["totalSupply", stored.config.totalSupply, reviewed.config.totalSupply],
          ["migrationBaseThreshold", stored.config.migrationBaseThreshold, reviewed.config.migrationBaseThreshold],
          ["migrationQuoteThreshold", stored.config.migrationQuoteThreshold, reviewed.config.migrationQuoteThreshold],
          ["partnerRecipient", stored.config.partnerRecipient.toLowerCase(), reviewed.config.partnerRecipient.toLowerCase()],
        ] as const
      ).filter(([, a, b]) => a !== b);
      if (mismatches.length > 0) throw new Error(`Stored Config differs from the plan: ${mismatches.map(([k]) => k).join(", ")}`);

      const record: CreatedPolicy = {
        configId: created.configId.toString(),
        configHash: created.configHash,
        txHash: sentHash,
        block: receipt.blockNumber.toString(),
        owner: created.owner,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
      status.replaceChildren("Confirmed in block ", receipt.blockNumber.toString(), ". ", link);
      resultBox.hidden = false;
      resultBox.replaceChildren(
        h("h3", {}, "Policy created ", badge("live", `#${record.configId}`)),
        h("dl", {}, h("dt", {}, "Config hash"), h("dd", {}, record.configHash), h("dt", {}, "Matches the plan"), h("dd", {}, "yes: supply, pool reserve, threshold, partner recipient")),
        h("p", { class: "status" }, "Next: a test launch through graduation qualifies it for real creation."),
      );
    } catch (error) {
      showErrors([`Sent, but could not confirm yet: ${errorText(error)}. Check the transaction link before doing anything else.`]);
    }
  });
}
