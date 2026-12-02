/**
 * Per-user view layout: panel sizes and visibility, table columns,
 * property section order. Stored inside Prefs (localStorage).
 */
import { createContext, useContext } from "react";

/** unitPrice/total are the purchase prices (EP/GB Einkauf), client* the sales prices after markup. */
export type Col = "oz" | "shortText" | "quantity" | "unit" | "unitPrice" | "total" | "markup" | "clientUnitPrice" | "clientTotal" | "note";
export interface ColPref { id: Col; visible: boolean; width: number }

export interface Layout {
  /** Horizontal toolbar below the menu bar. */
  toolbar: boolean;
  /** Structure tool column between project panel and table (new section, subsection, item). */
  structureTools: boolean;
  project: boolean;
  projectWidth: number;
  props: boolean;
  propsDock: "right" | "bottom";
  propsWidth: number;
  propsHeight: number;
  density: "normal" | "compact";
  columns: ColPref[];
  /** Properties tab order per scope ("lv", "group", "pos"). */
  sections: Record<string, string[]>;
  /** Last chosen properties tab per scope. */
  activeTab: Record<string, string>;
  /** Layout schema version, used to migrate stored prefs. */
  version: number;
}

export const LAYOUT_VERSION = 3;

export const DEFAULT_COLUMNS: ColPref[] = [
  { id: "oz", visible: true, width: 84 },
  { id: "shortText", visible: true, width: 200 },
  { id: "quantity", visible: true, width: 80 },
  { id: "unit", visible: true, width: 64 },
  { id: "unitPrice", visible: true, width: 104 },
  { id: "total", visible: true, width: 110 },
  { id: "markup", visible: true, width: 96 },
  { id: "clientUnitPrice", visible: true, width: 104 },
  { id: "clientTotal", visible: true, width: 110 },
  { id: "note", visible: false, width: 180 },
];

export const DEFAULT_SECTIONS: Record<string, string[]> = {
  lv: ["general", "more", "settings", "prices", "calc"],
  group: ["general", "calc"],
  pos: ["texts", "prices", "calc", "general", "qty", "note"],
};

export function defaultLayout(): Layout {
  return {
    toolbar: true,
    structureTools: true,
    project: true,
    projectWidth: 230,
    props: true,
    propsDock: "right",
    propsWidth: 340,
    propsHeight: 300,
    density: "normal",
    columns: DEFAULT_COLUMNS.map((c) => ({ ...c })),
    sections: structuredClone(DEFAULT_SECTIONS),
    activeTab: { lv: "general", group: "general", pos: "texts" },
    version: LAYOUT_VERSION,
  };
}

/** Built-in named views. */
export function presetViews(): Record<string, Layout> {
  const calc = defaultLayout();
  calc.columns = calc.columns.map((c) => ({ ...c, visible: c.id !== "note" }));
  calc.sections = { ...calc.sections, lv: ["calc", "prices", "general", "more", "settings"], group: ["calc", "general"], pos: ["calc", "prices", "texts", "general", "qty", "note"] };
  calc.activeTab = { lv: "calc", group: "calc", pos: "calc" };
  const compact = defaultLayout();
  compact.density = "compact";
  compact.project = false;
  compact.structureTools = false;
  compact.props = false;
  compact.columns = compact.columns.map((c) => ({ ...c, visible: ["oz", "shortText", "quantity", "unit", "unitPrice", "total"].includes(c.id) }));
  return { calc, compact };
}

/** Fill missing fields after an update so old prefs keep working. */
export function normalizeLayout(raw: Partial<Layout> | undefined, legacy?: { showProperties?: boolean; showNote?: boolean }): Layout {
  const d = defaultLayout();
  const l: Layout = { ...d, ...(raw ?? {}) };
  delete (l as Partial<Layout> & { collapsed?: unknown }).collapsed;
  if (!raw && legacy) {
    l.props = legacy.showProperties ?? true;
    l.columns = l.columns.map((c) => (c.id === "note" ? { ...c, visible: !!legacy.showNote } : c));
  }
  if (raw && (raw.version ?? 1) < 2) {
    // v2: KG column removed, purchase and sales prices shown side by side in the default order. Widths are kept.
    const old = new Map((raw.columns ?? []).map((c) => [c.id as string, c]));
    l.columns = DEFAULT_COLUMNS.map((c) => ({ ...c, width: old.get(c.id)?.width ?? c.width, visible: c.id === "note" ? !!old.get("note")?.visible : true }));
  }
  if (raw && (raw.version ?? 1) < 3) {
    // v3: the vertical toolbar became a top toolbar plus the structure tool column; both follow the old toolbar setting.
    l.structureTools = raw.toolbar ?? true;
  }
  l.version = LAYOUT_VERSION;
  l.activeTab = { ...d.activeTab, ...(l.activeTab ?? {}) };
  const known = new Set(l.columns.map((c) => c.id));
  l.columns = [...l.columns.filter((c) => DEFAULT_COLUMNS.some((x) => x.id === c.id)), ...DEFAULT_COLUMNS.filter((c) => !known.has(c.id))];
  for (const [k, v] of Object.entries(DEFAULT_SECTIONS)) {
    const cur = (l.sections[k] ?? []).filter((x) => v.includes(x));
    l.sections = { ...l.sections, [k]: [...cur, ...v.filter((x) => !cur.includes(x))] };
  }
  l.projectWidth = clamp(l.projectWidth, 160, 520);
  l.propsWidth = clamp(l.propsWidth, 260, 900);
  l.propsHeight = clamp(l.propsHeight, 140, 800);
  return l;
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

export interface LayoutApi {
  sectionOrder: (scope: string) => string[];
  setSectionOrder: (scope: string, order: string[]) => void;
  activeTab: (scope: string) => string | undefined;
  setActiveTab: (scope: string, id: string) => void;
  unsupportedTitle: string;
}

export const LayoutContext = createContext<LayoutApi>({
  sectionOrder: (s) => DEFAULT_SECTIONS[s] ?? [],
  setSectionOrder: () => undefined,
  activeTab: () => undefined,
  setActiveTab: () => undefined,
  unsupportedTitle: "",
});

export const useLayout = () => useContext(LayoutContext);
