/**
 * Preisprüfung und Preisspiegel (price check and price comparison).
 *
 * Follows AVAPLAN 2017 (Handbuch 3.3 and 3.4): bidders live in lv.bidders,
 * BieterID 0 is the cost estimate (Kostenansatz-LV) = the LV prices.
 * "Idealbieter" = lowest price of all selected bidders, "mittlerer Bieter" =
 * arithmetic mean of all selected bidders; the cost estimate is not part of either.
 * Bedarfspositionen (EV=1) and other not summed positions never enter sums.
 */
import { moneyNumFmt } from "./currency";
import ExcelJS from "exceljs";
import Decimal from "decimal.js";
import { bidderSource, compute, D, round, type LvTotals } from "./calc";
import { newId } from "./factory";
import type { Bidder, BidderPrice, Dec, GroupNode, Id, Lv, LvNode, PositionKind, PositionNode } from "./model";
import { readBidderPricesFromExcel } from "./excel";
import type { OfferCsvResult } from "./import/offerCsv";
import { errorInfo, log } from "./log";
import { positions } from "./tree";

export const DEFAULT_DEVIATION_THRESHOLD = 20;

export interface PriceComparisonOptions {
  /** Bidders to compare, in this order before ranking. Default: all. */
  bidderIds?: Id[];
  /** Deviation threshold in percent for flags. Default 20. */
  threshold?: number;
}

export interface BidderCell {
  bidderId: Id;
  /** null = no price entered. */
  unitPrice: Dec | null;
  quantity: Dec;
  /** quantity * unitPrice, rounded to currency decimals; null if no price. */
  total: Dec | null;
  missing: boolean;
  zero: boolean;
  /** Deviation of the unit price to the cost estimate in percent; null if no reference. */
  devCostPct: number | null;
  /** Deviation of the unit price to the mean of all compared bidders in percent. */
  devMeanPct: number | null;
  /** |devCostPct| or |devMeanPct| above threshold. */
  flagged: boolean;
  isMin: boolean;
  isMax: boolean;
}

export interface PositionComparison {
  id: Id;
  oz: string;
  shortText: string;
  unit: string;
  quantity: Dec;
  kind: PositionKind;
  /** Counted in sums (false for Bedarfspositionen, alternatives, omitted). */
  summed: boolean;
  groupId: Id | null;
  cost: { unitPrice: Dec; total: Dec };
  bidders: BidderCell[];
  /** Statistics over the unit prices of bidders with a price (cost estimate excluded). */
  min: Dec | null;
  max: Dec | null;
  mean: Dec | null;
  median: Dec | null;
  cheapestBidderId: Id | null;
  missingBidderIds: Id[];
  flagged: boolean;
}

export interface GroupComparison {
  id: Id;
  oz: string;
  title: string;
  depth: number;
  cost: Dec;
  /** Net group sum per bidder id (after group/position discounts). */
  bidders: Record<Id, Dec>;
  /** Sum of the cheapest position totals (Idealbieter). */
  best: Dec;
}

export interface BidderTotal {
  bidderId: Id;
  name: string;
  /** Sum before LV discount. */
  subtotal: Dec;
  net: Dec;
  vat: Dec;
  gross: Dec;
  /** 1 = cheapest net. Equal sums share a rank. */
  rank: number;
  missingCount: number;
  devCostPct: number | null;
}

export interface PriceComparison {
  threshold: number;
  bidders: { id: Id; name: string }[];
  positions: PositionComparison[];
  groups: GroupComparison[];
  totals: BidderTotal[];
  cost: { net: Dec; gross: Dec };
  /** Sum of the cheapest summed position totals over all bidders (Bestpreis-Kombination, Idealbieter). */
  bestCombination: Dec;
  /** Net sum of the mean bidder. */
  meanBidder: Dec;
}

function pct(v: Decimal, ref: Decimal | null): number | null {
  if (!ref || ref.isZero()) return null;
  return v.minus(ref).div(ref).mul(100).toDecimalPlaces(2).toNumber();
}

function median(vals: Decimal[]): Decimal | null {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a.cmp(b));
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : s[m - 1].plus(s[m]).div(2);
}

function selectBidders(lv: Lv, ids?: Id[]): Bidder[] {
  if (!ids) return lv.bidders;
  return ids.map((id) => lv.bidders.find((b) => b.id === id)).filter((b): b is Bidder => !!b);
}

function walkPositions(nodes: LvNode[], groupId: Id | null, depth: number, fnP: (p: PositionNode, g: Id | null) => void, fnG: (g: GroupNode, depth: number) => void): void {
  for (const n of nodes) {
    if (n.type === "group") {
      fnG(n, depth);
      walkPositions(n.children, n.id, depth + 1, fnP, fnG);
    } else if (n.type === "position") fnP(n, groupId);
  }
}

export function priceComparison(lv: Lv, opts: PriceComparisonOptions = {}): PriceComparison {
  const threshold = opts.threshold ?? DEFAULT_DEVIATION_THRESHOLD;
  const bidders = selectBidders(lv, opts.bidderIds);
  const cur = lv.settings.currency.decimals;
  const costT = compute(lv);
  const bt = new Map<Id, LvTotals>(bidders.map((b) => [b.id, compute(lv, bidderSource(lv, b))]));
  const out: PositionComparison[] = [];
  const groups: GroupComparison[] = [];
  const bestByPos = new Map<Id, Decimal>();

  walkPositions(
    lv.nodes,
    null,
    0,
    (p, groupId) => {
      const summed = costT.nodes.get(p.id)?.summed ?? false;
      const costEp = D(p.unitPrice);
      const cells: BidderCell[] = bidders.map((b) => {
        const src = bidderSource(lv, b);
        const ep = src.unitPrice(p);
        const q = src.quantity(p);
        return { bidderId: b.id, unitPrice: ep ?? null, quantity: q, total: ep == null ? null : round(D(q).mul(D(ep)), cur).toString(), missing: ep == null, zero: ep != null && D(ep).isZero(), devCostPct: null, devMeanPct: null, flagged: false, isMin: false, isMax: false };
      });
      const priced = cells.filter((c) => c.unitPrice != null);
      const eps = priced.map((c) => D(c.unitPrice!));
      const min = eps.length ? Decimal.min(...eps) : null;
      const max = eps.length ? Decimal.max(...eps) : null;
      const mean = eps.length ? eps.reduce((s, v) => s.plus(v), D(0)).div(eps.length) : null;
      for (const c of priced) {
        const v = D(c.unitPrice!);
        c.devCostPct = pct(v, costEp.isZero() ? null : costEp);
        c.devMeanPct = eps.length > 1 ? pct(v, mean) : null;
        c.flagged = Math.abs(c.devCostPct ?? 0) > threshold || Math.abs(c.devMeanPct ?? 0) > threshold;
        c.isMin = eps.length > 1 && v.eq(min!);
        c.isMax = eps.length > 1 && v.eq(max!) && !min!.eq(max!);
      }
      const cheapest = priced.length ? priced.reduce((a, c) => (D(c.unitPrice!).lt(D(a.unitPrice!)) ? c : a)) : null;
      const bestTotal = cheapest ? D(cheapest.total!) : null;
      if (summed && bestTotal) bestByPos.set(p.id, bestTotal);
      out.push({
        id: p.id,
        oz: p.oz,
        shortText: p.shortText,
        unit: p.unit,
        quantity: p.quantity,
        kind: p.kind,
        summed,
        groupId,
        cost: { unitPrice: p.unitPrice, total: round(D(p.quantity).mul(costEp), cur).toString() },
        bidders: cells,
        min: min?.toString() ?? null,
        max: max?.toString() ?? null,
        mean: mean ? round(mean, lv.settings.unitPriceDecimals).toString() : null,
        median: median(eps) ? round(median(eps)!, lv.settings.unitPriceDecimals).toString() : null,
        cheapestBidderId: cheapest?.bidderId ?? null,
        missingBidderIds: cells.filter((c) => c.missing).map((c) => c.bidderId),
        flagged: cells.some((c) => c.flagged),
      });
    },
    (g, depth) => groups.push({ id: g.id, oz: g.oz, title: g.title, depth, cost: (costT.nodes.get(g.id)?.net ?? D(0)).toString(), bidders: Object.fromEntries(bidders.map((b) => [b.id, (bt.get(b.id)!.nodes.get(g.id)?.net ?? D(0)).toString()])), best: "0" }),
  );

  // Best per group: sum of best position totals below the group.
  const bestOfGroup = (g: GroupNode): Decimal => g.children.reduce((s, c) => s.plus(c.type === "group" ? bestOfGroup(c) : c.type === "position" ? bestByPos.get(c.id) ?? D(0) : D(0)), D(0));
  walkPositions(lv.nodes, null, 0, () => {}, (g) => {
    const gc = groups.find((x) => x.id === g.id)!;
    gc.best = bestOfGroup(g).toString();
  });

  const totals: BidderTotal[] = bidders.map((b) => {
    const t = bt.get(b.id)!;
    return { bidderId: b.id, name: b.name, subtotal: t.subtotal.toString(), net: t.net.toString(), vat: t.vat.toString(), gross: t.gross.toString(), rank: 0, missingCount: t.missingCount, devCostPct: pct(t.net, costT.net.isZero() ? null : costT.net) };
  });
  const sorted = [...totals].sort((a, b) => D(a.net).cmp(D(b.net)));
  sorted.forEach((t, i) => (t.rank = i > 0 && D(sorted[i - 1].net).eq(D(t.net)) ? sorted[i - 1].rank : i + 1));
  const best = [...bestByPos.values()].reduce((s, v) => s.plus(v), D(0));
  const meanBidder = out.filter((p) => p.summed && p.mean != null).reduce((s, p) => s.plus(round(D(p.quantity).mul(D(p.mean!)), cur)), D(0));
  return {
    threshold,
    bidders: bidders.map((b) => ({ id: b.id, name: b.name })),
    positions: out,
    groups,
    totals,
    cost: { net: costT.net.toString(), gross: costT.gross.toString() },
    bestCombination: best.toString(),
    meanBidder: meanBidder.toString(),
  };
}

/* ============================================================ price check */

export type PriceCheckSeverity = "error" | "warning" | "info";
export type PriceCheckKind = "missingPrice" | "zeroPrice" | "calc" | "sum" | "outlierCost" | "outlierMean" | "quantity";

export interface PriceCheckIssue {
  id: string;
  kind: PriceCheckKind;
  severity: PriceCheckSeverity;
  nodeId?: Id;
  oz?: string;
  expected?: Dec;
  actual?: Dec;
  /** Deviation in percent for outliers. */
  deviationPct?: number;
  message: string;
}

export interface PriceCheckOptions {
  threshold?: number;
  /** Sums stated in the offer, checked against Quote's own calculation. */
  declared?: { net?: Dec; vat?: Dec; gross?: Dec };
}

export interface PriceCheckResult {
  bidderId: Id;
  issues: PriceCheckIssue[];
  totals: { net: Dec; vat: Dec; gross: Dec };
  counts: Record<PriceCheckSeverity, number>;
}

/** Preisprüfung of one offer: arithmetic, missing or zero prices, outliers, quantity changes. */
export function priceCheck(lv: Lv, bidderId: Id, opts: PriceCheckOptions = {}): PriceCheckResult {
  const bidder = lv.bidders.find((b) => b.id === bidderId);
  if (!bidder) throw new Error("error.bidderNotFound");
  const threshold = opts.threshold ?? DEFAULT_DEVIATION_THRESHOLD;
  const cur = lv.settings.currency.decimals;
  const others = lv.bidders.filter((b) => b.id !== bidderId);
  const costT = compute(lv);
  const t = compute(lv, bidderSource(lv, bidder));
  const issues: PriceCheckIssue[] = [];
  let n = 0;
  const add = (i: Omit<PriceCheckIssue, "id">) => issues.push({ id: `pc${++n}`, ...i });

  for (const p of positions(lv)) {
    if (p.omitted) continue;
    const summed = costT.nodes.get(p.id)?.summed ?? false;
    const pr = bidder.prices[p.id];
    const ep = pr?.unitPrice;
    if (ep === undefined || ep === "") {
      add({ kind: "missingPrice", severity: summed ? "error" : "info", nodeId: p.id, oz: p.oz, message: `Position ${p.oz}: kein Einheitspreis angeboten.` });
      continue;
    }
    if (D(ep).isZero()) add({ kind: "zeroPrice", severity: "warning", nodeId: p.id, oz: p.oz, actual: ep, message: `Position ${p.oz}: Einheitspreis 0.` });
    const q = pr.quantity ?? p.quantity;
    if (pr.quantity !== undefined && !p.freeQuantity && p.kind !== "surcharge" && !D(pr.quantity).eq(D(p.quantity))) {
      add({ kind: "quantity", severity: "warning", nodeId: p.id, oz: p.oz, expected: p.quantity, actual: pr.quantity, message: `Position ${p.oz}: Menge ${pr.quantity} statt ${p.quantity} laut LV.` });
    }
    if (pr.total !== undefined) {
      const calc = round(D(q).mul(D(ep)), cur);
      if (!calc.eq(D(pr.total))) add({ kind: "calc", severity: "error", nodeId: p.id, oz: p.oz, expected: calc.toString(), actual: pr.total, message: `Position ${p.oz}: Menge x EP = ${calc.toString()}, angegeben ${pr.total}.` });
    }
    const v = D(ep);
    const cost = D(p.unitPrice);
    if (!cost.isZero()) {
      const d = pct(v, cost)!;
      if (Math.abs(d) > threshold) add({ kind: "outlierCost", severity: "warning", nodeId: p.id, oz: p.oz, expected: p.unitPrice, actual: ep, deviationPct: d, message: `Position ${p.oz}: EP weicht ${d.toFixed(1)} % vom Kostenansatz ab.` });
    }
    const oEps = others.map((o) => o.prices[p.id]?.unitPrice).filter((x): x is string => x !== undefined && x !== "").map((x) => D(x));
    if (oEps.length) {
      const mean = oEps.reduce((s, x) => s.plus(x), D(0)).div(oEps.length);
      const d = pct(v, mean);
      if (d !== null && Math.abs(d) > threshold) add({ kind: "outlierMean", severity: "warning", nodeId: p.id, oz: p.oz, expected: round(mean, lv.settings.unitPriceDecimals).toString(), actual: ep, deviationPct: d, message: `Position ${p.oz}: EP weicht ${d.toFixed(1)} % vom Mittel der anderen Bieter ab.` });
    }
  }
  const dec = opts.declared ?? {};
  const sumCheck = (label: string, expected: Decimal, actual?: Dec) => {
    if (actual !== undefined && actual !== "" && !round(expected, cur).eq(D(actual))) add({ kind: "sum", severity: "error", expected: round(expected, cur).toString(), actual, message: `${label}: berechnet ${round(expected, cur).toString()}, angegeben ${actual}.` });
  };
  sumCheck("Nettosumme", t.net, dec.net);
  sumCheck("MwSt", t.vat, dec.vat);
  sumCheck("Bruttosumme", t.gross, dec.gross);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const i of issues) counts[i.severity]++;
  return { bidderId, issues, totals: { net: t.net.toString(), vat: t.vat.toString(), gross: t.gross.toString() }, counts };
}

/* ======================================================= bidder management */

/** New bidder. Its BieterID is assigned when the .aslv is written. */
export function addBidder(lv: Lv, name: string): Bidder {
  const b: Bidder = { id: newId(), name: name.trim() || `Bieter ${lv.bidders.length + 1}`, prices: {}, discounts: {} };
  lv.bidders.push(b);
  return b;
}

export function removeBidder(lv: Lv, bidderId: Id): boolean {
  const i = lv.bidders.findIndex((b) => b.id === bidderId);
  if (i < 0) return false;
  lv.bidders.splice(i, 1);
  if (lv.quote?.priceBasis?.type === "bidder" && lv.quote.priceBasis.bidderId === bidderId) lv.quote.priceBasis = { type: "cost" };
  return true;
}

export function renameBidder(lv: Lv, bidderId: Id, name: string): void {
  const b = lv.bidders.find((x) => x.id === bidderId);
  if (!b) throw new Error("error.bidderNotFound");
  b.name = name.trim() || b.name;
}

/** Copy of a bidder (AVAPLAN "Bieter kopieren"). */
export function copyBidder(lv: Lv, bidderId: Id, name?: string): Bidder {
  const src = lv.bidders.find((x) => x.id === bidderId);
  if (!src) throw new Error("error.bidderNotFound");
  const b: Bidder = { ...structuredClone({ prices: src.prices, discounts: src.discounts, skontoPercent: src.skontoPercent }), id: newId(), name: name ?? `${src.name} (Kopie)` };
  lv.bidders.push(b);
  return b;
}

/** Sets or clears (price = null) the price entry of one position. Empty strings clear a field. */
export function setBidderPrice(lv: Lv, bidderId: Id, positionId: Id, price: Partial<BidderPrice> | null): void {
  const b = lv.bidders.find((x) => x.id === bidderId);
  if (!b) throw new Error("error.bidderNotFound");
  if (price === null) {
    delete b.prices[positionId];
    return;
  }
  const cur: BidderPrice = { ...(b.prices[positionId] ?? {}) };
  for (const [k, v] of Object.entries(price) as [keyof BidderPrice, unknown][]) {
    if (v === undefined || v === "") delete cur[k];
    else (cur as Record<string, unknown>)[k] = v;
  }
  if (Object.keys(cur).length) b.prices[positionId] = cur;
  else delete b.prices[positionId];
}

/** Applies many prices at once. overwrite=false keeps prices already entered. Returns the number of positions set. */
export function applyBidderPrices(lv: Lv, bidderId: Id, prices: Record<Id, BidderPrice>, opts: { overwrite?: boolean } = {}): number {
  const b = lv.bidders.find((x) => x.id === bidderId);
  if (!b) throw new Error("error.bidderNotFound");
  let n = 0;
  for (const [id, pr] of Object.entries(prices)) {
    if (!opts.overwrite && b.prices[id]?.unitPrice !== undefined) continue;
    b.prices[id] = { ...(b.prices[id] ?? {}), ...pr };
    n++;
  }
  return n;
}

/** Prices of a bidder from an Excel file (column OZ and EP, AVAPLAN exchange format). */
export function bidderPricesFromExcel(lv: Lv, data: Uint8Array, file?: string): Record<Id, BidderPrice> {
  try {
    return readBidderPricesFromExcel(lv, data);
  } catch (err) {
    log.error("excel", "Bieterpreise aus Excel nicht lesbar", { file, ...errorInfo(err) });
    throw err;
  }
}

export interface CsvMatchResult {
  prices: Record<Id, BidderPrice>;
  /** CSV line numbers (1-based) that matched no LV position. */
  unmatchedLines: number[];
  matchedBy: Record<Id, "oz" | "text">;
}

const normText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Prices of a bidder from an offer CSV (quote-offer-csv v1). Matches by OZ first,
 * then by identical short text. Excluded lines and lines without price are skipped.
 */
export function bidderPricesFromOfferCsv(lv: Lv, csv: OfferCsvResult, opts: { excludedLines?: number[] } = {}): CsvMatchResult {
  const excluded = new Set(opts.excludedLines ?? []);
  const all = positions(lv);
  const byOz = new Map(all.map((p) => [p.oz, p] as const));
  const byText = new Map<string, PositionNode>();
  for (const p of all) if (!byText.has(normText(p.shortText))) byText.set(normText(p.shortText), p);
  const res: CsvMatchResult = { prices: {}, unmatchedLines: [], matchedBy: {} };
  for (const it of csv.items) {
    if (excluded.has(it.line) || it.unitPrice === undefined) continue;
    let p = it.oz ? byOz.get(it.oz) : undefined;
    let by: "oz" | "text" = "oz";
    if (!p) {
      p = byText.get(normText(it.shortText));
      by = "text";
    }
    if (!p || res.prices[p.id]) {
      res.unmatchedLines.push(it.line);
      continue;
    }
    res.prices[p.id] = { unitPrice: it.unitPrice, ...(it.qty !== undefined ? { quantity: it.qty } : {}), ...(it.total !== undefined ? { total: it.total } : {}) };
    res.matchedBy[p.id] = by;
  }
  return res;
}

/** Takes unit prices of a bidder, the ideal bidder or the mean bidder into the cost estimate. Returns the count. */
export function bidderPricesToCost(lv: Lv, source: Id | "ideal" | "mean", opts: PriceComparisonOptions = {}): number {
  let n = 0;
  if (source === "ideal" || source === "mean") {
    const pc = priceComparison(lv, opts);
    const byId = new Map(positions(lv).map((p) => [p.id, p] as const));
    for (const r of pc.positions) {
      const v = source === "ideal" ? r.min : r.mean;
      if (v != null) {
        byId.get(r.id)!.unitPrice = v;
        n++;
      }
    }
    return n;
  }
  const b = lv.bidders.find((x) => x.id === source);
  if (!b) throw new Error("error.bidderNotFound");
  for (const p of positions(lv)) {
    const ep = b.prices[p.id]?.unitPrice;
    if (ep !== undefined) {
      p.unitPrice = ep;
      n++;
    }
  }
  return n;
}

/* ============================================================ Excel export */

export interface PriceComparisonXlsxOptions extends PriceComparisonOptions {
  language?: "de" | "en";
  /** Show the cost estimate column group. Default true. */
  includeCost?: boolean;
  /** Order bidder column groups by rank (cheapest left, like AVAPLAN). Default true. */
  sortByRank?: boolean;
  title?: string;
}

const PX_TEXTS = {
  de: { title: "Preisspiegel", oz: "OZ", text: "Kurztext", qty: "Menge", unit: "Einheit", cost: "Kostenansatz", ep: "EP", gb: "GB", ideal: "Idealbieter", mean: "Mittlerer Bieter", sum: "Summe netto", vat: "MwSt", gross: "Summe brutto", rank: "Rang", dev: "Abw. zum Kostenansatz", optional: "Bedarfsposition, nicht in Summe", missing: "fehlt" },
  en: { title: "Price comparison", oz: "Item", text: "Description", qty: "Qty", unit: "Unit", cost: "Cost estimate", ep: "Unit price", gb: "Total", ideal: "Ideal bidder", mean: "Mean bidder", sum: "Net total", vat: "VAT", gross: "Gross total", rank: "Rank", dev: "Dev. to estimate", optional: "Optional item, not summed", missing: "missing" },
};

/** Preisspiegel as .xlsx: bidders as column groups (EP, GB), lowest green, highest red, sums and rank. */
export async function exportPriceComparisonXlsx(lv: Lv, opts: PriceComparisonXlsxOptions = {}): Promise<Uint8Array> {
  try {
    return await buildPriceComparisonXlsx(lv, opts);
  } catch (err) {
    log.error("pricecheck", "Preisspiegel-Export fehlgeschlagen", { lv: lv.meta.lvName, ...errorInfo(err) });
    throw err;
  }
}

async function buildPriceComparisonXlsx(lv: Lv, opts: PriceComparisonXlsxOptions): Promise<Uint8Array> {
  const t = PX_TEXTS[opts.language ?? "de"];
  const pc = priceComparison(lv, opts);
  const includeCost = opts.includeCost ?? true;
  const order = opts.sortByRank === false ? pc.totals : [...pc.totals].sort((a, b) => a.rank - b.rank);
  const cur = lv.settings.currency;
  const money = moneyNumFmt(cur.symbol, cur.decimals);
  const epFmt = `#,##0.${"0".repeat(Math.max(2, lv.settings.unitPriceDecimals))}`;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(t.title.slice(0, 31));
  const GREEN = "FFC6EFCE";
  const RED = "FFFFC7CE";
  const GREY = "FFF2F2F2";

  ws.getCell(1, 1).value = opts.title ?? `${t.title}: ${lv.meta.lvName || lv.meta.projectName}`;
  ws.getCell(1, 1).font = { bold: true, size: 14 };
  const groupsCols: { label: string; key: Id | "cost" | "ideal" | "mean" }[] = [...(includeCost ? [{ label: t.cost, key: "cost" as const }] : []), ...order.map((b) => ({ label: b.name, key: b.bidderId })), { label: t.ideal, key: "ideal" }, { label: t.mean, key: "mean" }];
  const first = 5;
  const colOf = (i: number) => first + i * 2;
  const H1 = 3;
  const H2 = 4;
  for (const [i, h] of [t.oz, t.text, t.qty, t.unit].entries()) {
    ws.getCell(H2, i + 1).value = h;
    ws.mergeCells(H1, i + 1, H2, i + 1);
    ws.getCell(H1, i + 1).value = h;
  }
  groupsCols.forEach((g, i) => {
    const c = colOf(i);
    ws.mergeCells(H1, c, H1, c + 1);
    ws.getCell(H1, c).value = g.label;
    ws.getCell(H2, c).value = t.ep;
    ws.getCell(H2, c + 1).value = t.gb;
    ws.getColumn(c).width = 12;
    ws.getColumn(c + 1).width = 14;
  });
  const lastCol = colOf(groupsCols.length - 1) + 1;
  for (let c = 1; c <= lastCol; c++) for (const r of [H1, H2]) {
    const cell = ws.getCell(r, c);
    cell.font = { bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9D9D9" } };
    cell.border = { bottom: { style: "thin" } };
  }
  ws.getColumn(1).width = 12;
  ws.getColumn(2).width = 42;
  ws.getColumn(3).width = 9;
  ws.getColumn(4).width = 7;
  ws.views = [{ state: "frozen", xSplit: 4, ySplit: H2 }];

  const posById = new Map(pc.positions.map((p) => [p.id, p] as const));
  const groupById = new Map(pc.groups.map((g) => [g.id, g] as const));
  let r = H2 + 1;
  const writeNodes = (nodes: LvNode[]) => {
    for (const n of nodes) {
      if (n.type === "group") {
        const g = groupById.get(n.id)!;
        ws.getCell(r, 1).value = n.oz;
        ws.getCell(r, 2).value = n.title;
        ws.getRow(r).font = { bold: true };
        r++;
        writeNodes(n.children);
        ws.getCell(r, 2).value = `${t.sum} ${n.oz} ${n.title}`.trim();
        groupsCols.forEach((gc, i) => {
          const v = gc.key === "cost" ? g.cost : gc.key === "ideal" ? g.best : gc.key === "mean" ? null : g.bidders[gc.key];
          if (v != null) {
            const cell = ws.getCell(r, colOf(i) + 1);
            cell.value = Number(v);
            cell.numFmt = money;
          }
        });
        for (let c = 1; c <= lastCol; c++) {
          ws.getCell(r, c).font = { bold: true };
          ws.getCell(r, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREY } };
          ws.getCell(r, c).border = { top: { style: "thin" } };
        }
        r++;
      } else if (n.type === "position") {
        const p = posById.get(n.id)!;
        ws.getCell(r, 1).value = p.oz;
        ws.getCell(r, 2).value = p.summed ? p.shortText : `${p.shortText} (${t.optional})`;
        ws.getCell(r, 2).alignment = { wrapText: true, vertical: "top" };
        ws.getCell(r, 3).value = Number(p.quantity);
        ws.getCell(r, 4).value = p.unit;
        groupsCols.forEach((gc, i) => {
          const c = colOf(i);
          let ep: Dec | null = null;
          let gb: Dec | null = null;
          let cell: BidderCell | undefined;
          if (gc.key === "cost") [ep, gb] = [p.cost.unitPrice, p.cost.total];
          else if (gc.key === "ideal") [ep, gb] = [p.min, p.min == null ? null : round(D(p.quantity).mul(D(p.min)), cur.decimals).toString()];
          else if (gc.key === "mean") [ep, gb] = [p.mean, p.mean == null ? null : round(D(p.quantity).mul(D(p.mean)), cur.decimals).toString()];
          else {
            cell = p.bidders.find((b) => b.bidderId === gc.key);
            [ep, gb] = [cell?.unitPrice ?? null, cell?.total ?? null];
          }
          const e = ws.getCell(r, c);
          const g = ws.getCell(r, c + 1);
          if (ep == null) {
            if (cell) e.value = t.missing;
            e.font = { italic: true, color: { argb: "FF999999" } };
          } else {
            e.value = Number(ep);
            e.numFmt = epFmt;
            g.value = Number(gb);
            g.numFmt = money;
            if (!p.summed) g.font = { italic: true, color: { argb: "FF999999" } };
          }
          if (cell?.isMin) e.fill = g.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
          if (cell?.isMax) e.fill = g.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RED } };
          if (cell?.flagged) e.note = `${cell.devCostPct != null ? `${t.dev}: ${cell.devCostPct} %` : ""}${cell.devMeanPct != null ? ` / Mittel: ${cell.devMeanPct} %` : ""}`.trim();
        });
        r++;
      }
    }
  };
  writeNodes(lv.nodes);
  r++;
  const vatRate = D(lv.settings.vatRate).div(100);
  const totalRows: [string, (k: (typeof groupsCols)[number]["key"]) => Dec | number | null, string?][] = [
    [t.sum, (k) => (k === "cost" ? pc.cost.net : k === "ideal" ? pc.bestCombination : k === "mean" ? pc.meanBidder : pc.totals.find((x) => x.bidderId === k)!.net)],
    [t.vat, (k) => (k === "cost" || k === "ideal" || k === "mean" ? round(D(k === "cost" ? pc.cost.net : k === "ideal" ? pc.bestCombination : pc.meanBidder).mul(vatRate), cur.decimals).toString() : pc.totals.find((x) => x.bidderId === k)!.vat)],
    [t.gross, (k) => (k === "cost" ? pc.cost.gross : k === "ideal" || k === "mean" ? round(D(k === "ideal" ? pc.bestCombination : pc.meanBidder).mul(vatRate.plus(1)), cur.decimals).toString() : pc.totals.find((x) => x.bidderId === k)!.gross)],
    [t.rank, (k) => (k === "cost" || k === "ideal" || k === "mean" ? null : pc.totals.find((x) => x.bidderId === k)!.rank), "0"],
    [t.dev, (k) => (k === "cost" || k === "ideal" || k === "mean" ? null : pc.totals.find((x) => x.bidderId === k)!.devCostPct), '0.0" %"'],
  ];
  const netMin = order.length > 1 ? Decimal.min(...order.map((b) => D(b.net))) : null;
  for (const [label, fn, fmt] of totalRows) {
    ws.getCell(r, 2).value = label;
    ws.getCell(r, 2).font = { bold: true };
    groupsCols.forEach((gc, i) => {
      const v = fn(gc.key);
      if (v == null) return;
      const cell = ws.getCell(r, colOf(i) + 1);
      cell.value = Number(v);
      cell.numFmt = fmt ?? money;
      cell.font = { bold: true };
      if (label === t.sum && netMin && gc.key !== "cost" && gc.key !== "ideal" && gc.key !== "mean" && D(String(v)).eq(netMin)) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    });
    r++;
  }
  ws.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${H1}:${H2}` };
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
