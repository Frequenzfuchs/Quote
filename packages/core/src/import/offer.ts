/**
 * Heuristic parser for supplier offers as plain text (usually extracted from a
 * PDF by the UI). PDF text is often broken: columns shift, descriptions wrap
 * mid-sentence, page headers and footers repeat, numbers come in German or
 * English notation. The parser is tolerant and reports what it is unsure
 * about per item (confidence, warnings) instead of failing.
 */
import Decimal from "decimal.js";
import { createGroup, createPosition, newId } from "../factory";
import type { Dec, GroupNode, Id, ImportOrigin, Lv, LvNode, OfferRef, PositionNode } from "../model";
import { renumber, suggestOz } from "../oz";
import { emptyLvExtras } from "../sidecar";
import { escapeHtml } from "../text";
import { locate } from "../tree";

export interface OfferItem {
  oz?: string;
  shortText: string;
  longText?: string;
  qty?: Dec;
  unit?: string;
  unitPrice?: Dec;
  total?: Dec;
  /** 0..1 */
  confidence: number;
  /** 0-based line numbers [first, last] in the input text. */
  sourceLines: [number, number];
  warnings: string[];
  /** Heading without price whose OZ is the prefix of following items: becomes a group. */
  isHeading?: boolean;
  /** Optional/alternative item (Bedarf, Alternativ, Eventual): not summed. */
  optional?: boolean;
}

export interface OfferParseResult {
  supplier?: string;
  offerNo?: string;
  date?: string;
  currency?: string;
  items: OfferItem[];
  totals: { net?: Dec; vat?: Dec; gross?: Dec };
  warnings: string[];
}

export interface OfferParseOptions {
  /** Number notation; default detected from the text. */
  locale?: "de" | "en";
  /** Known supplier name, overrides detection. */
  supplier?: string;
}

/* ================================================================ lexicon */

const UNITS: Record<string, string> = {
  stk: "Stk", "stk.": "Stk", stck: "Stk", "stck.": "Stk", st: "St", "st.": "St", stück: "Stk", pcs: "pcs", "pcs.": "pcs", pc: "pcs", piece: "pcs", pieces: "pcs", ea: "pcs", each: "pcs",
  "m²": "m²", m2: "m²", qm: "m²", sqm: "m²", "m³": "m³", m3: "m³", cbm: "m³", m: "m", lfm: "lfm", "lfdm": "lfm", "lfd.m": "lfm", lm: "lfm", rm: "lfm",
  psch: "psch", "psch.": "psch", pausch: "psch", "pausch.": "psch", pauschal: "psch", ls: "ls", "ls.": "ls", lump: "ls", lumpsum: "ls", "l.s.": "ls",
  h: "h", std: "h", "std.": "h", hrs: "h", hr: "h", hour: "h", hours: "h", d: "d", tag: "d", tage: "d", day: "d", days: "d", wk: "wk", week: "wk", woche: "wk",
  kg: "kg", t: "t", l: "l", set: "Set", sets: "Set", satz: "Satz", pkg: "pkg", pal: "pal",
};

const TOTAL_RE = /(zwischensumme|sub-?\s?total|summe|gesamt|total|netto|\bnet\b|mwst|\bust\b|umsatzsteuer|\bvat\b|\btax\b|brutto|gross|endbetrag|übertrag|carried forward|amount due)/i;
const PAGE_RE = /^(?:seite|page|blatt)\s*\d+(?:\s*(?:von|of|\/)\s*\d+)?\s*$|^\s*-\s*\d+\s*-\s*$/i;
const DATE_RE = /\b(\d{1,2}\.\d{1,2}\.\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{1,2}\.?\s+(?:jan|feb|mär|mar|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)[a-zä]*\.?\s+\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4})\b/i;
const COMPANY_RE = /\b(gmbh|ag|kg|ohg|e\.k\.|ug|ltd\.?|limited|llc|inc\.?|plc|s\.a\.|sarl|b\.v\.|bv|s\.r\.l\.|co\.)(\s|$|,)/i;
const OPTIONAL_RE = /\b(optional|alternativ\w*|eventual\w*|bedarf\w*|on request|wahlweise)\b/i;
const POS_RE = /^(?:pos(?:ition)?\.?\s*|item\s+)?(\d{1,4}(?:\.\d{1,4}){0,4})\.?(?=\s|$)\s*(.*)$/i;
const HEADER_RE = /\b(pos|position|item)\b.*\b(menge|qty|quantity|anz|beschreibung|bezeichnung|description|leistung)\b/i;
const NUM_TOKEN = /^[-−]?(?:\d{1,3}(?:[.,'\u00a0 ]\d{3})+(?:[.,]\d{1,4})?|\d+(?:[.,]\d{1,4})?)$/;
const CURRENCY_TOKEN = /^(€|eur|euro|usd|\$|£|gbp|chf|krw|₩)$/i;

/* ============================================================== numbers */

/** Parses "1.234,56", "1,234.56", "1234,5", "1 234,56". Ambiguous "1.234" follows the locale. */
export function parseOfferNumber(raw: string, locale: "de" | "en" = "de"): Decimal | null {
  let s = raw.replace(/[€$£₩\u00a0'\s]/g, "").replace(/^−/, "-").replace(/(eur|usd|gbp|chf)$/i, "");
  if (!s || !/\d/.test(s)) return null;
  const neg = s.startsWith("-") || /-$/.test(s);
  s = s.replace(/-/g, "");
  const lc = s.lastIndexOf(",");
  const ld = s.lastIndexOf(".");
  if (lc > -1 && ld > -1) {
    s = lc > ld ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lc > -1 || ld > -1) {
    const sep = lc > -1 ? "," : ".";
    const parts = s.split(sep);
    const last = parts[parts.length - 1];
    const thousands = parts.length > 2 || (last.length === 3 && ((sep === "." && locale === "de") || (sep === "," && locale === "en")));
    s = thousands ? parts.join("") : parts.slice(0, -1).join("") + "." + last;
  }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const d = new Decimal(s);
  return neg ? d.neg() : d;
}

function detectLocale(text: string): "de" | "en" {
  const de = (text.match(/\d,\d{2}(?!\d)/g) ?? []).length + (text.match(/\d\.\d{3},/g) ?? []).length * 2;
  const en = (text.match(/\d\.\d{2}(?!\d)/g) ?? []).length + (text.match(/\d,\d{3}\./g) ?? []).length * 2;
  return en > de ? "en" : "de";
}

function unitOf(tok: string): string | undefined {
  return UNITS[tok.toLowerCase().replace(/,$/, "")];
}

/* ============================================================== tokens */

interface Tail {
  /** Text before the numeric tail. */
  text: string;
  nums: Decimal[];
  unit?: string;
  /** Position of the unit inside nums: unit follows nums[unitAt - 1]. */
  unitAt?: number;
  hasCurrency: boolean;
}

/** Splits a line into leading text and trailing columns (numbers, unit, currency). */
function splitTail(line: string, locale: "de" | "en"): Tail {
  const toks = line.split(/\s+/).filter(Boolean);
  const nums: Decimal[] = [];
  let unit: string | undefined;
  let unitAt: number | undefined;
  let hasCurrency = false;
  let i = toks.length - 1;
  for (; i >= 0; i--) {
    const tk = toks[i].replace(/^[€$£]/, (m) => ((hasCurrency = true), "")).replace(/[€$£]$/, (m) => ((hasCurrency = true), ""));
    if (tk === "") continue;
    if (CURRENCY_TOKEN.test(tk)) {
      hasCurrency = true;
      continue;
    }
    if (NUM_TOKEN.test(tk)) {
      const n = parseOfferNumber(tk, locale);
      if (n) {
        nums.unshift(n);
        if (unitAt !== undefined) unitAt++;
        continue;
      }
    }
    const u = unitOf(tk);
    // A unit counts only directly after a number: "16 Stk 38,00", not "5x3 m 1.200,00".
    if (u && unit === undefined && nums.length > 0 && i > 0 && NUM_TOKEN.test(toks[i - 1])) {
      unit = u;
      unitAt = 0;
      continue;
    }
    break;
  }
  return { text: toks.slice(0, i + 1).join(" "), nums, unit, unitAt, hasCurrency };
}

/* ============================================================== parse */

function near(a: Decimal, b: Decimal): boolean {
  const diff = a.minus(b).abs();
  return diff.lte(0.05) || diff.lte(b.abs().mul(0.005));
}

interface Numbers {
  qty?: Decimal;
  unit?: string;
  ep?: Decimal;
  gb?: Decimal;
  ok: boolean;
}

/** Interprets the numeric columns of an item: qty, unit, unit price, total. */
function interpret(nums: Decimal[], unit: string | undefined, unitAt: number | undefined, leadQty?: Decimal): Numbers {
  // Unit in the middle: numbers before it end with the quantity, numbers after it are prices.
  if (unit !== undefined && unitAt !== undefined) {
    const before = nums.slice(0, unitAt);
    const after = nums.slice(unitAt);
    const qty = before.length ? before[before.length - 1] : leadQty;
    const [ep, gb] = after.length >= 2 ? after.slice(-2) : [after[0], undefined];
    if (qty && ep && gb) return { qty, unit, ep, gb, ok: near(qty.mul(ep), gb) };
    if (qty && ep) return { qty, unit, ep, gb: qty.mul(ep), ok: false };
    if (ep && gb && !qty) return { unit, ep, gb, qty: ep.isZero() ? undefined : gb.div(ep), ok: false };
    return { qty, unit, ep, ok: false };
  }
  if (leadQty && nums.length >= 2) {
    const [ep, gb] = nums.slice(-2);
    return { qty: leadQty, unit, ep, gb, ok: near(leadQty.mul(ep), gb) };
  }
  if (nums.length >= 3) {
    const [q, ep, gb] = nums.slice(-3);
    if (near(q.mul(ep), gb)) return { qty: q, unit, ep, gb, ok: true };
  }
  if (nums.length >= 2) {
    const [a, b] = nums.slice(-2);
    if (a.eq(b)) return { qty: new Decimal(1), unit, ep: a, gb: b, ok: true };
    if (!a.isZero()) {
      const q = b.div(a);
      if (q.isInteger() && q.gt(0) && q.lte(100000)) return { qty: q, unit, ep: a, gb: b, ok: true };
    }
    return { qty: a, unit, ep: b, gb: a.mul(b), ok: false };
  }
  if (nums.length === 1) return { qty: leadQty ?? new Decimal(1), unit, ep: nums[0].div(leadQty ?? 1), gb: nums[0], ok: false };
  return { ok: false };
}

function cleanLines(lines: string[]): { keep: boolean[]; removed: number } {
  const norm = (l: string) => l.trim().replace(/\d+/g, "#").replace(/\s+/g, " ").toLowerCase();
  const count = new Map<string, number>();
  for (const l of lines) if (l.trim()) count.set(norm(l), (count.get(norm(l)) ?? 0) + 1);
  let removed = 0;
  const keep = lines.map((l) => {
    const t = l.trim();
    if (!t) return false;
    if (PAGE_RE.test(t) || /^(übertrag|carried forward|continued|fortsetzung)\b/i.test(t)) return (removed++, false);
    const n = norm(l);
    // Repeated page headers/footers: same line (digits ignored) several times, not an item and not a price line.
    if ((count.get(n) ?? 0) >= 2 && !POS_RE.test(t) && !/\d[.,]\d{2}\b/.test(t) && t.length > 3) return (removed++, false);
    return true;
  });
  return { keep, removed };
}

function detectHeader(lines: string[], o: OfferParseOptions): Pick<OfferParseResult, "supplier" | "offerNo" | "date" | "currency"> {
  const head = lines.slice(0, 40);
  const supplier = o.supplier ?? head.map((l) => l.trim()).find((l) => COMPANY_RE.test(l) && l.length < 80 && !/^(an|to|kunde|client|customer)\b/i.test(l))?.replace(/\s{2,}.*$/, "");
  let offerNo: string | undefined;
  for (const l of head) {
    const m = l.match(/\b(?:angebot(?:s)?[\s-]*(?:nr\.?|nummer|no\.?)?|offer\s*(?:no\.?|number|#)|quotation\s*(?:no\.?|number|#)?|quote\s*(?:no\.?|number|#)|ref(?:erence)?\.?\s*(?:no\.?)?)\s*[:#.]?\s*([A-Z]{0,6}[-\/]?\d[\w\-\/.]*)/i);
    if (m) {
      offerNo = m[1].replace(/[.,]$/, "");
      break;
    }
  }
  let date: string | undefined;
  for (const l of head) {
    if (/(datum|date|vom|dated)/i.test(l)) {
      const m = l.match(DATE_RE);
      if (m) {
        date = m[1];
        break;
      }
    }
  }
  date ??= head.map((l) => l.match(DATE_RE)?.[1]).find(Boolean);
  const all = lines.join("\n");
  const c = { EUR: (all.match(/€|\bEUR\b|\bEuro\b/gi) ?? []).length, GBP: (all.match(/£|\bGBP\b/g) ?? []).length, USD: (all.match(/\$|\bUSD\b/g) ?? []).length, CHF: (all.match(/\bCHF\b/g) ?? []).length };
  const best = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
  return { supplier, offerNo, date, currency: best[1] > 0 ? best[0] : undefined };
}

export function parseOfferText(text: string, opts: OfferParseOptions = {}): OfferParseResult {
  const raw = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/\u00a0/g, " ").split("\n");
  const locale = opts.locale ?? detectLocale(text);
  const result: OfferParseResult = { ...detectHeader(raw, opts), items: [], totals: {}, warnings: [] };
  const { keep } = cleanLines(raw);

  // Start of the item table: header line "Pos ... Menge/Description", else the first position line with numbers.
  let start = raw.findIndex((l, i) => keep[i] && HEADER_RE.test(l));
  start = start === -1 ? 0 : start + 1;

  interface Block {
    oz?: string;
    lines: { n: number; text: string }[];
  }
  const blocks: Block[] = [];
  let cur: Block | null = null;
  let ended = false;
  let netExplicit = false;
  const lastOz = () => [...blocks].reverse().find((b) => b.oz)?.oz;

  for (let i = start; i < raw.length; i++) {
    if (!keep[i]) continue;
    const line = raw[i].trim();
    const tail = splitTail(line, locale);
    // Totals lines end the current item and are recorded, they never become items.
    const tm = line.match(TOTAL_RE);
    if (tm && tail.nums.length && tail.text.length < 60 && !POS_RE.test(line)) {
      const l = line.toLowerCase();
      const v = tail.nums[tail.nums.length - 1].toString();
      if (/mwst|\bust\b|umsatzsteuer|\bvat\b|\btax\b/.test(l)) result.totals.vat = v;
      else if (/brutto|gross|endbetrag|amount due/.test(l) || (/gesamt|total/.test(l) && result.totals.vat !== undefined)) result.totals.gross = v;
      else if (/übertrag|carried/.test(l)) {
        /* page carry-over, not a total */
      } else if (/zwischensumme|sub-?\s?total/.test(l)) {
        if (!netExplicit) result.totals.net = v;
      } else {
        result.totals.net = v;
        netExplicit = true;
      }
      cur = null;
      if (!/zwischensumme|sub-?\s?total|übertrag|carried/.test(l)) ended = true;
      continue;
    }
    const pm = line.match(POS_RE);
    const looksLikePos = (() => {
      if (!pm || /^\d{1,2}\.\d{1,2}\.\d{4}\b/.test(line)) return false;
      const rest = pm[2];
      if (!rest || !/[a-zäöüß]/i.test(rest)) return false;
      // "2 Stk Wand ..." without a position number in front: quantity, not OZ.
      if (unitOf(rest.split(/\s+/)[0] ?? "") && !/^pos/i.test(line) && !pm[1].includes(".") && cur) return false;
      const prev = lastOz();
      if (!prev) return true;
      // Continuation lines like "3 m hoch" inside a description: only accept numbers that fit the numbering.
      return plausibleNext(prev, pm[1]) || /^pos/i.test(line);
    })();
    if (looksLikePos) {
      ended = false;
      cur = { oz: pm![1], lines: [{ n: i, text: pm![2] }] };
      blocks.push(cur);
    } else if (cur && !ended) {
      cur.lines.push({ n: i, text: line });
    } else if (!ended && tail.nums.length >= 2 && /[a-z]/i.test(tail.text) && blocks.length) {
      // Item without position number.
      cur = { lines: [{ n: i, text: line }] };
      blocks.push(cur);
    }
  }

  for (const b of blocks) result.items.push(buildItem(b.oz, b.lines, locale));

  // Headings: no price, and following items start with its OZ.
  result.items.forEach((it, i) => {
    if (it.unitPrice === undefined && it.oz && result.items.slice(i + 1).some((x) => x.oz?.startsWith(it.oz + "."))) {
      it.isHeading = true;
      it.warnings = [];
      it.confidence = 1;
      delete it.qty;
      delete it.unit;
      if (it.longText) {
        it.shortText = `${it.shortText} ${it.longText}`.trim();
        delete it.longText;
      }
    }
  });

  // Plausibility against the offer total.
  const priced = result.items.filter((x) => !x.isHeading && !x.optional && x.total !== undefined);
  const sum = priced.reduce((s, x) => s.plus(x.total!), new Decimal(0));
  if (result.totals.net !== undefined && priced.length && !near(sum, new Decimal(result.totals.net))) result.warnings.push("offer.sumMismatch");
  if (result.totals.net && result.totals.vat && result.totals.gross && !near(new Decimal(result.totals.net).plus(result.totals.vat), new Decimal(result.totals.gross))) result.warnings.push("offer.grossMismatch");
  if (!result.items.length) result.warnings.push("offer.noItems");
  if (!result.supplier) result.warnings.push("offer.noSupplier");
  return result;
}

function plausibleNext(prev: string, next: string): boolean {
  const p = prev.split(".").map(Number);
  const n = next.split(".").map(Number);
  if (n.some((x) => Number.isNaN(x))) return false;
  // Same level, next sibling (gaps up to 100 for steps like 10/20).
  if (n.length === p.length && n.slice(0, -1).join(".") === p.slice(0, -1).join(".") && n[n.length - 1] > p[p.length - 1] && n[n.length - 1] - p[p.length - 1] <= 100) return true;
  // One level deeper, first child.
  if (n.length === p.length + 1 && next.startsWith(prev + ".")) return true;
  // Back up one or more levels.
  for (let k = 1; k < p.length; k++) {
    const head = p.slice(0, p.length - k);
    if (n.length === head.length && n.slice(0, -1).join(".") === head.slice(0, -1).join(".") && n[n.length - 1] > head[head.length - 1] && n[n.length - 1] - head[head.length - 1] <= 100) return true;
    if (n.length === head.length + 1 && n.slice(0, head.length).join(".") === head.join(".")) return true;
  }
  return false;
}

function buildItem(oz: string | undefined, lines: { n: number; text: string }[], locale: "de" | "en"): OfferItem {
  const warnings: string[] = [];
  let nums: Decimal[] = [];
  let unit: string | undefined;
  let unitAt: number | undefined;
  const textParts: string[] = [];
  let leadQty: Decimal | undefined;

  lines.forEach((l, idx) => {
    let t = l.text;
    // Leading "2 Stk Messewand" right after the position number.
    if (idx === 0) {
      const m = t.match(/^(\d+(?:[.,]\d+)?)\s+(\S+)\s+(.*)$/);
      if (m && unitOf(m[2])) {
        leadQty = parseOfferNumber(m[1], locale) ?? undefined;
        unit = unitOf(m[2]);
        t = m[3];
      }
    }
    const tail = splitTail(t, locale);
    // Only lines with prices (or a unit) count as number columns; "Höhe 3 m" inside text stays text.
    const lastIsAmount = /[.,]\d{2}$/.test(t.trim().split(/\s+/).pop() ?? "");
    const isNumberLine = tail.nums.length >= 2 || (tail.nums.length === 1 && lastIsAmount) || (tail.nums.length >= 1 && (tail.hasCurrency || tail.text === "")) || (tail.unit !== undefined && tail.nums.length >= 1 && tail.text === "");
    if (isNumberLine && nums.length < 2) {
      if (tail.unit !== undefined && unit === undefined) {
        unit = tail.unit;
        unitAt = nums.length + (tail.unitAt ?? 0);
      }
      nums = nums.concat(tail.nums);
      if (tail.text) textParts.push(tail.text);
    } else textParts.push(t);
  });

  const text = textParts.join("\n").trim();
  const optional = OPTIONAL_RE.test(text);
  const nr = interpret(nums, unit, unitAt, leadQty);
  const [first, ...rest] = text.split("\n");
  const item: OfferItem = {
    oz,
    shortText: (first ?? "").trim().slice(0, 200),
    longText: rest.join("\n").trim() || undefined,
    confidence: 1,
    sourceLines: [lines[0].n, lines[lines.length - 1].n],
    warnings,
  };
  if (optional) item.optional = true;
  if (nr.qty) item.qty = nr.qty.toDecimalPlaces(3).toString();
  if (nr.unit) item.unit = nr.unit;
  if (nr.ep) item.unitPrice = nr.ep.toDecimalPlaces(2).toString();
  if (nr.gb) item.total = nr.gb.toDecimalPlaces(2).toString();
  let c = 1;
  if (nums.length === 1 && !leadQty && unit === undefined) {
    warnings.push("offer.onlyTotal");
    c -= 0.3;
  } else if (!nr.ep) {
    warnings.push("offer.noPrice");
    c -= 0.5;
  } else if (!nr.ok) {
    warnings.push("offer.qtyTimesPriceMismatch");
    c -= 0.35;
  }
  if (nr.ep && !nr.unit) {
    warnings.push("offer.noUnit");
    c -= 0.1;
  }
  if (!item.shortText) {
    warnings.push("offer.noText");
    c -= 0.2;
  }
  if (!oz) {
    warnings.push("offer.noPositionNumber");
    c -= 0.1;
  }
  item.confidence = Math.max(0, Math.round(c * 100) / 100);
  return item;
}

/* ======================================================== to LV nodes */

export interface OfferToLvOptions {
  /** Title of the wrapping group; default "Angebot <supplier>". */
  groupTitle?: string;
  /** Max. group depth the target LV allows below the insertion point. Default 1. */
  maxDepth?: number;
  /** Origin source, e.g. "pdf" or "text". Default "text". */
  source?: string;
  file?: string;
}

export interface OfferNodes {
  /** Groups only: AVAPLAN does not allow positions on the top level. */
  nodes: GroupNode[];
  /** ImportOrigin per new position id (store in lv.wonga.origins). */
  origins: Record<Id, ImportOrigin>;
  offer: OfferRef;
}

/** Builds LV groups and positions from a parse result. Headings become groups up to maxDepth. */
export function offerToLvNodes(result: OfferParseResult, opts: OfferToLvOptions = {}): OfferNodes {
  const maxDepth = Math.max(1, opts.maxDepth ?? 1);
  const offer: OfferRef = { id: newId(), supplier: result.supplier, offerNo: result.offerNo, date: result.date, source: opts.source ?? "text", file: opts.file, currency: result.currency, net: result.totals.net };
  const origins: Record<Id, ImportOrigin> = {};
  const title = opts.groupTitle ?? `Angebot ${result.supplier ?? ""}${result.offerNo ? ` ${result.offerNo}` : ""}`.trim();
  const root = createGroup(title);
  const stack: { oz: string; g: GroupNode; depth: number }[] = [];

  const parentFor = (oz?: string): { g: GroupNode; depth: number } => {
    while (stack.length && !(oz && oz.startsWith(stack[stack.length - 1].oz + "."))) stack.pop();
    return stack.length ? stack[stack.length - 1] : { g: root, depth: 1 };
  };

  // A single heading that wraps the whole offer adds no information: skip it to save a group level.
  let items = result.items;
  const first = items[0];
  if (first?.isHeading && first.oz && items.slice(1).every((x) => x.oz?.startsWith(first.oz + "."))) items = items.slice(1);

  for (const it of items) {
    const parent = parentFor(it.oz);
    if (it.isHeading) {
      if (parent.depth < maxDepth) {
        const g = createGroup(it.shortText);
        parent.g.children.push(g);
        stack.push({ oz: it.oz!, g, depth: parent.depth + 1 });
      } else {
        // Too deep for the LV: no extra group, the items go into the current group.
        stack.push({ oz: it.oz!, g: parent.g, depth: parent.depth });
      }
      continue;
    }
    const p: PositionNode = createPosition({
      shortText: it.shortText,
      longText: it.longText ? it.longText.split("\n").map((l) => `<p>${escapeHtml(l)}</p>`).join("") : "",
      quantity: it.qty ?? "1",
      unit: it.unit ?? "",
      unitPrice: it.unitPrice ?? "0",
      kind: it.optional ? "contingent" : "normal",
    });
    parent.g.children.push(p);
    origins[p.id] = { source: offer.source!, file: opts.file, supplier: result.supplier, offerNo: result.offerNo, date: result.date, offerId: offer.id, unitPrice: it.unitPrice, confidence: it.confidence };
  }
  return { nodes: [root], origins, offer };
}

/**
 * Adds a parsed offer to an LV: as new top-level group, or inside group parentId.
 * Registers origins and the offer in lv.wonga (sidecar) and renumbers the LV.
 * Returns the new group.
 */
export function addOfferToLv(lv: Lv, result: OfferParseResult, opts: OfferToLvOptions & { parentId?: Id } = {}): GroupNode {
  const levels = lv.settings.ozMask.levels.length;
  let siblings: LvNode[] = lv.nodes;
  let parent: GroupNode | null = null;
  let depth = 0;
  if (opts.parentId) {
    const loc = locate(lv, opts.parentId);
    const g = loc ? loc.siblings[loc.index] : null;
    if (!g || g.type !== "group") throw new Error("error.groupNotFound");
    siblings = g.children;
    parent = g;
    depth = loc!.depth + 1;
  }
  if (levels > 0 && depth >= levels) throw new Error("error.noGroupLevelLeft");
  const built = offerToLvNodes(result, { ...opts, maxDepth: Math.max(1, levels - depth) });
  // Number only the new group and its content; existing OZs stay as they are.
  if (levels > 0) for (const g of built.nodes) g.oz = suggestOz(lv, parent, "group", depth);
  siblings.push(...built.nodes);
  lv.wonga ??= emptyLvExtras();
  Object.assign(lv.wonga.origins, built.origins);
  lv.wonga.offers.push(built.offer);
  if (levels > 0) for (const g of built.nodes) renumber(lv, { scopeId: g.id });
  return built.nodes[0];
}
