import { D, round, sumShares } from "./calc";
import type { Dec, Id, Lv, PositionKind, PositionNode } from "./model";
import { checkMask } from "./oz";
import { flatten, positions, walk } from "./tree";

export type Severity = "error" | "warning" | "tip";
export interface Issue {
  severity: Severity;
  /** i18n key, e.g. "check.emptyShortText". */
  code: string;
  nodeId?: Id;
  oz?: string;
}

export interface CheckResult {
  issues: Issue[];
  stats: { groups: number; positions: number; texts: number; contingent: number; alternatives: number; withLongText: number };
}

/** Formale Prüfung des LV (Extras > LV überprüfen). */
export function checkLv(lv: Lv): CheckResult {
  const issues: Issue[] = [];
  const add = (severity: Severity, code: string, p?: { id: Id; oz?: string }) => issues.push({ severity, code, nodeId: p?.id, oz: p?.oz });
  for (const c of checkMask(lv.settings.ozMask)) add(c === "oz.gaeb90TooLong" ? "warning" : "error", c);
  if (lv.settings.priceShareNames.length > 4) add("warning", "check.tooManyPriceShares");

  const seenOz = new Map<string, Id>();
  const all = flatten(lv);
  const stats = { groups: 0, positions: 0, texts: 0, contingent: 0, alternatives: 0, withLongText: 0 };
  let surchargedAbove = false;

  all.forEach(({ node }, idx) => {
    if (node.type === "group") {
      stats.groups++;
      if (!node.title.trim()) add("warning", "check.emptyGroupTitle", node);
      if (node.children.length === 0) add("warning", "check.emptyGroup", node);
    } else if (node.type === "text") {
      stats.texts++;
      if (!node.longText.trim() && !node.title.trim()) add("warning", "check.emptyText", node);
    } else {
      stats.positions++;
      const p = node;
      if (p.longText.trim()) stats.withLongText++;
      if (p.kind === "contingent" || p.kind === "contingentWithTotal") stats.contingent++;
      if (p.kind === "alternative") stats.alternatives++;
      if (seenOz.has(p.oz)) add("error", "check.duplicateOz", p);
      seenOz.set(p.oz, p.id);
      if (!p.shortText.trim()) add("error", "check.emptyShortText", p);
      if (!p.longText.trim()) add("tip", "check.noLongText", p);
      if (p.kind !== "surcharge" && !p.freeQuantity && D(p.quantity).isZero() && !p.omitted) add("warning", "check.zeroQuantity", p);
      if (p.kind !== "surcharge" && !p.unit.trim()) add("warning", "check.noUnit", p);
      if (p.unit.length > 4) add("error", "check.unitTooLong", p);
      if (p.priceShares && !sumShares(p.priceShares).eq(round(D(p.unitPrice), lv.settings.unitPriceDecimals)))
        add("error", "check.priceSharesMismatch", p);
      if (p.kind === "alternative") {
        const baseIdx = all.findIndex((a) => a.node.id === p.alternativeTo);
        if (!p.alternativeTo || baseIdx === -1) add("error", "check.alternativeWithoutBase", p);
        else if (baseIdx > idx) add("error", "check.alternativeAboveBase", p);
      }
      if (p.kind === "base") {
        const hasAlt = positions(lv).some((x) => x.kind === "alternative" && x.alternativeTo === p.id);
        if (!hasAlt) add("warning", "check.baseWithoutAlternative", p);
      }
      if (p.surcharged) surchargedAbove = true;
      if (p.kind === "surcharge") {
        if (!surchargedAbove) add("error", "check.surchargeWithoutBase", p);
        if (!p.surchargePercent || D(p.surchargePercent).isZero()) add("warning", "check.surchargeZero", p);
      }
    }
  });
  if (stats.positions === 0) add("warning", "check.noPositions");
  return { issues, stats };
}

/* ---------- Erweiterte Funktionen (bulk operations) ---------- */

export type BulkTarget = { ids: Id[] } | "all";

function targets(lv: Lv, t: BulkTarget): PositionNode[] {
  if (t === "all") return positions(lv);
  const set = new Set(t.ids);
  const out: PositionNode[] = [];
  // Selected groups include all positions below.
  walk(lv.nodes, (n) => {
    if (set.has(n.id)) {
      if (n.type === "position") out.push(n);
      if (n.type === "group") walk(n.children, (c) => void (c.type === "position" && out.push(c)));
      return false;
    }
  });
  return out;
}

export interface BulkOps {
  quantity?: Dec;
  unitPrice?: Dec;
  unit?: string;
  costGroup?: string;
  /** Percent added to EP (negative = reduction). */
  unitPriceSurchargePercent?: Dec;
  /** Set price shares to an equal split (true) or remove them (false). */
  priceShares?: boolean;
  clearNotes?: boolean;
  resetKind?: boolean;
  bookmark?: boolean;
}

export function bulkEdit(lv: Lv, target: BulkTarget, ops: BulkOps): number {
  const list = targets(lv, target);
  const epDec = lv.settings.unitPriceDecimals;
  for (const p of list) {
    if (ops.quantity !== undefined) p.quantity = ops.quantity;
    if (ops.unitPrice !== undefined) p.unitPrice = ops.unitPrice;
    if (ops.unit !== undefined) p.unit = ops.unit.slice(0, 4);
    if (ops.costGroup !== undefined) p.costGroup = ops.costGroup;
    if (ops.unitPriceSurchargePercent !== undefined) {
      const f = D(1).plus(D(ops.unitPriceSurchargePercent).div(100));
      p.unitPrice = round(D(p.unitPrice).mul(f), epDec).toString();
      if (p.priceShares) p.priceShares = splitShares(p.unitPrice, p.priceShares, epDec);
    }
    if (ops.priceShares === true && !p.priceShares) p.priceShares = splitShares(p.unitPrice, lv.settings.priceShareNames.map(() => "1"), epDec);
    if (ops.priceShares === false) p.priceShares = null;
    if (ops.clearNotes) p.note = "";
    if (ops.resetKind) {
      p.kind = "normal" as PositionKind;
      p.alternativeTo = undefined;
      p.surcharged = false;
      p.omitted = false;
      p.freeQuantity = false;
    }
    if (ops.bookmark !== undefined) p.bookmark = ops.bookmark;
  }
  return list.length;
}

/** Distribute an EP over shares proportional to `weights`; rounding difference goes to the last share. */
export function splitShares(ep: Dec, weights: Dec[], decimals: number): Dec[] {
  const total = weights.reduce((s, w) => s.plus(D(w)), D(0));
  if (total.isZero()) return weights.map((_, i) => (i === 0 ? ep : "0"));
  const parts = weights.map((w) => round(D(ep).mul(D(w)).div(total), decimals));
  const diff = D(ep).minus(parts.reduce((s, v) => s.plus(v), D(0)));
  parts[parts.length - 1] = parts[parts.length - 1].plus(diff);
  return parts.map((p) => p.toString());
}
