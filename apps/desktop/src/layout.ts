/**
 * Per-user view layout: panel sizes and visibility, table columns,
 * property section order. Stored inside Prefs (localStorage).
 */
import { createContext, useContext } from "react";

export type Col = "oz" | "shortText" | "quantity" | "unit" | "unitPrice" | "total" | "costGroup" | "note" | "markup" | "clientUnitPrice" | "clientTotal";
export interface ColPref { id: Col; visible: boolean; width: number }

export interface Layout {
  toolbar: boolean;
  project: boolean;
  projectWidth: number;
  props: boolean;
  propsDock: "right" | "bottom";
  propsWidth: number;
  propsHeight: number;
  density: "normal" | "compact";
  columns: ColPref[];
  /** Section order per scope ("lv", "pos"). */
  sections: Record<string, string[]>;
  /** Collapsed sections as "scope:id". */
  collapsed: string[];
}

export const DEFAULT_COLUMNS: ColPref[] = [
  { id: "oz", visible: true, width: 96 },
  { id: "shortText", visible: true, width: 220 },
  { id: "quantity", visible: true, width: 90 },
  { id: "unit", visible: true, width: 60 },
  { id: "unitPrice", visible: true, width: 110 },
  { id: "total", visible: true, width: 120 },
  { id: "costGroup", visible: true, width: 56 },
  { id: "note", visible: false, width: 180 },
  { id: "markup", visible: false, width: 80 },
  { id: "clientUnitPrice", visible: false, width: 110 },
  { id: "clientTotal", visible: false, width: 120 },
];

export const DEFAULT_SECTIONS: Record<string, string[]> = {
  lv: ["general", "more", "settings", "prices", "calc"],
  group: ["calc"],
  pos: ["texts", "prices", "calc", "general", "qty", "note"],
};

export function defaultLayout(): Layout {
  return {
    toolbar: true,
    project: true,
    projectWidth: 230,
    props: true,
    propsDock: "right",
    propsWidth: 380,
    propsHeight: 300,
    density: "normal",
    columns: DEFAULT_COLUMNS.map((c) => ({ ...c })),
    sections: structuredClone(DEFAULT_SECTIONS),
    collapsed: ["lv:more", "lv:settings", "pos:general"],
  };
}

/** Built-in named views. */
export function presetViews(): Record<string, Layout> {
  const calc = defaultLayout();
  calc.columns = calc.columns.map((c) => ({ ...c, visible: c.id !== "note" && c.id !== "costGroup" }));
  calc.sections = { ...calc.sections, lv: ["calc", "prices", "general", "more", "settings"], pos: ["calc", "prices", "texts", "general", "qty", "note"] };
  calc.collapsed = ["lv:more", "lv:settings", "lv:general", "pos:general", "pos:texts"];
  const compact = defaultLayout();
  compact.density = "compact";
  compact.project = false;
  compact.props = false;
  compact.columns = compact.columns.map((c) => ({ ...c, visible: ["oz", "shortText", "quantity", "unit", "unitPrice", "total"].includes(c.id) }));
  return { calc, compact };
}

/** Fill missing fields after an update so old prefs keep working. */
export function normalizeLayout(raw: Partial<Layout> | undefined, legacy?: { showProperties?: boolean; showCostGroup?: boolean; showNote?: boolean }): Layout {
  const d = defaultLayout();
  const l: Layout = { ...d, ...(raw ?? {}) };
  if (!raw && legacy) {
    l.props = legacy.showProperties ?? true;
    l.columns = l.columns.map((c) =>
      c.id === "costGroup" ? { ...c, visible: legacy.showCostGroup ?? true } : c.id === "note" ? { ...c, visible: !!legacy.showNote } : c);
  }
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
  isCollapsed: (scope: string, id: string) => boolean;
  toggleSection: (scope: string, id: string) => void;
  setSectionOrder: (scope: string, order: string[]) => void;
  unsupportedTitle: string;
}

export const LayoutContext = createContext<LayoutApi>({
  sectionOrder: (s) => DEFAULT_SECTIONS[s] ?? [],
  isCollapsed: () => false,
  toggleSection: () => undefined,
  setSectionOrder: () => undefined,
  unsupportedTitle: "",
});

export const useLayout = () => useContext(LayoutContext);
