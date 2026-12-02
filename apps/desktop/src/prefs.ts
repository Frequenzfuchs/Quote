/**
 * App preferences (stored per user in localStorage) and the feature switch
 * between the full planner app and the reduced bidder module for suppliers.
 */
import { formatSupports, type AslvFeature } from "@ava/core";
import type { Lang } from "./i18n";

export { formatSupports };
export type { AslvFeature };

export type Profile = "planner" | "bidder";

export interface Prefs {
  lang: Lang;
  profile: Profile;
  enterMovesDown: boolean;
  stripPasteFormatting: boolean;
  showProperties: boolean;
  showCostGroup: boolean;
  showNote: boolean;
}

const KEY = "wonga.prefs";

export function loadPrefs(): Prefs {
  const def: Prefs = {
    lang: (navigator.language?.slice(0, 2) as Lang) === "ko" ? "ko" : navigator.language?.startsWith("en") ? "en" : "de",
    profile: (import.meta.env.VITE_PROFILE as Profile) || "planner",
    enterMovesDown: true,
    stripPasteFormatting: true,
    showProperties: true,
    showCostGroup: true,
    showNote: false,
  };
  try {
    return { ...def, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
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
