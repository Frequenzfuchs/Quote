/**
 * App preferences (stored per user in localStorage) and the feature switch
 * between the full planner app and the reduced bidder module for suppliers.
 */
import { formatSupports, type AslvFeature } from "@ava/core";
import type { Lang } from "./i18n";
import { normalizeLayout, type Layout } from "./layout";

export { formatSupports };
export type { AslvFeature };

export type Profile = "planner" | "bidder";

/** Entry of the "recently used" list on the start page. */
export interface RecentFile {
  /** Full path in the desktop app; only the file name in the browser. */
  path: string;
  name: string;
  kind: "project" | "lv";
  /** ISO date of the last open or save. */
  date: string;
  pinned?: boolean;
}

export const RECENT_MAX = 10;

/** Company details for the A4 export footer. */
export interface CompanyPrefs {
  footer: string;
  showLogo: boolean;
  /** Own logo as PNG data URL, normalised to LOGO_BOX. null = default Cheil logo. */
  logo?: string | null;
}

/** Largest stored logo (data URL length, about 300 KB). */
export const LOGO_MAX_CHARS = 300 * 1024;

export const DEFAULT_COMPANY_FOOTER = [
  "Cheil Germany GmbH, Frankfurter Straße 4, 65760 Eschborn",
  "Geschäftsführung: Kee Minsoo, Tai Hai Kim, Kyung Mo Lee, Daehoon Park",
  "Commercial Register/Gerichtsstand: Königstein im Taunus",
  "Handelsregister: HRB 6360 | USt-IdNr.: DE237911006",
].join("\n");

export const defaultCompany = (): CompanyPrefs => ({ footer: DEFAULT_COMPANY_FOOTER, showLogo: true, logo: null });

/** Adds or moves an entry to the top. Pinned entries stay; the list keeps at most RECENT_MAX entries. */
export function touchRecent(list: RecentFile[], e: Omit<RecentFile, "date" | "pinned">): RecentFile[] {
  const key = e.path.toLowerCase();
  const old = list.find((x) => x.path.toLowerCase() === key);
  const rest = list.filter((x) => x.path.toLowerCase() !== key);
  const next = [{ ...e, date: new Date().toISOString(), pinned: old?.pinned }, ...rest];
  while (next.length > RECENT_MAX) {
    const i = next.map((x) => !x.pinned).lastIndexOf(true);
    if (i < 0) break;
    next.splice(i, 1);
  }
  return next;
}

export interface Prefs {
  lang: Lang;
  profile: Profile;
  enterMovesDown: boolean;
  stripPasteFormatting: boolean;
  layout: Layout;
  /** User-saved named views. */
  views: Record<string, Layout>;
  activeView: string | null;
  recent: RecentFile[];
  company: CompanyPrefs;
  /** Default creator for new projects (Ersteller). */
  creator: string;
}

const KEY = "quote.prefs";
/** Key of the earlier app name; taken over once. */
const LEGACY_KEYS = ["wonga.prefs"];

/** Reads the stored prefs and takes over the old "wonga.prefs" once. */
function readStored(): string | null {
  try {
    const cur = localStorage.getItem(KEY);
    if (cur) return cur;
    for (const k of LEGACY_KEYS) {
      const old = localStorage.getItem(k);
      if (old) { localStorage.setItem(KEY, old); localStorage.removeItem(k); return old; }
    }
  } catch { /* no storage */ }
  return null;
}

/** True on a new installation (no prefs stored yet, also none under the old name). */
export function isFirstRun(): boolean {
  return readStored() === null;
}

/** Language suggested from the system language. */
export function systemLang(): Lang {
  const l = navigator.language?.toLowerCase() ?? "";
  return l.startsWith("ko") ? "ko" : l.startsWith("de") ? "de" : l.startsWith("en") ? "en" : "de";
}

export function loadPrefs(): Prefs {
  const def: Prefs = {
    lang: systemLang(),
    profile: (import.meta.env.VITE_PROFILE as Profile) || "planner",
    enterMovesDown: true,
    stripPasteFormatting: true,
    layout: normalizeLayout(undefined),
    views: {},
    activeView: null,
    recent: [],
    company: defaultCompany(),
    creator: "",
  };
  try {
    const raw = JSON.parse(readStored() ?? "{}");
    const views: Record<string, Layout> = {};
    for (const [k, v] of Object.entries(raw.views ?? {})) views[k] = normalizeLayout(v as Layout);
    // showCostGroup is a removed legacy setting (DIN 276) and is dropped here.
    const { showProperties, showCostGroup: _kg, showNote, ...rest } = raw;
    void _kg;
    const recent = Array.isArray(raw.recent) ? (raw.recent as RecentFile[]).filter((x) => x && typeof x.path === "string").slice(0, RECENT_MAX) : [];
    const company = { ...defaultCompany(), ...(raw.company ?? {}) };
    return { ...def, ...rest, views, recent, company, layout: normalizeLayout(raw.layout, { showProperties, showNote }) };
  } catch {
    return def;
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage not available (sandboxed preview) */
  }
}

/** Features per profile. The bidder module only fills in prices and bidder texts. */
export type Feature =
  | "editStructure"
  | "editTexts"
  | "editPrices"
  | "editMeta"
  | "editSettings"
  | "excelImport"
  | "excelExport"
  | "bulk"
  | "convertCurrency"
  | "tabs.award";

const BIDDER: Feature[] = ["editPrices", "excelExport"];

export function can(profile: Profile, f: Feature): boolean {
  return profile === "planner" || BIDDER.includes(f);
}
