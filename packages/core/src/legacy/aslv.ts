/**
 * AVAPLAN 2017 LV format (.aslv): zlib-compressed UTF-8 XML (with BOM),
 * root <AVAPLANStudio T="LV">. See docs/AVAPLAN-FORMAT.md.
 *
 * Reading maps the known parameters into the Quote model and keeps every
 * original element. Writing starts from those elements, so data that Quote
 * does not understand yet (contract, billing, payments, unknown parameters)
 * survives a save unchanged.
 */
import { errorInfo, log, snippet } from "../log";
import { unzlibSync, zlibSync } from "fflate";
import { bidderSource, compute, D, round, type LvTotals } from "../calc";
import { createLv, defaultSettings, newId } from "../factory";
import type { Bidder, GroupNode, Lv, LvNode, PositionKind, PositionNode, TextNode } from "../model";
import { pad } from "../oz";
import { htmlToPlain } from "../text";
import { htmlToRtf, isRtf, rtfFontSize, rtfHeader, rtfToHtml, rtfToPlain } from "./rtf";
import { attr, child, children, cloneX, el, params, parseXml, serializeXml, setAttr, setParam, type XDoc, type XNode } from "./xml";

export const ASLV_KOSTENANSATZ_ID = "0";

/** Local timestamp as AVAPLAN writes it: 2026-11-26T11:14:35 */
export function avaNow(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Number format of AVAPLAN: dot as separator, no trailing zeros, no exponent. */
export function avaNum(v: string | number | undefined): string {
  if (v === undefined || v === "") return "0";
  return D(v).toFixed().replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

const CURRENCY_BY_SYMBOL: Record<string, { code: string; decimals: number }> = {
  "€": { code: "EUR", decimals: 2 },
  EUR: { code: "EUR", decimals: 2 },
  $: { code: "USD", decimals: 2 },
  "₩": { code: "KRW", decimals: 0 },
  CHF: { code: "CHF", decimals: 2 },
  "£": { code: "GBP", decimals: 2 },
};

const SYMBOL_BY_CODE: Record<string, string> = { EUR: "€", USD: "$", KRW: "₩", GBP: "£", CHF: "CHF" };

/**
 * Currency from an AVAPLAN symbol or an ISO code: "€" or "EUR" -> { code: "EUR", symbol: "€", decimals: 2 }.
 * Unknown values never throw: code = text, symbol = text, 2 decimals ("Eimer" -> Eimer).
 * null or undefined give "€". For typed free text use currencyFromText (keeps "GBP" as "GBP").
 */
export function avaCurrency(symbolOrCode: unknown): { code: string; symbol: string; decimals: number } {
  const v = symbolOrCode === null || symbolOrCode === undefined ? "€" : String(symbolOrCode).trim();
  const symbol = SYMBOL_BY_CODE[v.toUpperCase()] ?? v;
  const known = CURRENCY_BY_SYMBOL[symbol];
  return { code: known?.code ?? v, symbol, decimals: known?.decimals ?? 2 };
}

/* =================================================================== read */

export function isAslv(data: string | Uint8Array): boolean {
  if (typeof data === "string") return data.includes("<AVAPLANStudio");
  if (data[0] === 0x78 && (data[1] === 0x01 || data[1] === 0x5e || data[1] === 0x9c || data[1] === 0xda)) return true;
  const head = new TextDecoder().decode(data.slice(0, 200));
  return head.includes("<AVAPLANStudio");
}

export function aslvToXmlText(data: string | Uint8Array): string {
  if (typeof data === "string") return data;
  const raw = data[0] === 0x78 ? unzlibSync(data) : data;
  // ignoreBOM keeps the BOM in the text so that it is written back.
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
}

const plain = (v: string | undefined) => (v ? rtfToPlain(v).replace(/\n/g, " ").trim() : "");

function stripChildren(n: XNode): XNode {
  const c = cloneX(n);
  const list = child(c, "ItemList");
  if (list) {
    list.c = [];
    list.x = undefined;
  }
  return c;
}

function bieterParams(n: XNode, id: string): Map<string, string> | null {
  const b = children(child(n, "BieterList"), "Bieter").find((x) => attr(x, "BieterID") === id);
  return b ? params(b) : null;
}

function readAslvInner(data: string | Uint8Array): Lv {
  const doc = parseXml(aslvToXmlText(data));
  if (doc.root.t !== "AVAPLANStudio") throw new Error("error.unknownFormat");
  const lvX = child(doc.root, "LV");
  if (!lvX) throw new Error("error.unknownFormat");
  const lv = createLv();
  const s = lv.settings;

  // OZ mask: OZ1..OZ4 enabled levels, OZP position. OZL (Los) is kept in the legacy document.
  const mask = child(lvX, "OZMask");
  const levelCount = Number(attr(mask, "Count") ?? "0");
  s.ozMask.levels = [];
  for (let i = 1; i <= Math.min(levelCount, 4); i++) {
    const o = child(mask, `OZ${i}`);
    if (!o) break;
    s.ozMask.levels.push({ name: attr(o, "Name") ?? "", digits: Number(attr(o, "Count") ?? 2), step: Number(attr(o, "Step") ?? 1) });
  }
  const ozp = child(mask, "OZP");
  s.ozMask.positionDigits = Number(attr(ozp, "Count") ?? 4);
  s.ozMask.positionStep = Number(attr(ozp, "Step") ?? 10);

  const pa = child(lvX, "Preisanteile");
  const paCount = Number(child(pa, "Count")?.x ?? "0");
  s.priceShareNames = Array.from({ length: paCount }, (_, i) => child(pa, `PA${i + 1}`)?.x ?? "");
  if (s.priceShareNames.length === 0) s.priceShareNames = defaultSettings().priceShareNames;

  const p = params(lvX);
  lv.meta.lvName = plain(p.get("Text1"));
  lv.meta.projectName = plain(p.get("LVPrName"));
  lv.meta.projectDescription = plain(p.get("LVPrBez"));
  lv.meta.lvNumber = p.get("LVNr") ?? "";
  lv.meta.client = plain(p.get("LVAGAdr"));
  lv.meta.author = plain(p.get("LVErsteller"));
  if (p.has("LVMwSt")) s.vatRate = avaNum(p.get("LVMwSt"));
  // Free text as AVAPLAN stores it (also empty); read verbatim so an unchanged file is written back byte for byte.
  if (p.has("LVWaehrung")) {
    const sym = p.get("LVWaehrung") ?? "";
    const known = CURRENCY_BY_SYMBOL[sym] ?? CURRENCY_BY_SYMBOL[sym.toUpperCase()];
    s.currency = { code: known?.code ?? sym, symbol: sym, decimals: known?.decimals ?? 2 };
  }
  lv.createdAt = attr(lvX, "CreateDate") ?? lv.createdAt;
  lv.modifiedAt = attr(lvX, "ChangeDate") ?? lv.modifiedAt;

  // Bidders. BieterID 0 is the cost estimate (Kostenansatz-LV) = the LV prices.
  for (const b of children(child(lvX, "BieterList"), "Bieter")) {
    const id = attr(b, "BieterID") ?? "";
    if (id === ASLV_KOSTENANSATZ_ID) continue;
    lv.bidders.push({ id: `b${id}`, legacyId: id, name: params(b).get("Name") ?? `Bieter ${id}`, prices: {}, discounts: {} });
  }

  const levels = s.ozMask.levels;
  const readItems = (list: XNode | undefined, prefix: string[], depth: number): LvNode[] => {
    const out: LvNode[] = [];
    for (const x of list?.c ?? []) {
      const xp = params(x);
      const rel = Number(xp.get("OZ") ?? "0");
      if (x.t === "Folder") {
        const digits = levels[depth]?.digits ?? 2;
        const seg = pad(rel, digits);
        const g: GroupNode = {
          type: "group",
          id: newId(),
          oz: [...prefix, seg].join("."),
          title: plain(xp.get("Text1")),
          children: [],
          bookmark: xp.get("Bookmark") === "1",
          legacy: stripChildren(x),
        };
        g.children = readItems(child(x, "ItemList"), [...prefix, seg], depth + 1);
        out.push(g);
      } else if (x.t === "Point") {
        const b0 = bieterParams(x, ASLV_KOSTENANSATZ_ID);
        const ev = xp.get("EV") ?? "0";
        const kind: PositionKind = ev !== "0" ? "contingent" : "normal";
        const pos: PositionNode = {
          type: "position",
          id: newId(),
          oz: [...prefix, pad(rel, s.ozMask.positionDigits)].join("."),
          kind,
          shortText: plain(xp.get("Text1")),
          longText: xp.get("Text2") ? rtfToHtml(xp.get("Text2")!) : "",
          quantity: avaNum(b0?.get("ME")),
          unit: xp.get("EH") ?? "",
          unitPrice: avaNum(b0?.get("EP")),
          priceShares: null,
          note: xp.get("Notiz") ? rtfToPlain(xp.get("Notiz")!) : "",
          bookmark: xp.get("Bookmark") === "1",
          surcharged: false,
          freeQuantity: xp.get("FM") === "1",
          omitted: false,
          legacy: stripChildren(x),
        };
        for (const bd of lv.bidders) {
          const bp = bieterParams(x, bd.legacyId!);
          if (bp && (bp.has("EP") || bp.has("ME"))) bd.prices[pos.id] = { unitPrice: bp.has("EP") ? avaNum(bp.get("EP")) : undefined, quantity: bp.has("ME") ? avaNum(bp.get("ME")) : undefined };
        }
        out.push(pos);
      } else {
        // Unknown item type (e.g. texts not yet analysed): keep it verbatim.
        const t: TextNode = { type: "text", id: newId(), textKind: "hint", title: plain(xp.get("Text1")) || `[${x.t}]`, longText: xp.get("Text2") ? rtfToHtml(xp.get("Text2")!) : "", bookmark: false, legacy: cloneX(x) };
        out.push(t);
      }
    }
    return out;
  };
  lv.nodes = readItems(child(lvX, "ItemList"), [], 0);

  // Keep the document without the item tree; items live in the nodes.
  const legacyDoc: XDoc = { prolog: doc.prolog, epilog: doc.epilog, root: cloneX(doc.root) };
  const list = child(child(legacyDoc.root, "LV"), "ItemList");
  if (list) list.c = [];
  lv.legacy = { doc: legacyDoc };
  return lv;
}

/* ================================================================== write */

/** Problems that prevent a faithful AVAPLAN file. Shown to the user before saving. */
/**
 * Features the .aslv format (AVAPLAN 2017) cannot store yet. Quote files must
 * stay fully compatible, so the UI greys these out. Set one to true once the
 * writer supports it, and the UI offers it again.
 */
export const ASLV_FEATURES = {
  newTexts: false,
  alternatives: false,
  surcharge: false,
  priceShares: false,
  discount: false,
  omitted: false,
} as const;
export type AslvFeature = keyof typeof ASLV_FEATURES;

export function formatSupports(feature: AslvFeature): boolean {
  return ASLV_FEATURES[feature];
}

/**
 * Removes content the format cannot store (see ASLV_FEATURES), in place.
 * Returns the i18n keys of the removed kinds, empty when nothing changed.
 */
export function normalizeForAslv(lv: Lv): string[] {
  const hit = new Set<string>();
  const walk = (ns: LvNode[]): LvNode[] =>
    ns.filter((n) => {
      if (n.type === "text") {
        if (!n.legacy && !ASLV_FEATURES.newTexts) { hit.add("aslv.textsNotSupported"); return false; }
        return true;
      }
      if (n.type === "group") n.children = walk(n.children);
      if (!ASLV_FEATURES.discount && n.discount) { delete n.discount; hit.add("aslv.discountNotSupported"); }
      if (n.type === "position") {
        if (!ASLV_FEATURES.alternatives && (n.kind === "base" || n.kind === "alternative")) {
          n.kind = "normal"; n.alternativeTo = undefined; hit.add("aslv.alternativesNotSupported");
        }
        if (!ASLV_FEATURES.surcharge && (n.kind === "surcharge" || n.surcharged)) {
          if (n.kind === "surcharge") n.kind = "normal";
          n.surcharged = false; n.surchargePercent = undefined; hit.add("aslv.surchargeNotSupported");
        }
        if (!ASLV_FEATURES.priceShares && n.priceShares) { n.priceShares = null; hit.add("aslv.priceSharesNotSupported"); }
        if (!ASLV_FEATURES.omitted && n.omitted) { n.omitted = false; hit.add("aslv.omittedNotSupported"); }
      }
      return true;
    });
  lv.nodes = walk(lv.nodes);
  if (!ASLV_FEATURES.discount && (lv.discount || lv.skontoPercent)) {
    lv.discount = undefined; lv.skontoPercent = undefined; hit.add("aslv.discountNotSupported");
  }
  return [...hit];
}

export function aslvCompatIssues(lv: Lv): string[] {
  const issues = new Set<string>();
  const walk = (ns: LvNode[]) => {
    for (const n of ns) {
      if (n.type === "group") walk(n.children);
      else if (n.type === "text" && !n.legacy) issues.add("aslv.textsNotSupported");
      else if (n.type === "position") {
        if (n.kind === "base" || n.kind === "alternative") issues.add("aslv.alternativesNotSupported");
        if (n.kind === "surcharge" || n.surcharged) issues.add("aslv.surchargeNotSupported");
        if (n.priceShares) issues.add("aslv.priceSharesNotSupported");
        if (n.discount) issues.add("aslv.discountNotSupported");
        if (n.omitted) issues.add("aslv.omittedNotSupported");
      }
      if ((n.type === "group" || n.type === "position") && n.discount) issues.add("aslv.discountNotSupported");
    }
  };
  walk(lv.nodes);
  if (lv.discount || lv.skontoPercent) issues.add("aslv.discountNotSupported");
  return [...issues];
}

/** Creation date AVAPLAN 2017 writes for the built-in bidder "Kostenansatz LV". */
const KOSTENANSATZ_CREATED = "2007-03-27T18:01:45";

/**
 * Empty LV in the exact structure AVAPLAN 2017 writes (taken from a real file):
 * element order, attributes and the order of the LV parameters. The writer then
 * only replaces values, so the parameters keep this order.
 */
function templateDoc(): XDoc {
  const now = avaNow();
  const d = (): [string, string][] => [["CreateDate", now], ["ChangeDate", now]];
  const P = (n: string, v: string) => el("Parameter", [["Name", n], ["Value", v]]);
  const order = (id: string) => el("Order", [...d(), ["OrderID", id], ["Mirrored", "true"]], [el("ParameterList")]);
  const hold = (type: string, text: string) => el("Hold", d(), [el("ParameterList", [], [P("Text1", text), P("HoldType", type), P("HoldBrutto", "True")])]);
  const lvX = el("LV", [...d(), ["ID", "1"], ["APS-Version", "6.6.4.2443"], ["Data-Version", ""]], [
    el("GRGen", [["ID", "0"]]),
    el("ABEGen", [["ID", "0"]]),
    el("TEGen", [["ID", "0"]]),
    el("Preisanteile", [], [el("Count", [], [], "0"), ...[1, 2, 3, 4, 5, 6].map((i) => el(`PA${i}`, [], [], ""))]),
    el("OZMask", [["Count", "0"]], [
      el("OZL", [["Name", ""], ["Count", "1"], ["Step", "1"], ["Enabled", "true"]]),
      ...[1, 2, 3, 4].map((i) => el(`OZ${i}`, [["Name", ""], ["Count", "2"], ["Step", "1"], ["Enabled", "false"]])),
      el("OZP", [["Name", ""], ["Count", "4"], ["Step", "10"], ["Enabled", "true"]]),
    ]),
    el("BieterList", [], [
      el("Bieter", [["CreateDate", KOSTENANSATZ_CREATED], ["ChangeDate", now], ["BieterID", "0"], ["Mirrored", "false"]], [
        el("ParameterList", [], [P("Name", "Kostenansatz LV")]),
        el("CTR", d(), [el("ParameterList"), el("Address", d(), [el("ParameterList", [], [P("Name1", "Kostenansatz LV")])])]),
      ]),
    ]),
    el("ParameterList", [], [
      P("MELinked", ""),
      P("Bookmark", "0"),
      P("LVWaehrung", "€"),
      P("LVMwSt", "19"),
      P("Text1", ""),
      P("LVNr", "0000"),
      P("LVPrBez", ""),
      P("LVAGAdr", ""),
      P("LVErsteller", ""),
      P("LVPrName", ""),
      P("LVOrderBidderID", "-1"),
      P("KGRTyp", "din276-08"),
    ]),
    el("ItemList"),
    el("Billing", d(), [el("BillList")]),
    el("Ordering", d(), [el("OrderList", [], [order("0"), order("2147483647")])]),
    el("Contract", d(), [
      el("ParameterList"),
      el("CTR", d(), [el("ParameterList"), el("Address", d(), [el("ParameterList")])]),
      el("HoldList", [], [hold("htCO", "Vertragserfüllung (Sicherheit)"), hold("htWY", "Gewährleistung (Mängelansprüche)")]),
    ]),
    el("Paying", d(), [el("PayList")]),
    el("Summary", d(), [el("ParameterList")]),
  ]);
  return { prolog: '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n', root: el("AVAPLANStudio", [["V", "V1.0"], ["T", "LV"]], [lvX]), epilog: "\r\n" };
}

function builtinItem(tag: "Folder" | "Point"): XNode {
  const now = avaNow();
  const bieter = el("BieterList", [], [el("Bieter", [["CreateDate", now], ["ChangeDate", now], ["BieterID", "0"], ["Mirrored", "false"]], [el("ParameterList")])]);
  if (tag === "Folder")
    return el("Folder", [["CreateDate", now], ["ChangeDate", now], ["ID", "0"]], [bieter, el("ParameterList", [], [el("Parameter", [["Name", "Bookmark"], ["Value", "0"]]), el("Parameter", [["Name", "Text1"], ["Value", ""]]), el("Parameter", [["Name", "OZ"], ["Value", "1"]]), el("Parameter", [["Name", "MELinked"], ["Value", ""]])]), el("ItemList")]);
  return el("Point", [["CreateDate", now], ["ChangeDate", now], ["ID", "0"]], [
    el("ParameterList", [], [el("Parameter", [["Name", "MELinked"], ["Value", ""]]), el("Parameter", [["Name", "EH"], ["Value", ""]]), el("Parameter", [["Name", "Text1"], ["Value", ""]]), el("Parameter", [["Name", "PRTLV_DKT"], ["Value", "0"]]), el("Parameter", [["Name", "OZ"], ["Value", "1"]]), el("Parameter", [["Name", "FM"], ["Value", "0"]])]),
    bieter,
    el("ItemList"),
  ]);
}

/** Template for a new item, cloned from an existing element of the same type so it follows the file's conventions. */
function makeTemplate(lv: Lv, tag: "Folder" | "Point"): XNode {
  let found: XNode | undefined;
  const walk = (ns: LvNode[]) => {
    for (const n of ns) {
      if (found) return;
      if (n.legacy?.t === tag) found = n.legacy;
      if (n.type === "group") walk(n.children);
    }
  };
  walk(lv.nodes);
  const base = cloneX(found ?? builtinItem(tag));
  const now = avaNow();
  setAttr(base, "CreateDate", now);
  setAttr(base, "ChangeDate", now);
  // Reset item-specific parameters.
  for (const name of ["Text1", "Text2", "Notiz", "EV"]) setParam(base, name, undefined);
  for (const sub of [base, ...children(child(base, "BieterList"), "Bieter"), ...children(base, "Order")]) {
    setAttr(sub, "CreateDate", now);
    setAttr(sub, "ChangeDate", now);
  }
  // Only the cost estimate bidder; others are added per LV bidder below.
  const bl = child(base, "BieterList");
  if (bl) bl.c = bl.c.filter((b) => attr(b, "BieterID") === "0").map((b) => ({ ...b, c: [el("ParameterList")] }));
  const list = child(base, "ItemList");
  if (list) list.c = [];
  return base;
}

function maxId(lv: Lv): number {
  let m = 1;
  const walk = (ns: LvNode[]) => {
    for (const n of ns) {
      const id = Number(attr(n.legacy, "ID") ?? "0");
      if (id > m) m = id;
      if (n.type === "group") walk(n.children);
    }
  };
  walk(lv.nodes);
  return m;
}

/** Text parameter: keep the original value (RTF or plain) if the meaning did not change. */
function textValue(original: string | undefined, plainNew: string): string {
  if (original !== undefined && plain(original) === plainNew.replace(/\n/g, " ").trim()) return original;
  return plainNew;
}

function longTextValue(original: string | undefined, html: string): string | undefined {
  if (!html || !htmlToPlain(html).trim()) return original !== undefined && !rtfToPlain(original).trim() ? original : undefined;
  if (original !== undefined && isRtf(original) && rtfToHtml(original) === html) return original;
  const header = original && isRtf(original) ? rtfHeader(original) ?? undefined : undefined;
  const fs = original && isRtf(original) ? rtfFontSize(original) ?? 20 : 20;
  return htmlToRtf(html, { header, fs });
}

function setBieter(item: XNode, id: string, values: [string, string | undefined][], template?: XNode): boolean {
  let bl = child(item, "BieterList");
  if (!bl) {
    bl = el("BieterList");
    item.c.unshift(bl);
  }
  let b = bl.c.find((x) => attr(x, "BieterID") === id);
  let changed = false;
  if (!b) {
    if (values.every(([, v]) => v === "0" || v === undefined)) return false;
    const now = avaNow();
    b = template ? cloneX(template) : el("Bieter", [["CreateDate", now], ["ChangeDate", now], ["BieterID", id], ["Mirrored", "false"]], [el("ParameterList")]);
    setAttr(b, "BieterID", id);
    setAttr(b, "CreateDate", now);
    setAttr(b, "ChangeDate", now);
    bl.c.push(b);
    changed = true;
  }
  const existing = params(b);
  for (const [k, v] of values) {
    // AVAPLAN omits zero values it never stored; do not add them.
    if (!existing.has(k) && (v === "0" || v === undefined)) continue;
    // Keep AVAPLAN's own number spelling ("20.000", "13.80") when the value is equal.
    const old = existing.get(k);
    if (old !== undefined && v !== undefined && /^-?\d+(\.\d+)?$/.test(old) && /^-?\d+(\.\d+)?$/.test(v) && D(old).eq(D(v))) continue;
    changed = setParam(b, k, v) || changed;
  }
  return changed;
}

export function writeAslv(lv: Lv): Uint8Array {
  return zlibSync(new TextEncoder().encode(writeAslvXml(lv)), { level: 6 });
}

export function writeAslvXml(lv: Lv): string {
  const doc: XDoc = lv.legacy ? { ...lv.legacy.doc, root: cloneX(lv.legacy.doc.root) } : templateDoc();
  const lvX = child(doc.root, "LV")!;
  const now = avaNow();
  const s = lv.settings;
  let lvChanged = false;

  // OZ mask
  const mask = child(lvX, "OZMask")!;
  const setA = (n: XNode | undefined, k: string, v: string) => {
    if (n && attr(n, k) !== v) {
      setAttr(n, k, v);
      lvChanged = true;
    }
  };
  setA(mask, "Count", String(s.ozMask.levels.length));
  for (let i = 1; i <= 4; i++) {
    const o = child(mask, `OZ${i}`);
    const l = s.ozMask.levels[i - 1];
    if (!o) continue;
    setA(o, "Enabled", l ? "true" : "false");
    if (l) {
      setA(o, "Name", l.name);
      setA(o, "Count", String(l.digits));
      setA(o, "Step", String(l.step));
    }
  }
  setA(child(mask, "OZP"), "Count", String(s.ozMask.positionDigits));
  setA(child(mask, "OZP"), "Step", String(s.ozMask.positionStep));

  const pa = child(lvX, "Preisanteile");
  if (pa) {
    const cnt = child(pa, "Count");
    if (cnt && cnt.x !== String(s.priceShareNames.length)) {
      cnt.x = String(s.priceShareNames.length);
      lvChanged = true;
    }
    for (let i = 1; i <= 6; i++) {
      const e = child(pa, `PA${i}`);
      const v = s.priceShareNames[i - 1] ?? "";
      if (e && e.x !== v) {
        e.x = v;
        lvChanged = true;
      }
    }
  }

  const op = params(lvX);
  const setP = (k: string, v: string | undefined) => {
    lvChanged = setParam(lvX, k, v) || lvChanged;
  };
  setP("Text1", textValue(op.get("Text1"), lv.meta.lvName));
  if (lv.meta.projectName || op.has("LVPrName")) setP("LVPrName", textValue(op.get("LVPrName"), lv.meta.projectName));
  if (lv.meta.projectDescription || op.has("LVPrBez")) setP("LVPrBez", textValue(op.get("LVPrBez"), lv.meta.projectDescription ?? ""));
  if (lv.meta.lvNumber || op.has("LVNr")) setP("LVNr", lv.meta.lvNumber);
  if (lv.meta.client || op.has("LVAGAdr")) setP("LVAGAdr", textValue(op.get("LVAGAdr"), lv.meta.client));
  if (lv.meta.author || op.has("LVErsteller")) setP("LVErsteller", textValue(op.get("LVErsteller"), lv.meta.author));
  setP("LVMwSt", avaNum(s.vatRate));
  setP("LVWaehrung", s.currency.symbol ?? "");

  // Totals per bidder.
  const totals = compute(lv);
  const bidderTotals = new Map<Bidder, LvTotals>(lv.bidders.map((b) => [b, compute(lv, bidderSource(lv, b))]));
  const cur = s.currency.decimals;

  // LV level bidder list.
  const lvBl = child(lvX, "BieterList")!;
  const lvB0 = lvBl.c.find((b) => attr(b, "BieterID") === "0");
  const lvSums = (t: LvTotals): [string, string][] => [
    ["GBBrutto", avaNum(t.gross.toString())],
    ["GBMwSt", avaNum(t.vat.toString())],
    ["GBoA", avaNum(t.subtotal.toString())],
    ["GB", avaNum(t.net.toString())],
  ];
  lvChanged = setBieter(lvX, "0", lvSums(totals)) || lvChanged;
  let nextBidderId = Math.max(0, ...lvBl.c.map((b) => Number(attr(b, "BieterID") ?? 0))) + 1;
  for (const b of lv.bidders) {
    if (!b.legacyId) b.legacyId = String(nextBidderId++);
    const prev = lvBl.c.find((x) => attr(x, "BieterID") === b.legacyId);
    const prevName = prev ? params(prev).get("Name") : undefined;
    lvChanged = setBieter(lvX, b.legacyId, [["Name", b.name], ...lvSums(bidderTotals.get(b)!)], lvB0) || lvChanged;
    // AVAPLAN shows the bidder address (CTR/Address Name1); keep it in step with the name.
    const bx = lvBl.c.find((x) => attr(x, "BieterID") === b.legacyId);
    const addr = child(child(bx, "CTR"), "Address");
    if (addr && (!prev || params(addr).get("Name1") === prevName) && params(addr).get("Name1") !== b.name) lvChanged = setParam(addr, "Name1", b.name) || lvChanged;
  }
  // Remove bidders that were deleted in Quote.
  const keep = new Set(["0", ...lv.bidders.map((b) => b.legacyId!)]);
  const before = lvBl.c.length;
  lvBl.c = lvBl.c.filter((b) => keep.has(attr(b, "BieterID") ?? ""));
  if (lvBl.c.length !== before) lvChanged = true;

  // Items
  let nextId = maxId(lv) + 1;
  const writeItems = (nodes: LvNode[]): XNode[] => {
    const out: XNode[] = [];
    for (const n of nodes) {
      if (n.type === "text") {
        if (n.legacy) out.push(cloneX(n.legacy));
        continue; // new texts cannot be written yet (see aslvCompatIssues)
      }
      const tag = n.type === "group" ? "Folder" : "Point";
      const isNew = !n.legacy;
      const x = n.legacy ? cloneX(n.legacy) : makeTemplate(lv, tag);
      if (isNew) {
        setAttr(x, "ID", String(nextId++));
        lvChanged = true;
      }
      const xp = params(x);
      let changed = false;
      const sp = (k: string, v: string | undefined) => {
        changed = setParam(x, k, v) || changed;
      };
      const rel = String(Number(n.oz.split(".").pop() ?? "0") || 0);
      sp("OZ", rel);
      if (xp.has("Bookmark") || n.bookmark) sp("Bookmark", n.bookmark ? "1" : "0");
      const t = totals.nodes.get(n.id);

      if (n.type === "group") {
        sp("Text1", textValue(xp.get("Text1"), n.title));
        changed = setBieter(x, "0", [["GBoA", avaNum(t?.amount?.toString())], ["GB", avaNum(t?.net?.toString())]]) || changed;
        for (const b of lv.bidders) {
          const bt = bidderTotals.get(b)!.nodes.get(n.id);
          changed = setBieter(x, b.legacyId!, [["GBoA", avaNum(bt?.amount?.toString())], ["GB", avaNum(bt?.net?.toString())]]) || changed;
        }
        const list = child(x, "ItemList") ?? (() => {
          const l = el("ItemList");
          x.c.push(l);
          return l;
        })();
        list.c = writeItems(n.children);
      } else {
        if (n.unit || xp.has("EH")) sp("EH", n.unit);
        sp("Text1", textValue(xp.get("Text1"), n.shortText));
        sp("Text2", longTextValue(xp.get("Text2"), n.longText));
        if (n.note || xp.has("Notiz")) sp("Notiz", n.note ? (xp.get("Notiz") && rtfToPlain(xp.get("Notiz")!) === n.note ? xp.get("Notiz") : htmlToRtf(n.note.split("\n").map((l) => `<p>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`).join(""))) : undefined);
        if (n.freeQuantity || xp.has("FM")) sp("FM", n.freeQuantity ? "1" : "0");
        const contingent = n.kind === "contingent" || n.kind === "contingentWithTotal";
        const oldEv = xp.get("EV");
        if (contingent) sp("EV", oldEv && oldEv !== "0" ? oldEv : "1");
        else if (oldEv !== undefined) sp("EV", "0");
        // KGR (DIN 276) is not part of the Quote model; the legacy element keeps it unchanged.
        const qty = D(n.quantity);
        const amount = round(qty.mul(D(n.unitPrice)), cur);
        changed = setBieter(x, "0", [["ME", avaNum(n.quantity)], ["EP", avaNum(n.unitPrice)], ["GBoA", avaNum(amount.toString())], ["GB", avaNum((t?.net ?? amount).toString())]]) || changed;
        for (const b of lv.bidders) {
          const pr = b.prices[n.id];
          if (!pr) continue;
          const q = pr.quantity ?? n.quantity;
          const ba = round(D(q).mul(D(pr.unitPrice ?? "0")), cur);
          changed = setBieter(x, b.legacyId!, [["ME", avaNum(q)], ["EP", pr.unitPrice === undefined ? undefined : avaNum(pr.unitPrice)], ["GBoA", avaNum(ba.toString())], ["GB", avaNum(ba.toString())]]) || changed;
        }
      }
      // Drop bidder entries of deleted bidders.
      const bl = child(x, "BieterList");
      if (bl) {
        const n0 = bl.c.length;
        bl.c = bl.c.filter((b) => keep.has(attr(b, "BieterID") ?? ""));
        if (bl.c.length !== n0) changed = true;
      }
      if (changed && !isNew) setAttr(x, "ChangeDate", now);
      if (changed) lvChanged = true;
      out.push(x);
    }
    return out;
  };
  const items = child(lvX, "ItemList")!;
  items.c = writeItems(lv.nodes);
  items.x = undefined;

  if (lvChanged) setAttr(lvX, "ChangeDate", now);
  return serializeXml(doc);
}

export function newLvFromScratch(): Lv {
  return createLv();
}

/** AVAPLAN-LV lesen; errors are logged with file name and an excerpt. */
export function readAslv(data: string | Uint8Array, file?: string): Lv {
  try {
    return readAslvInner(data);
  } catch (err) {
    log.error("aslv", "AVAPLAN-LV lesen fehlgeschlagen", { file, bytes: data.length, excerpt: typeof data === "string" ? snippet(data) : undefined, ...errorInfo(err) });
    throw err;
  }
}
