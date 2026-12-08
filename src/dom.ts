/** Tiny DOM builder. Everything from the chain or the user goes in as text, never as HTML. */
export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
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

export const short = (hex: string, lead = 8, tail = 6): string =>
  hex.length > lead + tail + 2 ? `${hex.slice(0, lead)}…${hex.slice(-tail)}` : hex;

export const badge = (kind: string, text: string): HTMLElement => h("span", { class: `badge ${kind}` }, text);

/** Exact integer formatting: raw units to a grouped decimal string, no floating point. */
export function fmtUnits(value: bigint, decimals: number, digits = 4): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = ((abs % base) * 10n ** BigInt(digits)) / base;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const text = frac === 0n ? grouped : `${grouped}.${frac.toString().padStart(digits, "0").replace(/0+$/, "")}`;
  return negative ? `-${text}` : text;
}

export const errorText = (error: unknown): string => {
  if (error && typeof error === "object") {
    const e = error as { shortMessage?: string; message?: string };
    return e.shortMessage ?? e.message ?? String(error);
  }
  return String(error);
};
