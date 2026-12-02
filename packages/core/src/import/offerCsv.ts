/**
 * AI offer import: "quote-offer-csv v1".
 *
 * An external AI (ChatGPT, Copilot, ...) turns a supplier PDF into this CSV
 * using the prompt from buildOfferPrompt(). Quote parses it tolerantly and
 * recalculates every line, subtotal and total itself. Each deviation becomes
 * one issue the UI can show, ignore, or resolve by excluding the line.
 */
import Decimal from "decimal.js";
import type { Dec, GroupNode, Id, Lv } from "../model";
import { errorInfo, log, snippet } from "../log";
import { addOfferToLv, type OfferItem, type OfferParseResult, type OfferToLvOptions } from "./offer";

export const OFFER_CSV_FORMAT = "quote-offer-csv";
export const OFFER_CSV_VERSION = 1;
export const OFFER_CSV_COLUMNS = ["type", "oz", "short_text", "long_text", "qty", "unit", "unit_price", "total", "note"] as const;
export const OFFER_CSV_HEADER = OFFER_CSV_COLUMNS.join(";");
export const OFFER_CSV_META_KEYS = ["format", "supplier", "offer_no", "date", "currency", "net", "vat_rate", "vat", "gross"] as const;

export type OfferCsvRowType = "META" | "GROUP" | "ITEM" | "OPTIONAL" | "SUBTOTAL" | "TOTAL" | "CHECK";

export const OFFER_CSV_SPEC = `Format "quote-offer-csv v1"

Zeichensatz UTF-8, Trennzeichen Semikolon (;), Dezimalpunkt (1234.50), keine Tausendertrennzeichen, keine Währungszeichen in Zahlenfeldern.
Felder mit Semikolon, Anführungszeichen oder Zeilenumbruch stehen in doppelten Anführungszeichen; ein Anführungszeichen im Text wird verdoppelt ("").

Erste Zeile ist immer genau diese Kopfzeile:
${OFFER_CSV_HEADER}

Spalten:
- type: Zeilentyp (siehe unten)
- oz: Positionsnummer oder Kategorienummer wie im Angebot, sonst leer. Bei META der Schlüssel.
- short_text: Kurztext der Position bzw. Name der Kategorie. Bei META der Wert.
- long_text: Langtext bzw. Beschreibung wörtlich, sonst leer
- qty: Menge
- unit: Einheit wie im Angebot (Stk, m, m2, psch, h ...)
- unit_price: Einzelpreis netto
- total: Gesamtpreis netto der Zeile
- note: Bemerkung, bei CHECK die Beschreibung der Abweichung

Zeilentypen:
- META: Angaben zum Angebot, je Zeile ein Schlüssel in oz und der Wert in short_text. Schlüssel: format (immer ${OFFER_CSV_FORMAT} v${OFFER_CSV_VERSION}), supplier (Lieferant), offer_no (Angebotsnummer), date (Datum JJJJ-MM-TT), currency (ISO-Code, z.B. EUR), net (Nettosumme), vat_rate (MwSt-Satz in Prozent), vat (MwSt-Betrag), gross (Bruttosumme).
- GROUP: Beginn einer Kategorie bzw. eines Titels. Alle folgenden Positionen gehören dazu bis zur nächsten GROUP.
- ITEM: Position mit Preis.
- OPTIONAL: Optionale Position, Alternative oder Bedarfsposition. Preise dürfen leer sein. Zählt nie zur Summe.
- SUBTOTAL: Untersumme einer Kategorie genau wie im Angebot angegeben, oz = Nummer der Kategorie, Betrag in total.
- TOTAL: Nettosumme des Angebots wie im Angebot angegeben, Betrag in total.
- CHECK: Von der KI gefundene Abweichung beim Nachrechnen. oz = betroffene Position oder Kategorie, total = nachgerechneter Wert, note = Beschreibung.

Unbekannte oder nicht lesbare Werte bleiben leer.`;

const PROMPT_DE = `Bitte überführe das beigefügte Zulieferer Angebot in unser Textformat.

${OFFER_CSV_SPEC}

Regeln:
1. Erfinde keine Werte. Was im Angebot nicht steht oder nicht lesbar ist, bleibt leer. Lieber ein leeres Feld als geraten.
2. Übernimm Texte wörtlich, ohne zu kürzen, zu übersetzen oder umzuformulieren.
3. Zahlen mit Dezimalpunkt und ohne Tausendertrennzeichen, z.B. 12500.00.
4. Optionale Positionen, Alternativen und Bedarfspositionen bekommen type OPTIONAL. Steht kein Preis dabei, bleiben unit_price und total leer.
5. Gib Untersummen je Kategorie als SUBTOTAL und die Nettosumme als TOTAL so aus, wie sie im Angebot stehen, auch wenn sie falsch sind.
6. Gegenprüfung: Rechne jede Position nach (qty mal unit_price gleich total), addiere die Einzelpreise jeder Kategorie und vergleiche sie mit der Untersumme, addiere die Untersummen und vergleiche sie mit der Nettosumme, prüfe Netto plus MwSt gleich Brutto. Gib jede Abweichung als eigene CHECK-Zeile aus, mit dem nachgerechneten Wert in total und einer kurzen Beschreibung in note. Ändere die Werte aus dem Angebot dabei nicht.
7. Ausgabe nur als ein einziger Codeblock mit der Sprache csv, ohne Text davor oder danach.

Beispiel:
\`\`\`csv
${OFFER_CSV_HEADER}
META;format;${OFFER_CSV_FORMAT} v${OFFER_CSV_VERSION};;;;;;
META;supplier;Muster Messebau GmbH;;;;;;
META;offer_no;A-2026-118;;;;;;
META;date;2026-12-02;;;;;;
META;currency;EUR;;;;;;
META;net;3150.00;;;;;;
META;vat_rate;19;;;;;;
META;vat;598.50;;;;;;
META;gross;3748.50;;;;;;
GROUP;1;Bühne;;;;;;
ITEM;1.1;Bühnenpodest;"Podest 4 x 2 m, Höhe 40 cm";1;Stk;1800.00;1800.00;
OPTIONAL;1.2;Teppich nach Wahl;;8;m2;;;
SUBTOTAL;1;Summe Bühne;;;;;1800.00;
GROUP;2;Licht;;;;;;
ITEM;2.1;LED Spot;;6;Stk;225.00;1350.00;
SUBTOTAL;2;Summe Licht;;;;;1350.00;
TOTAL;;Summe netto;;;;;3150.00;
\`\`\``;

const PROMPT_EN = `Bitte überführe das beigefügte Zulieferer Angebot in unser Textformat.
(Please convert the attached supplier offer into our text format.)

Format "quote-offer-csv v1"

UTF-8, semicolon (;) as separator, decimal point (1234.50), no thousands separators, no currency signs in number fields.
Fields containing a semicolon, quote or line break are wrapped in double quotes; a quote inside text is doubled ("").

The first line is always exactly this header:
${OFFER_CSV_HEADER}

Columns: type (row type), oz (item or category number as in the offer; for META the key), short_text (short description or category name; for META the value), long_text (full description verbatim), qty, unit (as in the offer), unit_price (net), total (net line total), note (remark; for CHECK the description of the deviation).

Row types:
- META: offer data, key in oz, value in short_text. Keys: format (always ${OFFER_CSV_FORMAT} v${OFFER_CSV_VERSION}), supplier, offer_no, date (YYYY-MM-DD), currency (ISO code), net, vat_rate (percent), vat, gross.
- GROUP: start of a category. All following items belong to it until the next GROUP.
- ITEM: priced item.
- OPTIONAL: optional, alternative or contingency item. Prices may be empty. Never part of any sum.
- SUBTOTAL: category subtotal exactly as stated in the offer, oz = category number, amount in total.
- TOTAL: net total exactly as stated in the offer, amount in total.
- CHECK: deviation you found when recalculating. oz = affected item or category, total = your recalculated value, note = description.

Rules:
1. Never invent values. Anything missing or unreadable stays empty. An empty field is better than a guess.
2. Copy texts verbatim; do not shorten, translate or rephrase.
3. Numbers with decimal point and without thousands separators, e.g. 12500.00.
4. Optional, alternative and contingency items get type OPTIONAL. Without a price, unit_price and total stay empty.
5. Output subtotals per category as SUBTOTAL and the net total as TOTAL as stated in the offer, even if they are wrong.
6. Cross-check: recalculate every item (qty times unit_price equals total), add the items of each category and compare with its subtotal, add the subtotals and compare with the net total, check net plus VAT equals gross. Output every deviation as its own CHECK row with the recalculated value in total and a short description in note. Do not change the values taken from the offer.
7. Output only one single code block with language csv, no text before or after.

Example:
\`\`\`csv
${OFFER_CSV_HEADER}
META;format;${OFFER_CSV_FORMAT} v${OFFER_CSV_VERSION};;;;;;
META;supplier;Sample Exhibits Ltd;;;;;;
META;currency;EUR;;;;;;
META;net;1350.00;;;;;;
GROUP;1;Lighting;;;;;;
ITEM;1.1;LED spot;;6;pcs;225.00;1350.00;
OPTIONAL;1.2;Dimmer;;1;pcs;;;
SUBTOTAL;1;Total lighting;;;;;1350.00;
TOTAL;;Net total;;;;;1350.00;
\`\`\``;

/** Full prompt to copy into an external AI together with the supplier PDF. */
export function buildOfferPrompt(lang: "de" | "en" = "de"): string {
  return lang === "en" ? PROMPT_EN : PROMPT_DE;
}

/* ================================================================= result */

export interface OfferCsvMeta {
  format?: string;
  supplier?: string;
  offerNo?: string;
  date?: string;
  currency?: string;
  net?: Dec;
  vatRate?: Dec;
  vat?: Dec;
  gross?: Dec;
}

export interface OfferCsvItem {
  /** 1-based line number in the cleaned CSV text (header = line 1). */
  line: number;
  type: "ITEM" | "OPTIONAL";
  optional: boolean;
  oz?: string;
  shortText: string;
  longText?: string;
  qty?: Dec;
  unit?: string;
  unitPrice?: Dec;
  total?: Dec;
  note?: string;
  /** Line of the GROUP row this item belongs to; undefined = no group. */
  groupLine?: number;
}

export interface OfferCsvGroup {
  line: number;
  oz?: string;
  title: string;
  /** SUBTOTAL as stated, if any. */
  subtotal?: Dec;
  subtotalLine?: number;
  /** Sum of the non-optional items computed by Quote (line totals, or qty*unit_price if total is empty). */
  computed: Dec;
}

export interface OfferCsvAiCheck {
  line: number;
  oz?: string;
  value?: Dec;
  message: string;
}

export type OfferCsvIssueKind =
  | "parse"
  | "header"
  | "lineTotal"
  | "missingPrice"
  | "subtotal"
  | "total"
  | "net"
  | "vat"
  | "gross"
  | "aiCheck";

export interface OfferCsvIssue {
  /** Stable id, e.g. "lineTotal:12". */
  id: string;
  kind: OfferCsvIssueKind;
  severity: "error" | "warning" | "info";
  /** 1-based line in the cleaned CSV, 0 = whole file. */
  line: number;
  expected?: Dec;
  actual?: Dec;
  message: string;
}

export interface OfferCsvResult {
  format: string;
  version: number | null;
  delimiter: ";" | "," | "\t";
  meta: OfferCsvMeta;
  groups: OfferCsvGroup[];
  items: OfferCsvItem[];
  /** TOTAL row as stated. */
  total?: Dec;
  totalLine?: number;
  /** Quote's own net sum of all non-optional items. */
  computedNet: Dec;
  checks: OfferCsvAiCheck[];
  issues: OfferCsvIssue[];
  /** Cleaned CSV text the line numbers refer to. */
  text: string;
}

export interface OfferCsvOptions {
  /** Allowed rounding difference for comparisons. Default 0.01. */
  tolerance?: Dec;
  /** File name for log entries. */
  file?: string;
  /** Lines to leave out of all sums and the import (UI "Zeile ausschließen"). */
  excludedLines?: number[];
}

/* ================================================================ parsing */

/** Strips BOM and markdown code fences; returns the CSV body. */
export function cleanOfferCsvText(raw: string): string {
  let s = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const fence = s.match(/```[^\n]*\n([\s\S]*?)(?:\n```|$)/);
  if (fence) s = fence[1];
  s = s.replace(/^\uFEFF/, "");
  // Drop leading chatter before the header line.
  const lines = s.split("\n");
  const h = lines.findIndex((l) => /^\s*"?type"?\s*[;,\t]/i.test(l));
  if (h > 0) s = lines.slice(h).join("\n");
  return s.replace(/\s+$/, "");
}

function detectDelimiter(headerLine: string): ";" | "," | "\t" {
  const count = (ch: string) => headerLine.split(ch).length - 1;
  const c = { ";": count(";"), ",": count(","), "\t": count("\t") };
  return c[";"] >= c[","] && c[";"] >= c["\t"] ? ";" : c["\t"] > c[","] ? "\t" : ",";
}

/** RFC 4180 style tokenizer; quoted fields may contain line breaks. Returns rows with their start line. */
function tokenize(text: string, delim: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let line = 1;
  let rowLine = 1;
  let cell = "";
  let cells: string[] = [];
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else {
        if (ch === "\n") line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.trim() === "") {
      cell = "";
      inQ = true;
    } else if (ch === delim) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n") {
      cells.push(cell);
      rows.push({ line: rowLine, cells });
      cells = [];
      cell = "";
      line++;
      rowLine = line;
    } else cell += ch;
  }
  cells.push(cell);
  if (cells.length > 1 || cells[0].trim() !== "") rows.push({ line: rowLine, cells });
  return rows;
}

/** Number from CSV: accepts "1234.5", "1234,5", "1.234,50", "1,234.50", "€ 12", "12 EUR". null = not a number. */
export function parseCsvNumber(raw: string | undefined): Decimal | null {
  if (raw === undefined) return null;
  let s = raw.trim().replace(/[€$£₩]|\b(eur|usd|gbp|chf|krw)\b/gi, "").replace(/[\s\u00a0']/g, "").replace(/−/g, "-");
  if (s === "") return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = (s.match(/,/g)!.length > 1 ? s.replace(/,/g, "") : s.replace(",", "."));
  } else if ((s.match(/\./g)?.length ?? 0) > 1) s = s.replace(/\./g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return new Decimal(s);
}

const META_ALIASES: Record<string, keyof OfferCsvMeta> = {
  format: "format", supplier: "supplier", lieferant: "supplier", offer_no: "offerNo", offerno: "offerNo", angebotsnr: "offerNo", angebotsnummer: "offerNo",
  date: "date", datum: "date", currency: "currency", waehrung: "currency", währung: "currency", net: "net", netto: "net", vat_rate: "vatRate", mwst_satz: "vatRate",
  vat: "vat", mwst: "vat", gross: "gross", brutto: "gross",
};
const NUM_META = new Set<keyof OfferCsvMeta>(["net", "vatRate", "vat", "gross"]);

export function parseOfferCsv(raw: string, opts: OfferCsvOptions = {}): OfferCsvResult {
  try {
    return parseOfferCsvInner(raw, opts);
  } catch (err) {
    log.error("offer-csv", "Angebots-CSV nicht lesbar", { file: opts.file, excerpt: snippet(raw), ...errorInfo(err) });
    throw err;
  }
}

function parseOfferCsvInner(raw: string, opts: OfferCsvOptions): OfferCsvResult {
  const tol = new Decimal(opts.tolerance ?? "0.01");
  const excluded = new Set(opts.excludedLines ?? []);
  const text = cleanOfferCsvText(raw);
  const firstLine = text.split("\n")[0] ?? "";
  const delimiter = detectDelimiter(firstLine);
  const rows = tokenize(text, delimiter);
  const res: OfferCsvResult = { format: OFFER_CSV_FORMAT, version: null, delimiter, meta: {}, groups: [], items: [], computedNet: "0", checks: [], issues: [], text };
  const issue = (kind: OfferCsvIssueKind, severity: OfferCsvIssue["severity"], line: number, message: string, expected?: Decimal | Dec, actual?: Decimal | Dec) =>
    res.issues.push({ id: `${kind}:${line}`, kind, severity, line, message, ...(expected !== undefined ? { expected: expected.toString() } : {}), ...(actual !== undefined ? { actual: actual.toString() } : {}) });

  // Column mapping from the header; fall back to the fixed order.
  let colIdx: Record<string, number> = Object.fromEntries(OFFER_CSV_COLUMNS.map((c, i) => [c, i]));
  let start = 0;
  const head = rows[0]?.cells.map((c) => c.trim().toLowerCase().replace(/\s+/g, "_"));
  if (head && head.includes("type")) {
    colIdx = {};
    head.forEach((h, i) => (colIdx[h] = i));
    const missing = OFFER_CSV_COLUMNS.filter((c) => colIdx[c] === undefined);
    if (missing.length) issue("header", "warning", 1, `Kopfzeile: Spalten fehlen: ${missing.join(", ")}.`);
    start = 1;
  } else {
    issue("header", "warning", 1, "Keine Kopfzeile gefunden, Standard-Spaltenfolge angenommen.");
  }
  const get = (cells: string[], col: string) => {
    const i = colIdx[col];
    const v = i === undefined ? undefined : cells[i];
    return v === undefined ? undefined : v.trim() === "" ? undefined : v.trim();
  };
  const num = (cells: string[], col: string, line: number): Decimal | undefined => {
    const v = get(cells, col);
    if (v === undefined) return undefined;
    const n = parseCsvNumber(v);
    if (n === null) {
      issue("parse", "error", line, `Zeile ${line}: "${snippet(v, 40)}" in Spalte ${col} ist keine Zahl.`);
      log.warn("offer-csv", "Zahl nicht lesbar", { file: opts.file, line, column: col, excerpt: snippet(v, 40) });
      return undefined;
    }
    return n;
  };

  let group: OfferCsvGroup | undefined;
  const sums = new Map<number, Decimal>();
  let net = new Decimal(0);
  for (const { line, cells } of rows.slice(start)) {
    if (cells.every((c) => c.trim() === "")) continue;
    const type = (get(cells, "type") ?? "").toUpperCase() as OfferCsvRowType;
    const oz = get(cells, "oz");
    if (type === "META") {
      const key = META_ALIASES[(oz ?? "").toLowerCase()];
      const val = get(cells, "short_text");
      if (!key) {
        issue("parse", "info", line, `Zeile ${line}: unbekannter META-Schlüssel "${snippet(oz ?? "", 40)}".`);
        continue;
      }
      if (val === undefined) continue;
      if (NUM_META.has(key)) {
        const n = parseCsvNumber(val.replace(/%/g, ""));
        if (n === null) issue("parse", "error", line, `Zeile ${line}: META ${oz} "${snippet(val, 40)}" ist keine Zahl.`);
        else (res.meta[key] as Dec) = n.toString();
      } else (res.meta[key] as string) = val;
      if (key === "format") {
        const m = val.match(/v\s*(\d+)/i);
        res.version = m ? Number(m[1]) : null;
        if (res.version !== null && res.version > OFFER_CSV_VERSION) issue("header", "warning", line, `Formatversion v${res.version} ist neuer als v${OFFER_CSV_VERSION}.`);
      }
      continue;
    }
    if (type === "GROUP") {
      group = { line, oz, title: get(cells, "short_text") ?? oz ?? "", computed: "0" };
      res.groups.push(group);
      sums.set(line, new Decimal(0));
      continue;
    }
    if (type === "ITEM" || type === "OPTIONAL") {
      const qty = num(cells, "qty", line);
      const up = num(cells, "unit_price", line);
      const total = num(cells, "total", line);
      const item: OfferCsvItem = {
        line,
        type,
        optional: type === "OPTIONAL",
        oz,
        shortText: get(cells, "short_text") ?? "",
        longText: get(cells, "long_text"),
        qty: qty?.toString(),
        unit: get(cells, "unit"),
        unitPrice: up?.toString(),
        total: total?.toString(),
        note: get(cells, "note"),
        groupLine: group?.line,
      };
      if (!item.shortText && item.longText) item.shortText = item.longText.split("\n")[0].slice(0, 70);
      res.items.push(item);
      if (excluded.has(line)) continue;
      if (qty && up && total) {
        const calc = qty.mul(up).toDecimalPlaces(2);
        if (calc.minus(total).abs().gt(tol)) issue("lineTotal", "error", line, `Zeile ${line} (${oz ?? item.shortText}): Menge x Einzelpreis = ${calc.toFixed(2)}, angegeben ${total.toFixed(2)}.`, calc, total);
      }
      if (type === "ITEM" && up === undefined && total === undefined) issue("missingPrice", "warning", line, `Zeile ${line} (${oz ?? item.shortText}): Position ohne Preis.`);
      if (type === "ITEM") {
        const amount = total ?? (qty && up ? qty.mul(up).toDecimalPlaces(2) : up ?? new Decimal(0));
        net = net.plus(amount);
        if (group) sums.set(group.line, sums.get(group.line)!.plus(amount));
      }
      continue;
    }
    if (type === "SUBTOTAL") {
      const v = num(cells, "total", line);
      const g = (oz ? [...res.groups].reverse().find((x) => x.oz === oz) : undefined) ?? group;
      if (!g) {
        issue("parse", "warning", line, `Zeile ${line}: Untersumme ohne Kategorie.`);
        continue;
      }
      if (v) {
        g.subtotal = v.toString();
        g.subtotalLine = line;
      }
      continue;
    }
    if (type === "TOTAL") {
      const v = num(cells, "total", line);
      if (v) {
        res.total = v.toString();
        res.totalLine = line;
      }
      continue;
    }
    if (type === "CHECK") {
      const v = num(cells, "total", line);
      const msg = get(cells, "note") ?? get(cells, "short_text") ?? "Abweichung";
      res.checks.push({ line, oz, value: v?.toString(), message: msg });
      issue("aiCheck", "info", line, `KI-Prüfung${oz ? ` ${oz}` : ""}: ${msg}`, v);
      continue;
    }
    issue("parse", "warning", line, `Zeile ${line}: unbekannter Zeilentyp "${snippet(get(cells, "type") ?? "", 20)}", Zeile ignoriert.`);
  }

  for (const g of res.groups) {
    const c = sums.get(g.line)!;
    g.computed = c.toString();
    if (g.subtotal !== undefined && c.minus(g.subtotal).abs().gt(tol)) {
      issue("subtotal", "error", g.subtotalLine!, `Untersumme ${g.oz ?? ""} ${g.title}: Einzelpreise ergeben ${c.toFixed(2)}, angegeben ${new Decimal(g.subtotal).toFixed(2)}.`.replace(/\s+/g, " "), c, g.subtotal);
    }
  }
  res.computedNet = net.toString();
  if (res.total !== undefined && net.minus(res.total).abs().gt(tol)) issue("total", "error", res.totalLine!, `Gesamtsumme: Positionen ergeben ${net.toFixed(2)}, angegeben ${new Decimal(res.total).toFixed(2)}.`, net, res.total);
  const m = res.meta;
  if (m.net !== undefined) {
    if (net.minus(m.net).abs().gt(tol)) issue("net", "error", 0, `Nettosumme: Positionen ergeben ${net.toFixed(2)}, im Angebot ${new Decimal(m.net).toFixed(2)}.`, net, m.net);
    if (m.vatRate !== undefined && m.vat !== undefined) {
      const v = new Decimal(m.net).mul(m.vatRate).div(100).toDecimalPlaces(2);
      if (v.minus(m.vat).abs().gt(tol)) issue("vat", "error", 0, `MwSt: ${m.vatRate} % von ${new Decimal(m.net).toFixed(2)} = ${v.toFixed(2)}, im Angebot ${new Decimal(m.vat).toFixed(2)}.`, v, m.vat);
    }
    if (m.vat !== undefined && m.gross !== undefined) {
      const g = new Decimal(m.net).plus(m.vat);
      if (g.minus(m.gross).abs().gt(tol)) issue("gross", "error", 0, `Brutto: Netto + MwSt = ${g.toFixed(2)}, im Angebot ${new Decimal(m.gross).toFixed(2)}.`, g, m.gross);
    }
  }
  if (!res.items.length) issue("parse", "error", 0, "Keine Positionen gefunden.");
  if (res.issues.some((i) => i.severity === "error")) log.warn("offer-csv", "Abweichungen in Angebots-CSV", { file: opts.file, supplier: m.supplier, issues: res.issues.filter((i) => i.severity === "error").map((i) => i.id) });
  return res;
}

/* ============================================================ to the LV */

/**
 * Converts a parsed CSV into the generic offer result used by addOfferToLv.
 * GROUP rows become headings; excluded lines are left out.
 */
export function offerCsvToParseResult(csv: OfferCsvResult, opts: { excludedLines?: number[] } = {}): OfferParseResult {
  const excluded = new Set(opts.excludedLines ?? []);
  const items: OfferItem[] = [];
  const gOz = new Map<number, string>();
  csv.groups.forEach((g, i) => gOz.set(g.line, String(i + 1)));
  const counter = new Map<string, number>();
  let lastGroup: number | undefined = -1;
  for (const it of csv.items) {
    if (excluded.has(it.line)) continue;
    if (it.groupLine !== lastGroup) {
      lastGroup = it.groupLine;
      if (it.groupLine !== undefined) {
        const g = csv.groups.find((x) => x.line === it.groupLine)!;
        items.push({ oz: gOz.get(g.line), shortText: g.title, isHeading: true, confidence: 1, sourceLines: [g.line - 1, g.line - 1], warnings: [] });
      }
    }
    const prefix = it.groupLine !== undefined ? gOz.get(it.groupLine)! : "0";
    const k = (counter.get(prefix) ?? 0) + 1;
    counter.set(prefix, k);
    items.push({
      oz: it.groupLine !== undefined ? `${prefix}.${k}` : undefined,
      shortText: it.shortText,
      longText: it.longText,
      qty: it.qty,
      unit: it.unit,
      unitPrice: it.unitPrice ?? (it.total !== undefined && it.qty === undefined ? it.total : undefined),
      total: it.total,
      optional: it.optional,
      confidence: 1,
      sourceLines: [it.line - 1, it.line - 1],
      warnings: csv.issues.filter((x) => x.line === it.line).map((x) => x.message),
    });
  }
  return { supplier: csv.meta.supplier, offerNo: csv.meta.offerNo, date: csv.meta.date, currency: csv.meta.currency, items, totals: { net: csv.meta.net ?? csv.total, vat: csv.meta.vat, gross: csv.meta.gross }, warnings: [] };
}

/** Adds a parsed offer CSV to the LV (as new group, or inside parentId). Origins get source "ai-csv". */
export function addOfferCsvToLv(lv: Lv, csv: OfferCsvResult, opts: OfferToLvOptions & { parentId?: Id; excludedLines?: number[] } = {}): GroupNode {
  return addOfferToLv(lv, offerCsvToParseResult(csv, { excludedLines: opts.excludedLines }), { source: "ai-csv", ...opts });
}
