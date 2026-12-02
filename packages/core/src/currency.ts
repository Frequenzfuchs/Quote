import { D, round } from "./calc";
import type { Currency, Dec, Discount, Lv } from "./model";
import { walk } from "./tree";

/** Common presets. Any other currency can be entered freely. */
export const CURRENCY_PRESETS: Currency[] = [
  { code: "EUR", symbol: "€", decimals: 2 },
  { code: "USD", symbol: "$", decimals: 2 },
  { code: "KRW", symbol: "₩", decimals: 0 },
  { code: "CHF", symbol: "CHF", decimals: 2 },
  { code: "GBP", symbol: "£", decimals: 2 },
  { code: "JPY", symbol: "¥", decimals: 0 },
  { code: "PLN", symbol: "zł", decimals: 2 },
  { code: "CZK", symbol: "Kč", decimals: 2 },
];

/* ============================================================ free currency text */

/** Maximum length of a free currency text (LVWaehrung / ProjWaehrung). Longer input is cut. */
export const CURRENCY_MAX = 10;

/** Suggestions for the currency combobox: value is stored, label is shown next to it. */
export const CURRENCY_SUGGESTIONS: { value: string; label: string }[] = [
  { value: "€", label: "EUR" },
  { value: "£", label: "GBP" },
  { value: "$", label: "USD" },
  { value: "CHF", label: "CHF" },
  { value: "₩", label: "KRW" },
];

/** Known symbols and codes: ISO code and decimals. Unknown texts get 2 decimals. */
const KNOWN_CURRENCIES: Record<string, { code: string; decimals: number }> = (() => {
  const out: Record<string, { code: string; decimals: number }> = {};
  for (const c of CURRENCY_PRESETS) {
    out[c.code] = { code: c.code, decimals: c.decimals };
    out[c.symbol] = { code: c.code, decimals: c.decimals };
  }
  return out;
})();

/**
 * Cleans a typed currency text: no control characters, single spaces, trimmed,
 * at most CURRENCY_MAX characters (code points, so "₩" counts as one).
 * truncated tells the UI to show a hint.
 */
export function normalizeCurrencyText(input: unknown): { text: string; truncated: boolean } {
  const s = String(input ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  if (chars.length <= CURRENCY_MAX) return { text: s, truncated: false };
  return { text: chars.slice(0, CURRENCY_MAX).join("").trim(), truncated: true };
}

/**
 * Currency from free text, e.g. "€", "£", "GBP", "Eimer" or "". The text is kept
 * as it is (symbol = text). Known symbols and codes give their ISO code and
 * decimals, unknown texts use the text as code and fallbackDecimals. Never throws.
 */
export function currencyFromText(input: unknown, fallbackDecimals = 2): Currency {
  const { text } = normalizeCurrencyText(input);
  const known = KNOWN_CURRENCIES[text] ?? KNOWN_CURRENCIES[text.toUpperCase()];
  return { code: known?.code ?? text, symbol: text, decimals: known?.decimals ?? fallbackDecimals };
}

/**
 * Text as a literal for an Excel number format: in quotes, a quote inside is
 * written as \" outside the quoted part. Empty text gives "".
 */
export function excelLiteral(text: string): string {
  if (!text) return "";
  return `"${text.split('"').join('"\\""')}"`;
}

/** Excel number format "#,##0.00 "<text>"" for amounts with a free currency text. */
export function moneyNumFmt(symbol: string, decimals: number): string {
  const d = Number.isFinite(decimals) && decimals > 0 ? Math.min(10, Math.floor(decimals)) : 0;
  const lit = excelLiteral(symbol ?? "");
  return `#,##0${d ? "." + "0".repeat(d) : ""}${lit ? " " + lit : ""}`;
}

/** Converts an amount for display with a free exchange rate. */
export function convertAmount(v: Dec, rate: Dec, decimals: number): Dec {
  return round(D(v).mul(D(rate)), decimals).toString();
}

/**
 * Converts an LV permanently into another currency: unit prices, price shares,
 * absolute discounts and bidder prices are multiplied by `rate` and rounded.
 * Returns a new LV; the original stays unchanged.
 */
export function convertLv(lv: Lv, target: Currency, rate: Dec): Lv {
  if (D(rate).lte(0)) throw new Error("error.rateMustBePositive");
  const out: Lv = structuredClone(lv);
  const epDec = target.decimals;
  const conv = (v: Dec | undefined) => (v === undefined ? undefined : round(D(v).mul(D(rate)), epDec).toString());
  const convDiscount = (d?: Discount): Discount | undefined =>
    d ? { percent: d.percent, absolute: d.absolute ? round(D(d.absolute).mul(D(rate)), target.decimals).toString() : undefined } : d;

  walk(out.nodes, (n) => {
    if (n.type === "position") {
      n.unitPrice = conv(n.unitPrice)!;
      if (n.priceShares) {
        n.priceShares = n.priceShares.map((s) => conv(s)!);
        // Keep shares consistent with EP: put rounding difference into the last share.
        const sum = n.priceShares.reduce((s, v) => s.plus(D(v)), D(0));
        const diff = D(n.unitPrice).minus(sum);
        if (!diff.isZero() && n.priceShares.length) {
          const last = n.priceShares.length - 1;
          n.priceShares[last] = D(n.priceShares[last]).plus(diff).toString();
        }
      }
      n.discount = convDiscount(n.discount);
    } else if (n.type === "group") {
      n.discount = convDiscount(n.discount);
    }
  });
  out.discount = convDiscount(out.discount);
  for (const b of out.bidders) {
    for (const k of Object.keys(b.prices)) {
      const p = b.prices[k];
      p.unitPrice = conv(p.unitPrice);
      p.priceShares = p.priceShares?.map((s) => conv(s)!);
    }
    for (const k of Object.keys(b.discounts)) b.discounts[k] = convDiscount(b.discounts[k])!;
  }
  out.settings.currency = { ...target };
  out.settings.unitPriceDecimals = Math.max(epDec, 0);
  out.settings.displayCurrency = undefined;
  out.modifiedAt = new Date().toISOString();
  return out;
}
