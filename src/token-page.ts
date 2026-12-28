/**
 * One launch: price, progress, buy and sell, ETH to WETH, and graduation.
 *
 * Every trade is re-planned at a fresh confirmed block right before it is signed, the approval is
 * exactly the input, and a sent transaction is never resent. The final buy that reaches the end
 * of the curve needs an explicit tick; graduation is its own button and its own transaction.
 */
import { erc20Abi, formatUnits, type Address, type PublicClient } from "viem";
import { ammoraLaunchFactoryV4Abi, parseAmmoraV4MigratedReceipt, parseAmmoraV4SwapReceipt } from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY } from "./anewonefun";
import { addressUrl, launch, readBlockNumber, reader, txUrl } from "./chain";
import {
  CURVE_STATUS,
  DEFAULT_SLIPPAGE_BPS,
  graduationBuyInput,
  planMigration,
  planTrade,
  readCurve,
  spotPriceScaled,
  statusLabel,
  type CurveView,
  type Side,
  type TradePlan,
} from "./curve";
import { badge, errorText, fmtSig, fmtUnits, h, parseAmount, short } from "./dom";
import { planRevoke, planUnwrap, planWrap, type PlainTx } from "./funding";
import { readWalrusMetadata, type ReadMetadata } from "./metadata";
import { connectWallet, getWallet, subscribeWallet } from "./session";
import { SentButUnconfirmed, sendAndConfirm, approveExact, type SendStep } from "./tx";

interface Balances {
  readonly eth: bigint;
  readonly weth: bigint;
  readonly token: bigint;
  readonly wethAllowance: bigint;
  readonly tokenAllowance: bigint;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function mountTokenPage(container: HTMLElement, curve: Address): () => void {
  let client: PublicClient | undefined;
  let view: CurveView | undefined;
  let meta: ReadMetadata | undefined;
  let balances: Balances | undefined;
  let side: Side = "buy";
  let shown: TradePlan | undefined;
  let busy = false;
  let alive = true;

  const getClient = async (): Promise<PublicClient> => (client ??= await reader());

  // ---- elements ------------------------------------------------------------------------------

  const head = h("div", { class: "tokenhead" });
  const stats = h("dl", { class: "stats" });
  const progress = h("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, h("span", {}));
  const asOf = h("p", { class: "status" }, "Reading the launch from GIWA Sepolia…");
  const refreshButton = h("button", { type: "button" }, "Refresh");

  const walletLine = h("p", { class: "status" });
  const connectButton = h("button", { type: "button" }, "Connect wallet");
  const balanceBox = h("dl", { class: "stats compact" });
  const cleanup = h("div", { class: "cleanup" });

  const buyTab = h("button", { type: "button", class: "tab on", "aria-pressed": "true" }, "Buy");
  const sellTab = h("button", { type: "button", class: "tab", "aria-pressed": "false" }, "Sell");
  const amountInput = h("input", { type: "text", inputmode: "decimal", placeholder: "0.01", autocomplete: "off", "aria-describedby": "amount-hint" });
  const amountHint = h("span", { class: "hint", id: "amount-hint" }, "WETH to spend.");
  const slippageInput = h("input", { type: "text", inputmode: "decimal", value: String(DEFAULT_SLIPPAGE_BPS / 100), "aria-describedby": "slip-hint" });
  const quoteButton = h("button", { type: "button", class: "primary" }, "Get quote");
  const sendButton = h("button", { type: "button", disabled: true }, "Buy");
  const finalBox = h("label", { class: "consent", hidden: true }, h("input", { type: "checkbox" }), h("span", {}, ""));
  const finalCheck = finalBox.querySelector("input") as HTMLInputElement;
  const quoteBox = h("div", { class: "plan", "aria-live": "polite", hidden: true });
  const tradeBox = h(
    "div",
    { class: "trade" },
    h("div", { class: "tabs", role: "group", "aria-label": "Trade side" }, buyTab, sellTab),
    h("div", { class: "launch" },
      h("label", {}, "Amount", amountInput, amountHint),
      h("label", {}, "Slippage (%)", slippageInput, h("span", { class: "hint", id: "slip-hint" }, "The swap reverts if the price moves more than this.")),
      h("div", { class: "actions full" }, quoteButton, sendButton),
    ),
    finalBox,
    quoteBox,
  );

  const wrapInput = h("input", { type: "text", inputmode: "decimal", placeholder: "0.1", autocomplete: "off" });
  const wrapButton = h("button", { type: "button" }, "Wrap ETH → WETH");
  const unwrapButton = h("button", { type: "button" }, "Unwrap WETH → ETH");
  const fundingBox = h(
    "div",
    { class: "funding" },
    h("h3", {}, "WETH"),
    h("p", { class: "sub" }, "The curve trades WETH, so wrap ETH first. A little ETH always stays unwrapped for gas."),
    h("div", { class: "launch" }, h("label", {}, "Amount", wrapInput), h("div", { class: "actions" }, wrapButton, unwrapButton)),
  );

  // Nothing to trade until the first read proves the curve and its status.
  tradeBox.hidden = true;
  fundingBox.hidden = true;
  const graduationBox = h("div", { class: "graduation" });
  const log = h("ol", { class: "log" });
  /** Pinned to the bottom of the screen, so the current step and any error are always in view. */
  const activityText = h("div", { class: "activitytext" });
  const activityClose = h("button", { type: "button", class: "activityclose", "aria-label": "Dismiss" }, "×");
  const activity = h("div", { class: "activity", role: "status", "aria-live": "polite", hidden: true }, activityText, activityClose);
  activityClose.addEventListener("click", () => {
    activity.hidden = true;
  });

  container.replaceChildren(
    h("p", { class: "back" }, h("a", { href: "#/" }, "← All launches")),
    h("section", { class: "panel" }, head, progress, stats, h("div", { class: "actions" }, refreshButton), asOf),
    h(
      "section",
      { class: "panel", "aria-labelledby": "trade-h" },
      h("h2", { id: "trade-h" }, "Trade"),
      h("div", { class: "actions" }, connectButton),
      walletLine,
      balanceBox,
      cleanup,
      tradeBox,
      fundingBox,
    ),
    h("section", { class: "panel", "aria-labelledby": "grad-h" }, h("h2", { id: "grad-h" }, "Graduation"), graduationBox),
    h("section", { class: "panel", "aria-labelledby": "log-h" }, h("h2", { id: "log-h" }, "This session"), log),
    activity,
  );

  // ---- helpers -------------------------------------------------------------------------------

  const say = (kind: "info" | "error" | "working", ...parts: Array<string | Node>): void => {
    activity.className = `activity ${kind}`;
    activityText.replaceChildren(...parts);
    activity.hidden = false;
  };

  const showErrors = (list: readonly string[]): void => {
    if (list.length === 0) {
      if (activity.classList.contains("error")) activity.hidden = true;
      return;
    }
    say("error", list.join(" "));
  };

  /** Record a step in the session log and show it in the pinned bar. */
  const note = (...parts: Array<string | Node>): void => {
    const item = h("li", {}, ...parts);
    log.prepend(item);
    say(busy ? "working" : "info", ...Array.from(item.childNodes, (node) => node.cloneNode(true)));
  };

  const onStep = (step: SendStep): void => {
    if (step.kind === "simulating") note(`${step.label}: simulating…`);
    else if (step.kind === "signing") note(`${step.label}: approve it in your wallet.`);
    else if (step.kind === "sent") note(`${step.label}: sent `, h("a", { href: txUrl(step.hash), rel: "noopener noreferrer" }, short(step.hash, 10, 8)), ". Waiting for confirmations. Do not send it again.");
    else note(`${step.label}: confirmed in block ${step.block}.`);
  };

  /** Set while the bar shows why the last action failed, so a later read error adds to it instead of hiding it. */
  let actionFailed = false;

  const reportFailure = (label: string, error: unknown): void => {
    const parts: Array<Node | string> =
      error instanceof SentButUnconfirmed
        ? [`${error.message} Open `, h("a", { href: txUrl(error.hash), rel: "noopener noreferrer" }, "the transaction"), " and wait for it before doing anything else. It will not be resent."]
        : [`${label} failed: ${errorText(error)}`];
    log.prepend(h("li", { class: "err" }, ...parts));
    say("error", ...parts.map((part) => (typeof part === "string" ? part : part.cloneNode(true))));
    actionFailed = true;
  };

  /**
   * readCurve proved the curve came from the reviewed factory, and the core check proved that
   * factory reads the reviewed registry, so the config id alone names the Jangivillage policy here.
   */
  const policyMatches = (): boolean => view?.state.configId === ANEWONEFUN_POLICY.configId;

  const sideLabel = (): string => (side === "buy" ? "Buy" : "Sell");

  /** The send button is only prominent when a reviewed quote is on screen and nothing is running. */
  const refreshSend = (): void => {
    const ready = Boolean(shown) && !busy;
    sendButton.disabled = !ready;
    sendButton.classList.toggle("primary", ready);
    quoteButton.classList.toggle("primary", !shown);
    sendButton.textContent = busy ? "Working…" : shown?.finalBuy ? "Final buy" : sideLabel();
  };

  const invalidateQuote = (): void => {
    shown = undefined;
    quoteBox.hidden = true;
    refreshSend();
  };

  const setSide = (next: Side): void => {
    side = next;
    buyTab.classList.toggle("on", side === "buy");
    sellTab.classList.toggle("on", side === "sell");
    buyTab.setAttribute("aria-pressed", String(side === "buy"));
    sellTab.setAttribute("aria-pressed", String(side === "sell"));
    amountHint.textContent = side === "buy" ? "WETH to spend." : `${view?.base.symbol ?? "Tokens"} to sell.`;
    finalBox.hidden = true;
    finalCheck.checked = false;
    invalidateQuote();
  };

  // ---- reads ---------------------------------------------------------------------------------

  async function readBalances(c: PublicClient, account: Address, v: CurveView): Promise<Balances> {
    const at = { blockNumber: v.block };
    const [eth, weth, token, wethAllowance, tokenAllowance] = await Promise.all([
      c.getBalance({ address: account, ...at }),
      c.readContract({ address: v.state.quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [account], ...at }),
      c.readContract({ address: v.state.baseToken, abi: erc20Abi, functionName: "balanceOf", args: [account], ...at }),
      c.readContract({ address: v.state.quoteToken, abi: erc20Abi, functionName: "allowance", args: [account, curve], ...at }),
      c.readContract({ address: v.state.baseToken, abi: erc20Abi, functionName: "allowance", args: [account, curve], ...at }),
    ]);
    return { eth, weth, token, wethAllowance, tokenAllowance };
  }

  /** Coalesce overlapping refreshes: the public RPC is paced, so two full reads would double the wait. */
  let loading: Promise<void> | undefined;
  let again = false;
  function load(): Promise<void> {
    if (loading) {
      again = true;
      return loading;
    }
    loading = readAll().finally(() => {
      loading = undefined;
      if (again && alive) {
        again = false;
        void load();
      }
    });
    return loading;
  }

  async function readAll(): Promise<void> {
    refreshButton.disabled = true;
    try {
      const c = await getClient();
      const block = await readBlockNumber(c);
      view = await readCurve(c, curve, block);
      if (meta === undefined) {
        const uri = await c.readContract({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: "creatorMetadataURI", args: [curve], blockNumber: block });
        meta = (await readWalrusMetadata(uri).catch(() => undefined)) ?? { description: "", image: "" };
      }
      const account = getWallet()?.account;
      balances = account ? await readBalances(c, account, view) : undefined;
      if (!alive) return;
      render();
    } catch (error) {
      if (!alive) return;
      asOf.textContent = "";
      const text = `Could not read this launch: ${errorText(error)}`;
      if (actionFailed && !activity.hidden) activityText.append(h("br"), text);
      else showErrors([text]);
    } finally {
      refreshButton.disabled = false;
    }
  }

  // ---- rendering -----------------------------------------------------------------------------

  function render(): void {
    if (!view) return;
    const v = view;
    const s = v.state;
    const q = v.quote;
    const price = spotPriceScaled(s.sqrtPrice, v.base.decimals);
    const marketCap = (price * v.totalSupply) / 10n ** BigInt(v.base.decimals);

    head.replaceChildren(
      meta?.image ? h("img", { class: "tokenimg", src: meta.image, alt: "", width: "72", height: "72", referrerpolicy: "no-referrer", loading: "lazy" }) : h("div", { class: "tokenimg empty", "aria-hidden": "true" }, v.base.symbol.slice(0, 2)),
      h(
        "div",
        {},
        h("h1", {}, v.base.name, " ", h("span", { class: "sym" }, `$${v.base.symbol}`), " ", badge(s.status === CURVE_STATUS.MIGRATED ? "live" : s.status === CURVE_STATUS.READY_TO_MIGRATE ? "qualified" : "demo", statusLabel(s.status))),
        meta?.description ? h("p", { class: "sub" }, meta.description) : null,
        policyMatches() ? null : h("p", { class: "notice" }, "This launch is not on the Jangivillage policy. It is shown read-only."),
      ),
    );

    const pct = Math.min(100, v.progressBps / 100);
    progress.setAttribute("aria-valuenow", pct.toFixed(2));
    progress.setAttribute("aria-label", `Graduation progress ${pct.toFixed(2)}%`);
    (progress.firstElementChild as HTMLElement).style.width = `${pct}%`;

    const rows: Array<[string, string | Node]> = [
      ["Price", `${fmtSig(price, q.decimals + 18)} ${q.symbol}`],
      ["Market cap", `${fmtSig(marketCap, q.decimals + 18)} ${q.symbol}`],
      [
        "Raised",
        s.status === CURVE_STATUS.MIGRATED
          ? `Graduated. The raised ${q.symbol} now sits in the pool.`
          : `${fmtSig(s.quoteReserve, q.decimals)} / ${fmtUnits(s.migrationQuoteThreshold, q.decimals)} ${q.symbol} (${pct.toFixed(2)}%)`,
      ],
      ["Trading fee now", `${s.currentFeeBps / 100}%`],
      ["Token", h("a", { href: addressUrl(s.baseToken), rel: "noopener noreferrer" }, short(s.baseToken))],
      ["Curve", h("a", { href: addressUrl(v.curve), rel: "noopener noreferrer" }, short(v.curve))],
      ["Creator", h("a", { href: addressUrl(s.creator), rel: "noopener noreferrer" }, short(s.creator))],
      ["Policy", `#${s.configId}`],
    ];
    stats.replaceChildren(...rows.flatMap(([k, val]) => [h("dt", {}, k), h("dd", {}, val)]));
    asOf.textContent = `As of confirmed block ${v.block}. Public RPC data can lag a few seconds.`;

    renderWallet();
    renderGraduation();
    const tradable = s.status === CURVE_STATUS.ACTIVE && policyMatches();
    tradeBox.hidden = !tradable;
    fundingBox.hidden = !tradable;
    quoteButton.disabled = busy || !tradable || !getWallet();
    refreshSend();
  }

  function renderWallet(): void {
    const wallet = getWallet();
    connectButton.hidden = Boolean(wallet);
    walletLine.textContent = wallet ? `Connected ${short(wallet.account)}.` : "Connect a wallet to trade. Quotes need one so the plan names you as the recipient.";
    if (!wallet || !balances || !view) {
      balanceBox.replaceChildren();
      cleanup.replaceChildren();
      return;
    }
    const v = view;
    balanceBox.replaceChildren(
      h("dt", {}, "ETH"), h("dd", {}, fmtUnits(balances.eth, 18, 6)),
      h("dt", {}, v.quote.symbol), h("dd", {}, fmtUnits(balances.weth, v.quote.decimals, 6)),
      h("dt", {}, v.base.symbol), h("dd", {}, fmtUnits(balances.token, v.base.decimals, 2)),
    );
    const leftovers = [
      { token: v.state.quoteToken, symbol: v.quote.symbol, decimals: v.quote.decimals, amount: balances.wethAllowance },
      { token: v.state.baseToken, symbol: v.base.symbol, decimals: v.base.decimals, amount: balances.tokenAllowance },
    ];
    cleanup.replaceChildren(
      ...leftovers
        .filter((item) => item.amount > 0n)
        .map(({ token, symbol, decimals, amount }) => {
          const revoke = h("button", { type: "button" }, `Revoke ${symbol} allowance`);
          revoke.disabled = busy;
          revoke.addEventListener("click", () => void run(`Revoke ${symbol}`, async (c, account) => {
            await sendAndConfirm(c, account, planRevoke(token, curve), `Revoke ${symbol}`, onStep);
          }));
          return h("p", { class: "status" }, `The curve may still spend ${fmtSig(amount, decimals)} of your ${symbol}. `, revoke);
        }),
    );
  }

  function renderGraduation(): void {
    if (!view) return;
    const s = view.state;
    const q = view.quote;
    if (s.status === CURVE_STATUS.MIGRATED) {
      graduationBox.replaceChildren(
        h("p", {}, badge("live", "graduated"), " Trading moved to its pool. The pool's LP is locked forever."),
        h("dl", { class: "stats" }, h("dt", {}, "Pool"), h("dd", {}, h("a", { href: addressUrl(s.canonicalPool), rel: "noopener noreferrer" }, s.canonicalPool))),
      );
      return;
    }
    if (s.status === CURVE_STATUS.READY_TO_MIGRATE) {
      const go = h("button", { type: "button", class: "primary" }, "Graduate to pool");
      go.disabled = busy || !getWallet();
      go.addEventListener("click", () => void graduate());
      graduationBox.replaceChildren(
        h("p", {}, badge("qualified", "ready"), " The curve is full. Graduation is one permissionless transaction that seeds the pool and locks its LP. Anyone can send it."),
        h("div", { class: "actions" }, go),
      );
      return;
    }
    const left = s.migrationQuoteThreshold > s.quoteReserve ? s.migrationQuoteThreshold - s.quoteReserve : 0n;
    const fillInput = graduationBuyInput(s);
    const fill = h("button", { type: "button" }, `Fill in a final buy of ${fmtUnits(fillInput, q.decimals, 4)} ${q.symbol}`);
    fill.disabled = busy || !policyMatches() || fillInput === 0n;
    fill.addEventListener("click", () => {
      setSide("buy");
      amountInput.value = formatUnits(fillInput, q.decimals);
      // If the wallet is short of WETH, suggest wrapping exactly the difference.
      const shortfall = balances && balances.weth < fillInput ? fillInput - balances.weth : 0n;
      wrapInput.value = shortfall > 0n ? formatUnits(shortfall, 18) : "";
      note(
        shortfall > 0n
          ? `Final buy filled in. Wrap ${fmtUnits(shortfall, 18, 4)} ETH first, then get the quote and tick the final-buy box.`
          : "Final buy filled in. Get the quote, tick the final-buy box, then press Final buy.",
      );
      amountInput.focus();
    });
    graduationBox.replaceChildren(
      h("p", {}, `Graduates when ${fmtUnits(s.migrationQuoteThreshold, q.decimals)} ${q.symbol} has been raised; about ${fmtSig(left, q.decimals)} ${q.symbol} to go before fees. The buy that reaches it uses only what is needed and returns the rest. Graduation is then a separate transaction.`),
      h("div", { class: "actions" }, fill),
      h("p", { class: "status" }, "The amount includes the trading fee and a 3% margin. Whatever the curve does not need comes back in the same transaction."),
    );
  }

  function renderQuote(plan: TradePlan | undefined, reason?: string): void {
    if (!view) return;
    const v = view;
    if (!plan) {
      quoteBox.replaceChildren(h("p", { class: "status err" }, reason ?? ""));
      quoteBox.hidden = !reason;
      return;
    }
    const inDec = plan.side === "buy" ? v.quote.decimals : v.base.decimals;
    const outDec = plan.side === "buy" ? v.base.decimals : v.quote.decimals;
    const inSym = plan.side === "buy" ? v.quote.symbol : v.base.symbol;
    const outSym = plan.side === "buy" ? v.base.symbol : v.quote.symbol;
    const rows: Array<[string, string]> = [
      ["You pay", `${fmtSig(plan.fill.consumedAmountIn, inDec)} ${inSym}`],
      ...(plan.fill.refundableAmountIn > 0n ? ([["Returned to you", `${fmtSig(plan.fill.refundableAmountIn, inDec)} ${inSym}`]] as Array<[string, string]>) : []),
      ["You receive about", `${fmtSig(plan.quote.amountOut, outDec)} ${outSym}`],
      ["At least", `${fmtSig(plan.minimumAmountOut, outDec)} ${outSym}`],
      ["Fee", `${fmtSig(plan.quote.fee, v.quote.decimals)} ${v.quote.symbol}`],
      ["Approval asked", `exactly ${fmtSig(plan.approval.amount, inDec)} ${inSym}, to the curve`],
      ["Quoted at block", plan.block.toString()],
    ];
    quoteBox.replaceChildren(
      h("h3", {}, plan.finalBuy ? "Final buy " : "Quote ", badge(plan.finalBuy ? "qualified" : "live", plan.finalBuy ? "finishes the curve" : "simulates next")),
      h("dl", {}, ...rows.flatMap(([k, val]) => [h("dt", {}, k), h("dd", {}, val)])),
    );
    quoteBox.hidden = false;
  }

  // ---- actions -------------------------------------------------------------------------------

  /** Run one user action with the wallet, then re-read everything. Never runs two at once. */
  async function run(label: string, action: (c: PublicClient, account: Address) => Promise<void>): Promise<void> {
    if (busy) return;
    const wallet = getWallet();
    if (!wallet) {
      showErrors(["Connect a wallet first."]);
      return;
    }
    busy = true;
    actionFailed = false;
    showErrors([]);
    refreshSend();
    render();
    try {
      await action(await getClient(), wallet.account);
    } catch (error) {
      reportFailure(label, error);
    } finally {
      busy = false;
      if (activity.classList.contains("working")) activity.classList.replace("working", "info");
      invalidateQuote();
      await load();
    }
  }

  function readTradeInputs(): { amountIn: bigint; slippageBps: number } {
    if (!view) throw new Error("The launch has not loaded yet.");
    const decimals = side === "buy" ? view.quote.decimals : view.base.decimals;
    const amountIn = parseAmount(amountInput.value, decimals);
    const slip = slippageInput.value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(slip)) throw new Error("Slippage must be a percentage like 1 or 0.5.");
    const slippageBps = Math.round(Number(slip) * 100);
    return { amountIn, slippageBps };
  }

  /** A fresh confirmed block, the view at it, and that block's timestamp for the deadline. */
  async function freshPlan(c: PublicClient, account: Address): Promise<{ result: Awaited<ReturnType<typeof planTrade>> }> {
    const { amountIn, slippageBps } = readTradeInputs();
    const block = await readBlockNumber(c);
    const [fresh, { timestamp }] = await Promise.all([readCurve(c, curve, block), c.getBlock({ blockNumber: block })]);
    view = fresh;
    const result = await planTrade(c, view, { side, amountIn, recipient: account, slippageBps, finalBuyAccepted: finalCheck.checked }, timestamp);
    return { result };
  }

  async function quote(): Promise<void> {
    const wallet = getWallet();
    if (!wallet || busy) return;
    showErrors([]);
    invalidateQuote();
    quoteButton.disabled = true;
    quoteButton.textContent = "Quoting…";
    try {
      readTradeInputs();
      say("working", "Getting a quote at a fresh confirmed block…");
      const { result } = await freshPlan(await getClient(), wallet.account);
      if (result.ok) {
        shown = result.plan;
        renderQuote(result.plan);
        refreshSend();
        say("info", `Quote ready. Review it, then press ${sendButton.textContent}.`);
      } else {
        if (result.needsFinalBuyConsent && result.fill && view) {
          finalBox.hidden = false;
          (finalBox.lastElementChild as HTMLElement).textContent =
            `This is the final buy. It uses about ${fmtSig(result.fill.consumedAmountIn, view.quote.decimals)} ${view.quote.symbol} and returns ${fmtSig(result.fill.refundableAmountIn, view.quote.decimals)} ${view.quote.symbol}. After it, the launch is ready to graduate. Tick the box to get the final quote.`;
          say("info", "This buy finishes the curve. Tick the final-buy box to continue.");
        } else {
          say("error", result.reason);
        }
        renderQuote(undefined, result.reason);
      }
      render();
    } catch (error) {
      showErrors([errorText(error)]);
    } finally {
      quoteButton.disabled = busy || !getWallet();
      quoteButton.textContent = "Get quote";
    }
  }

  async function trade(): Promise<void> {
    const reviewed = shown;
    if (!reviewed) return;
    await run(reviewed.side === "buy" ? "Buy" : "Sell", async (c, account) => {
      // Re-plan at a fresh block; refuse if the kind of fill changed since the person looked.
      note("Re-checking the quote at a fresh confirmed block. Your wallet opens next.");
      const { result } = await freshPlan(c, account);
      if (!result.ok) throw new Error(result.reason);
      const plan = result.plan;
      if (plan.fill.kind !== reviewed.fill.kind || plan.approval.amount !== reviewed.approval.amount || plan.side !== reviewed.side) {
        throw new Error("The curve moved since the quote. Review the new quote and try again.");
      }
      const held = await c.readContract({ address: plan.tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [account], blockNumber: plan.block });
      if (held < plan.approval.amount) throw new Error(plan.side === "buy" ? "Not enough WETH. Wrap some ETH first." : "You do not hold that many tokens.");

      await approveExact(c, account, plan.approval, onStep);
      const label = plan.finalBuy ? "Final buy" : plan.side === "buy" ? "Buy" : "Sell";
      const receipt = await sendAndConfirm(c, account, plan.transaction, label, onStep);
      const swap = parseAmmoraV4SwapReceipt(receipt, curve, {
        trader: account,
        recipient: account,
        baseForQuote: plan.side === "sell",
        requestedAmountIn: plan.approval.amount,
        minimumAmountOut: plan.minimumAmountOut,
      });
      const v = view as CurveView;
      const inDec = plan.side === "buy" ? v.quote.decimals : v.base.decimals;
      const outDec = plan.side === "buy" ? v.base.decimals : v.quote.decimals;
      note(
        `${label} done: paid ${fmtSig(swap.consumedAmountIn, inDec)}, received ${fmtSig(swap.amountOut, outDec)}`,
        swap.amountLeft > 0n ? `, returned ${fmtSig(swap.amountLeft, inDec)}.` : ".",
      );
      if (plan.finalBuy) note("The curve is full. Next: revoke the unused approval above, then press Graduate to pool.");
      else if (swap.amountLeft > 0n) note("Part of the approval is unused. Revoke it from the wallet box.");
    });
  }

  async function graduate(): Promise<void> {
    await run("Graduate", async (c, account) => {
      note("Checking at a fresh confirmed block that the curve is ready. Your wallet opens next.");
      const block = await readBlockNumber(c);
      view = await readCurve(c, curve, block);
      const plan = await planMigration(c, view, account);
      const receipt = await sendAndConfirm(c, account, plan.transaction, "Graduate", onStep);
      const migrated = parseAmmoraV4MigratedReceipt(receipt, curve);
      note("Graduated to pool ", h("a", { href: addressUrl(migrated.canonicalPool), rel: "noopener noreferrer" }, short(migrated.canonicalPool)), ".");
      const after = await readCurve(c, curve, receipt.blockNumber);
      if (after.state.status !== CURVE_STATUS.MIGRATED || !same(after.state.canonicalPool, migrated.canonicalPool)) {
        throw new Error("The graduation receipt and the curve state disagree. Check the transaction before doing anything else.");
      }
    });
  }

  async function fund(kind: "wrap" | "unwrap"): Promise<void> {
    await run(kind === "wrap" ? "Wrap" : "Unwrap", async (c, account) => {
      const amount = parseAmount(wrapInput.value, 18);
      const block = await readBlockNumber(c);
      const plan =
        kind === "wrap"
          ? planWrap(amount, await c.getBalance({ address: account, blockNumber: block }))
          : planUnwrap(amount, await c.readContract({ address: (view as CurveView).state.quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [account], blockNumber: block }));
      if (!plan.ok) throw new Error(plan.reason);
      const tx: PlainTx = plan.tx;
      await sendAndConfirm(c, account, tx, kind === "wrap" ? "Wrap ETH" : "Unwrap WETH", onStep);
    });
  }

  // ---- wiring --------------------------------------------------------------------------------

  buyTab.addEventListener("click", () => setSide("buy"));
  sellTab.addEventListener("click", () => setSide("sell"));
  for (const input of [amountInput, slippageInput]) input.addEventListener("input", invalidateQuote);
  finalCheck.addEventListener("change", () => {
    invalidateQuote();
    // Ticking is the consent the quote was waiting for, so ask again straight away.
    if (finalCheck.checked && !busy) void quote();
  });
  quoteButton.addEventListener("click", () => void quote());
  sendButton.addEventListener("click", () => void trade());
  wrapButton.addEventListener("click", () => void fund("wrap"));
  unwrapButton.addEventListener("click", () => void fund("unwrap"));
  refreshButton.addEventListener("click", () => void load());
  connectButton.addEventListener("click", () => {
    connectWallet().catch((error: unknown) => showErrors([errorText(error)]));
  });
  const unsubscribe = subscribeWallet(() => {
    invalidateQuote();
    void load();
  });

  return () => {
    alive = false;
    unsubscribe();
  };
}

export const curveFromHash = (hash: string): Address | undefined => {
  const match = /^#\/token\/(0x[0-9a-fA-F]{40})$/.exec(hash);
  return match ? (match[1] as Address) : undefined;
};
