/**
 * Client prices: purchase price plus markup (Aufschlag).
 *
 * Markup in percent cascades downwards: project default, LV, group, position.
 * The nearest value wins. The purchase price comes from the cost estimate
 * (Kostenansatz), a bidder or an imported offer. Results live in the sidecar
 * only; the .aslv keeps the purchase prices unless the user explicitly runs
 * applyClientPricesToCostEstimate.
 */
import Decimal from "decimal.js";
import { D, round } from "./calc";
import type { Dec, GroupNode, Id, Lv, LvNode, PositionNode, PriceBasis } from "./model";
import { walk } from "./tree";

export type MarkupSource = "position" | "group" | "lv" | "project" | "none";

export interface ClientPriceOptions {
  /** Purchase price basis; default lv.quote.priceBasis, else the cost estimate. */
  basis?: PriceBasis;
  /** Project default markup in percent. */
  defaultMarkup?: Dec;
  /** Decimals of the client unit price. Default 2. */
  unitPriceDecimals?: number;
  /** For basis "offer": use the cost estimate where a position has no offer price. Default true. */
  offerFallbackToCost?: boolean;
}

export interface ClientPosition {
  id: Id;
  oz: string;
  quantity: Decimal;
  /** Purchase unit price (Einkaufs-EP). null = no price in the chosen basis. */
  purchaseUnitPrice: Decimal | null;
  purchaseTotal: Decimal | null;
  markupPercent: Decimal;
  markupSource: MarkupSource;
  clientUnitPrice: Decimal | null;
  clientTotal: Decimal | null;
  /** Counts towards group and LV sums. */
  summed: boolean;
  /** Bedarfsposition (EV=1): shown, never summed. */
  optional: boolean;
  /** No purchase price in the chosen basis. */
  missing: boolean;
}

export interface ClientGroupTotal {
  id: Id;
  oz: string;
  purchase: Decimal;
  client: Decimal;
}

export interface ClientPrices {
  positions: Map<Id, ClientPosition>;
  groups: Map<Id, ClientGroupTotal>;
  purchaseNet: Decimal;
  clientNet: Decimal;
  /** clientNet - purchaseNet. */
  markupAmount: Decimal;
  vat: Decimal;
  clientGross: Decimal;
  missingCount: number;
}

/** Markup that applies to a node, with the level it comes from. */
export function resolveMarkup(lv: Lv, nodeId: Id, path: GroupNode[], defaultMarkup?: Dec): { percent: Decimal; source: MarkupSource } {
  const ex = lv.quote;
  const own = ex?.nodeMarkups[nodeId];
  if (own !== undefined && own !== "") return { percent: D(own), source: "position" };
  for (let i = path.length - 1; i >= 0; i--) {
    const m = ex?.nodeMarkups[path[i].id];
    if (m !== undefined && m !== "") return { percent: D(m), source: "group" };
  }
  if (ex?.markup !== undefined && ex.markup !== "") return { percent: D(ex.markup), source: "lv" };
  if (defaultMarkup !== undefined && defaultMarkup !== "") return { percent: D(defaultMarkup), source: "project" };
  return { percent: new Decimal(0), source: "none" };
}

function purchasePrice(lv: Lv, p: PositionNode, basis: PriceBasis, fallback: boolean): { ep: Dec | null; qty: Dec } {
  if (basis.type === "bidder") {
    const b = lv.bidders.find((x) => x.id === basis.bidderId);
    const bp = b?.prices[p.id];
    const qty = p.freeQuantity && bp?.quantity !== undefined ? bp.quantity : p.quantity;
    return { ep: bp?.unitPrice ?? null, qty };
  }
  if (basis.type === "offer") {
    const o = lv.quote?.origins[p.id];
    const fits = o?.unitPrice !== undefined && (!basis.offerId || o.offerId === basis.offerId);
    if (fits) return { ep: o!.unitPrice!, qty: p.quantity };
    return { ep: fallback ? p.unitPrice : null, qty: p.quantity };
  }
  return { ep: p.unitPrice, qty: p.quantity };
}

export function computeClientPrices(lv: Lv, opts: ClientPriceOptions = {}): ClientPrices {
  const basis = opts.basis ?? lv.quote?.priceBasis ?? { type: "cost" };
  const epDec = opts.unitPriceDecimals ?? 2;
  const cur = lv.settings.currency.decimals;
  const qDec = lv.settings.quantityDecimals;
  const positions = new Map<Id, ClientPosition>();
  const groups = new Map<Id, ClientGroupTotal>();
  let missingCount = 0;

  const visit = (nodes: LvNode[], path: GroupNode[]): { purchase: Decimal; client: Decimal } => {
    let purchase = new Decimal(0);
    let client = new Decimal(0);
    for (const n of nodes) {
      if (n.type === "group") {
        const s = visit(n.children, [...path, n]);
        groups.set(n.id, { id: n.id, oz: n.oz, ...s });
        purchase = purchase.plus(s.purchase);
        client = client.plus(s.client);
      } else if (n.type === "position") {
        const { ep, qty: q } = purchasePrice(lv, n, basis, opts.offerFallbackToCost ?? true);
        const qty = round(D(q), qDec);
        const { percent, source } = resolveMarkup(lv, n.id, path, opts.defaultMarkup);
        const optional = n.kind === "contingent" || n.kind === "contingentWithTotal";
        const excluded = optional || n.omitted || n.kind === "alternative";
        const pEp = ep === null ? null : D(ep);
        const cEp = pEp === null ? null : round(pEp.mul(percent.plus(100)).div(100), epDec);
        const pTot = pEp === null ? null : round(qty.mul(pEp), cur);
        const cTot = cEp === null ? null : round(qty.mul(cEp), cur);
        const missing = pEp === null;
        if (missing && !excluded) missingCount++;
        const summed = !excluded && !missing;
        positions.set(n.id, { id: n.id, oz: n.oz, quantity: qty, purchaseUnitPrice: pEp, purchaseTotal: pTot, markupPercent: percent, markupSource: source, clientUnitPrice: cEp, clientTotal: cTot, summed, optional, missing });
        if (summed) {
          purchase = purchase.plus(pTot!);
          client = client.plus(cTot!);
        }
      }
    }
    return { purchase, client };
  };
  const s = visit(lv.nodes, []);
  const vat = round(s.client.mul(D(lv.settings.vatRate)).div(100), cur);
  return { positions, groups, purchaseNet: s.purchase, clientNet: s.client, markupAmount: s.client.minus(s.purchase), vat, clientGross: s.client.plus(vat), missingCount };
}

/**
 * Writes the client unit prices into the cost estimate (Kostenansatz) of the LV.
 * Only on explicit user command: afterwards the .aslv holds client prices and
 * the purchase prices are gone from it. Markups are cleared so they do not apply twice.
 * Returns a new LV.
 */
export function applyClientPricesToCostEstimate(lv: Lv, opts: ClientPriceOptions = {}): Lv {
  const prices = computeClientPrices(lv, opts);
  const out: Lv = structuredClone(lv);
  walk(out.nodes, (n) => {
    if (n.type !== "position") return;
    const cp = prices.positions.get(n.id);
    if (cp?.clientUnitPrice) n.unitPrice = cp.clientUnitPrice.toString();
  });
  if (out.quote) {
    out.quote.markup = undefined;
    out.quote.nodeMarkups = {};
    out.quote.priceBasis = { type: "cost" };
  }
  out.modifiedAt = new Date().toISOString();
  return out;
}
