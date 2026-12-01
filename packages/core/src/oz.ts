import type { GroupNode, Id, Lv, LvNode, OzMask } from "./model";
import { locate, walk } from "./tree";

export function pad(n: number, digits: number): string {
  return String(n).padStart(digits, "0");
}

/** Mask notation as in AVAPLAN, e.g. levels [2,2] + 4 position digits = "1122PPPP". */
export function maskToString(mask: OzMask): string {
  const lv = mask.levels.map((l, i) => String(i + 1).repeat(l.digits)).join("");
  return lv + "P".repeat(mask.positionDigits);
}

export function maskDigits(mask: OzMask): number {
  return mask.levels.reduce((s, l) => s + l.digits, 0) + mask.positionDigits;
}

/** Problems with a mask: GAEB 90 allows at most 8 digits in total, GAEB XML 14. */
export function checkMask(mask: OzMask): string[] {
  const issues: string[] = [];
  if (mask.levels.length > 4) issues.push("oz.tooManyLevels");
  if (maskDigits(mask) > 8) issues.push("oz.gaeb90TooLong");
  if (mask.positionDigits < 1) issues.push("oz.noPositionDigits");
  for (const l of mask.levels) if (l.digits < 1 || l.step < 1) issues.push("oz.badLevel");
  if (mask.positionStep < 1) issues.push("oz.badStep");
  return issues;
}

export interface RenumberOptions {
  /** Renumber only inside this group. Default: whole LV. */
  scopeId?: Id;
  /** Fortlaufend: position numbers do not restart in each group. */
  continuous?: boolean;
}

export function renumber(lv: Lv, opts: RenumberOptions = {}): void {
  const mask = lv.settings.ozMask;
  let posCounter = 0;

  const numberChildren = (children: LvNode[], prefix: string[], depth: number) => {
    let groupNo = 0;
    if (!opts.continuous) posCounter = 0;
    for (const n of children) {
      if (n.type === "group") {
        const level = mask.levels[depth];
        groupNo = groupNo === 0 ? level.step : groupNo + level.step;
        const part = pad(groupNo, level.digits);
        n.oz = [...prefix, part].join(".");
        numberChildren(n.children, [...prefix, part], depth + 1);
      } else if (n.type === "position") {
        posCounter = posCounter === 0 ? mask.positionStep : posCounter + mask.positionStep;
        n.oz = [...prefix, pad(posCounter, mask.positionDigits)].join(".");
      }
    }
  };

  if (opts.scopeId) {
    const loc = locate(lv, opts.scopeId);
    if (!loc) return;
    const g = loc.siblings[loc.index];
    if (g.type !== "group") return;
    numberChildren(g.children, g.oz.split("."), loc.depth + 1);
  } else {
    numberChildren(lv.nodes, [], 0);
  }
  renumberExecutionTexts(lv);
}

export function renumberExecutionTexts(lv: Lv): void {
  let n = 0;
  walk(lv.nodes, (node) => {
    if (node.type === "text" && node.textKind === "execution") node.number = ++n;
  });
}

/**
 * Proposed OZ for a node newly inserted after `prev` in `parent`.
 * Uses next free number by step; falls back to the gap middle when needed.
 */
export function suggestOz(lv: Lv, parent: GroupNode | null, kind: "group" | "position", depth: number): string {
  const mask = lv.settings.ozMask;
  const siblings = parent ? parent.children : lv.nodes;
  const prefix = parent ? parent.oz.split(".") : [];
  if (kind === "group") {
    const level = mask.levels[depth];
    const used = siblings.filter((s): s is GroupNode => s.type === "group").map((s) => Number(s.oz.split(".").pop()) || 0);
    const next = used.length ? Math.max(...used) + level.step : level.step;
    return [...prefix, pad(next, level.digits)].join(".");
  }
  const used = siblings.filter((s) => s.type === "position").map((s) => Number((s as { oz: string }).oz.split(".").pop()) || 0);
  const next = used.length ? Math.max(...used) + mask.positionStep : mask.positionStep;
  return [...prefix, pad(next, mask.positionDigits)].join(".");
}

/** Sort key for comparing OZ strings numerically ("01.02.0010"). */
export function ozKey(oz: string): number[] {
  return oz.split(".").map((p) => Number(p) || 0);
}
