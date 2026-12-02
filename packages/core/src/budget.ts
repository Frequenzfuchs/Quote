/**
 * Budget export for clients (Kostenübersicht) as .xlsx, built with exceljs.
 *
 * Two layouts, modelled on the team's templates:
 * - "international": maximum readability in Excel (Paris Studio budget).
 *   Overview with one row per LV, an exchange rate cell, total and "Not included";
 *   one detail sheet per LV with its groups and positions.
 * - "local": A4 portrait for printing, like a craftsman's offer (SEUK BEC SOW 4).
 *   Overview with one line per LV, one sheet per LV, optional "Gate" sheet.
 *
 * Prices are client prices (purchase price plus markup, see pricing.ts).
 * All sums and currency conversions are real Excel formulas with cached results.
 * Bedarfspositionen are listed as optional and never summed.
 */
import ExcelJS from "exceljs";
import Decimal from "decimal.js";
import { D } from "./calc";
import { createProject, type Project } from "./legacy/asproj";
import { excelLiteral, moneyNumFmt } from "./currency";
import type { Currency, Dec, GroupNode, Lv, LvNode, PositionNode, PriceBasis } from "./model";
import { computeClientPrices, type ClientPrices } from "./pricing";
import type { ForeignCurrency } from "./sidecar";
import { htmlToPlain } from "./text";
import { CHEIL_LOGO_PNG } from "./assets/cheilLogo";
import { logoBoxCm, logoSize } from "./logo";
import { addHeaderFooterImages } from "./xlsxHeaderImage";
import { errorInfo, log } from "./log";

export type BudgetLayout = "international" | "local";
export type BudgetLanguage = "en" | "de";

export interface BudgetExportOptions {
  language?: BudgetLanguage;
  /** LV currency; default the currency of the first LV. */
  currency?: Currency;
  /** Second currency column (international layout). Without it the column is hidden. */
  foreignCurrency?: ForeignCurrency;
  date?: Date;
  projectName?: string;
  client?: string;
  creator?: string;
  /** VAT in percent for the local layout; default project VAT. */
  vatRate?: Dec;
  notIncluded?: string[];
  /** Project default markup; default project.quote.markup. */
  defaultMarkup?: Dec;
  /** Purchase price basis for all LVs; default per LV from its sidecar. */
  basis?: PriceBasis;
  /** Local layout: add the "Gate" sheet. Default true. */
  includeGate?: boolean;
  /** International layout: one overview row and detail sheet per LV ("lv", default) or per top-level group ("group"). */
  sections?: "lv" | "group";
  /** Local layout: page break before every top-level group. Default false. */
  pageBreakPerGroup?: boolean;
  /**
   * Company details printed at the bottom left of every page (several lines).
   * Local layout default: DEFAULT_COMPANY_FOOTER. null or "" switches it off.
   */
  footer?: string | null;
  /**
   * Logo (PNG or JPEG) in the page header, top right on every printed page of the
   * overview and every LV sheet (local layout). Fixed size, see LOGO_BOX.
   * Default CHEIL_LOGO_PNG, null = no logo.
   */
  logo?: Uint8Array | null;
  /**
   * Company text as a picture (PNG) in the left page footer of the local layout.
   * Excel allows only 255 characters in a text footer, so the long company text
   * is printed as an image. Without it (or without company text) the text footer
   * is used, shortened to fit. widthPt/heightPt are the printed size.
   */
  footerImage?: { bytes: Uint8Array; type: "png"; widthPt: number; heightPt: number } | null;
}

/* =================================================================== texts */

const TEXTS = {
  en: {
    estimate: "Estimate", estimateDetail: "Estimate Detail", projectName: "Project Name", date: "Date", project: "Project", creator: "Creator",
    overview: "Overview", position: "Position", description: "Description", amount: "Amount", unit: "Unit", unitPrice: "Unit Price", totalPrice: "Total Price",
    ttl: "TTL:", grandTotal: "Grand Total:", ttlNet: "TTL Net", vat: "VAT", ttlAmount: "TTL AMOUNT", optional: "optional",
    optionalNote: "Optional items are listed with unit price only and are not included in the totals.",
    type: "TYPE", no: "No.", categories: "CATEGORIES", qty: "QTY", pricePerUnit: "Price per Unit", price: "Price", subTotal: "SUB TOTAL", remark: "REMARK",
    total: "Total", notIncluded: "Not included:", category: "Category", items: "Items", details: "Details", unitPriceDetail: "Unit price", remarks: "Remarks",
    client: "Client", subTotalOf: "Sub-Total", rate: "Exchange rate", gate: "Gate", gateRow: "Row", gateItem: "Item/Description", gateQty: "Qty",
    gateAmount: "Amount", gateSub: "Sub Total", gateTotal: "Total Amount", page: "Page &P / &N",
  },
  de: {
    estimate: "Kostenschätzung", estimateDetail: "Kostenaufstellung", projectName: "Projektname", date: "Datum", project: "Projekt", creator: "Ersteller",
    overview: "Übersicht", position: "Position", description: "Beschreibung", amount: "Menge", unit: "Einheit", unitPrice: "Einheitspreis", totalPrice: "Gesamtpreis",
    ttl: "Summe:", grandTotal: "Gesamtsumme:", ttlNet: "Summe netto", vat: "MwSt.", ttlAmount: "GESAMTBETRAG", optional: "Bedarfsposition",
    optionalNote: "Bedarfspositionen sind nur mit Einheitspreis aufgeführt und nicht in den Summen enthalten.",
    type: "BEREICH", no: "Nr.", categories: "KATEGORIE", qty: "MENGE", pricePerUnit: "Preis je Einheit", price: "Preis", subTotal: "ZWISCHENSUMME", remark: "BEMERKUNG",
    total: "Gesamt", notIncluded: "Nicht enthalten:", category: "Bereich", items: "Leistung", details: "Details", unitPriceDetail: "Einheitspreis", remarks: "Bemerkungen",
    client: "Kunde", subTotalOf: "Zwischensumme", rate: "Wechselkurs", gate: "Gate", gateRow: "Nr.", gateItem: "Leistung/Beschreibung", gateQty: "Menge",
    gateAmount: "Betrag", gateSub: "Zwischensumme", gateTotal: "Gesamtbetrag", page: "Seite &P / &N",
  },
} as const;
type Texts = { [K in keyof (typeof TEXTS)["en"]]: string };

/* ================================================================= helpers */

type Ws = ExcelJS.Worksheet;
type Cell = ExcelJS.Cell;

const num = (d: Decimal | null | undefined): number => (d ? Number(d.toString()) : 0);

function moneyFormat(symbol: string, decimals: number): string {
  return moneyNumFmt(symbol, decimals);
}

/** Sheet-safe reference prefix: 'Name'! */
function ref(sheet: string): string {
  return `'${sheet.replace(/'/g, "''")}'!`;
}

function sheetNamer() {
  const used = new Set<string>();
  return (raw: string): string => {
    const base = (raw.replace(/[\[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().replace(/^'+|'+$/g, "") || "Sheet").slice(0, 31).trim();
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - String(i).length - 1)} ${i}`;
    used.add(name.toLowerCase());
    return name;
  };
}

/** Sum formula over cell addresses; long lists are split to stay below Excel's 255 arguments. */
function sumOf(cells: string[]): string {
  if (!cells.length) return "0";
  const chunks: string[] = [];
  for (let i = 0; i < cells.length; i += 200) chunks.push(`SUM(${cells.slice(i, i + 200).join(",")})`);
  return chunks.join("+");
}

function setF(c: Cell, formula: string, result: number): void {
  c.value = { formula, result } as ExcelJS.CellFormulaValue;
}

function plainLong(html: string, max = 300): string {
  const t = htmlToPlain(html).replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

function lines(text: string, charsPerLine: number): number {
  return String(text ?? "").split("\n").reduce((s, l) => s + Math.max(1, Math.ceil(l.length / charsPerLine)), 0);
}

const thin: Partial<ExcelJS.Border> = { style: "thin" };
const allBorders: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin };

function fill(argb: string): ExcelJS.Fill {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function style(c: Cell, s: { font?: Partial<ExcelJS.Font>; fill?: string; numFmt?: string; align?: Partial<ExcelJS.Alignment>; border?: Partial<ExcelJS.Borders> }): void {
  if (s.font) c.font = s.font;
  if (s.fill) c.fill = fill(s.fill);
  if (s.numFmt) c.numFmt = s.numFmt;
  if (s.align) c.alignment = s.align;
  if (s.border) c.border = s.border;
}

function formatDate(d: Date): string {
  return `${d.getDate()}/${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}`;
}

function formatAmount(v: Decimal, cur: Currency, lang: BudgetLanguage): string {
  const s = new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-GB", { minimumFractionDigits: cur.decimals, maximumFractionDigits: cur.decimals }).format(num(v));
  return cur.symbol ? `${s} ${cur.symbol}` : s;
}

interface Ctx {
  project: Project;
  lvs: Lv[];
  prices: ClientPrices[];
  t: Texts;
  lang: BudgetLanguage;
  cur: Currency;
  money: string;
  date: Date;
  projectName: string;
  client: string;
  creator: string;
  opts: BudgetExportOptions;
}

/* ================================================================== entry */

export const DEFAULT_COMPANY_FOOTER = `Cheil Germany GmbH, Frankfurter Straße 4, 65760 Eschborn
Geschäftsführung: Kee Minsoo, Tai Hai Kim, Kyung Mo Lee, Daehoon Park
Commercial Register/Gerichtsstand: Königstein im Taunus
Handelsregister: HRB 6360 | USt-IdNr.: DE237911006`;

/**
 * Excel limits a header or footer to 255 characters in total: all sections
 * (&L, &C, &R) together, format codes included, counted after XML decoding.
 * If it is longer, Excel drops the whole headerFooter element (and with it the
 * &G pictures) and reports a repaired file.
 */
export const EXCEL_HF_MAX = 255;
/** @deprecated use EXCEL_HF_MAX */
export const EXCEL_HF_SECTION_MAX = EXCEL_HF_MAX;

/** Escapes text for an Excel header/footer section ("&" becomes "&&", CRLF becomes LF). */
export function escapeHeaderFooter(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/&/g, "&&");
}

/**
 * Builds an Excel text footer: company text left (small font), page number
 * right. The result is never longer than 255 characters: first the font name
 * codes are dropped, then the longest lines are shortened with "…".
 */
export function buildExcelFooter(company: string | null | undefined, pageCode: string, opts: { font?: string; size?: number; pageSize?: number } = {}): string {
  const size = opts.size ?? 6;
  const pageSize = opts.pageSize ?? 8;
  const fontCode = opts.font ? `&"${opts.font}"` : "";
  const max = EXCEL_HF_MAX;
  const rightWith = `&R${fontCode}&${pageSize}${pageCode}`;
  const rightPlain = `&R&${pageSize}${pageCode}`;
  const clampRight = (r: string) => (r.length > max ? r.slice(0, max).replace(/&$/, "") : r);
  if (!company || !company.trim()) return clampRight(rightWith);
  const raw = company.trim().replace(/\r\n?/g, "\n").split("\n");
  const build = (ls: string[], withFont: boolean) => `&L${withFont ? fontCode : ""}&${size}${ls.map(escapeHeaderFooter).join("\n")}${withFont ? rightWith : rightPlain}`;
  if (build(raw, true).length <= max) return build(raw, true);
  if (build(raw, false).length <= max) return build(raw, false);
  // Still too long: shorten the longest line step by step.
  const ls = [...raw];
  let guard = 0;
  while (build(ls, false).length > max && guard++ < 5000) {
    let k = 0;
    ls.forEach((l, i) => {
      if (l.length > ls[k].length) k = i;
    });
    if (!ls[k].length) break;
    ls[k] = ls[k].replace(/…$/, "").slice(0, -1).trimEnd() + "…";
  }
  log.warn("budget", "Seitenfuß zu lang, gekürzt", { length: company.length });
  const out = build(ls, false);
  return out.length <= max ? out : clampRight(rightPlain);
}

/** Excel's maximum row height in points. Taller rows make Excel repair the file. */
export const EXCEL_MAX_ROW_PT = 409;

/** Row height in points, clamped to 1..409 (NaN and negative values become the default). */
export function rowPt(h: number, fallback = LOCAL_PAGE.defaultRowPt): number {
  if (!Number.isFinite(h) || h <= 0) return fallback;
  return Math.min(EXCEL_MAX_ROW_PT, h);
}

/** Placeholders for missing master data, visible in the file so the gap is noticed. */
const PLACEHOLDER = { en: { project: "(no project)", client: "(no client)" }, de: { project: "(kein Projekt)", client: "(kein Kunde)" } } as const;

/** Decimal from user or file input; empty or broken values give the fallback. */
function safeDec(v: unknown, fallback: string): Decimal {
  const s = v === undefined || v === null ? "" : String(v).replace(",", ".").trim();
  if (!s) return new Decimal(fallback);
  try {
    const d = new Decimal(s);
    return d.isFinite() ? d : new Decimal(fallback);
  } catch {
    log.warn("budget", "Ungültige Zahl, Standardwert verwendet", { value: s.slice(0, 40), fallback });
    return new Decimal(fallback);
  }
}

/**
 * Builds the budget .xlsx. project may be null or undefined (single LV without
 * project): then the master data come from the options and the first LV, and
 * missing project name or client get a visible placeholder. The desktop app only
 * offers the export for LVs in a project; this fallback keeps the core safe.
 */
export async function exportBudgetXlsx(project: Project | null | undefined, lvs: Lv[], layout: BudgetLayout, opts: BudgetExportOptions = {}): Promise<Uint8Array> {
  try {
    if (!Array.isArray(lvs) || !lvs.length) throw new Error("budget.noLv");
    return await exportBudgetXlsxInner(project ?? null, lvs, layout, opts ?? {});
  } catch (err) {
    log.error("budget", "Budget-Export fehlgeschlagen", {
      layout,
      project: project?.name ?? null,
      hasProject: !!project,
      lvs: Array.isArray(lvs) ? lvs.map((l) => l?.meta?.lvName) : null,
      ...errorInfo(err),
    });
    throw err;
  }
}

async function exportBudgetXlsxInner(projectIn: Project | null, lvs: Lv[], layout: BudgetLayout, opts: BudgetExportOptions): Promise<Uint8Array> {
  const first = lvs[0];
  const project: Project = projectIn ?? createProject({ client: (first?.meta?.client ?? "").split(/\r?\n/)[0], project: first?.meta?.projectName || first?.meta?.lvName || "" });
  if (!projectIn) log.warn("budget", "Budget ohne Projekt, Stammdaten aus dem LV", { lv: first?.meta?.lvName });
  const pb = project.quote?.budget ?? {};
  const lang: BudgetLanguage = opts.language ?? pb.language ?? "en";
  const cur = opts.currency ?? first?.settings?.currency ?? { code: "EUR", symbol: "€", decimals: 2 };
  const defaultMarkup = opts.defaultMarkup ?? project.quote?.markup;
  const prices = lvs.map((lv) => computeClientPrices(lv, { basis: opts.basis, defaultMarkup, unitPriceDecimals: cur.decimals }));
  const ph = PLACEHOLDER[lang] ?? PLACEHOLDER.en;
  const ctx: Ctx = {
    project,
    lvs,
    prices,
    t: TEXTS[lang] ?? TEXTS.en,
    lang,
    cur,
    money: moneyFormat(cur.symbol, cur.decimals),
    date: opts.date && !Number.isNaN(opts.date.getTime()) ? opts.date : new Date(),
    projectName: (opts.projectName ?? (project.name || first?.meta?.projectName || "")).trim() || ph.project,
    client: (opts.client ?? pb.client ?? (project.client || first?.meta?.client || "")).trim() || ph.client,
    creator: opts.creator ?? pb.creator ?? (project.author || first?.meta?.author || ""),
    opts: {
      ...opts,
      foreignCurrency: opts.foreignCurrency ?? pb.foreignCurrency,
      notIncluded: opts.notIncluded ?? pb.notIncluded ?? lvs.flatMap((l) => l.quote?.budget?.notIncluded ?? []),
      footer: opts.footer !== undefined ? opts.footer : pb.footer,
    },
  };
  const wb = new ExcelJS.Workbook();
  wb.creator = "Quote";
  wb.created = ctx.date;
  if (layout === "local") buildLocal(wb, ctx);
  else buildInternational(wb, ctx);
  const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  if (layout !== "local") return buf;
  // Logo in the page header and company text as picture in the page footer of
  // the overview and every LV sheet, so they print on every page.
  const logo = ctx.opts.logo === undefined ? CHEIL_LOGO_PNG : ctx.opts.logo;
  const size = logo && logo.length ? logoSize(logo) : null;
  if (logo && logo.length && !size) log.warn("budget", "Logo ist kein PNG oder JPEG und wird weggelassen", { bytes: logo.length });
  const footer = useFooterImage(ctx) ? ctx.opts.footerImage! : null;
  if (!size && !footer) return buf;
  const box = size ? logoBoxCm(size) : null;
  const cmToPt = 72 / 2.54;
  const sheetNumbers = Array.from({ length: lvs.length + 1 }, (_, i) => i + 1);
  return addHeaderFooterImages(buf, sheetNumbers, {
    header: logo && size && box ? { bytes: logo, type: size.type, widthPt: box.widthCm * cmToPt, heightPt: box.heightCm * cmToPt } : null,
    footer,
  });
}

/* ================================================================== local */

/** Column widths in characters; total about 480 pt, below the printable width of 523 pt, so the scale stays 100 %. */
const LOCAL_WIDTHS = [4.5, 3.4, 10.4, 8.8, 10.4, 4.8, 6.3, 6.5, 4.6, 9.5, 15.3];
const GREY = "FF7F7F7F";
/** Thin lines under position rows. */
const LINE_GREY = "FF808080";
const AN = "Arial Narrow";
const thinGrey: Partial<ExcelJS.Border> = { style: "thin", color: { argb: LINE_GREY } };

/**
 * A4 portrait page of the local layout in points. Printed at 100 % (no fit to
 * width): the column widths fit the printable width, so the row heights below
 * are the real heights on paper.
 */
export const LOCAL_PAGE = {
  heightPt: 841.9,
  /** Margins in inches as Excel stores them. Top leaves room for the header logo, bottom for 4 footer lines. */
  margins: { left: 0.5, right: 0.5, top: 1.0, bottom: 1.0, header: 0.3, footer: 0.3 },
  /** Reserve for rounding and renderer differences. */
  safety: 0.97,
  defaultRowPt: 12,
  /** A category starts on a new page unless its header and this many positions fit. */
  minRowsAfterHeader: 3,
};

/** Usable height for rows on one page in points. */
export function localUsableHeight(): number {
  const m = LOCAL_PAGE.margins;
  return (LOCAL_PAGE.heightPt - (m.top + m.bottom) * 72) * LOCAL_PAGE.safety;
}

/** Layout hints collected while a sheet is written, used for the page breaks. */
interface PageHints {
  /** Rows that must stay on one page: start row -> end row. */
  blocks: Map<number, number>;
  /** Rows that must not start a page (they stay with the row above). */
  keepWithPrev: Set<number>;
  /** Forced break before these rows. */
  forced: Set<number>;
}

const newHints = (): PageHints => ({ blocks: new Map(), keepWithPrev: new Set(), forced: new Set() });

/**
 * Computes manual page breaks: returns the rows after which a page ends.
 * Rows are filled until the page is full; a keep block that does not fit on the
 * rest of the page moves to the next page; keep-with-previous rows pull the row
 * above along. The repeated title row is counted on every page after the first.
 */
export function paginate(heights: (r: number) => number, lastRow: number, titleRow: number | undefined, hints: PageHints, usable = localUsableHeight()): number[] {
  const breaks: number[] = [];
  if (!Number.isFinite(lastRow) || lastRow < 1) return breaks;
  if (!Number.isFinite(usable) || usable <= 0) throw new Error("budget.pageHeight");
  const h = (r: number) => rowPt(heights(r));
  const title = titleRow ? h(titleRow) : 0;
  let pageStart = 1;
  let used = 0;
  // Guard against endless loops: every row is visited once, sum() is bounded by lastRow.
  const limit = lastRow * 4 + 100;
  let steps = 0;
  const sum = (a: number, b: number) => {
    let x = 0;
    for (let i = a; i <= b; i++) x += h(i);
    return x;
  };
  const breakBefore = (b: number, r: number) => {
    // A page must make progress: never break at or before the current page start.
    if (b <= pageStart) b = Math.min(r, pageStart + 1);
    if (b <= pageStart) return;
    if (++steps > limit) throw new Error("budget.paginateLoop");
    breaks.push(b - 1);
    pageStart = b;
    used = (titleRow && b > titleRow ? title : 0) + sum(b, r - 1);
  };
  for (let r = 1; r <= lastRow; r++) {
    const rh = h(r);
    if (r > pageStart && hints.forced.has(r)) breakBefore(r, r);
    const end = hints.blocks.get(r);
    if (end !== undefined && end >= r && r > pageStart) {
      const bh = sum(r, Math.min(end, lastRow));
      if (used + bh > usable && bh <= usable - title) breakBefore(r, r);
    }
    if (used + rh > usable && r > pageStart) {
      let b = r;
      while (hints.keepWithPrev.has(b) && b - 1 > pageStart) b--;
      // Do not split a keep block that started on this page: move the whole block.
      for (const [s, e] of hints.blocks) if (s > pageStart && s < b && b <= e) b = s;
      breakBefore(b, r);
    }
    used += rh;
  }
  return breaks;
}

/** True if the company footer is printed as a picture. */
function useFooterImage(ctx: Ctx): boolean {
  const company = ctx.opts.footer === undefined ? DEFAULT_COMPANY_FOOTER : ctx.opts.footer;
  const f = ctx.opts.footerImage;
  return !!(company && company.trim() && f && f.bytes?.length && f.widthPt > 0 && f.heightPt > 0);
}

function localPage(ws: Ws, ctx: Ctx, lastRow: number, titleRow?: number, hints: PageHints = newHints()): void {
  LOCAL_WIDTHS.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.views = [{ showGridLines: false }];
  for (let r = 1; r <= lastRow; r++) ws.getRow(r).height = rowPt(ws.getRow(r).height);
  ws.properties.defaultRowHeight = LOCAL_PAGE.defaultRowPt;
  ws.pageSetup = {
    paperSize: 9,
    orientation: "portrait",
    fitToPage: false,
    scale: 100,
    printArea: `A1:K${lastRow}`,
    ...(titleRow ? { printTitlesRow: `${titleRow}:${titleRow}` } : {}),
    margins: { ...LOCAL_PAGE.margins },
  };
  const company = ctx.opts.footer === undefined ? DEFAULT_COMPANY_FOOTER : ctx.opts.footer;
  ws.headerFooter = { oddFooter: useFooterImage(ctx) ? `&L&G&R&"${AN}"&8${ctx.t.page}` : buildExcelFooter(company, ctx.t.page, { font: AN, size: 6, pageSize: 8 }) };
  const heights = (r: number) => ws.getRow(r).height || LOCAL_PAGE.defaultRowPt;
  for (const b of paginate(heights, lastRow, titleRow, hints)) ws.getRow(b).addPageBreak();
}

/** Rows 2 to 9 of every local sheet. The table header follows in row 11. The logo sits in the page header. */
function localHead(ws: Ws, ctx: Ctx, line7: string, line8: string, line9?: string): void {
  ws.mergeCells("A2:D2");
  style(ws.getCell("A2"), { font: { name: AN, size: 18 }, align: { horizontal: "left", vertical: "middle" } });
  ws.getCell("A2").value = ctx.t.estimate;
  ws.getRow(2).height = 36;
  ws.mergeCells("A3:F3");
  ws.getCell("A3").value = `${ctx.t.project}: ${ctx.projectName}\n${ctx.t.creator}: ${ctx.creator}`;
  style(ws.getCell("A3"), { font: { name: AN, size: 7 }, align: { wrapText: true, vertical: "top" } });
  ws.getRow(3).height = 24;
  ws.mergeCells("A5:E5");
  ws.getCell("A5").value = ctx.client.split(/\r?\n/)[0];
  style(ws.getCell("A5"), { font: { name: AN, size: 12 }, align: { horizontal: "left", vertical: "middle" } });
  ws.getRow(5).height = 30;
  ws.getCell("A7").value = line7;
  style(ws.getCell("A7"), { font: { name: AN, size: 9, bold: true } });
  ws.getCell("A8").value = line8;
  style(ws.getCell("A8"), { font: { name: AN, size: 9, color: { argb: GREY } } });
  if (line9) {
    ws.getCell("A9").value = line9;
    style(ws.getCell("A9"), { font: { name: AN, size: 9, color: { argb: GREY } } });
  }
}

function localTableHeader(ws: Ws, ctx: Ctx, r: number, full: boolean): void {
  const h = { font: { name: AN, size: 8, bold: true, color: { argb: GREY } } };
  ws.mergeCells(`A${r}:B${r}`);
  ws.getCell(`A${r}`).value = ctx.t.position;
  style(ws.getCell(`A${r}`), { ...h, align: { horizontal: "left" } });
  ws.getCell(`C${r}`).value = ctx.t.description;
  style(ws.getCell(`C${r}`), { ...h, align: { horizontal: "left" } });
  if (full) {
    for (const [col, text] of [["H", ctx.t.amount], ["I", ctx.t.unit], ["J", ctx.t.unitPrice]] as const) {
      ws.getCell(`${col}${r}`).value = text;
      style(ws.getCell(`${col}${r}`), { ...h, align: { horizontal: "right" } });
    }
  }
  ws.getCell(`K${r}`).value = ctx.t.totalPrice;
  style(ws.getCell(`K${r}`), { ...h, align: { horizontal: "right" } });
  ws.getRow(r).height = 14;
}

interface LvSheetResult {
  name: string;
  /** Address of the grand total cell, e.g. "K133". */
  grandCell: string;
  grand: Decimal;
  /** Top-level groups with their total cell and value (for the Gate sheet). */
  groups: { title: string; value: Decimal }[];
}

/** Characters per line of the description cell (C:G, Arial Narrow 8 pt) and height per line in points. */
const DESC_CHARS = 50;
const LINE_PT = 10.5;

function buildLocalLvSheet(wb: ExcelJS.Workbook, ctx: Ctx, lv: Lv, prices: ClientPrices, name: string): LvSheetResult {
  const ws = wb.addWorksheet(name);
  const { t, money } = ctx;
  const hints = newHints();
  localHead(ws, ctx, `${t.project}: ${lv.meta.projectName || ctx.projectName}`, lv.meta.lvName, `${t.date} : ${formatDate(ctx.date)}`);
  localTableHeader(ws, ctx, 11, true);
  let r = 13;
  let hasOptional = false;
  const groupsOut: { title: string; value: Decimal }[] = [];

  const position = (p: PositionNode, posRows: number[]): { cell: string; value: Decimal } | null => {
    const cp = prices.positions.get(p.id);
    if (!cp) {
      log.warn("budget", "Position ohne Preisberechnung ausgelassen", { oz: p.oz });
      return null;
    }
    const f8 = { name: AN, size: 8 };
    ws.mergeCells(`A${r}:B${r}`);
    ws.mergeCells(`C${r}:G${r}`);
    ws.getCell(`A${r}`).value = p.oz;
    ws.getCell(`C${r}`).value = p.shortText;
    ws.getCell(`H${r}`).value = num(cp.quantity);
    ws.getCell(`I${r}`).value = p.unit;
    if (cp.clientUnitPrice) ws.getCell(`J${r}`).value = num(cp.clientUnitPrice);
    const k = ws.getCell(`K${r}`);
    let out: { cell: string; value: Decimal } | null = null;
    if (cp.optional) {
      hasOptional = true;
      k.value = t.optional;
      style(k, { font: { ...f8, italic: true, color: { argb: GREY } }, align: { horizontal: "right" } });
    } else if (cp.clientUnitPrice) {
      setF(k, `H${r}*J${r}`, num(cp.clientTotal));
      if (cp.summed) out = { cell: `K${r}`, value: cp.clientTotal! };
    }
    for (const col of "ABCDEFGHIJK") {
      const c = ws.getCell(`${col}${r}`);
      if (col !== "K" || !cp.optional) style(c, { font: f8 });
      c.border = { bottom: thinGrey };
      if ("HIJK".includes(col)) c.alignment = { horizontal: "right", vertical: "top" };
      if (col === "J" || (col === "K" && !cp.optional)) c.numFmt = money;
    }
    ws.getCell(`A${r}`).alignment = { horizontal: "left", vertical: "top" };
    ws.getCell(`C${r}`).alignment = { horizontal: "left", vertical: "top", wrapText: true };
    ws.getCell(`H${r}`).numFmt = "#,##0.###";
    ws.getRow(r).height = rowPt(Math.max(13.5, lines(p.shortText ?? "", DESC_CHARS) * LINE_PT + 3));
    posRows.push(r);
    r++;
    return out;
  };

  const group = (g: GroupNode, depth: number, first: boolean, posRows: number[]): { cell: string; value: Decimal } => {
    const top = depth === 0;
    if (top && !first) {
      if (ctx.opts.pageBreakPerGroup) hints.forced.add(r);
      else r++;
    }
    const headRow = r;
    const font: Partial<ExcelJS.Font> = top ? { name: AN, size: 10, bold: true } : { name: AN, size: 8, color: { argb: GREY } };
    ws.mergeCells(`A${r}:B${r}`);
    ws.mergeCells(`C${r}:J${r}`);
    ws.getCell(`A${r}`).value = g.oz;
    ws.getCell(`C${r}`).value = g.title;
    style(ws.getCell(`A${r}`), { font, align: { horizontal: "left", vertical: "bottom" } });
    style(ws.getCell(`C${r}`), { font, align: { vertical: "bottom" } });
    ws.getRow(r).height = top ? 16 : 13;
    r++;
    const own: number[] = [];
    const parts = children(g.children, depth + 1, own);
    posRows.push(...own);
    if (top) {
      hints.keepWithPrev.add(r);
      r++;
    }
    const ttlRow = r;
    hints.keepWithPrev.add(ttlRow);
    ws.mergeCells(`A${r}:J${r}`);
    ws.getCell(`A${r}`).value = top ? `${g.title} ${t.ttl}` : g.title;
    style(ws.getCell(`A${r}`), { font, align: { horizontal: "right" } });
    const value = parts.reduce((s, x) => s.plus(x.value), new Decimal(0));
    const k = ws.getCell(`K${r}`);
    setF(k, sumOf(parts.map((x) => x.cell)), num(value));
    style(k, { font, numFmt: money, align: { horizontal: "right" } });
    ws.getRow(r).height = top ? 15 : 12;
    const cell = `K${r}`;
    // Category header plus at least 3 positions (or the whole category) on one page.
    hints.blocks.set(headRow, own.length >= LOCAL_PAGE.minRowsAfterHeader ? own[LOCAL_PAGE.minRowsAfterHeader - 1] : ttlRow);
    r += top ? 2 : 1;
    if (top) groupsOut.push({ title: g.title, value });
    return { cell, value };
  };

  const children = (nodes: LvNode[], depth: number, posRows: number[]): { cell: string; value: Decimal }[] => {
    const out: { cell: string; value: Decimal }[] = [];
    let firstGroup = true;
    for (const n of nodes) {
      if (n.type === "group") {
        out.push(group(n, depth, depth === 0 ? firstGroup : true, posRows));
        firstGroup = false;
      } else if (n.type === "position") {
        const x = position(n, posRows);
        if (x) out.push(x);
      }
    }
    return out;
  };

  const tops = children(lv.nodes, 0, []);
  // The grand total stays with the last category total (rows: TTL, blank, blank, grand total).
  hints.keepWithPrev.add(r - 1);
  hints.keepWithPrev.add(r);
  r++;
  hints.keepWithPrev.add(r);
  ws.mergeCells(`A${r}:J${r}`);
  ws.getCell(`A${r}`).value = `${lv.meta.lvName} ${t.grandTotal}`;
  style(ws.getCell(`A${r}`), { font: { name: AN, size: 12, bold: true }, align: { horizontal: "right" } });
  const grand = tops.reduce((s, x) => s.plus(x.value), new Decimal(0));
  setF(ws.getCell(`K${r}`), sumOf(tops.map((x) => x.cell)), num(grand));
  style(ws.getCell(`K${r}`), { font: { name: AN, size: 12, bold: true }, numFmt: money, border: { top: thin, bottom: { style: "double" } } });
  ws.getRow(r).height = 18;
  const grandCell = `K${r}`;
  if (hasOptional) {
    r += 2;
    hints.keepWithPrev.add(r - 1);
    hints.keepWithPrev.add(r);
    ws.mergeCells(`A${r}:K${r}`);
    ws.getCell(`A${r}`).value = t.optionalNote;
    style(ws.getCell(`A${r}`), { font: { name: AN, size: 8, italic: true, color: { argb: GREY } } });
  }
  localPage(ws, ctx, r, 11, hints);
  return { name, grandCell, grand, groups: groupsOut };
}

function buildLocal(wb: ExcelJS.Workbook, ctx: Ctx): void {
  const { t, money } = ctx;
  const ov = wb.addWorksheet(t.overview);
  const names = sheetNamer();
  names(t.overview);
  names(t.gate);
  const sheets = ctx.lvs.map((lv, i) => buildLocalLvSheet(wb, ctx, lv, ctx.prices[i], names(lv.meta.lvName || `LV ${i + 1}`)));

  localHead(ov, ctx, t.overview, `${t.date} : ${formatDate(ctx.date)}`);
  localTableHeader(ov, ctx, 11, false);
  let r = 13;
  const cells: string[] = [];
  sheets.forEach((s, i) => {
    ov.mergeCells(`A${r}:B${r}`);
    ov.mergeCells(`C${r}:J${r}`);
    ov.getCell(`A${r}`).value = String(i + 1).padStart(2, "0");
    ov.getCell(`C${r}`).value = ctx.lvs[i].meta.lvName;
    const bold12 = { name: AN, size: 12, bold: true };
    style(ov.getCell(`A${r}`), { font: bold12, align: { horizontal: "left" }, border: { bottom: thinGrey } });
    style(ov.getCell(`C${r}`), { font: bold12, border: { bottom: thinGrey } });
    setF(ov.getCell(`K${r}`), `${ref(s.name)}${s.grandCell}`, num(s.grand));
    style(ov.getCell(`K${r}`), { font: { name: AN, size: 10, bold: true }, numFmt: money, border: { bottom: thinGrey } });
    ov.getRow(r).height = 18;
    cells.push(`K${r}`);
    r += 2;
  });
  r++;
  const net = sheets.reduce((s, x) => s.plus(x.grand), new Decimal(0));
  const vatRate = safeDec(ctx.opts.vatRate || ctx.project.vatRate || ctx.lvs[0]?.settings?.vatRate, "19");
  const vat = net.mul(vatRate).div(100).toDecimalPlaces(ctx.cur.decimals);
  const hints = newHints();
  hints.blocks.set(r, r + 2);
  const totalRow = (label: string, formula: string, value: Decimal) => {
    ov.mergeCells(`H${r}:J${r}`);
    ov.getCell(`H${r}`).value = label;
    const b = { name: AN, size: 10, bold: true };
    style(ov.getCell(`H${r}`), { font: b, border: { bottom: thin } });
    setF(ov.getCell(`K${r}`), formula, num(value));
    style(ov.getCell(`K${r}`), { font: b, numFmt: money, border: { bottom: thin } });
    ov.getRow(r).height = 15;
    r++;
  };
  const netRow = r;
  totalRow(t.ttlNet, sumOf(cells), net);
  totalRow(`${t.vat} (${vatRate.toString()}%)`, `ROUND(K${netRow}*${vatRate.toString()}/100,${ctx.cur.decimals})`, vat);
  totalRow(t.ttlAmount, `K${netRow}+K${netRow + 1}`, net.plus(vat));
  localPage(ov, ctx, r - 1, 11, hints);

  if (ctx.opts.includeGate ?? true) buildGate(wb, ctx, sheets, vatRate);
}

function buildGate(wb: ExcelJS.Workbook, ctx: Ctx, sheets: LvSheetResult[], vatRate: Decimal): void {
  const { t, money } = ctx;
  const ws = wb.addWorksheet(t.gate);
  [4.4, 45.3, 5.5, 14, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  const head = [t.gateRow, t.gateItem, t.gateQty, t.unitPrice, `${t.gateAmount} (${ctx.cur.code})`];
  head.forEach((h, i) => {
    const c = ws.getRow(1).getCell(i + 1);
    c.value = h;
    style(c, { font: { name: AN, size: 11, bold: true }, align: { horizontal: "center", vertical: "middle" }, border: { bottom: thinGrey } });
  });
  let r = 2;
  sheets.forEach((s, i) => {
    const desc = [ctx.lvs[i].meta.lvName, ...s.groups.map((g) => `${g.title}: ${formatAmount(g.value, ctx.cur, ctx.lang)}`)].join("\n\n");
    const row = ws.getRow(r);
    row.getCell(1).value = i + 1;
    row.getCell(2).value = desc;
    row.getCell(3).value = 1;
    setF(row.getCell(4), `${ref(s.name)}${s.grandCell}`, num(s.grand));
    setF(row.getCell(5), `C${r}*D${r}`, num(s.grand));
    for (let c = 1; c <= 5; c++) {
      const cell = row.getCell(c);
      style(cell, { font: { name: AN, size: 10 }, border: { bottom: thinGrey }, align: { horizontal: c === 2 ? "left" : "center", vertical: "middle", wrapText: c === 2 } });
      if (c >= 4) cell.numFmt = money;
    }
    row.height = rowPt(Math.max(20, lines(desc, 60) * 13));
    r++;
  });
  const net = sheets.reduce((s, x) => s.plus(x.grand), new Decimal(0));
  const vat = net.mul(vatRate).div(100).toDecimalPlaces(ctx.cur.decimals);
  const first = r;
  const rows: [string, string, Decimal][] = [
    [t.gateSub, `SUM(E2:E${r - 1})`, net],
    [`${t.vat} (${vatRate.toString()}%)`, `ROUND(E${first}*${vatRate.toString()}/100,${ctx.cur.decimals})`, vat],
    [t.gateTotal, `E${first}+E${first + 1}`, net.plus(vat)],
  ];
  for (const [label, f, v] of rows) {
    const lastGate = label === t.gateTotal;
    ws.mergeCells(`C${r}:D${r}`);
    ws.getCell(`C${r}`).value = label;
    style(ws.getCell(`C${r}`), { font: { name: AN, size: 10, bold: true }, align: { horizontal: "right" } });
    setF(ws.getCell(`E${r}`), f, num(v));
    style(ws.getCell(`E${r}`), { font: { name: AN, size: 10, bold: true }, numFmt: money, border: lastGate ? { top: thin, bottom: { style: "double" } } : { top: thin } });
    r++;
  }
  ws.views = [{ showGridLines: false }];
  ws.pageSetup = { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printArea: `A1:E${r - 1}`, margins: { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 } };
}

/* ========================================================== international */

const CAL = "Calibri";
const FGB = "Franklin Gothic Book";
const GREY35 = "FFA6A6A6";
const GREY15 = "FFD9D9D9";
const NAVY = "FF1F497D";

interface Item {
  p: PositionNode;
  lvIndex: number;
}
interface TypeBlock {
  title: string;
  items: Item[];
}
interface Section {
  title: string;
  types: TypeBlock[];
}

function collectPositions(nodes: LvNode[], lvIndex: number, out: Item[]): void {
  for (const n of nodes) {
    if (n.type === "position") out.push({ p: n, lvIndex });
    else if (n.type === "group") collectPositions(n.children, lvIndex, out);
  }
}

/** Types = groups directly below the section; loose positions form a type with the section title. */
function typesOf(nodes: LvNode[], lvIndex: number, looseTitle: string): TypeBlock[] {
  const types: TypeBlock[] = [];
  let loose: TypeBlock | null = null;
  for (const n of nodes) {
    if (n.type === "group") {
      const items: Item[] = [];
      collectPositions(n.children, lvIndex, items);
      if (items.length) types.push({ title: n.title, items });
    } else if (n.type === "position") {
      if (!loose) types.push((loose = { title: looseTitle, items: [] }));
      loose.items.push({ p: n, lvIndex });
    }
  }
  return types;
}

function buildSections(ctx: Ctx): Section[] {
  const mode = ctx.opts.sections ?? "lv";
  const out: Section[] = [];
  ctx.lvs.forEach((lv, i) => {
    if (mode === "lv") out.push({ title: lv.meta.lvName || `LV ${i + 1}`, types: typesOf(lv.nodes, i, lv.meta.lvName) });
    else
      for (const n of lv.nodes) {
        if (n.type === "group") out.push({ title: n.title, types: typesOf(n.children, i, n.title) });
      }
    if (mode === "group") {
      const loose = lv.nodes.filter((n) => n.type === "position");
      if (loose.length) out.push({ title: lv.meta.lvName, types: typesOf(loose, i, lv.meta.lvName) });
    }
  });
  return out.filter((s) => s.types.length);
}

function remarkOf(ctx: Ctx, it: Item): string {
  return ctx.lvs[it.lvIndex].quote?.budget?.remarks?.[it.p.id] ?? "";
}

function buildInternational(wb: ExcelJS.Workbook, ctx: Ctx): void {
  const { t, money } = ctx;
  const fc = ctx.opts.foreignCurrency;
  const rate = fc ? safeDec(fc.rate, "1") : new Decimal(1);
  const fSym = fc ? fc.symbol || fc.code : ctx.cur.symbol;
  const fMoney = moneyFormat(fSym, 2);
  const sections = buildSections(ctx);
  const names = sheetNamer();
  const ovName = names(`${t.estimateDetail} (${t.overview})`);
  const ov = wb.addWorksheet(ovName);
  const rateCell = `${ref(ovName)}$E$5`;
  const cp = (it: Item) => ctx.prices[it.lvIndex]?.positions.get(it.p.id);
  const conv = (v: Decimal) => num(v.mul(rate));
  let hasOptional = false;
  const totals: { sheet: string; row: number; value: Decimal; optional: number }[] = [];

  /* ---------- detail sheets */
  for (const [si, s] of sections.entries()) {
    const sheetName = names(`${si + 1}. ${s.title}`);
    const ws = wb.addWorksheet(sheetName);
    [18, 25.3, 60.3, 10, 8, 15.7, 16, 16, 40].forEach((w, i) => (ws.getColumn(i + 1).width = w));
    ws.getCell("A6").value = s.title;
    ws.getCell("A6").font = { name: CAL, size: 16, bold: true };
    ws.getRow(6).height = 21;
    const bullets = [`• ${t.client}: ${ctx.client}`, `• ${t.project}: ${ctx.projectName}`, `• ${t.date}: ${formatDate(ctx.date)}`];
    bullets.forEach((b, i) => {
      ws.getCell(`A${8 + i}`).value = b;
      ws.getCell(`A${8 + i}`).font = { name: CAL, size: 12 };
    });
    const dh = [t.category, t.items, t.details, t.unit, t.qty, t.unitPriceDetail, ctx.cur.code, fc?.code ?? ctx.cur.code, t.remarks];
    dh.forEach((h, i) => {
      const c = ws.getRow(13).getCell(i + 1);
      c.value = h;
      style(c, { font: { name: CAL, size: 10, bold: true, color: { argb: "FFFFFFFF" } }, fill: NAVY, align: { horizontal: "center", vertical: "middle", wrapText: true }, border: allBorders });
    });
    ws.getRow(13).height = 30;
    let rr = 14;
    const subCells: string[] = [];
    let secSum = new Decimal(0);
    let optionalCount = 0;
    for (const ty of s.types) {
      const first = rr;
      let tySum = new Decimal(0);
      for (const it of ty.items) {
        const x = cp(it);
        if (!x) continue;
        const row = ws.getRow(rr);
        const details = plainLong(it.p.longText, 400);
        row.getCell(2).value = it.p.shortText;
        if (details) row.getCell(3).value = details;
        row.getCell(4).value = it.p.unit;
        row.getCell(5).value = num(x.quantity);
        if (x.clientUnitPrice) row.getCell(6).value = num(x.clientUnitPrice);
        let remark = remarkOf(ctx, it);
        if (x.optional) {
          hasOptional = true;
          optionalCount++;
          remark = remark ? `${t.optional}: ${remark}` : t.optional;
        }
        else if (x.clientUnitPrice) {
          setF(row.getCell(7), `E${rr}*F${rr}`, num(x.clientTotal));
          setF(row.getCell(8), `G${rr}*${rateCell}`, conv(x.clientTotal!));
          if (x.summed) tySum = tySum.plus(x.clientTotal!);
        }
        if (remark) row.getCell(9).value = remark;
        for (let c = 1; c <= 9; c++) {
          const cell = row.getCell(c);
          const fgb = c >= 3 && c <= 5;
          cell.font = { name: fgb ? FGB : CAL, size: fgb ? 9 : 10, italic: x.optional, color: x.optional ? { argb: GREY } : undefined };
          cell.border = allBorders;
          cell.alignment = { vertical: "middle", wrapText: c === 2 || c === 3 || c === 9, horizontal: c === 4 || c === 5 ? "center" : c === 3 ? "left" : undefined };
          if (c === 6 || c === 7) cell.numFmt = money;
          if (c === 8) cell.numFmt = fMoney;
        }
        row.height = rowPt(Math.max(25.05, Math.max(lines(details, 75), lines(it.p.shortText ?? "", 30), lines(remark, 50)) * 13));
        rr++;
      }
      const last = rr - 1;
      if (last > first) ws.mergeCells(`A${first}:A${last}`);
      ws.getCell(`A${first}`).value = ty.title;
      style(ws.getCell(`A${first}`), { font: { name: CAL, size: 10 }, align: { horizontal: "center", vertical: "middle", wrapText: true }, border: allBorders });
      const sr = rr++;
      ws.mergeCells(`B${sr}:C${sr}`);
      for (let c = 1; c <= 9; c++) style(ws.getRow(sr).getCell(c), { font: { name: CAL, size: 10, bold: true }, fill: GREY35, border: allBorders, align: { horizontal: "center", vertical: "middle" } });
      ws.getCell(`B${sr}`).value = ty.title;
      setF(ws.getCell(`G${sr}`), `SUM(G${first}:G${last})`, num(tySum));
      ws.getCell(`G${sr}`).numFmt = money;
      setF(ws.getCell(`H${sr}`), `SUM(H${first}:H${last})`, conv(tySum));
      ws.getCell(`H${sr}`).numFmt = fMoney;
      ws.getRow(sr).height = 25.05;
      subCells.push(`${sr}`);
      secSum = secSum.plus(tySum);
    }
    const tr2 = rr;
    ws.mergeCells(`A${tr2}:F${tr2}`);
    for (let c = 1; c <= 9; c++) style(ws.getRow(tr2).getCell(c), { font: { name: CAL, size: 12, bold: true }, fill: GREY15, border: { top: thin, bottom: thin } });
    ws.getCell(`A${tr2}`).value = `${t.subTotalOf} ${s.title}`;
    ws.getCell(`A${tr2}`).alignment = { horizontal: "center", vertical: "middle" };
    setF(ws.getCell(`G${tr2}`), sumOf(subCells.map((x) => `G${x}`)), num(secSum));
    ws.getCell(`G${tr2}`).numFmt = money;
    setF(ws.getCell(`H${tr2}`), sumOf(subCells.map((x) => `H${x}`)), conv(secSum));
    ws.getCell(`H${tr2}`).numFmt = fMoney;
    ws.getRow(tr2).height = 25.2;
    if (!fc) ws.getColumn(8).hidden = true;
    ws.views = [{ state: "frozen", ySplit: 13 }];
    ws.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printArea: `A1:I${tr2}`, printTitlesRow: "13:13", margins: { left: 0.5, right: 0.5, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 } };
    ws.headerFooter = { oddFooter: `&R&8${t.page}` };
    totals.push({ sheet: sheetName, row: tr2, value: secSum, optional: optionalCount });
  }

  /* ---------- overview: one row per LV (or section) with links to the detail sheets */
  [7, 38, 60, 18, 18, 40].forEach((w, i) => (ov.getColumn(i + 1).width = w));
  for (let c = 1; c <= 6; c++) style(ov.getRow(1).getCell(c), { fill: "FF000000" });
  ov.getCell("A1").value = t.estimateDetail;
  style(ov.getCell("A1"), { font: { name: CAL, size: 11, bold: true, color: { argb: "FFFFFFFF" } }, fill: "FF000000" });
  ov.getCell("A3").value = t.projectName;
  ov.getCell("C3").value = ctx.projectName;
  ov.getCell("A4").value = `${t.date}:`;
  ov.getCell("C4").value = new Date(Date.UTC(ctx.date.getFullYear(), ctx.date.getMonth(), ctx.date.getDate()));
  ov.getCell("C4").numFmt = "[$-409]d-mmm-yy;@";
  ov.getCell("C4").alignment = { horizontal: "left" };
  if (ctx.client) {
    ov.getCell("A5").value = t.client;
    ov.getCell("C5").value = ctx.client.split(/\r?\n/)[0];
  }
  for (const a of ["A3", "A4", "A5"]) ov.mergeCells(`${a}:${a.replace("A", "B")}`);
  ov.getCell("D5").value = t.rate;
  ov.getCell("D5").alignment = { horizontal: "right" };
  ov.getCell("E5").value = num(rate);
  ov.getCell("E5").numFmt = `${excelLiteral(`1 ${ctx.cur.code || ctx.cur.symbol} = `)}0.00##${excelLiteral(` ${fc?.code || fc?.symbol || ctx.cur.code}`)}`;
  ov.getCell("E5").font = { name: CAL, size: 11, bold: true };
  const heads = [t.no, t.categories, t.description.toUpperCase(), `${t.subTotal} (${ctx.cur.code})`, `${t.subTotal} (${fc?.code ?? ctx.cur.code})`, t.remark];
  heads.forEach((h, i) => {
    const c = ov.getRow(7).getCell(i + 1);
    c.value = h;
    style(c, { font: { name: CAL, size: 11, bold: true }, fill: GREY35, align: { horizontal: "center", vertical: "middle", wrapText: true }, border: allBorders });
  });
  ov.getRow(7).height = 30;
  let r = 8;
  let grand = new Decimal(0);
  for (const [si, s] of sections.entries()) {
    const tot = totals[si];
    const row = ov.getRow(r);
    const desc = s.types.map((ty) => ty.title).filter(Boolean).join(", ");
    const remark = tot.optional ? `${tot.optional} x ${t.optional}` : "";
    row.getCell(1).value = si + 1;
    row.getCell(2).value = s.title;
    if (desc) row.getCell(3).value = desc;
    setF(row.getCell(4), `${ref(tot.sheet)}G${tot.row}`, num(tot.value));
    setF(row.getCell(5), `D${r}*$E$5`, conv(tot.value));
    if (remark) row.getCell(6).value = remark;
    for (let c = 1; c <= 6; c++) {
      const cell = row.getCell(c);
      cell.font = { name: CAL, size: 11, bold: c === 2 };
      cell.border = allBorders;
      cell.alignment = { vertical: "top", wrapText: c === 2 || c === 3 || c === 6, horizontal: c === 1 ? "center" : undefined };
      if (c === 4) cell.numFmt = money;
      if (c === 5) cell.numFmt = fMoney;
    }
    row.height = rowPt(Math.max(19.95, Math.max(lines(desc, 62), lines(s.title ?? "", 38), lines(remark, 40)) * 15));
    grand = grand.plus(tot.value);
    r++;
  }
  const tr = r;
  ov.mergeCells(`A${tr}:C${tr}`);
  for (let c = 1; c <= 6; c++) style(ov.getRow(tr).getCell(c), { font: { name: CAL, size: 11, bold: true }, fill: "FFFFFF00", border: allBorders });
  ov.getCell(`A${tr}`).value = t.total;
  ov.getCell(`A${tr}`).alignment = { horizontal: "center", vertical: "middle" };
  setF(ov.getCell(`D${tr}`), sections.length ? `SUM(D8:D${tr - 1})` : "0", num(grand));
  ov.getCell(`D${tr}`).numFmt = money;
  setF(ov.getCell(`E${tr}`), `D${tr}*$E$5`, conv(grand));
  ov.getCell(`E${tr}`).numFmt = fMoney;
  ov.getRow(tr).height = 26.7;
  r = tr + 1;
  if (hasOptional) {
    r++;
    ov.getCell(`A${r}`).value = t.optionalNote;
    ov.getCell(`A${r}`).font = { name: CAL, size: 10, italic: true, color: { argb: GREY } };
    r++;
  }
  const notIncluded = ctx.opts.notIncluded ?? [];
  if (notIncluded.length) {
    r += 2;
    ov.getCell(`A${r}`).value = t.notIncluded;
    ov.getCell(`A${r}`).font = { name: CAL, size: 12, bold: true };
    ov.getRow(r).height = 19.95;
    for (const line of notIncluded) {
      r++;
      ov.getCell(`A${r}`).value = line;
      ov.getCell(`A${r}`).font = { name: CAL, size: 12 };
      ov.getRow(r).height = 19.95;
    }
  }
  if (!fc) ov.getColumn(5).hidden = true;
  ov.views = [{ state: "frozen", ySplit: 7, showGridLines: true }];
  ov.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printArea: `A1:F${r}`, printTitlesRow: "7:7", margins: { left: 0.5, right: 0.5, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 } };
  ov.headerFooter = { oddFooter: `${ctx.opts.footer ? `&C&8${ctx.opts.footer.replace(/&/g, "&&")}` : ""}&R&8${t.page}` };
}
