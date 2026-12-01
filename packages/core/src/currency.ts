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
