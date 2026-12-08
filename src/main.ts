import "./style.css";
import { formatEther } from "viem";
import { addressUrl, deployment, launch, reader } from "./chain";
import { loadConfigs, type ConfigRow } from "./configs";
import { planLaunch, type LaunchPlan } from "./launch";

/** Tiny DOM builder. Everything from the chain or the user goes in as text, never as HTML. */
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key === "class") el.className = String(value);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return el;
}

const short = (hex: string, lead = 8, tail = 6): string => (hex.length > lead + tail + 2 ? `${hex.slice(0, lead)}…${hex.slice(-tail)}` : hex);
const badge = (kind: string, text: string): HTMLElement => h("span", { class: `badge ${kind}` }, text);

const BRAND = "AnewOneFun";
const rows = new Map<bigint, ConfigRow>();
let lastPlan: LaunchPlan | undefined;

// ---- layout ---------------------------------------------------------------------------------

const nameInput = h("input", { id: "name", name: "name", type: "text", maxlength: "64", placeholder: "Noah Coin", autocomplete: "off", required: true });
const symbolInput = h("input", { id: "symbol", name: "symbol", type: "text", maxlength: "12", placeholder: "NOAH", autocomplete: "off", required: true });
const uriInput = h("input", { id: "uri", name: "uri", type: "text", maxlength: "512", placeholder: "ipfs://… or https://… (optional)", autocomplete: "off" });
const policySelect = h("select", { id: "policy", name: "policy", disabled: true }, h("option", { value: "" }, "Reading policies from GIWA Sepolia…"));
const previewButton = h("button", { type: "submit", class: "primary", disabled: true }, "Preview launch plan");
const createButton = h("button", { type: "button", disabled: true, title: "Signing is off until a policy has been qualified." }, "Create token");
const formStatus = h("p", { class: "status", role: "status" }, "");
const errorBox = h("div", { class: "errors", role: "alert", hidden: true });
const planBox = h("div", { class: "plan", "aria-live": "polite", hidden: true });

const form = h(
  "form",
  { class: "launch", novalidate: true },
  h("label", {}, "Token name", nameInput),
  h("label", {}, "Symbol", symbolInput),
  h("label", { class: "full" }, "Metadata URI", uriInput, h("span", { class: "hint" }, "Where the token's image and description live. Optional.")),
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

const app = document.getElementById("app");
if (!app) throw new Error("missing #app");
app.append(
  h(
    "header",
    { class: "bar" },
    h(
      "div",
      { class: "wrap" },
      h("div", { class: "brand" }, h("span", { class: "dot" }), h("span", {}, "AnewOne", h("span", { class: "fun" }, "Fun"))),
      h("span", { class: "chip testnet" }, `${deployment.chain.name} · testnet`),
    ),
  ),
  h(
    "main",
    { id: "main" },
    h(
      "div",
      { class: "wrap" },
      h(
        "div",
        { class: "hero" },
        h("h1", {}, "Insert Coin. ", h("em", {}, "Launch a New One.")),
        h("p", {}, `${BRAND} is a token launchpad on GIWA Sepolia, built on the Ammora SDK. Pick a launch policy, name your token and review the exact transaction before anything is signed.`),
        h("p", { class: "notice" }, "Testnet only. Test ETH and test tokens carry no value. Nothing here is financial advice."),
      ),
      h("section", { class: "panel", "aria-labelledby": "launch-h" }, h("h2", { id: "launch-h" }, "Launch a token"), h("p", { class: "sub" }, "Review first, sign last."), form, formStatus, errorBox, planBox),
      h(
        "section",
        { class: "panel", "aria-labelledby": "pol-h" },
        h("h2", { id: "pol-h" }, "Launch policies"),
        h("p", { class: "sub" }, "Read live from the Ammora config registry. A policy is only offered for real creation after its graduation budget has been reconciled."),
        h("div", { class: "tablewrap" }, table),
        tableStatus,
      ),
    ),
  ),
  h(
    "footer",
    {},
    h(
      "div",
      { class: "wrap" },
      "Built with ",
      h("a", { href: "https://docs.ammora.org/", rel: "noopener noreferrer" }, "@ammora-protocol/sdk 0.3.9"),
      ` · factory `,
      h("a", { href: addressUrl(launch.factory), rel: "noopener noreferrer" }, short(launch.factory)),
      ` · registry `,
      h("a", { href: addressUrl(launch.configRegistry), rel: "noopener noreferrer" }, short(launch.configRegistry)),
    ),
  ),
);

// ---- policies -------------------------------------------------------------------------------

const fmtUnits = (value: bigint, decimals: number, digits = 4): string => {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = ((value % base) * 10n ** BigInt(digits)) / base;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac === 0n ? grouped : `${grouped}.${frac.toString().padStart(digits, "0").replace(/0+$/, "")}`;
};

function verdictBadge(row: ConfigRow): HTMLElement {
  if (!row.enabled && row.verdict.status !== "blocked") return badge("disabled", "disabled");
  return badge(row.verdict.status, row.verdict.status === "unqualified" ? "demo only" : row.verdict.status);
}

function verdictText(row: ConfigRow): string {
  return row.verdict.status === "qualified" ? row.verdict.evidence : row.verdict.reason;
}

function addRow(row: ConfigRow): void {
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

function refreshPolicySelect(): void {
  const previous = policySelect.value;
  policySelect.replaceChildren();
  const sorted = [...rows.values()].sort((a, b) => (a.id < b.id ? 1 : -1));
  for (const row of sorted) {
    const label =
      row.verdict.status === "blocked" ? "blocked"
      : !row.enabled ? "disabled"
      : row.verdict.status === "qualified" ? "qualified"
      : "demo only";
    const option = h(
      "option",
      { value: row.id.toString(), disabled: row.verdict.status === "blocked" || !row.enabled },
      `Policy #${row.id} · ${row.cliffFeeBps / 100}% cliff fee · graduates at ${formatEther(row.migrationQuoteThreshold)} WETH · ${label}`,
    );
    policySelect.append(option);
  }
  const usable = sorted.find((row) => row.verdict.status !== "blocked" && row.enabled);
  policySelect.value = previous && rows.has(BigInt(previous)) ? previous : (usable?.id.toString() ?? "");
  policySelect.disabled = !usable;
  previewButton.disabled = !usable;
}

async function loadPolicies(): Promise<void> {
  try {
    const client = await reader();
    const { block, rows: loaded } = await loadConfigs(client, 6, (row) => {
      tableStatus.textContent = `Reading policies… ${rows.size + 1} loaded`;
      addRow(row);
    });
    tableStatus.textContent = `Showing the newest ${loaded.length} policies as of block ${block}. Block data comes from the public GIWA Sepolia RPC, which can lag.`;
  } catch (error) {
    tableStatus.classList.add("err");
    tableStatus.textContent = `Could not read the registry: ${error instanceof Error ? error.message : String(error)}`;
    policySelect.replaceChildren(h("option", { value: "" }, "Policies unavailable"));
  }
}

// ---- plan preview ---------------------------------------------------------------------------

function showErrors(errors: readonly string[]): void {
  errorBox.replaceChildren(h("ul", {}, ...errors.map((e) => h("li", {}, e))));
  errorBox.hidden = false;
}

function renderPlan(plan: LaunchPlan): void {
  const bytes = (plan.data.length - 2) / 2;
  planBox.replaceChildren(
    h("h3", {}, "Transaction plan ", badge(plan.mode, plan.mode === "live" ? "live" : "demo")),
    h(
      "dl",
      {},
      h("dt", {}, "Sends to"), h("dd", {}, plan.to),
      h("dt", {}, "Policy"), h("dd", {}, `#${plan.configId}  ${short(plan.configHash, 10, 8)}`),
      h("dt", {}, "Token"), h("dd", {}, `${plan.input.name} (${plan.input.symbol}), ${plan.tokenDecimals} decimals`),
      h("dt", {}, "Creation fee"), h("dd", {}, `${formatEther(plan.value)} ETH`),
      h("dt", {}, "Call data"), h("dd", {}, `${bytes} bytes · ${short(plan.data, 14, 10)}`),
    ),
    ...plan.notes.map((note) => h("p", { class: "status" }, note)),
  );
  planBox.hidden = false;
  createButton.disabled = plan.mode !== "live";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  planBox.hidden = true;
  createButton.disabled = true;
  lastPlan = undefined;

  const row = policySelect.value ? rows.get(BigInt(policySelect.value)) : undefined;
  if (!row) {
    showErrors(["Pick a launch policy first."]);
    return;
  }
  const result = planLaunch({ name: nameInput.value, symbol: symbolInput.value, metadataURI: uriInput.value.trim() }, row);
  if (!result.ok) {
    showErrors(result.errors);
    return;
  }
  lastPlan = result.plan;
  renderPlan(result.plan);
  formStatus.textContent =
    result.plan.mode === "live"
      ? "Review the plan. Nothing has been signed."
      : "This policy is not qualified for real creation yet, so this is a review-only plan.";
});

createButton.addEventListener("click", () => {
  // Signing arrives with the wallet step. Until then the button can only ever explain itself.
  formStatus.textContent = lastPlan?.mode === "live" ? "Wallet signing is not connected yet." : "Signing is off for this policy.";
});

void loadPolicies();
