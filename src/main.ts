import "./style.css";
import { erc20Abi, formatEther, type Address, type PublicClient } from "viem";
import { ammoraLaunchPoolV4Abi, getAmmoraV4ConfigAtBlock, parseAmmoraV4LaunchCreatedReceipt } from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY, isAnewOneFunPolicy } from "./anewonefun";
import { addressUrl, deployment, launch, reader, readBlockNumber, txUrl } from "./chain";
import { loadConfigs, toRow, type ConfigRow } from "./configs";
import { statusLabel } from "./curve";
import { planLaunch, type LaunchPlan } from "./launch";
import { findPolicyLaunches, type LaunchRecord } from "./launches";
import { badge, errorText, fmtUnits, h, short } from "./dom";
import { mountDocs } from "./docs";
import { mountMarketPage } from "./market-page";
import { mountOperator } from "./operator";
import { connectWallet, getWallet, subscribeWallet } from "./session";
import { curveFromHash, mountTokenPage } from "./token-page";
import { mountTokenMedia } from "./token-media";
import { SentButUnconfirmed, sendAndConfirm, type SendStep } from "./tx";

const BRAND = "JangiVillage";
const rows = new Map<bigint, ConfigRow>();
let lastPlan: LaunchPlan | undefined;
let creating = false;
let sharedClient: Promise<PublicClient> | undefined;
const getClient = (): Promise<PublicClient> => (sharedClient ??= reader().catch((error: unknown) => {
  sharedClient = undefined;
  throw error;
}));

// ---- layout ---------------------------------------------------------------------------------

const nameInput = h("input", { id: "name", name: "name", type: "text", maxlength: "64", placeholder: "Noah Coin", autocomplete: "off", required: true });
const symbolInput = h("input", { id: "symbol", name: "symbol", type: "text", maxlength: "12", placeholder: "NOAH", autocomplete: "off", required: true });
const policySelect = h("select", { id: "policy", name: "policy", disabled: true }, h("option", { value: "" }, "Reading policies from GIWA Sepolia…"));
const previewButton = h("button", { type: "submit", class: "primary", disabled: true }, "Preview launch plan");
const createButton = h("button", { type: "button", disabled: true, title: "Signing is off until a policy has been qualified." }, "Create token");
const formStatus = h("p", { class: "status", role: "status" }, "");
const errorBox = h("div", { class: "errors", role: "alert", hidden: true });
const planBox = h("div", { class: "plan", "aria-live": "polite", hidden: true });
const walletButton = h("button", { type: "button", class: "chip wallet" }, "Connect wallet");
const DOCS_HASH = "#/docs";
const MARKET_HASH = "#/market";
const docsLink = h("a", { class: "chip docs", href: DOCS_HASH }, "Docs");
const marketLink = h("a", { class: "chip docs", href: MARKET_HASH }, "Market");

const resetPlan = (): void => {
  if (creating) return;
  planBox.hidden = true;
  createButton.disabled = true;
  createButton.textContent = "Create token";
  lastPlan = undefined;
};

const media = mountTokenMedia({ name: nameInput, symbol: symbolInput }, resetPlan);

const form = h(
  "form",
  { class: "launch", novalidate: true },
  h("label", {}, "Token name", nameInput),
  h("label", {}, "Symbol", symbolInput),
  media.element,
  h("label", { class: "full" }, "Launch policy", policySelect, h("span", { class: "hint" }, "The policy fixes the curve, the fees and what happens at graduation. It cannot be changed after launch.")),
  h("div", { class: "actions full" }, previewButton, createButton),
);

const tableBody = h("tbody");
const table = h(
  "table",
  {},
  h("thead", {}, h("tr", {}, ...["#", "State", "Supply", "Graduates at", "Cliff fee", "Segments", "Status"].map((t) => h("th", { scope: "col" }, t)))),
  tableBody,
);
const tableStatus = h("p", { class: "status", role: "status" }, "Reading the newest policies from the Ammora registry…");

const launchList = h("ul", { class: "launches" });
const launchStatus = h("p", { class: "status", role: "status" }, "Looking for launches on the JangiVillage policy…");

const operatorPanel = h("section", { class: "panel operator", id: "operator", "aria-labelledby": "op-h" });
mountOperator(operatorPanel);

const home = h(
  "div",
  { class: "wrap" },
  h(
    "div",
    { class: "hero" },
    h("h1", {}, "Launch a token. ", h("em", {}, "Build a village.")),
    h("p", {}, `${BRAND} is a token launchpad on GIWA Sepolia, built on the Ammora SDK. Name your token, review the exact transaction, trade it on its curve and watch it graduate to a pool.`),
    h("p", { class: "notice" }, "Testnet only. Test ETH and test tokens carry no value. Nothing here is financial advice."),
  ),
  h("section", { class: "panel", "aria-labelledby": "launches-h" }, h("h2", { id: "launches-h" }, "Launches"), h("p", { class: "sub" }, `Tokens launched on the ${BRAND} policy #${ANEWONEFUN_POLICY.configId}. `, h("a", { href: MARKET_HASH }, "Open the market →")), launchList, launchStatus),
  h("section", { class: "panel", "aria-labelledby": "launch-h" }, h("h2", { id: "launch-h" }, "Launch a token"), h("p", { class: "sub" }, "Review first, sign last."), form, formStatus, errorBox, planBox),
  h(
    "section",
    { class: "panel", "aria-labelledby": "pol-h" },
    h("h2", { id: "pol-h" }, "Launch policies"),
    h("p", { class: "sub" }, `Read live from the Ammora config registry. Launches here always use the ${BRAND} policy; other configs are listed for transparency only.`),
    h("div", { class: "tablewrap" }, table),
    tableStatus,
  ),
  operatorPanel,
);
const tokenView = h("div", { class: "wrap", hidden: true });
const docsView = h("div", { class: "wrap", hidden: true });
mountDocs(docsView);
const marketView = h("div", { class: "wrap", hidden: true });

const app = document.getElementById("app");
if (!app) throw new Error("missing #app");
app.append(
  h(
    "header",
    { class: "bar" },
    h(
      "div",
      { class: "wrap" },
      h(
        "div",
        { class: "barleft" },
        h("a", { class: "brand", href: "#/" }, h("span", { class: "dot" }), h("span", {}, "Jangi", h("span", { class: "fun" }, "Village"))),
        h("span", { class: "byline" }, "Built by Pergamon Labs"),
      ),
      h(
        "div",
        { class: "barright" },
        marketLink,
        docsLink,
        h("span", { class: "chip testnet" }, `${deployment.chain.name} · testnet`),
        walletButton,
      ),
    ),
  ),
  h("main", { id: "main" }, home, marketView, tokenView, docsView),
  h(
    "footer",
    {},
    h(
      "div",
      { class: "wrap" },
      "Built with ",
      h("a", { href: "https://docs.ammora.org/", rel: "noopener noreferrer" }, "@ammora-protocol/sdk 0.4.4"),
      ` · factory `,
      h("a", { href: addressUrl(launch.factory), rel: "noopener noreferrer" }, short(launch.factory)),
      ` · registry `,
      h("a", { href: addressUrl(launch.configRegistry), rel: "noopener noreferrer" }, short(launch.configRegistry)),
      " · ",
      h("a", { href: "https://x.com/JangiVillage", rel: "noopener noreferrer" }, "@JangiVillage on X"),
    ),
  ),
);

// ---- wallet ---------------------------------------------------------------------------------

walletButton.addEventListener("click", () => {
  if (getWallet()) return;
  connectWallet().catch((error: unknown) => showErrors([errorText(error)]));
});
subscribeWallet((state) => {
  walletButton.textContent = state ? short(state.account) : "Connect wallet";
  walletButton.classList.toggle("on", Boolean(state));
  // A test plan is made for one operator wallet, so a wallet change voids any plan on screen.
  resetPlan();
});

// ---- policies -------------------------------------------------------------------------------

function verdictBadge(row: ConfigRow): HTMLElement {
  if (!row.enabled && row.verdict.status !== "blocked") return badge("disabled", "disabled");
  return badge(row.verdict.status, row.verdict.status === "unqualified" ? "demo only" : row.verdict.status);
}

function verdictText(row: ConfigRow): string {
  const text = row.verdict.status === "qualified" ? row.verdict.evidence : row.verdict.reason;
  return isAnewOneFunPolicy(row.identity) ? `${BRAND} policy. ${text}` : text;
}

function addRow(row: ConfigRow): void {
  if (rows.has(row.id)) return;
  rows.set(row.id, row);
  tableBody.append(
    h(
      "tr",
      { class: row.verdict.status },
      h("td", { class: "num" }, `#${row.id}`),
      h("td", {}, row.enabled ? "enabled" : "disabled"),
      h("td", { class: "num" }, fmtUnits(row.totalSupply, row.tokenDecimals, 0)),
      h("td", { class: "num" }, `${formatEther(row.migrationQuoteThreshold)} WETH`),
      h("td", { class: "num" }, `${row.cliffFeeBps / 100}%`),
      h("td", { class: "num" }, String(row.segments)),
      h("td", {}, verdictBadge(row), h("span", { class: "reason" }, verdictText(row))),
    ),
  );
  refreshPolicySelect();
}

/**
 * The launch form only ever offers JangiVillage's own policy. Other registry configs stay visible in
 * the table below for transparency, but this launchpad does not launch on them.
 */
function refreshPolicySelect(): void {
  const ours = [...rows.values()].filter((row) => isAnewOneFunPolicy(row.identity));
  if (ours.length === 0) return; // still reading; the placeholder option stays
  policySelect.replaceChildren();
  for (const row of ours) {
    const label =
      row.verdict.status === "blocked" ? "blocked"
      : !row.enabled ? "disabled"
      : row.verdict.status === "qualified" ? "open to everyone"
      : "operator test launches only";
    const option = h(
      "option",
      { value: row.id.toString(), disabled: row.verdict.status === "blocked" || !row.enabled },
      `${BRAND} policy #${row.id} · ${row.cliffFeeBps / 100}% trading fee · graduates at ${formatEther(row.migrationQuoteThreshold)} WETH · ${label}`,
    );
    policySelect.append(option);
  }
  const usable = ours.filter((row) => row.verdict.status !== "blocked" && row.enabled);
  policySelect.value = usable[0]?.id.toString() ?? "";
  policySelect.disabled = usable.length === 0;
  previewButton.disabled = usable.length === 0;
}

async function loadPolicies(): Promise<void> {
  try {
    const client = await getClient();
    // Our own policy first: it is the only one the form offers.
    const ours = toRow(await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, ANEWONEFUN_POLICY.configId, await readBlockNumber(client)));
    if (!isAnewOneFunPolicy(ours.identity)) throw new Error(`Config #${ANEWONEFUN_POLICY.configId} on chain does not match the recorded ${BRAND} policy hash.`);
    addRow(ours);
    const { block, rows: loaded } = await loadConfigs(client, 6, (row) => {
      tableStatus.textContent = `Reading policies… ${rows.size + 1} loaded`;
      addRow(row);
    });
    tableStatus.textContent = `Showing the ${BRAND} policy and the newest ${loaded.length} registry configs as of block ${block}. Block data comes from the public GIWA Sepolia RPC, which can lag.`;
  } catch (error) {
    tableStatus.classList.add("err");
    tableStatus.textContent = `Could not read the registry: ${errorText(error)}`;
    if (![...rows.values()].some((row) => isAnewOneFunPolicy(row.identity))) {
      policySelect.replaceChildren(h("option", { value: "" }, "Policy unavailable"));
    }
  }
}

// ---- launches -------------------------------------------------------------------------------

async function loadLaunches(): Promise<void> {
  try {
    const client = await getClient();
    const block = await readBlockNumber(client);
    const records = await findPolicyLaunches(client, block);
    launchList.replaceChildren();
    if (records.length === 0) {
      launchStatus.textContent = "No launches on the JangiVillage policy yet.";
      return;
    }
    launchStatus.textContent = `${records.length} launch${records.length === 1 ? "" : "es"} as of block ${block}.`;
    for (const record of records) {
      const item = h("li", {}, h("a", { href: `#/token/${record.curve}` }, short(record.token)), " ", h("span", { class: "reason" }, `block ${record.block}`));
      launchList.append(item);
      void describeLaunch(client, record, block).then((parts) => item.replaceChildren(...parts));
    }
  } catch (error) {
    launchStatus.textContent = `Could not read launches: ${errorText(error)}`;
  }
}

async function describeLaunch(client: PublicClient, record: LaunchRecord, block: bigint): Promise<Array<Node | string>> {
  try {
    const name = await client.readContract({ address: record.token, abi: erc20Abi, functionName: "name", blockNumber: block });
    const symbol = await client.readContract({ address: record.token, abi: erc20Abi, functionName: "symbol", blockNumber: block });
    const status = await client.readContract({ address: record.curve, abi: ammoraLaunchPoolV4Abi, functionName: "status", blockNumber: block });
    return [
      h("a", { href: `#/token/${record.curve}` }, name, " ", h("span", { class: "sym" }, `$${symbol}`)),
      " ",
      badge(Number(status) === 3 ? "live" : Number(status) === 2 ? "qualified" : "demo", statusLabel(Number(status))),
      " ",
      h("span", { class: "reason" }, `by ${short(record.creator)} · block ${record.block}`),
    ];
  } catch {
    return [h("a", { href: `#/token/${record.curve}` }, short(record.token)), " ", h("span", { class: "reason" }, `block ${record.block}`)];
  }
}

// ---- plan preview and creation --------------------------------------------------------------

function showErrors(errors: readonly string[]): void {
  errorBox.replaceChildren(h("ul", {}, ...errors.map((e) => h("li", {}, e))));
  errorBox.hidden = errors.length === 0;
}

function renderPlan(plan: LaunchPlan): void {
  const bytes = (plan.data.length - 2) / 2;
  const label = plan.mode === "live" ? "live" : plan.mode === "test" ? "operator test" : "demo";
  planBox.replaceChildren(
    h("h3", {}, "Transaction plan ", badge(plan.mode === "demo" ? "demo" : plan.mode === "test" ? "qualified" : "live", label)),
    h(
      "dl",
      {},
      h("dt", {}, "Sends to"), h("dd", {}, plan.to),
      h("dt", {}, "Policy"), h("dd", {}, `#${plan.configId}  ${short(plan.configHash, 10, 8)}`),
      h("dt", {}, "Token"), h("dd", {}, `${plan.input.name} (${plan.input.symbol}), ${plan.tokenDecimals} decimals`),
      h("dt", {}, "Metadata"), h("dd", {}, plan.input.metadataURI || "none"),
      h("dt", {}, "Creation fee"), h("dd", {}, `${formatEther(plan.value)} ETH`),
      h("dt", {}, "Call data"), h("dd", {}, `${bytes} bytes · ${short(plan.data, 14, 10)}`),
      ...(plan.operator ? [h("dt", {}, "Signer"), h("dd", {}, plan.operator)] : []),
    ),
    ...plan.notes.map((note) => h("p", { class: "status" }, note)),
  );
  planBox.hidden = false;
  createButton.disabled = plan.mode === "demo";
  createButton.textContent = plan.mode === "test" ? "Create test launch" : "Create token";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (creating) return;
  showErrors([]);
  resetPlan();

  const row = policySelect.value ? rows.get(BigInt(policySelect.value)) : undefined;
  if (!row) {
    showErrors(["Pick a launch policy first."]);
    return;
  }
  const uri = media.metadataURI();
  if (!uri.ok) {
    showErrors([uri.error]);
    return;
  }
  const result = planLaunch({ name: nameInput.value, symbol: symbolInput.value, metadataURI: uri.uri }, row, getWallet()?.account);
  if (!result.ok) {
    showErrors(result.errors);
    return;
  }
  lastPlan = result.plan;
  renderPlan(result.plan);
  formStatus.textContent =
    result.plan.mode === "live" ? "Review the plan. Nothing has been signed."
    : result.plan.mode === "test" ? "Operator test launch. Review the plan; the wallet asks for one signature."
    : "This policy is not qualified for real creation yet, so this is a review-only plan.";
});

const onStep = (step: SendStep): void => {
  if (step.kind === "simulating") formStatus.textContent = "Simulating the exact creation call…";
  else if (step.kind === "signing") formStatus.textContent = "Approve the creation in your wallet.";
  else if (step.kind === "sent") formStatus.replaceChildren("Sent ", h("a", { href: txUrl(step.hash), rel: "noopener noreferrer" }, short(step.hash, 10, 8)), ". Waiting for confirmations. Do not send it again.");
  else formStatus.textContent = `Confirmed in block ${step.block}. Reading the launch…`;
};

createButton.addEventListener("click", async () => {
  const plan = lastPlan;
  const wallet = getWallet();
  if (!plan || plan.mode === "demo" || creating) return;
  if (!wallet) {
    showErrors(["Connect a wallet first."]);
    return;
  }
  if (plan.mode === "test" && plan.operator?.toLowerCase() !== wallet.account.toLowerCase()) {
    showErrors(["This test plan was made for another wallet. Preview it again."]);
    return;
  }
  creating = true;
  createButton.disabled = true;
  previewButton.disabled = true;
  showErrors([]);
  try {
    const client = await getClient();
    const receipt = await sendAndConfirm(client, wallet.account, { to: plan.to as Address, data: plan.data, value: plan.value }, "Create launch", onStep);
    const created = parseAmmoraV4LaunchCreatedReceipt(receipt, launch.factory);
    if (created.configId !== plan.configId || created.configHash.toLowerCase() !== plan.configHash.toLowerCase()) {
      throw new Error("The launch receipt names a different policy than the plan.");
    }
    if (created.creator.toLowerCase() !== wallet.account.toLowerCase()) throw new Error("The launch receipt names a different creator.");
    formStatus.replaceChildren("Launched ", h("a", { href: `#/token/${created.curve}` }, `${plan.input.name} ($${plan.input.symbol})`), ` in block ${receipt.blockNumber}.`);
    location.hash = `#/token/${created.curve}`;
    void loadLaunches();
  } catch (error) {
    if (error instanceof SentButUnconfirmed) {
      formStatus.replaceChildren(error.message, " ", h("a", { href: txUrl(error.hash), rel: "noopener noreferrer" }, "Check the transaction"), " before doing anything else.");
    } else {
      showErrors([`Not created: ${errorText(error)}`]);
    }
  } finally {
    creating = false;
    previewButton.disabled = false;
    lastPlan = undefined;
    createButton.textContent = "Create token";
  }
});

// ---- routing --------------------------------------------------------------------------------

let unmountView: (() => void) | undefined;
let homeLoaded = false;

function markCurrent(link: HTMLElement, current: boolean): void {
  link.classList.toggle("on", current);
  if (current) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
}

/** Home reads start only when home is shown, so a token page does not queue behind them. */
function route(): void {
  unmountView?.();
  unmountView = undefined;
  const curve = curveFromHash(location.hash);
  const docs = location.hash === DOCS_HASH;
  const market = location.hash === MARKET_HASH;
  docsView.hidden = !docs;
  markCurrent(docsLink, docs);
  markCurrent(marketLink, market);
  home.hidden = Boolean(curve || docs || market);
  tokenView.hidden = !curve;
  marketView.hidden = !market;
  if (!curve) tokenView.replaceChildren();
  if (!market) marketView.replaceChildren();
  if (curve) {
    unmountView = mountTokenPage(tokenView, curve);
  } else if (market) {
    unmountView = mountMarketPage(marketView);
  } else if (!docs) {
    if (!homeLoaded) {
      homeLoaded = true;
      // Launches sit at the top and need few reads, so they go first in the shared queue.
      void loadLaunches();
      void loadPolicies();
    } else {
      void loadLaunches();
    }
  }
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);
route();
