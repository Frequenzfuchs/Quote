import { errorInfo, log, snippet } from "./log";
import * as XLSX from "xlsx";
import { compute, D, parseDecimalInput } from "./calc";
import { createGroup, createLv, createPosition, createText } from "./factory";
import type { GroupNode, Lv, LvNode, PositionKind, PositionNode, TextKind } from "./model";
import { renumber } from "./oz";
import { htmlToPlain, plainToHtml } from "./text";
import { flatten, positions } from "./tree";

/** Column headers as used by AVAPLAN's Excel exchange. Matching is case-insensitive. */
export const COLS = {
  oz: "OZ",
  type: "Typ",
  kind: "Positionsart",
  shortText: "Kurztext",
  longText: "Langtext",
  quantity: "Menge",
  unit: "Einheit",
  unitPrice: "EP",
  total: "GB",
  discount: "Nachlass",
} as const;

const TEXT_TYPES: Record<string, TextKind> = { Hinweistext: "hint", Vorbemerkung: "preamble", "Ausführungsbeschreibung": "execution" };
const TEXT_LABEL: Record<TextKind, string> = { hint: "Hinweistext", preamble: "Vorbemerkung", execution: "Ausführungsbeschreibung" };

export interface ExcelExportOptions {
  format: "xlsx" | "xls" | "csv";
  includeLongText: boolean;
  includeFormulas: boolean;
}

export function exportLvToExcel(lv: Lv, opts: ExcelExportOptions): Uint8Array {
  const totals = compute(lv);
  const header: string[] = [COLS.oz, COLS.type, COLS.kind, COLS.shortText, ...(opts.includeLongText ? [COLS.longText] : []), COLS.quantity, COLS.unit, COLS.unitPrice, COLS.total, COLS.discount];
  const rows: (string | number | { f: string })[][] = [header];
  const col = (name: string) => header.indexOf(name);
  for (const { node, depth } of flatten(lv)) {
    const r: (string | number | { f: string })[] = new Array(header.length).fill("");
    if (node.type === "group") {
      r[col(COLS.oz)] = node.oz;
      r[col(COLS.type)] = `Ebene ${depth + 1}`;
      r[col(COLS.shortText)] = node.title;
      const t = totals.nodes.get(node.id);
      if (t?.net) r[col(COLS.total)] = Number(t.net.toString());
    } else if (node.type === "text") {
      r[col(COLS.type)] = TEXT_LABEL[node.textKind];
      r[col(COLS.shortText)] = node.title;
      if (opts.includeLongText) r[col(COLS.longText)] = htmlToPlain(node.longText);
    } else {
      r[col(COLS.oz)] = node.oz;
      r[col(COLS.type)] = "Position";
      r[col(COLS.kind)] = node.kind;
      r[col(COLS.shortText)] = node.shortText;
      if (opts.includeLongText) r[col(COLS.longText)] = htmlToPlain(node.longText);
      r[col(COLS.quantity)] = Number(node.quantity);
      r[col(COLS.unit)] = node.unit;
      r[col(COLS.unitPrice)] = Number(node.unitPrice);
      const t = totals.nodes.get(node.id);
      if (opts.includeFormulas && opts.format !== "csv" && node.kind !== "contingent" && node.kind !== "surcharge") {
        const rowNo = rows.length + 1;
        const q = XLSX.utils.encode_col(col(COLS.quantity));
        const e = XLSX.utils.encode_col(col(COLS.unitPrice));
        r[col(COLS.total)] = { f: `ROUND(${q}${rowNo}*${e}${rowNo},${lv.settings.currency.decimals})` };
      } else if (t?.amount) r[col(COLS.total)] = Number(t.amount.toString());
      if (node.discount?.percent) r[col(COLS.discount)] = `${node.discount.percent}%`;
      else if (node.discount?.absolute) r[col(COLS.discount)] = Number(node.discount.absolute);
    }
    rows.push(r);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows as unknown[][]);
  ws["!cols"] = header.map((h) => ({ wch: h === COLS.longText ? 60 : h === COLS.shortText ? 40 : 12 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "LV");
  const out = XLSX.write(wb, { type: "array", bookType: opts.format === "xls" ? "biff8" : opts.format });
  return new Uint8Array(out as ArrayBuffer);
}

interface SheetTable {
  header: Map<string, number>;
  rows: unknown[][];
}

function readTable(data: Uint8Array): SheetTable {
  const wb = XLSX.read(data, { type: "array" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const all = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: true });
  const known = Object.values(COLS).map((c) => c.toLowerCase());
  const hIdx = all.findIndex((r) => r.filter((c) => known.includes(String(c).trim().toLowerCase())).length >= 2);
  if (hIdx === -1) throw new Error("excel.noHeader");
  const header = new Map<string, number>();
  all[hIdx].forEach((c, i) => header.set(String(c).trim().toLowerCase(), i));
  return { header, rows: all.slice(hIdx + 1) };
}

const cell = (t: SheetTable, row: unknown[], name: string): string => {
  const i = t.header.get(name.toLowerCase());
  return i === undefined ? "" : String(row[i] ?? "").trim();
};
const num = (s: string): string => (s === "" ? "" : parseDecimalInput(s) ?? "");

function parseDiscount(s: string) {
  if (!s) return undefined;
  if (s.includes("%")) return { percent: num(s.replace("%", "")) };
  const v = num(s);
  if (!v) return undefined;
  // AVAPLAN exports percent as fraction in some versions (0.03); treat values < 1 as percent fraction.
  return D(v).abs().lt(1) ? { percent: D(v).mul(100).toString() } : { absolute: v };
}

/**
 * Import a complete LV. With a "Typ" column the outline is rebuilt, otherwise all rows go
 * into default groups. Positions are rows with text plus quantity, unit or EP; text-only rows
 * become hint texts (AVAPLAN rule). OZ is not taken over but renumbered.
 */
function importLvFromExcelInner(data: Uint8Array, base?: Lv): Lv {
  const t = readTable(data);
  const lv = base ? structuredClone(base) : createLv();
  lv.nodes = [];
  const maxDepth = lv.settings.ozMask.levels.length;
  const hasType = t.header.has(COLS.type.toLowerCase());
  const stack: GroupNode[] = [];

  const container = (): LvNode[] => {
    // Ensure groups down to the deepest level exist for positions.
    while (stack.length < maxDepth) {
      const g = createGroup(stack.length === 0 ? "Import" : "");
      (stack.length ? stack[stack.length - 1].children : lv.nodes).push(g);
      stack.push(g);
    }
    return stack.length ? stack[stack.length - 1].children : lv.nodes;
  };

  for (const row of t.rows) {
    const type = hasType ? cell(t, row, COLS.type) : "";
    const shortText = cell(t, row, COLS.shortText);
    const longRaw = cell(t, row, COLS.longText);
    const quantity = num(cell(t, row, COLS.quantity));
    const unit = cell(t, row, COLS.unit);
    const unitPrice = num(cell(t, row, COLS.unitPrice));
    if (!type && !shortText && !longRaw && !quantity && !unit && !unitPrice) continue;

    const level = /^Ebene\s*(\d)/i.exec(type);
    if (level) {
      const d = Math.min(Number(level[1]) - 1, maxDepth - 1);
      if (d < 0) continue;
      stack.length = Math.min(stack.length, d);
      while (stack.length < d) {
        const filler = createGroup("");
        (stack.length ? stack[stack.length - 1].children : lv.nodes).push(filler);
        stack.push(filler);
      }
      const g = createGroup(shortText);
      (stack.length ? stack[stack.length - 1].children : lv.nodes).push(g);
      stack.push(g);
      continue;
    }
    if (TEXT_TYPES[type]) {
      const node = createText(TEXT_TYPES[type], shortText);
      node.longText = plainToHtml(longRaw);
      if (node.textKind === "preamble") lv.nodes.splice(lv.nodes.filter((n) => n.type === "text").length, 0, node);
      else (stack.length ? stack[stack.length - 1].children : lv.nodes).push(node);
      continue;
    }
    const isPosition = type === "Position" || ((shortText || longRaw) && (quantity || unit || unitPrice));
    if (isPosition) {
      const kindRaw = cell(t, row, COLS.kind) as PositionKind;
      const p: PositionNode = createPosition({
        shortText: shortText || longRaw.split("\n")[0].slice(0, 70),
        longText: plainToHtml(longRaw),
        quantity: quantity || "0",
        unit: unit.slice(0, 4),
        unitPrice: unitPrice || "0",
        discount: parseDiscount(cell(t, row, COLS.discount)),
        kind: ["normal", "contingent", "contingentWithTotal", "base", "alternative", "surcharge"].includes(kindRaw) ? kindRaw : "normal",
      });
      container().push(p);
    } else {
      const h = createText("hint", shortText || longRaw.split("\n")[0].slice(0, 70));
      h.longText = plainToHtml(longRaw || shortText);
      (stack.length ? stack[stack.length - 1].children : lv.nodes).push(h);
    }
  }
  renumber(lv);
  return lv;
}

export type PartialField = "quantity" | "unitPrice" | "unit" | "shortText" | "longText" | "discount";

/** Teilimport: overwrite selected fields of positions with matching OZ. Returns number of updated positions. */
export function partialImportFromExcel(lv: Lv, data: Uint8Array, fields: PartialField[]): { updated: number; unmatched: string[] } {
  const t = readTable(data);
  const byOz = new Map(positions(lv).map((p) => [p.oz, p] as const));
  let updated = 0;
  const unmatched: string[] = [];
  for (const row of t.rows) {
    const oz = cell(t, row, COLS.oz);
    if (!oz) continue;
    const p = byOz.get(oz);
    if (!p) {
      unmatched.push(oz);
      continue;
    }
    for (const f of fields) {
      if (f === "quantity") p.quantity = num(cell(t, row, COLS.quantity)) || "0";
      if (f === "unitPrice") p.unitPrice = num(cell(t, row, COLS.unitPrice)) || "0";
      if (f === "unit") p.unit = cell(t, row, COLS.unit).slice(0, 4);
      if (f === "shortText") p.shortText = cell(t, row, COLS.shortText);
      if (f === "longText") p.longText = plainToHtml(cell(t, row, COLS.longText));
      if (f === "discount") p.discount = parseDiscount(cell(t, row, COLS.discount));
    }
    updated++;
  }
  return { updated, unmatched };
}

/** Bidder prices from Excel: column "EP" matched by OZ. Used by module 2 (Preisprüfung). */
export function readBidderPricesFromExcel(lv: Lv, data: Uint8Array): Record<string, { unitPrice: string }> {
  const t = readTable(data);
  const byOz = new Map(positions(lv).map((p) => [p.oz, p] as const));
  const out: Record<string, { unitPrice: string }> = {};
  for (const row of t.rows) {
    const p = byOz.get(cell(t, row, COLS.oz));
    const ep = num(cell(t, row, COLS.unitPrice));
    if (p && ep !== "") out[p.id] = { unitPrice: ep };
  }
  return out;
}

/** Excel-Import; errors are logged with file name and an excerpt. */
export function importLvFromExcel(data: Uint8Array, base?: Lv, file?: string): Lv {
  try {
    return importLvFromExcelInner(data, base);
  } catch (err) {
    log.error("excel", "Excel-Import fehlgeschlagen", { file, bytes: data.length, excerpt: typeof data === "string" ? snippet(data) : undefined, ...errorInfo(err) });
    throw err;
  }
}
