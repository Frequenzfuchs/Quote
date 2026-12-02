import Decimal from "decimal.js";
import type { Bidder, Currency, Dec, Discount, Id, Lv, LvNode, PositionNode } from "./model";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const D = (v: Dec | number | undefined | null): Decimal => {
  if (v === undefined || v === null || v === "") return new Decimal(0);
  const s = typeof v === "number" ? v : String(v).replace(",", ".").trim();
  try {
    return new Decimal(s);
  } catch {
    return new Decimal(0);
  }
};

export function round(v: Decimal, decimals: number): Decimal {
  return v.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
}

/** Where prices come from: the cost estimate (Kostenansatz-LV) or a bidder. */
export interface PriceSource {
  unitPrice(p: PositionNode): Dec | null;
  quantity(p: PositionNode): Dec;
  /** Discount of a group/position, or of the whole LV for "lv". */
  discount(node: { id: Id; discount?: Discount } | "lv"): Discount | undefined;
  skontoPercent(): Dec | undefined;
}

export function lvSource(lv: Lv): PriceSource {
  return {
    unitPrice: (p) => p.unitPrice,
    quantity: (p) => p.quantity,
    discount: (n) => (n === "lv" ? lv.discount : n.discount),
    skontoPercent: () => lv.skontoPercent,
  };
}

export function bidderSource(_lv: Lv, bidder: Bidder): PriceSource {
  return {
    unitPrice: (p) => bidder.prices[p.id]?.unitPrice ?? null,
    quantity: (p) => (p.freeQuantity || p.kind === "surcharge" ? bidder.prices[p.id]?.quantity ?? p.quantity : p.quantity),
    discount: (n) => bidder.discounts[n === "lv" ? "lv" : n.id],
    skontoPercent: () => bidder.skontoPercent,
  };
}

export interface NodeTotal {
  /** Gesamtbetrag before own discount. null = "nur EP" (contingent without total) or not offered. */
  amount: Decimal | null;
  discount: Decimal;
  /** amount - discount. */
  net: Decimal | null;
  /** Counted in parent sums. */
  summed: boolean;
  /** Bidder did not price this position. */
  missing?: boolean;
}

export interface LvTotals {
  nodes: Map<Id, NodeTotal>;
  subtotal: Decimal;
  discount: Decimal;
  net: Decimal;
  vat: Decimal;
  gross: Decimal;
  skonto: Decimal;
  grossAfterSkonto: Decimal;
  missingCount: number;
}

export function discountAmount(base: Decimal, d: Discount | undefined, decimals: number): Decimal {
  if (!d) return new Decimal(0);
  if (d.percent && !D(d.percent).isZero()) return round(base.mul(D(d.percent)).div(100), decimals);
  if (d.absolute) return round(D(d.absolute), decimals);
  return new Decimal(0);
}

/** Calculates all totals of an LV for a given price source. All results are net except vat/gross. */
export function compute(lv: Lv, source: PriceSource = lvSource(lv)): LvTotals {
  const cur = lv.settings.currency.decimals;
  const epDec = lv.settings.unitPriceDecimals;
  const qDec = lv.settings.quantityDecimals;
  const nodes = new Map<Id, NodeTotal>();
  const nodeDiscount = (n: { id: Id; discount?: Discount }) => source.discount(n);

  let surchargeBase = new Decimal(0);
  let lastWasSurcharge = false;
  let missingCount = 0;

  const position = (p: PositionNode): NodeTotal => {
    const epRaw = source.unitPrice(p);
    const qty = round(D(source.quantity(p)), qDec);
    if (p.kind === "surcharge") {
      lastWasSurcharge = true;
      const amount = round(surchargeBase.mul(D(p.surchargePercent)).div(100), cur);
      const disc = discountAmount(amount, nodeDiscount(p), cur);
      return { amount, discount: disc, net: amount.minus(disc), summed: !p.omitted };
    }
    if (lastWasSurcharge) {
      surchargeBase = new Decimal(0);
      lastWasSurcharge = false;
    }
    if (epRaw === null) {
      const relevant = !p.omitted && p.kind !== "contingent";
      if (relevant) missingCount++;
      return { amount: null, discount: new Decimal(0), net: null, summed: false, missing: true };
    }
    const ep = round(D(epRaw), epDec);
    if (p.kind === "contingent") {
      return { amount: null, discount: new Decimal(0), net: null, summed: false };
    }
    const amount = round(qty.mul(ep), cur);
    const disc = discountAmount(amount, nodeDiscount(p), cur);
    const net = amount.minus(disc);
    // Bedarfspositionen (with or without shown GB) and alternatives never count towards the total.
    const summed = !p.omitted && p.kind !== "alternative" && p.kind !== "contingentWithTotal";
    if (p.surcharged && summed) surchargeBase = surchargeBase.plus(net);
    return { amount, discount: disc, net, summed };
  };

  const sumChildren = (children: LvNode[]): Decimal => {
    let s = new Decimal(0);
    for (const c of children) {
      let t: NodeTotal | null = null;
      if (c.type === "position") t = position(c);
      else if (c.type === "group") {
        const amount = sumChildren(c.children);
        const disc = discountAmount(amount, nodeDiscount(c), cur);
        t = { amount, discount: disc, net: amount.minus(disc), summed: true };
      }
      if (t) {
        nodes.set(c.id, t);
        if (t.summed && t.net) s = s.plus(t.net);
      }
    }
    return s;
  };

  const subtotal = sumChildren(lv.nodes);
  const discount = discountAmount(subtotal, source.discount("lv"), cur);
  const net = subtotal.minus(discount);
  const vat = round(net.mul(D(lv.settings.vatRate)).div(100), cur);
  const gross = net.plus(vat);
  const skonto = round(gross.mul(D(source.skontoPercent())).div(100), cur);
  return { nodes, subtotal, discount, net, vat, gross, skonto, grossAfterSkonto: gross.minus(skonto), missingCount };
}

/** Sum of price shares; used to keep shares and EP consistent. */
export function sumShares(shares: Dec[] | null): Decimal {
  return (shares ?? []).reduce((s, v) => s.plus(D(v)), new Decimal(0));
}

export function formatNumber(v: Decimal | Dec | null | undefined, decimals: number, locale = "de-DE"): string {
  if (v === null || v === undefined || v === "") return "";
  const d = typeof v === "string" ? D(v) : v;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(
    Number(round(d, decimals).toString()),
  );
}

export function formatMoney(v: Decimal | Dec | null | undefined, currency: Currency, locale = "de-DE"): string {
  if (v === null || v === undefined || v === "") return "";
  const sym = currency?.symbol ?? "";
  return sym ? `${formatNumber(v, currency.decimals, locale)} ${sym}` : formatNumber(v, currency?.decimals ?? 2, locale);
}

/** Parse user input in German or English notation ("1.234,56" or "1,234.56" or "1234.56"). */
export function parseDecimalInput(input: string): Dec | null {
  let s = input.replace(/\s/g, "").replace(/[€$₩£¥]/g, "");
  if (s === "") return "0";
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
  } else if (lastComma > -1) {
    s = s.replace(",", ".");
  }
  if (!/^-?\d*\.?\d*$/.test(s) || s === "-" || s === ".") return null;
  return new Decimal(s).toString();
}
