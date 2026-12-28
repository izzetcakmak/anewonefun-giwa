/**
 * The market page at #/market: every JangiVillage launch as cards or a list, with tabs, search and a
 * per-browser watchlist. Reads only; each card opens the token page, where trading happens.
 */
import type { Address, PublicClient } from "viem";
import { addressUrl, reader, readBlockNumber } from "./chain";
import { CURVE_STATUS } from "./curve";
import { errorText, fmtSig, h, short } from "./dom";
import { findPolicyLaunches } from "./launches";
import {
  age,
  dayStart,
  loadWatchlist,
  marketView,
  readSnapshots,
  readSqrtPricesAt,
  recentSwaps,
  saveWatchlist,
  sparkPath,
  withStats,
  type MarketRow,
  type MarketSort,
} from "./market";
import { readWalrusMetadata, type ReadMetadata } from "./metadata";

/** Price and market cap are WETH per whole token scaled by 1e18: 18 + 18 decimals. */
const PRICE_DECIMALS = 36;
const REFRESH_MS = 30_000;

const TABS: ReadonlyArray<[MarketSort, string]> = [
  ["trending", "Trending"],
  ["newest", "Newest"],
  ["mcap", "Top market cap"],
  ["graduating", "Graduating"],
  ["graduated", "Graduated"],
  ["watchlist", "☆ Watchlist"],
];

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";

/** 0.00000004999 → "0.0₇4999", the way launchpads show tiny prices. Plain otherwise. */
export function compactAmount(value: bigint, decimals: number): string {
  const text = fmtSig(value, decimals, 4);
  const match = /^0\.(0{4,})(\d+)$/.exec(text);
  if (!match) return text;
  const zeros = String((match[1] as string).length);
  return `0.0${[...zeros].map((d) => SUBSCRIPT[Number(d)]).join("")}${match[2]}`;
}

/** "+12.34%", "−3.10%", "+2,500x" for moves past +1000%, "—" when unknown. */
export function changeText(bps: number | undefined): string {
  if (bps === undefined) return "—";
  if (bps >= 100_000) return `+${Math.round(1 + bps / 10_000).toLocaleString("en-US")}x`;
  const pct = (bps / 100).toFixed(2);
  return bps > 0 ? `+${pct}%` : bps < 0 ? `−${pct.slice(1)}%` : "0.00%";
}

/** Walrus metadata per URI, shared by every view on the page. */
const metadata = new Map<string, Promise<ReadMetadata | undefined>>();
function metadataFor(uri: string): Promise<ReadMetadata | undefined> {
  let entry = metadata.get(uri);
  if (!entry) {
    entry = readWalrusMetadata(uri).catch(() => undefined);
    metadata.set(uri, entry);
  }
  return entry;
}

const tokenHref = (row: MarketRow): string => `#/token/${row.record.curve}`;

function tokenImage(row: MarketRow, size: number, className: string): HTMLElement {
  const holder = h("span", { class: `${className} empty`, "aria-hidden": "true" }, row.symbol.slice(0, 2));
  void metadataFor(row.record.metadataURI).then((meta) => {
    if (!meta?.image) return;
    // Not lazy: the image loads before it is in the page, and a lazy image outside the page never loads.
    const img = h("img", { src: meta.image, alt: "", width: String(size), height: String(size), decoding: "async", referrerpolicy: "no-referrer", class: className });
    img.addEventListener("load", () => holder.replaceWith(img), { once: true });
  });
  return holder;
}

function progressChip(row: MarketRow): HTMLElement {
  if (row.status === CURVE_STATUS.MIGRATED) return h("span", { class: "mchip done" }, "Graduated");
  if (row.status === CURVE_STATUS.READY_TO_MIGRATE) return h("span", { class: "mchip ready" }, "Ready to graduate");
  const pct = row.progressBps / 100;
  return h("span", { class: "mchip" }, pct < 1 ? "<1% to graduation" : `${Math.floor(pct)}% to graduation`);
}

function changeCell(bps: number | undefined): HTMLElement {
  const kind = bps === undefined || bps === 0 ? "flat" : bps > 0 ? "up" : "down";
  return h("b", { class: `chg ${kind}` }, changeText(bps));
}

function spark(row: MarketRow, width: number, height: number): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", sparkPath(row.stats.spark, width, height));
  svg.append(path);
  return svg;
}

export function mountMarketPage(container: HTMLElement): () => void {
  let alive = true;
  let rows: MarketRow[] = [];
  let head = 0n;
  let sort: MarketSort = "trending";
  let query = "";
  let layout: "cards" | "list" = "cards";
  const watch = loadWatchlist();
  let client: Promise<PublicClient> | undefined;
  const getClient = (): Promise<PublicClient> =>
    (client ??= reader().catch((error: unknown) => {
      client = undefined;
      throw error;
    }));

  // ---- layout ----
  const statTokens = h("b", {}, "–");
  const statVolume = h("b", {}, "–");
  const statGraduated = h("b", {}, "–");
  const tabButtons = TABS.map(([key, label]) => {
    const button = h("button", { type: "button", class: "mtab", "aria-pressed": "false" }, label);
    button.addEventListener("click", () => {
      sort = key;
      render();
    });
    return [key, button] as const;
  });
  const search = h("input", { type: "search", class: "msearch", placeholder: "Search name, symbol or address…", "aria-label": "Search tokens", autocomplete: "off" });
  search.addEventListener("input", () => {
    query = search.value;
    render();
  });
  const cardsButton = h("button", { type: "button", class: "mtab", "aria-pressed": "true" }, "Cards");
  const listButton = h("button", { type: "button", class: "mtab", "aria-pressed": "false" }, "List");
  cardsButton.addEventListener("click", () => {
    layout = "cards";
    render();
  });
  listButton.addEventListener("click", () => {
    layout = "list";
    render();
  });
  const results = h("div", { class: "mresults" });
  const status = h("p", { class: "status", role: "status" }, "Reading the market from GIWA Sepolia…");
  const refresh = h("button", { type: "button" }, "Refresh");
  refresh.addEventListener("click", () => void load());

  container.replaceChildren(
    h(
      "div",
      { class: "hero mhero" },
      h("h1", {}, "Market"),
      h("p", {}, "Every token launched on the JangiVillage policy. Prices are read at a confirmed block; trading opens on each token's page."),
    ),
    h(
      "div",
      { class: "mstrip" },
      h("div", {}, statTokens, h("span", {}, "Tokens")),
      h("div", {}, statVolume, h("span", {}, "24h volume")),
      h("div", {}, statGraduated, h("span", {}, "Graduated")),
      h("div", {}, h("b", {}, "1 WETH"), h("span", {}, "Graduation")),
    ),
    h(
      "div",
      { class: "mbar" },
      h("div", { class: "mtabs", role: "group", "aria-label": "Sort" }, ...tabButtons.map(([, b]) => b)),
      search,
      h("div", { class: "mtabs", role: "group", "aria-label": "Layout" }, cardsButton, listButton),
    ),
    results,
    h("div", { class: "mfoot" }, status, refresh),
  );

  // ---- views ----
  const starButton = (row: MarketRow): HTMLButtonElement => {
    const key = row.record.curve.toLowerCase();
    const on = watch.has(key);
    const button = h("button", { type: "button", class: `star${on ? " on" : ""}`, "aria-pressed": String(on), "aria-label": on ? `Remove $${row.symbol} from watchlist` : `Add $${row.symbol} to watchlist` }, on ? "★" : "☆");
    button.addEventListener("click", () => {
      if (watch.has(key)) watch.delete(key);
      else watch.add(key);
      saveWatchlist(watch);
      render();
    });
    return button;
  };

  const caButton = (row: MarketRow): HTMLButtonElement => {
    const label = `CA ${short(row.record.token, 6, 4)}`;
    const button = h("button", { type: "button", class: "ca", title: `Copy token address ${row.record.token}` }, label);
    button.addEventListener("click", () => {
      void navigator.clipboard.writeText(row.record.token).then(
        () => {
          button.textContent = "Copied";
          setTimeout(() => (button.textContent = label), 1_200);
        },
        () => {
          button.textContent = "Copy failed";
          setTimeout(() => (button.textContent = label), 1_200);
        },
      );
    });
    return button;
  };

  const card = (row: MarketRow): HTMLElement => {
    const graduated = row.status === CURVE_STATUS.MIGRATED;
    const activity = graduated
      ? h(
          "p",
          { class: "mpool" },
          "Trades in its pool · ",
          h("a", { href: addressUrl(row.canonicalPool), rel: "noopener noreferrer" }, short(row.canonicalPool, 6, 4)),
        )
      : h(
          "dl",
          { class: "mnums three" },
          h("div", {}, h("dt", {}, "24h"), h("dd", {}, changeCell(row.stats.changeBps))),
          h("div", {}, h("dt", {}, "Volume"), h("dd", {}, `${fmtSig(row.stats.volume, 18, 3)}`)),
          h("div", {}, h("dt", {}, "Traders"), h("dd", {}, String(row.stats.traders))),
        );
    return h(
      "article",
      { class: "mcard" },
      h("a", { class: "mmedia", href: tokenHref(row), tabindex: "-1", "aria-hidden": "true" }, tokenImage(row, 320, "mimg"), progressChip(row)),
      starButton(row),
      h(
        "div",
        { class: "mbody" },
        h("a", { class: "mtitle", href: tokenHref(row) }, h("h3", {}, `$${row.symbol}`), h("span", {}, row.name)),
        h(
          "dl",
          { class: "mnums" },
          h("div", {}, h("dt", {}, graduated ? "Cap at graduation" : "Market cap"), h("dd", { class: "big" }, `${compactAmount(row.marketCap, PRICE_DECIMALS)} WETH`)),
          h("div", { class: "right" }, h("dt", {}, graduated ? "Final price" : "Price"), h("dd", { class: "big", title: `${fmtSig(row.price, PRICE_DECIMALS, 6)} WETH` }, compactAmount(row.price, PRICE_DECIMALS))),
        ),
        activity,
        spark(row, 200, 36),
        h("div", { class: "mmeta" }, caButton(row), h("span", {}, `${age(row.record.block, head)} ago`)),
      ),
    );
  };

  const table = (list: MarketRow[]): HTMLElement => {
    const head_ = h(
      "thead",
      {},
      h("tr", {}, ...["Token", "Price (WETH)", "Market cap", "24h", "Volume", "Traders", "Progress", "Age", ""].map((t) => h("th", { scope: "col" }, t))),
    );
    const body = h(
      "tbody",
      {},
      ...list.map((row) => {
        const graduated = row.status === CURVE_STATUS.MIGRATED;
        const pct = Math.min(100, row.progressBps / 100);
        return h(
          "tr",
          {},
          h("td", {}, h("a", { class: "mrowtoken", href: tokenHref(row) }, tokenImage(row, 32, "mthumb"), h("span", {}, h("b", {}, `$${row.symbol}`), h("small", {}, row.name)))),
          h("td", { class: "num" }, compactAmount(row.price, PRICE_DECIMALS)),
          h("td", { class: "num" }, compactAmount(row.marketCap, PRICE_DECIMALS)),
          h("td", { class: "num" }, graduated ? "—" : changeCell(row.stats.changeBps)),
          h("td", { class: "num" }, graduated ? "—" : fmtSig(row.stats.volume, 18, 3)),
          h("td", { class: "num" }, graduated ? "—" : String(row.stats.traders)),
          h("td", {}, graduated ? h("span", { class: "mchip done inline" }, "Graduated") : h("span", { class: "mprog", title: `${pct.toFixed(2)}%` }, h("span", { style: `width:${pct}%` }))),
          h("td", { class: "num" }, age(row.record.block, head)),
          h("td", {}, starButton(row)),
        );
      }),
    );
    return h("div", { class: "tablewrap" }, h("table", { class: "mtable" }, head_, body));
  };

  function render(): void {
    for (const [key, button] of tabButtons) {
      button.classList.toggle("on", key === sort);
      button.setAttribute("aria-pressed", String(key === sort));
    }
    cardsButton.classList.toggle("on", layout === "cards");
    cardsButton.setAttribute("aria-pressed", String(layout === "cards"));
    listButton.classList.toggle("on", layout === "list");
    listButton.setAttribute("aria-pressed", String(layout === "list"));
    if (head === 0n) return;
    const list = marketView(rows, sort, query, watch);
    if (list.length === 0) {
      const byTab: Partial<Record<MarketSort, string>> = {
        graduating: "No token is trading on its curve right now.",
        graduated: "No token has graduated yet.",
        watchlist: "Star a token to keep it here.",
      };
      const empty =
        rows.length === 0
          ? ["No launches yet. ", h("a", { href: "#/" }, "Launch the first one"), "."]
          : query.trim() !== ""
            ? [`Nothing matches “${query.trim()}”.`]
            : [byTab[sort] ?? "Nothing here yet."];
      results.replaceChildren(h("p", { class: "mempty" }, ...empty));
      return;
    }
    results.replaceChildren(layout === "cards" ? h("div", { class: "mgrid" }, ...list.map(card)) : table(list));
  }

  let loading: Promise<void> | undefined;
  function load(): Promise<void> {
    loading ??= (async () => {
      refresh.disabled = true;
      try {
        const c = await getClient();
        const block = await readBlockNumber(c);
        const launches = await findPolicyLaunches(c, block);
        const snapshots = await readSnapshots(c, launches, block);
        const start = dayStart(block);
        const older: Address[] = launches.filter((l) => l.block < start).map((l) => l.curve);
        const [then, swaps] = await Promise.all([readSqrtPricesAt(c, older, start - 1n), recentSwaps(c, launches.map((l) => l.curve), block)]);
        if (!alive) return;
        rows = withStats(snapshots, swaps, then, block);
        head = block;
        statTokens.textContent = String(rows.length);
        statVolume.textContent = `${fmtSig(rows.reduce((sum, r) => sum + r.stats.volume, 0n), 18, 4)} WETH`;
        statGraduated.textContent = String(rows.filter((r) => r.status === CURVE_STATUS.MIGRATED).length);
        status.className = "status";
        status.textContent = `As of confirmed block ${block}. Refreshes every 30 seconds while open.`;
        render();
      } catch (error) {
        if (!alive) return;
        status.className = "status err";
        status.textContent = `Could not read the market: ${errorText(error)}`;
      } finally {
        refresh.disabled = false;
        loading = undefined;
      }
    })();
    return loading;
  }

  render();
  void load();
  const timer = setInterval(() => {
    if (document.visibilityState === "visible") void load();
  }, REFRESH_MS);

  return () => {
    alive = false;
    clearInterval(timer);
  };
}
