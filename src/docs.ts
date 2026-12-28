import { ANEWONEFUN_POLICY } from "./anewonefun";
import { addressUrl, deployment, launch, txUrl } from "./chain";
import { h, short } from "./dom";
import { WETH } from "./funding";

/**
 * The in-app guide. The policy figures below are the ones registered under Jangivillage policy #177
 * with the hash shown on the page. A registered config cannot change, so they stay true for every
 * launch on that hash.
 */
const POLICY_FACTS: ReadonlyArray<[string, string]> = [
  ["Supply", "1,010,204,081.63 tokens: 1,000,000,000 sold on the curve, 10,204,081.63 held back for the pool"],
  ["Pays in", "WETH (wrapped test ETH)"],
  ["Graduates at", "1 WETH raised on the curve"],
  ["Trading fee on the curve", "1.5%, flat. No dynamic or decaying fee"],
  ["Fee split", "After the Ammora protocol share: 70% to the token's creator, 30% to Jangivillage"],
  ["Pool fee after graduation", "1%"],
  ["Pool liquidity", "Locked forever. 62.5% of the position belongs to Jangivillage, 37.5% to the creator"],
  ["Creation fee", "None. You pay gas only"],
];

const link = (href: string, text: string) => h("a", { href, rel: "noopener noreferrer" }, text);

function section(id: string, title: string, ...body: Array<Node | string | null>): HTMLElement {
  return h("section", { class: "panel docs", "aria-labelledby": id }, h("h2", { id }, title), ...body);
}

function steps(...items: Array<string | Array<Node | string>>): HTMLOListElement {
  return h("ol", { class: "steps" }, ...items.map((item) => h("li", {}, ...(Array.isArray(item) ? item : [item]))));
}

export function mountDocs(container: HTMLElement): void {
  const facts = h("dl", { class: "stats" }, ...POLICY_FACTS.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));

  const contracts: Array<[string, Node]> = [
    ["Launch factory", link(addressUrl(launch.factory), short(launch.factory))],
    ["Config registry", link(addressUrl(launch.configRegistry), short(launch.configRegistry))],
    ["Fee policy", link(addressUrl(launch.feePolicy), short(launch.feePolicy))],
    ["Graduation adapter", link(addressUrl(launch.graduationAdapter), short(launch.graduationAdapter))],
    ["WETH", link(addressUrl(WETH), short(WETH))],
    [`Policy #${ANEWONEFUN_POLICY.configId} created in`, link(txUrl(ANEWONEFUN_POLICY.createdTx), short(ANEWONEFUN_POLICY.createdTx, 10, 8))],
  ];

  container.replaceChildren(
    h("p", { class: "back" }, h("a", { href: "#/" }, "← All launches")),
    h(
      "div",
      { class: "hero docshero" },
      h("h1", {}, "Docs"),
      h(
        "p",
        {},
        `Jangivillage is a token launchpad on ${deployment.chain.name}, built on the Ammora SDK. Every token starts on a bonding curve, trades there in WETH, and graduates to a pool once the curve has raised 1 WETH.`,
      ),
      h("p", { class: "notice" }, "Testnet only. Test ETH and test tokens carry no value. Nothing here is financial advice."),
    ),
    section(
      "docs-launch",
      "Launch a token",
      steps(
        "Connect a wallet on GIWA Sepolia. The app offers to switch networks if needed.",
        "Fill in the name, symbol and an optional description.",
        "Pick an image from your device and upload it to Walrus. The token's metadata points to that Walrus blob.",
        ["Press ", h("strong", {}, "Preview launch plan"), ". You see the exact transaction, the policy and its hash before anything is signed."],
        "Sign in your wallet. After the transaction is confirmed, the app opens your token's page.",
      ),
      h("p", { class: "sub" }, "Every launch here uses the Jangivillage policy. The form reads it from the registry first and refuses to continue if its hash differs."),
    ),
    section(
      "docs-policy",
      `The Jangivillage policy (#${ANEWONEFUN_POLICY.configId})`,
      h("p", { class: "sub" }, "Hash ", h("code", {}, ANEWONEFUN_POLICY.configHash), ". A registered policy cannot be changed."),
      facts,
    ),
    section(
      "docs-trade",
      "Trading on the curve",
      steps(
        "The curve trades WETH. Wrap ETH into WETH in the WETH box. A little ETH always stays unwrapped for gas.",
        ["Enter an amount and press ", h("strong", {}, "Get quote"), ". The quote is read at a confirmed block, about 12 blocks behind the newest one, so it does not move under you."],
        "Set your slippage. The swap reverts if the price moves more than that.",
        ["Press ", h("strong", {}, "Buy"), " or ", h("strong", {}, "Sell"), ". The app checks the quote again at a fresh block, asks for an approval of the exact amount only if needed, then opens your wallet for the swap."],
        "If part of an approval is left over, revoke it from the wallet box.",
      ),
      h("p", { class: "sub" }, "The bar at the bottom of the page always shows the step in progress. Every step is also kept in the session log."),
    ),
    section(
      "docs-graduation",
      "Graduation",
      steps(
        ["While the curve is trading, the Graduation box offers ", h("strong", {}, "Fill in a final buy"), ". It fills in enough WETH to finish the curve, including the fee and a small margin, and tells you how much ETH to wrap first."],
        ["Get the quote and tick the final-buy box. The button becomes ", h("strong", {}, "Final buy"), ". The curve takes only what it needs and returns the rest in the same transaction."],
        ["The launch is now ready to graduate. Press ", h("strong", {}, "Graduate to pool"), ". This separate transaction moves the raised WETH and the reserved tokens into the canonical pool and locks the liquidity forever."],
        "After graduation the token page links to its pool. Trading continues there with a 1% pool fee.",
      ),
    ),
    section(
      "docs-safety",
      "How the app keeps you safe",
      h(
        "ul",
        { class: "steps" },
        h("li", {}, "Nothing is signed without a simulation at a confirmed block first."),
        h("li", {}, "Approvals are for the exact amount of one swap, never unlimited."),
        h("li", {}, "A sent transaction is never resent. If confirmation takes long, the app shows the transaction and waits."),
        h("li", {}, "Ammora config #6 is blocked, under its id and its hash: it can sell every token and then cannot fund its pool."),
        h("li", {}, "Launches from other policies are shown read-only."),
      ),
    ),
    section(
      "docs-contracts",
      "Contracts",
      h("dl", { class: "stats" }, ...contracts.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
      h("p", { class: "sub" }, "Built on the ", link("https://docs.ammora.org/", "Ammora SDK"), ". Built by Pergamon Labs."),
    ),
  );
}
