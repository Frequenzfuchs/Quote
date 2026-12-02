/**
 * Sidecar files "X.aslv_quote" and "P.asproj_quote".
 *
 * The AVAPLAN 2017 files stay untouched by quote-only data. Everything the
 * format cannot store (markups, offer origins, budget export settings) lives
 * in a JSON file next to it: same folder, full file name plus "_quote".
 *
 * LV nodes are linked by the AVAPLAN item ID (attribute ID of Folder/Point),
 * which stays stable across saves. New nodes without an AVAPLAN ID yet are
 * linked by OZ. Every entry stores both, so a match works after the first
 * save as well. Entries without a match are kept as orphans.
 */
import { errorInfo, log, snippet } from "./log";
import type { Project } from "./legacy/asproj";
import { attr } from "./legacy/xml";
import type { BudgetSettings, Dec, Id, ImportOrigin, Lv, LvExtras, LvNode, OfferRef, PriceBasis } from "./model";
import { walk } from "./tree";

export const SIDECAR_FORMAT = "quote-sidecar";
export const SIDECAR_VERSION = 1;
export const SIDECAR_SUFFIX = "_quote";
/** Formats and suffixes of the predecessor "wonga"; still read, never written. */
export const LEGACY_SIDECAR_FORMATS = ["wonga-sidecar"];
export const LEGACY_SIDECAR_SUFFIXES = ["_wonga"];

/** "C:\\p\\T_L.aslv" -> "C:\\p\\T_L.aslv_quote" */
export function sidecarName(path: string): string {
  return path + SIDECAR_SUFFIX;
}

/** Older sidecar names to try when no "_quote" file exists: ["...T_L.aslv_wonga"]. */
export function legacySidecarNames(path: string): string[] {
  return LEGACY_SIDECAR_SUFFIXES.map((x) => path + x);
}

export function isSidecarName(path: string): boolean {
  return path.endsWith(SIDECAR_SUFFIX) || LEGACY_SIDECAR_SUFFIXES.some((x) => path.endsWith(x));
}

/* ============================================================== file types */

export interface SidecarNodeEntry {
  /** AVAPLAN item ID (Folder/Point attribute ID). */
  id?: string;
  /** OZ at the time of saving; fallback link. */
  oz?: string;
  type?: "group" | "position";
  markup?: Dec;
  /** Fixed client unit price (position without purchase price). */
  clientUnitPrice?: Dec;
  origin?: ImportOrigin;
  remark?: string;
}

export interface LvSidecarFile {
  format: typeof SIDECAR_FORMAT;
  version: number;
  kind: "lv";
  markup?: Dec;
  /** Bidder referenced by its AVAPLAN BieterID. */
  priceBasis?: { type: "cost" } | { type: "bidder"; bieterId: string } | { type: "offer"; offerId?: string };
  offers?: OfferRef[];
  budget?: Omit<BudgetSettings, "remarks">;
  nodes?: SidecarNodeEntry[];
  [key: string]: unknown;
}

export interface ForeignCurrency {
  code: string;
  symbol?: string;
  /** 1 unit of the LV currency = rate units of this currency. */
  rate: Dec;
}

export interface ProjectBudgetSettings {
  layout?: "international" | "local";
  language?: "en" | "de";
  client?: string;
  creator?: string;
  estimateNo?: string;
  foreignCurrency?: ForeignCurrency;
  notIncluded?: string[];
  footer?: string;
  /** Local layout: add the Gate sheet. */
  includeGate?: boolean;
  /** VAT in percent for the export; default project VAT. */
  vatRate?: Dec;
  /** ISO code of the export currency; default LV currency. */
  currencyCode?: string;
}

export interface ProjectLvExtras {
  /** false = leave this LV out of the budget export. */
  include?: boolean;
}

export interface ProjectExtras {
  /** Project default markup in percent. */
  markup?: Dec;
  budget: ProjectBudgetSettings;
  /** Per LV file name. */
  lvs: Record<string, ProjectLvExtras>;
  extra: Record<string, unknown>;
}

export interface ProjectSidecarFile {
  format: typeof SIDECAR_FORMAT;
  version: number;
  kind: "project";
  markup?: Dec;
  budget?: ProjectBudgetSettings;
  lvs?: Record<string, ProjectLvExtras>;
  [key: string]: unknown;
}

export type SidecarFile = LvSidecarFile | ProjectSidecarFile;

/* ================================================================ read/write */

export function emptyLvExtras(): LvExtras {
  return { nodeMarkups: {}, fixedClientPrices: {}, origins: {}, offers: [], budget: {}, orphans: [], extra: {} };
}

export function emptyProjectExtras(): ProjectExtras {
  return { budget: {}, lvs: {}, extra: {} };
}

/** Parses a sidecar. Returns null for empty, broken or foreign content (caller uses defaults). */
export function readSidecar(text: string | Uint8Array | null | undefined): SidecarFile | null {
  if (text === null || text === undefined) return null;
  const s = (typeof text === "string" ? text : new TextDecoder().decode(text)).replace(/^\uFEFF/, "");
  if (!s.trim()) return null;
  try {
    const j = JSON.parse(s) as SidecarFile;
    if (!j || typeof j !== "object" || (j.format !== SIDECAR_FORMAT && !LEGACY_SIDECAR_FORMATS.includes(j.format as string))) {
      log.warn("sidecar", "Begleitdatei hat ein fremdes Format und wird ignoriert", { excerpt: snippet(s) });
      return null;
    }
    j.format = SIDECAR_FORMAT;
    if (j.kind !== "lv" && j.kind !== "project") (j as { kind: string }).kind = "lv";
    return j;
  } catch (err) {
    log.warn("sidecar", "Begleitdatei nicht lesbar, wird ignoriert", { excerpt: snippet(s), ...errorInfo(err) });
    return null;
  }
}

/** Serializes a sidecar as indented UTF-8 JSON. */
export function writeSidecar(sc: SidecarFile): string {
  return JSON.stringify({ ...sc, format: SIDECAR_FORMAT, version: SIDECAR_VERSION }, null, 2) + "\n";
}

/* ======================================================================= LV */

const LV_KEYS = new Set(["format", "version", "kind", "markup", "priceBasis", "offers", "budget", "nodes"]);
const PROJECT_KEYS = new Set(["format", "version", "kind", "markup", "budget", "lvs"]);

function legacyId(n: LvNode): string | undefined {
  return attr(n.legacy, "ID");
}

/** Copies the sidecar data into lv.quote (internal node ids). Without sidecar lv.quote gets defaults. */
export function applySidecar(lv: Lv, sc: SidecarFile | null): Lv {
  const ex = emptyLvExtras();
  lv.quote = ex;
  if (!sc || sc.kind !== "lv") return lv;
  for (const [k, v] of Object.entries(sc)) if (!LV_KEYS.has(k)) ex.extra[k] = v;
  if (sc.markup !== undefined) ex.markup = String(sc.markup);
  ex.offers = Array.isArray(sc.offers) ? sc.offers : [];
  ex.budget = { ...(sc.budget ?? {}) };
  const pb = sc.priceBasis;
  if (pb?.type === "cost") ex.priceBasis = { type: "cost" };
  else if (pb?.type === "offer") ex.priceBasis = { type: "offer", offerId: pb.offerId };
  else if (pb?.type === "bidder") {
    const b = lv.bidders.find((x) => x.legacyId === pb.bieterId);
    if (b) ex.priceBasis = { type: "bidder", bidderId: b.id };
  }

  const byId = new Map<string, LvNode>();
  const byOz = new Map<string, LvNode>();
  walk(lv.nodes, (n) => {
    if (n.type === "text") return;
    const id = legacyId(n);
    if (id) byId.set(id, n);
    if (n.oz && !byOz.has(n.oz)) byOz.set(n.oz, n);
  });
  const used = new Set<Id>();
  for (const e of Array.isArray(sc.nodes) ? sc.nodes : []) {
    let n = e.id ? byId.get(e.id) : undefined;
    // OZ fallback only for entries without a matching ID, and only if the node type fits.
    if (!n && e.oz) {
      const c = byOz.get(e.oz);
      if (c && !used.has(c.id) && (!e.type || e.type === c.type) && (!e.id || !legacyId(c))) n = c;
    }
    if (!n) {
      ex.orphans.push(e);
      continue;
    }
    used.add(n.id);
    if (e.markup !== undefined && e.markup !== "") ex.nodeMarkups[n.id] = String(e.markup);
    if (e.clientUnitPrice !== undefined && e.clientUnitPrice !== "" && n.type === "position") (ex.fixedClientPrices ??= {})[n.id] = String(e.clientUnitPrice);
    if (e.origin) ex.origins[n.id] = e.origin;
    if (e.remark) (ex.budget.remarks ??= {})[n.id] = e.remark;
  }
  return lv;
}

/** Builds the sidecar content from lv.quote. */
export function extractSidecar(lv: Lv): LvSidecarFile {
  const ex = lv.quote ?? emptyLvExtras();
  const out: LvSidecarFile = { ...ex.extra, format: SIDECAR_FORMAT, version: SIDECAR_VERSION, kind: "lv" };
  if (ex.markup !== undefined && ex.markup !== "") out.markup = ex.markup;
  const pb: PriceBasis | undefined = ex.priceBasis;
  if (pb?.type === "cost") out.priceBasis = { type: "cost" };
  else if (pb?.type === "offer") out.priceBasis = pb.offerId ? { type: "offer", offerId: pb.offerId } : { type: "offer" };
  else if (pb?.type === "bidder") {
    const b = lv.bidders.find((x) => x.id === pb.bidderId);
    if (b?.legacyId) out.priceBasis = { type: "bidder", bieterId: b.legacyId };
  }
  if (ex.offers.length) out.offers = ex.offers;
  const { remarks, ...budget } = ex.budget;
  if (Object.keys(budget).length) out.budget = budget;
  const nodes: SidecarNodeEntry[] = [];
  walk(lv.nodes, (n) => {
    if (n.type === "text") return;
    const markup = ex.nodeMarkups[n.id];
    const fixed = ex.fixedClientPrices?.[n.id];
    const origin = ex.origins[n.id];
    const remark = remarks?.[n.id];
    if (markup === undefined && (fixed === undefined || fixed === "") && !origin && !remark) return;
    const e: SidecarNodeEntry = { type: n.type };
    const id = legacyId(n);
    if (id) e.id = id;
    if (n.oz) e.oz = n.oz;
    if (markup !== undefined && markup !== "") e.markup = markup;
    if (fixed !== undefined && fixed !== "") e.clientUnitPrice = fixed;
    if (origin) e.origin = origin;
    if (remark) e.remark = remark;
    nodes.push(e);
  });
  nodes.push(...(ex.orphans as SidecarNodeEntry[]));
  if (nodes.length) out.nodes = nodes;
  return out;
}

/** True when the LV carries quote-only data that needs a sidecar file. */
export function lvNeedsSidecar(lv: Lv): boolean {
  const sc = extractSidecar(lv);
  return Object.keys(sc).some((k) => !["format", "version", "kind"].includes(k));
}

/** Text of the LV sidecar, or null when nothing needs saving. */
export function lvSidecarText(lv: Lv): string | null {
  return lvNeedsSidecar(lv) ? writeSidecar(extractSidecar(lv)) : null;
}

/* ================================================================== project */

export function applyProjectSidecar(project: Project, sc: SidecarFile | null): Project {
  const ex = emptyProjectExtras();
  project.quote = ex;
  if (!sc || sc.kind !== "project") return project;
  for (const [k, v] of Object.entries(sc)) if (!PROJECT_KEYS.has(k)) ex.extra[k] = v;
  if (sc.markup !== undefined) ex.markup = String(sc.markup);
  ex.budget = { ...(sc.budget ?? {}) };
  ex.lvs = { ...(sc.lvs ?? {}) };
  return project;
}

export function extractProjectSidecar(project: Project): ProjectSidecarFile {
  const ex = project.quote ?? emptyProjectExtras();
  const out: ProjectSidecarFile = { ...ex.extra, format: SIDECAR_FORMAT, version: SIDECAR_VERSION, kind: "project" };
  if (ex.markup !== undefined && ex.markup !== "") out.markup = ex.markup;
  if (Object.keys(ex.budget).length) out.budget = ex.budget;
  if (Object.keys(ex.lvs).length) out.lvs = ex.lvs;
  return out;
}
