import { useCallback, useEffect, useMemo, useState } from "react";
import {
  bulkEdit, cloneWithNewIds, codecForExtension, convertLv, createGroup, createLv, createPosition, createText, CURRENCY_PRESETS,
  D, exportLvToExcel, findNode, formatMoney, formatNumber, importLvFromExcel, insertNode, locate, moveNodes,
  aslvCodec, isAsproj, normalizeForAslv, readAsproj, updateProjectLv, writeAsproj, type Project,
  partialImportFromExcel, readLv, removeNodes, renumber, renumberExecutionTexts, sampleLv, splitShares, StructureError, suggestOz, walk,
  type Id, type Lv, type LvNode, type TextKind,
  addOfferToLv, applyClientPricesToCostEstimate, applyProjectSidecar, applySidecar, computeClientPrices, createProject, emptyLvExtras,
  emptyProjectExtras, exportBudgetXlsx, extractProjectSidecar, extractSidecar, lvSidecarText, readSidecar, sidecarName, writeSidecar,
  type ForeignCurrency, type ProjectExtras,
} from "@ava/core";
import { I18nContext, translator } from "./i18n";
import { can, formatSupports, loadPrefs, savePrefs, type Prefs } from "./prefs";
import { clamp, defaultLayout, LayoutContext, normalizeLayout, presetViews, type Layout, type LayoutApi } from "./layout";
import { unzipSync } from "fflate";
import {
  appInfo, baseName, closeDoc, confirmDialog, dirOf, isTauri, joinPath, openBytesAt, pickAndOpenBytes, pickAndReadBytes,
  saveDocBytes, saveTextAt, writeBytesAs, readBytesAt, writeBytesAt, downloadFile,
} from "./platform";
import { BudgetDialog, initialBudgetForm, type BudgetForm } from "./components/BudgetDialog";
import { OfferImportDialog, type OfferImportResult } from "./components/OfferImportDialog";
import { useDocument, type Selection } from "./store";
import { LvTable } from "./components/LvTable";
import { Icon } from "./components/Icon";
import { PropertiesPanel } from "./components/PropertiesPanel";
import { BulkDialog, CheckDialog, ConvertDialog, ExcelExportDialog, Modal, PartialImportDialog, SettingsDialog } from "./components/Dialogs";

type MenuItem = { label: string; action?: () => void; disabled?: boolean; shortcut?: string; checked?: boolean } | "sep";
type DialogKind = null | "check" | "convert" | "bulk" | "excelExport" | "partial" | "settings" | "about" | "budget" | "offer";

const DOC_FILTERS = [
  { name: "AVAPLAN", extensions: isTauri ? ["aslv", "asproj"] : ["aslv", "asproj", "zip"] },
];
const SAVE_FILTERS = [{ name: "AVAPLAN LV", extensions: ["aslv"] }];

/** Opened AVAPLAN project; files holds LV bytes when opened from a zip in the browser. */
interface ProjectState {
  project: Project;
  path: string | null;
  files?: Map<string, Uint8Array>;
  /** Browser only: project sidecar changed, downloaded with the next save. */
  sidecarDirty?: boolean;
}
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();
const XLS_FILTERS = [{ name: "Excel / CSV", extensions: ["xlsx", "xls", "csv"] }];
const CLIP_TAG = "wonga-nodes";
let clipFallback = "";

function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu" onMouseLeave={() => setOpen(false)}>
      <button className={open ? "on" : ""} onClick={() => setOpen(!open)}>{label}</button>
      {open && (
        <div className="menu-pop">
          {items.map((it, i) =>
            it === "sep" ? <hr key={i} /> : (
              <button key={i} disabled={it.disabled} onClick={() => { setOpen(false); it.action?.(); }}>
                <span className="mi-check">{it.checked ? "✓" : ""}</span>
                <span className="mi-label">{it.label}</span>
                <span className="mi-short">{it.shortcut}</span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** Drag handle between panels. Reports the pixel delta since drag start. */
function Splitter({ dir, onDrag, onEnd, title }: { dir: "x" | "y"; onDrag: (delta: number) => void; onEnd: () => void; title?: string }) {
  return (
    <div
      className={`splitter splitter-${dir}`}
      role="separator"
      title={title}
      onPointerDown={(e) => {
        e.preventDefault();
        const start = dir === "x" ? e.clientX : e.clientY;
        const move = (ev: PointerEvent) => onDrag((dir === "x" ? ev.clientX : ev.clientY) - start);
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          document.body.classList.remove(`resizing-${dir}`);
          onEnd();
        };
        document.body.classList.add(`resizing-${dir}`);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
    />
  );
}

export default function App() {
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const setPrefs = (p: Prefs) => { setPrefsState(p); savePrefs(p); };
  const L = prefs.layout;
  /** Change the layout; leaves the active named view (the view is now modified). */
  const setLayout = (patch: Partial<Layout>, persist = true) => {
    setPrefsState((cur) => {
      const next = { ...cur, layout: { ...cur.layout, ...patch } };
      if (persist) savePrefs(next);
      return next;
    });
  };
  const [drag, setDrag] = useState<{ key: "projectWidth" | "propsWidth" | "propsHeight"; base: number } | null>(null);
  const dragTo = (key: "projectWidth" | "propsWidth" | "propsHeight", delta: number, sign: 1 | -1) => {
    const base = drag?.key === key ? drag.base : L[key];
    if (drag?.key !== key) setDrag({ key, base });
    const lim = key === "projectWidth" ? [160, 520] : key === "propsWidth" ? [260, Math.max(300, window.innerWidth - 600)] : [140, Math.max(160, window.innerHeight - 260)];
    setLayout({ [key]: clamp(base + sign * delta, lim[0], lim[1]) }, false);
  };
  const endDrag = () => { setDrag(null); setPrefsState((cur) => { savePrefs(cur); return cur; }); };
  const builtinViews = useMemo(() => presetViews(), []);
  const applyView = (name: string, l: Layout) => setPrefs({ ...prefs, layout: normalizeLayout(structuredClone(l)), activeView: name });
  const saveViewAs = () => {
    const name = window.prompt(i18nName("view.saveAsPrompt"), prefs.activeView && !builtinViews[prefs.activeView] ? prefs.activeView : "")?.trim();
    if (!name) return;
    setPrefs({ ...prefs, views: { ...prefs.views, [name]: structuredClone(prefs.layout) }, activeView: name });
  };
  const deleteView = () => {
    const n = prefs.activeView;
    if (!n || !prefs.views[n]) return;
    const views = { ...prefs.views };
    delete views[n];
    setPrefs({ ...prefs, views, activeView: null });
  };
  const layoutApi: LayoutApi = {
    sectionOrder: (scope) => L.sections[scope] ?? [],
    isCollapsed: (scope, id) => L.collapsed.includes(`${scope}:${id}`),
    toggleSection: (scope, id) => {
      const k = `${scope}:${id}`;
      setLayout({ collapsed: L.collapsed.includes(k) ? L.collapsed.filter((x) => x !== k) : [...L.collapsed, k] });
    },
    setSectionOrder: (scope, order) => setLayout({ sections: { ...L.sections, [scope]: order } }),
    unsupportedTitle: "",
  };
  const i18n = useMemo(() => translator(prefs.lang), [prefs.lang]);
  const { t, locale } = i18n;
  const i18nName = (k: string) => t(k);
  const docApi = useDocument();
  const { doc, totals, update } = docApi;
  const lv = doc.lv;
  const [sel, setSel] = useState<Selection>({ primary: "lv", ids: [] });
  const [collapsed, setCollapsed] = useState<Set<Id>>(new Set());
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const [version, setVersion] = useState("0.1.0");
  const [proj, setProj] = useState<ProjectState | null>(null);

  layoutApi.unsupportedTitle = t("fmt.unsupported");
  const projectMarkup = proj?.project.wonga?.markup;
  const prices = useMemo(() => (lv ? computeClientPrices(lv, { defaultMarkup: projectMarkup, unitPriceDecimals: lv.settings.unitPriceDecimals }) : null), [lv, projectMarkup]);
  const P = prefs.profile;
  const canStruct = can(P, "editStructure") && !doc.readOnly;
  const canPrices = can(P, "editPrices") && !doc.readOnly;

  useEffect(() => { appInfo().then((i) => setVersion(i.version)).catch(() => undefined); }, []);
  useEffect(() => {
    document.title = `${doc.name || (lv ? t("app.untitled") : "")}${doc.dirty ? " •" : ""} - ${t("app.title")}`;
    document.documentElement.lang = prefs.lang;
  }, [doc.name, doc.dirty, lv, t, prefs.lang]);
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), toast.kind === "error" ? 6000 : 3000);
    return () => clearTimeout(h);
  }, [toast]);
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (doc.dirty) { e.preventDefault(); } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [doc.dirty]);

  const info = (msg: string) => setToast({ msg, kind: "info" });
  const fail = (e: unknown) => {
    const raw = e instanceof Error ? e.message : String(e);
    setToast({ msg: t(raw), kind: "error" });
  };

  /** Run a mutation and show structure errors as message. */
  const mutate = useCallback((fn: (d: Lv) => void) => {
    try {
      update(fn);
    } catch (e) {
      if (e instanceof StructureError || e instanceof Error) fail(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update, prefs.lang]);

  /* ---------- file actions ---------- */

  const confirmDiscard = async () => !doc.dirty || (await confirmDialog(t("dlg.confirmDiscard")));

  const startDoc = async (next: Lv, meta: Parameters<typeof docApi.load>[1] = {}) => {
    if (!(await confirmDiscard())) return;
    await closeDoc(doc.path);
    docApi.load(next, meta);
    setSel({ primary: "lv", ids: [] });
    setCollapsed(new Set());
  };

  const fileNew = () => startDoc(createLv());
  const fileSample = () => startDoc(sampleLv());

  const loadLvBytes = async (bytes: Uint8Array, meta: { path: string | null; name: string; readOnly: boolean; lockedBy: string | null }, sidecar?: Uint8Array | null) => {
    const next = applySidecar(readLv(bytes), readSidecar(sidecar));
    await closeDoc(doc.path);
    docApi.load(next, meta);
    setSel({ primary: "lv", ids: [] });
    setCollapsed(new Set());
    if (meta.readOnly) info(t("app.lockedBy", { who: meta.lockedBy ?? "?" }));
  };

  const openProjectLv = async (fileName: string) => {
    if (!proj || !(await confirmDiscard())) return;
    try {
      if (proj.files) {
        const b = proj.files.get(fileName.toLowerCase());
        if (!b) return fail(new Error("project.missingLv"));
        return await loadLvBytes(b, { path: null, name: fileName, readOnly: false, lockedBy: null }, proj.files.get(sidecarName(fileName).toLowerCase()));
      }
      if (!proj.path) return;
      const r = await openBytesAt(joinPath(dirOf(proj.path), fileName));
      await loadLvBytes(r.bytes, { path: r.path, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy }, await readBytesAt(sidecarName(r.path)));
    } catch (e) {
      fail(e);
    }
  };

  const openProject = async (project: Project, path: string | null, files?: Map<string, Uint8Array>, projFile?: string) => {
    if (proj?.path && proj.path !== path) await closeDoc(proj.path);
    const sc = files && projFile ? files.get(sidecarName(projFile).toLowerCase()) : path ? await readBytesAt(sidecarName(path)) : null;
    applyProjectSidecar(project, readSidecar(sc));
    setProj({ project, path, files });
    const first = project.lvs[0]?.fileName;
    if (!first) return;
    if (files) {
      const b = files.get(first.toLowerCase());
      if (b) await loadLvBytes(b, { path: null, name: first, readOnly: false, lockedBy: null }, files.get(sidecarName(first).toLowerCase()));
    } else if (path) {
      const r = await openBytesAt(joinPath(dirOf(path), first));
      await loadLvBytes(r.bytes, { path: r.path, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy }, await readBytesAt(sidecarName(r.path)));
    }
  };

  const fileOpen = async () => {
    if (!(await confirmDiscard())) return;
    try {
      const r = await pickAndOpenBytes(DOC_FILTERS);
      if (!r) return;
      const ext = r.name.split(".").pop()?.toLowerCase() ?? "";
      if (ext === "zip") {
        const files = new Map<string, Uint8Array>();
        for (const [k, v] of Object.entries(unzipSync(r.bytes))) files.set(baseName(k).toLowerCase(), v);
        const pf = [...files.keys()].find((k) => k.endsWith(".asproj"));
        if (pf) return await openProject(readAsproj(files.get(pf)!), null, files, pf);
        const lf = [...files.keys()].find((k) => k.endsWith(".aslv"));
        if (!lf) return fail(new Error("project.emptyZip"));
        setProj(null);
        return await loadLvBytes(files.get(lf)!, { path: null, name: lf, readOnly: false, lockedBy: null }, files.get(sidecarName(lf)));
      }
      if (ext === "asproj" || isAsproj(r.bytes)) return await openProject(readAsproj(r.bytes), isTauri ? r.path : null);
      if (proj && !proj.project.lvs.some((x) => x.fileName.toLowerCase() === r.name.toLowerCase())) setProj(null);
      await loadLvBytes(r.bytes, { path: isTauri ? r.path : null, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy }, isTauri ? await readBytesAt(sidecarName(r.path)) : null);
    } catch (e) {
      fail(e);
    }
  };

  const fileSave = async (as = false) => {
    if (!lv) return;
    if (doc.readOnly && !as) return fail(new Error("error.readOnly"));
    try {
      const legacyPath = doc.path && /\.aslv$/i.test(doc.path) ? doc.path : null;
      const base = (lv.meta.lvName || "LV").replace(/[\\/:*?"<>|]/g, "_");
      const suggested = proj?.path ? joinPath(dirOf(proj.path), `${base}.aslv`) : `${base}.aslv`;
      const path = await saveDocBytes(as ? null : legacyPath, suggested, aslvCodec.write(lv) as Uint8Array, SAVE_FILTERS);
      if (!path) return;
      if (doc.path && doc.path !== path) await closeDoc(doc.path);
      const name = baseName(path);
      await saveLvSidecar(path, name, lv);
      docApi.markSaved(isTauri ? path : (null as unknown as string), name);
      if (proj && (!proj.path || dirOf(proj.path) === dirOf(path))) {
        const project = updateProjectLv(proj.project, name, lv);
        if (!isTauri && proj.sidecarDirty) {
          const pName = proj.path ? baseName(proj.path) : `${safeName(project.name || "Projekt")}.asproj`;
          downloadFile(sidecarName(pName), writeSidecar(extractProjectSidecar(project)), "application/json");
        }
        setProj({ ...proj, project, sidecarDirty: false });
        if (proj.path) await saveTextAt(proj.path, writeAsproj(project));
      }
      info(t("app.saved"));
    } catch (e) {
      fail(e);
    }
  };

  /** Writes "<file>_wonga" next to the .aslv. An existing sidecar is emptied rather than left stale. */
  const saveLvSidecar = async (path: string, name: string, l: Lv) => {
    const text = lvSidecarText(l);
    if (isTauri) {
      const sc = sidecarName(path);
      if (text) await writeBytesAt(sc, text);
      else if (await readBytesAt(sc)) await writeBytesAt(sc, writeSidecar(extractSidecar(l)));
    } else if (text) {
      downloadFile(sidecarName(name), text, "application/json");
    }
    if (proj?.files) {
      proj.files.set(name.toLowerCase(), aslvCodec.write(l) as Uint8Array);
      if (text) proj.files.set(sidecarName(name).toLowerCase(), new TextEncoder().encode(text));
    }
  };

  /** Changes the project sidecar. Tauri writes it at once; the browser downloads it with the next save. */
  const updateProjectExtras = async (fn: (ex: ProjectExtras) => void): Promise<Project | null> => {
    if (!proj) return null;
    const ex: ProjectExtras = structuredClone(proj.project.wonga ?? emptyProjectExtras());
    fn(ex);
    const project = { ...proj.project, wonga: ex };
    setProj({ ...proj, project, sidecarDirty: !isTauri });
    if (isTauri && proj.path) {
      try { await writeBytesAt(sidecarName(proj.path), writeSidecar(extractProjectSidecar(project))); } catch (e) { fail(e); }
    }
    return project;
  };

  const fileClose = async () => {
    if (!(await confirmDiscard())) return;
    await closeDoc(doc.path);
    docApi.close();
  };

  const closeProject = async () => {
    if (!(await confirmDiscard())) return;
    await closeDoc(doc.path);
    if (proj?.path) await closeDoc(proj.path);
    docApi.close();
    setProj(null);
  };

  const reportNormalized = (keys: string[]) => {
    if (keys.length) info(t("fmt.normalized", { list: keys.map((k) => t(k)).join(", ") }));
  };

  const importExcel = async () => {
    try {
      const f = await pickAndReadBytes(XLS_FILTERS);
      if (!f) return;
      const next = importLvFromExcel(f.bytes, lv ?? undefined);
      if (lv) next.meta = { ...lv.meta };
      reportNormalized(normalizeForAslv(next));
      await startDoc(next, { name: "" });
    } catch (e) {
      fail(e);
    }
  };

  const partialImport = async (fields: Parameters<typeof partialImportFromExcel>[2]) => {
    setDialog(null);
    try {
      const f = await pickAndReadBytes(XLS_FILTERS);
      if (!f || !lv) return;
      let result = { updated: 0, unmatched: [] as string[] };
      let removed: string[] = [];
      mutate((d) => { result = partialImportFromExcel(d, f.bytes, fields); removed = normalizeForAslv(d); });
      info(t("dlg.partialDone", { n: result.updated, m: result.unmatched.length }));
      reportNormalized(removed);
    } catch (e) {
      fail(e);
    }
  };

  const exportExcel = async (o: { format: "xlsx" | "xls" | "csv"; includeLongText: boolean; includeFormulas: boolean }) => {
    setDialog(null);
    if (!lv) return;
    try {
      const bytes = exportLvToExcel(lv, o);
      await writeBytesAs(`${lv.meta.lvName || "LV"}.${o.format}`, bytes, [{ name: o.format.toUpperCase(), extensions: [o.format] }]);
    } catch (e) {
      fail(e);
    }
  };

  /* ---------- client prices, budget, offers ---------- */

  const applyClientPrices = async () => {
    if (!lv || !prices) return;
    if (!(await confirmDialog(t("calc.applyConfirm", { from: formatMoney(prices.purchaseNet, lv.settings.currency, locale), to: formatMoney(prices.clientNet, lv.settings.currency, locale) })))) return;
    mutate((d) => {
      const next = applyClientPricesToCostEstimate(d, { defaultMarkup: projectMarkup, unitPriceDecimals: d.settings.unitPriceDecimals });
      // The project default would apply again on top of the new prices: neutralise it for this LV.
      if (projectMarkup && !D(projectMarkup).isZero() && next.wonga) next.wonga.markup = "0";
      Object.assign(d, next);
    });
    info(t("calc.applied"));
  };

  /** Reads an LV of the open project for export, with its sidecar, without locking it. */
  const readProjectLv = async (fileName: string): Promise<Lv | null> => {
    if (!proj) return null;
    if (lv && fileName.toLowerCase() === doc.name.toLowerCase()) return lv;
    if (proj.files) {
      const b = proj.files.get(fileName.toLowerCase());
      return b ? applySidecar(readLv(b), readSidecar(proj.files.get(sidecarName(fileName).toLowerCase()))) : null;
    }
    if (!proj.path) return null;
    const path = joinPath(dirOf(proj.path), fileName);
    const b = await readBytesAt(path);
    return b ? applySidecar(readLv(b), readSidecar(await readBytesAt(sidecarName(path)))) : null;
  };

  const exportBudget = async (f: BudgetForm) => {
    setDialog(null);
    if (!lv) return;
    try {
      const preset = (code: string) => CURRENCY_PRESETS.find((c) => c.code === code);
      const foreign: ForeignCurrency | undefined = f.foreign ? { code: f.foreign.code, symbol: preset(f.foreign.code)?.symbol, rate: D(f.foreign.rate.replace(",", ".")).toString() } : undefined;
      const notIncluded = f.notIncluded.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      let project: Project | null = null;
      const lvs: Lv[] = [];
      if (proj) {
        project = await updateProjectExtras((ex) => {
          ex.budget = { ...ex.budget, layout: f.layout, language: f.language, client: f.client, creator: f.creator, foreignCurrency: foreign, notIncluded, footer: f.footer, includeGate: f.includeGate, vatRate: f.vatRate.replace(",", "."), currencyCode: f.currencyCode };
          for (const r of proj.project.lvs) ex.lvs[r.fileName] = { ...ex.lvs[r.fileName], include: !!f.include[r.fileName] };
          if (!foreign) delete ex.budget.foreignCurrency;
        });
        const missing: string[] = [];
        for (const r of proj.project.lvs) {
          if (!f.include[r.fileName]) continue;
          const l = await readProjectLv(r.fileName);
          if (l) lvs.push(l); else missing.push(r.fileName);
        }
        if (missing.length) info(t("budget.missing", { list: missing.join(", ") }));
      } else lvs.push(lv);
      if (!lvs.length) return fail(new Error("budget.noLv"));
      const base = project ?? createProject(lv.meta.projectName || lv.meta.lvName);
      const bytes = await exportBudgetXlsx(base, lvs, f.layout, {
        language: f.language,
        currency: preset(f.currencyCode) ?? lv.settings.currency,
        foreignCurrency: foreign,
        date: f.date ? new Date(f.date + "T12:00:00") : new Date(),
        client: f.client,
        creator: f.creator,
        vatRate: D(f.vatRate.replace(",", ".")).toString(),
        notIncluded,
        includeGate: f.includeGate,
        footer: f.footer || undefined,
        defaultMarkup: project?.wonga?.markup,
      });
      const name = safeName(base.name || lv.meta.lvName || "Budget");
      if (await writeBytesAs(`${name}_Budget_${f.layout === "local" ? "lokal" : "international"}.xlsx`, bytes, [{ name: "Excel", extensions: ["xlsx"] }], XLSX_MIME)) info(t("budget.done"));
    } catch (e) {
      fail(e);
    }
  };

  const importOffer = async (o: OfferImportResult) => {
    setDialog(null);
    const opts = { source: o.source, file: o.file };
    const tagMarkup = (d: Lv, groupId: Id) => {
      if (o.markup === undefined) return;
      d.wonga ??= emptyLvExtras();
      d.wonga.nodeMarkups[groupId] = o.markup;
    };
    try {
      if (o.target.kind === "current") {
        if (!lv) return;
        let gid: Id | null = null;
        mutate((d) => {
          const g = addOfferToLv(d, o.result, { ...opts, parentId: o.target.kind === "current" ? o.target.parentId : undefined });
          tagMarkup(d, g.id);
          gid = g.id;
        });
        if (gid) jumpTo(gid);
        info(t("offer.done", { n: o.result.items.filter((x) => !x.isHeading).length }));
        return;
      }
      if (!(await confirmDiscard())) return;
      const next = applySidecar(createLv({ meta: { ...createLv().meta, lvName: o.target.name, projectName: proj?.project.name ?? "", client: proj?.project.client ?? "" } }), null);
      const g = addOfferToLv(next, o.result, opts);
      tagMarkup(next, g.id);
      reportNormalized(normalizeForAslv(next));
      let fileName = `${safeName(o.target.name) || "Angebot"}.aslv`;
      if (proj) {
        const taken = new Set(proj.project.lvs.map((r) => r.fileName.toLowerCase()));
        for (let i = 2; taken.has(fileName.toLowerCase()); i++) fileName = `${safeName(o.target.name) || "Angebot"} ${i}.aslv`;
      }
      await closeDoc(doc.path);
      if (proj && isTauri && proj.path) {
        const path = joinPath(dirOf(proj.path), fileName);
        await saveDocBytes(path, fileName, aslvCodec.write(next) as Uint8Array, SAVE_FILTERS);
        await saveLvSidecar(path, fileName, next);
        const project = updateProjectLv(proj.project, fileName, next);
        await saveTextAt(proj.path, writeAsproj(project));
        setProj({ ...proj, project });
        docApi.load(next, { path, name: fileName });
      } else if (proj) {
        proj.files?.set(fileName.toLowerCase(), aslvCodec.write(next) as Uint8Array);
        setProj({ ...proj, project: updateProjectLv(proj.project, fileName, next) });
        docApi.load(next, { path: null, name: fileName, dirty: true });
      } else {
        docApi.load(next, { path: null, name: "", dirty: true });
      }
      setSel({ primary: g.id, ids: [g.id] });
      setCollapsed(new Set());
      info(t("offer.done", { n: o.result.items.filter((x) => !x.isHeading).length }));
    } catch (e) {
      fail(e);
    }
  };

  /* ---------- structure actions ---------- */

  const selectedNode = lv && sel.primary !== "lv" ? findNode(lv, sel.primary) : null;

  const insert = (make: () => LvNode, where: "auto" | "inside" | "sibling" = "auto") => {
    if (!lv) return;
    const node = make();
    mutate((d) => {
      const anchor = sel.primary === "lv" ? null : findNode(d, sel.primary);
      if (!anchor) {
        insertNode(d, node, null);
      } else if (anchor.type === "group" && (where === "inside" || (where === "auto" && node.type !== "group"))) {
        if (node.type === "position") {
          // Descend to the deepest level: last group chain.
          let g = anchor;
          let dpt = locate(d, g.id)!.depth + 1;
          while (dpt < d.settings.ozMask.levels.length) {
            const last = [...g.children].reverse().find((c) => c.type === "group");
            if (!last || last.type !== "group") break;
            g = last;
            dpt++;
          }
          insertNode(d, node, g.id, "inside");
        } else insertNode(d, node, anchor.id, "inside");
      } else {
        insertNode(d, node, anchor.id, "after");
      }
      const loc = locate(d, node.id)!;
      if (node.type === "group" || node.type === "position") {
        const target = findNode(d, node.id) as { oz: string };
        target.oz = suggestOz(d, loc.parent, node.type, loc.depth);
      }
      if (node.type === "text" && node.textKind === "execution") renumberExecutionTexts(d);
    });
    setSel({ primary: node.id, ids: [node.id] });
  };

  const newGroup = (sub: boolean) => insert(() => createGroup(""), sub ? "inside" : "sibling");
  const newPosition = () => insert(() => createPosition({ unit: "St" }));
  const newText = (k: TextKind) => {
    if (k === "preamble") {
      const node = createText("preamble", "");
      mutate((d) => insertNode(d, node, null));
      setSel({ primary: node.id, ids: [node.id] });
    } else insert(() => createText(k, ""));
  };

  const deleteSelected = async (noConfirm = false) => {
    if (!lv || !sel.ids.length || !canStruct) return;
    if (!noConfirm && !(await confirmDialog(t("dlg.confirmDelete", { n: sel.ids.length })))) return;
    const loc = locate(lv, sel.ids[0]);
    mutate((d) => removeNodes(d, sel.ids));
    const next = loc && (loc.siblings[loc.index + 1] ?? loc.siblings[loc.index - 1]);
    setSel(next && !sel.ids.includes(next.id) ? { primary: next.id, ids: [next.id] } : loc?.parent ? { primary: loc.parent.id, ids: [loc.parent.id] } : { primary: "lv", ids: [] });
  };

  const doRenumber = (continuous: boolean) => {
    const scope = selectedNode?.type === "group" ? selectedNode.id : undefined;
    mutate((d) => renumber(d, { scopeId: scope, continuous }));
  };

  const copy = async () => {
    if (!lv || !sel.ids.length) return;
    const nodes = sel.ids.map((id) => findNode(lv, id)).filter(Boolean);
    const text = JSON.stringify({ [CLIP_TAG]: nodes });
    clipFallback = text;
    try { localStorage.setItem(CLIP_TAG, text); } catch { /* no storage */ }
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked */ }
  };

  const paste = async () => {
    if (!lv || !canStruct) return;
    let text = "";
    try { text = await navigator.clipboard.readText(); } catch { /* fallback below */ }
    if (!text.includes(CLIP_TAG)) {
      try { text = localStorage.getItem(CLIP_TAG) ?? clipFallback; } catch { text = clipFallback; }
    }
    try {
      const nodes = (JSON.parse(text)[CLIP_TAG] as LvNode[]).map((n) => cloneWithNewIds(n));
      if (!nodes.length) return;
      let removed: string[] = [];
      mutate((d) => {
        let anchor: Id | null = sel.primary === "lv" ? null : sel.primary;
        for (const n of nodes) {
          const anchorNode = anchor ? findNode(d, anchor) : null;
          if (anchorNode?.type === "group" && n.type !== "group" && anchor === sel.primary) insertNode(d, n, anchor, "inside");
          else insertNode(d, n, anchor, "after");
          anchor = n.id;
        }
        removed = normalizeForAslv(d);
      });
      reportNormalized(removed);
      setSel({ primary: nodes[0].id, ids: nodes.map((n) => n.id) });
    } catch (e) {
      fail(e);
    }
  };

  const toggleBookmark = () => {
    if (!lv || !sel.ids.length) return;
    mutate((d) => {
      for (const id of sel.ids) {
        const n = findNode(d, id);
        if (n) n.bookmark = !n.bookmark;
      }
      // Parent groups show a bookmark when any child has one.
      const mark = (nodes: LvNode[]): boolean => {
        let any = false;
        for (const n of nodes) {
          if (n.type === "group") {
            const child = mark(n.children);
            if (child) n.bookmark = true;
            any = any || n.bookmark;
          } else any = any || n.bookmark;
        }
        return any;
      };
      mark(d.nodes);
    });
  };

  const onEdit = (id: Id, field: string, value: string) => {
    if (field === "markup") {
      mutate((d) => {
        d.wonga ??= emptyLvExtras();
        if (value === "") delete d.wonga.nodeMarkups[id];
        else d.wonga.nodeMarkups[id] = value;
      });
      return;
    }
    mutate((d) => {
      const n = findNode(d, id);
      if (!n) return;
      if (n.type === "position") {
        if (field === "oz") n.oz = value;
        if (field === "shortText") n.shortText = value;
        if (field === "quantity") n.kind === "surcharge" ? (n.surchargePercent = value) : (n.quantity = value);
        if (field === "unit") n.unit = value.slice(0, 4);
        if (field === "unitPrice") {
          // Keep an existing price share breakdown in proportion to the new EP.
          if (n.priceShares) n.priceShares = splitShares(value, n.priceShares, d.settings.unitPriceDecimals);
          n.unitPrice = value;
        }
        if (field === "costGroup") n.costGroup = value;
        if (field === "note") n.note = value;
      } else if (n.type === "group") {
        if (field === "oz") n.oz = value;
        else n.title = value;
      } else n.title = value;
    });
  };

  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Delete") { e.preventDefault(); deleteSelected(mod); }
    else if (e.key === "Insert") { e.preventDefault(); newPosition(); }
    else if (mod && e.key.toLowerCase() === "c") { e.preventDefault(); copy(); }
    else if (mod && e.key.toLowerCase() === "v") { e.preventDefault(); paste(); }
  };

  // Global shortcuts
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      const inField = (e.target as HTMLElement).closest("input,textarea,[contenteditable=true]");
      if (k === "s") { e.preventDefault(); fileSave(e.shiftKey); }
      else if (k === "o") { e.preventDefault(); fileOpen(); }
      else if (k === "n") { e.preventDefault(); fileNew(); }
      else if (!inField && k === "z") { e.preventDefault(); e.shiftKey ? docApi.redo() : docApi.undo(); }
      else if (!inField && k === "y") { e.preventDefault(); docApi.redo(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  const applyBulk = (b: import("./components/Dialogs").BulkInput) => {
    setDialog(null);
    let n = 0;
    mutate((d) => {
      n = bulkEdit(d, b.scope === "all" ? "all" : { ids: sel.ids }, {
        quantity: b.quantity ? D(b.quantity.replace(",", ".")).toString() : undefined,
        unitPrice: b.unitPrice ? D(b.unitPrice.replace(",", ".")).toString() : undefined,
        unit: b.unit,
        costGroup: b.costGroup,
        unitPriceSurchargePercent: b.unitPriceSurchargePercent ? D(b.unitPriceSurchargePercent.replace(",", ".")).toString() : undefined,
        clearNotes: b.clearNotes,
        resetKind: b.resetKind,
      });
    });
    info(t("dlg.bulkDone", { n }));
  };

  const jumpTo = (id: Id) => {
    if (!lv) return;
    // Expand all parent groups of the target.
    const open = new Set(collapsed);
    let loc = locate(lv, id);
    while (loc?.parent) {
      open.delete(loc.parent.id);
      loc = locate(lv, loc.parent.id);
    }
    setCollapsed(open);
    setSel({ primary: id, ids: [id] });
    setDialog(null);
  };

  const allGroupIds = () => {
    const ids: Id[] = [];
    if (lv) walk(lv.nodes, (n) => void (n.type === "group" && ids.push(n.id)));
    return ids;
  };

  /* ---------- menus ---------- */

  const has = !!lv;
  const menus: { label: string; items: MenuItem[] }[] = [
    {
      label: t("menu.file"),
      items: [
        { label: t("file.new"), action: fileNew, shortcut: "Ctrl+N", disabled: !can(P, "editStructure") },
        { label: t("file.sample"), action: fileSample },
        { label: t("file.open"), action: fileOpen, shortcut: "Ctrl+O" },
        { label: t("file.save"), action: () => fileSave(false), disabled: !has, shortcut: "Ctrl+S" },
        { label: t("file.saveAs"), action: () => fileSave(true), disabled: !has, shortcut: "Ctrl+Shift+S" },
        "sep",
        { label: t("file.importExcel"), action: importExcel, disabled: !can(P, "excelImport") },
        { label: t("file.partialExcel"), action: () => setDialog("partial"), disabled: !has || !canStruct },
        { label: t("file.exportExcel"), action: () => setDialog("excelExport"), disabled: !has },
        { label: t("file.importOffer"), action: () => setDialog("offer"), disabled: !can(P, "editStructure") || (has && !canStruct) },
        { label: t("file.exportBudget"), action: () => setDialog("budget"), disabled: !has },
        { label: t("file.importGaeb"), disabled: true },
        { label: t("file.exportGaeb"), disabled: true },
        { label: t("file.print"), disabled: true },
        "sep",
        { label: t("file.close"), action: fileClose, disabled: !has },
        { label: t("project.close"), action: closeProject, disabled: !proj },
      ],
    },
    {
      label: t("menu.edit"),
      items: [
        { label: t("edit.undo"), action: docApi.undo, disabled: !docApi.canUndo, shortcut: "Ctrl+Z" },
        { label: t("edit.redo"), action: docApi.redo, disabled: !docApi.canRedo, shortcut: "Ctrl+Y" },
        "sep",
        { label: t("edit.copy"), action: copy, disabled: !sel.ids.length, shortcut: "Ctrl+C" },
        { label: t("edit.paste"), action: paste, disabled: !canStruct, shortcut: "Ctrl+V" },
        { label: t("edit.delete"), action: () => deleteSelected(), disabled: !sel.ids.length || !canStruct, shortcut: "Entf" },
        "sep",
        { label: t("edit.renumber"), action: () => doRenumber(false), disabled: !canStruct },
        { label: t("edit.renumberContinuous"), action: () => doRenumber(true), disabled: !canStruct },
        { label: t("edit.bookmark"), action: toggleBookmark, disabled: !sel.ids.length || doc.readOnly },
        { label: t("edit.bulk"), action: () => setDialog("bulk"), disabled: !has || !canStruct || !can(P, "bulk") },
      ],
    },
    {
      label: t("menu.view"),
      items: [
        { label: t("view.toolbar"), checked: L.toolbar, action: () => setLayout({ toolbar: !L.toolbar }) },
        { label: t("view.projectPanel"), checked: L.project && !!proj, disabled: !proj, action: () => setLayout({ project: !L.project }) },
        { label: t("view.properties"), checked: L.props, action: () => setLayout({ props: !L.props }) },
        { label: t("view.dockRight"), checked: L.propsDock === "right", disabled: !L.props, action: () => setLayout({ propsDock: "right" }) },
        { label: t("view.dockBottom"), checked: L.propsDock === "bottom", disabled: !L.props, action: () => setLayout({ propsDock: "bottom" }) },
        { label: t("view.compact"), checked: L.density === "compact", action: () => setLayout({ density: L.density === "compact" ? "normal" : "compact" }) },
        "sep",
        { label: t("view.columns.costGroup"), checked: L.columns.find((c) => c.id === "costGroup")?.visible, action: () => setLayout({ columns: L.columns.map((c) => (c.id === "costGroup" ? { ...c, visible: !c.visible } : c)) }) },
        { label: t("view.columns.calc"), checked: L.columns.some((c) => c.id === "clientTotal" && c.visible), action: () => {
          const on = !L.columns.some((c) => c.id === "clientTotal" && c.visible);
          setLayout({ columns: L.columns.map((c) => (["markup", "clientUnitPrice", "clientTotal"].includes(c.id) ? { ...c, visible: on } : c)) });
        } },
        { label: t("view.columns.note"), checked: L.columns.find((c) => c.id === "note")?.visible, action: () => setLayout({ columns: L.columns.map((c) => (c.id === "note" ? { ...c, visible: !c.visible } : c)) }) },
        "sep",
        { label: t("view.expandAll"), action: () => setCollapsed(new Set()), disabled: !has },
        { label: t("view.collapseAll"), action: () => setCollapsed(new Set(allGroupIds())), disabled: !has },
        "sep",
        { label: t("view.preset.calc"), checked: prefs.activeView === "calc", action: () => applyView("calc", builtinViews.calc) },
        { label: t("view.preset.compact"), checked: prefs.activeView === "compact", action: () => applyView("compact", builtinViews.compact) },
        ...Object.entries(prefs.views).map(([name, l]) => ({ label: name, checked: prefs.activeView === name, action: () => applyView(name, l) })),
        { label: t("view.saveAs"), action: saveViewAs },
        { label: t("view.deleteView"), action: deleteView, disabled: !prefs.activeView || !prefs.views[prefs.activeView] },
        "sep",
        { label: t("view.reset"), action: () => setPrefs({ ...prefs, layout: defaultLayout(), activeView: null }) },
      ],
    },
    {
      label: t("menu.extras"),
      items: [
        { label: t("extras.check"), action: () => setDialog("check"), disabled: !has },
        { label: t("extras.convert"), action: () => setDialog("convert"), disabled: !has || !can(P, "convertCurrency") || doc.readOnly },
        { label: t("extras.applyClientPrices"), action: applyClientPrices, disabled: !has || !canPrices },
        "sep",
        { label: t("extras.settings"), action: () => setDialog("settings") },
      ],
    },
    { label: t("menu.help"), items: [{ label: t("help.about"), action: () => setDialog("about") }] },
  ];

  const mainTabs = [
    { id: "lv", label: t("tab.lv"), module: 1 },
    { id: "bids", label: t("tab.bids"), module: 2 },
    { id: "comparison", label: t("tab.comparison"), module: 2 },
    { id: "contract", label: t("tab.contract"), module: 4 },
    { id: "billing", label: t("tab.billing"), module: 4 },
    { id: "project", label: t("tab.project"), module: 6 },
  ];

  const disp = lv?.settings.displayCurrency;
  const cur = lv?.settings.currency;

  return (
    <I18nContext.Provider value={i18n}>
    <LayoutContext.Provider value={layoutApi}>
      <div className={`app profile-${P} density-${L.density}`}>
        <header className="menubar">
          <div className="brand">wonga</div>
          {menus.map((m) => <Menu key={m.label} label={m.label} items={m.items} />)}
          <div className="spacer" />
          {P === "bidder" && <span className="pill bidder">{t("app.bidderMode")}</span>}
          {doc.readOnly && <span className="pill warn">{doc.lockedBy ? t("app.lockedBy", { who: doc.lockedBy }) : t("app.readOnly")}</span>}
          <select className="lang" value={prefs.lang} onChange={(e) => setPrefs({ ...prefs, lang: e.target.value as Prefs["lang"] })}>
            <option value="de">DE</option><option value="en">EN</option><option value="ko">KO</option>
          </select>
        </header>

        <nav className="maintabs">
          {mainTabs.map((m) => (
            <button key={m.id} className={m.id === "lv" ? "on" : ""} disabled={m.module > 1} title={m.module > 1 ? t("tab.comingModule", { n: m.module }) : undefined}>
              {m.label}
            </button>
          ))}
        </nav>

        {!lv ? (
          <div className="empty">
            <div className="empty-card">
              <h1>wonga</h1>
              <p>{t("dlg.aboutText", { v: version })}</p>
              <div className="empty-actions">
                <button className="primary" onClick={fileNew} disabled={!can(P, "editStructure")}>{t("file.new")}</button>
                <button onClick={fileOpen}>{t("file.open")}</button>
                <button onClick={fileSample}>{t("file.sample")}</button>
                <button onClick={importExcel} disabled={!can(P, "excelImport")}>{t("file.importExcel")}</button>
                <button onClick={() => setDialog("offer")} disabled={!can(P, "editStructure")}>{t("file.importOffer")}</button>
              </div>
              {!isTauri && <p className="hint">{t("app.browserMode")}</p>}
            </div>
          </div>
        ) : (
          <div className="workspace">
            {L.toolbar && <aside className="toolbar">
              <button title={t("tool.newGroup")} disabled={!canStruct} onClick={() => newGroup(false)}><Icon name="group" /></button>
              <button title={t("tool.newSubGroup")} disabled={!canStruct} onClick={() => newGroup(true)}><Icon name="subgroup" /></button>
              <button title={t("tool.newPosition")} disabled={!canStruct} onClick={newPosition}><Icon name="plus" /></button>
              <hr />
              <button title={formatSupports("newTexts") ? t("tool.newHint") : t("fmt.unsupported")} disabled={!canStruct || !formatSupports("newTexts")} onClick={() => newText("hint")}><Icon name="info" /></button>
              <button title={formatSupports("newTexts") ? t("tool.newExecution") : t("fmt.unsupported")} disabled={!canStruct || !formatSupports("newTexts")} onClick={() => newText("execution")}><Icon name="exec" /></button>
              <button title={formatSupports("newTexts") ? t("tool.newPreamble") : t("fmt.unsupported")} disabled={!canStruct || !formatSupports("newTexts")} onClick={() => newText("preamble")}><Icon name="para" /></button>
              <hr />
              <button title={t("edit.undo")} disabled={!docApi.canUndo} onClick={docApi.undo}><Icon name="undo" /></button>
              <button title={t("edit.redo")} disabled={!docApi.canRedo} onClick={docApi.redo}><Icon name="redo" /></button>
              <button title={t("edit.delete")} disabled={!sel.ids.length || !canStruct} onClick={() => deleteSelected()}><Icon name="trash" /></button>
              <hr />
              <button title={t("edit.renumber")} disabled={!canStruct} onClick={() => doRenumber(false)}><Icon name="renumber" /></button>
              <button title={t("edit.bulk")} disabled={!canStruct} onClick={() => setDialog("bulk")}><Icon name="gear" /></button>
              <button title={t("extras.check")} onClick={() => setDialog("check")}><Icon name="check" /></button>
            </aside>}

            {proj && L.project && (
              <nav className="project-panel" style={{ width: L.projectWidth }}>
                <div className="pp-head" title={proj.project.description}>
                  <small>{t("project.title")}</small>
                  <b>{proj.project.name || "-"}</b>
                  {proj.project.client && <small>{proj.project.client}</small>}
                </div>
                {proj.project.lvs.map((r) => (
                  <button key={r.fileName} className={r.fileName.toLowerCase() === doc.name.toLowerCase() ? "on" : ""}
                    onClick={() => openProjectLv(r.fileName)} title={r.fileName}>
                    <span>{r.title || r.fileName}</span>
                    <small>{formatNumber(D(r.net || 0), 2, locale)} {proj.project.currencySymbol}</small>
                  </button>
                ))}
                <div className="pp-sum">
                  <small>{t("project.netTotal")}</small>
                  <b>{formatNumber(proj.project.lvs.reduce((a, r) => a.plus(D(r.net || 0)), D(0)), 2, locale)} {proj.project.currencySymbol}</b>
                </div>
              </nav>
            )}
            {proj && L.project && <Splitter dir="x" title={t("view.dragResize")} onDrag={(d) => dragTo("projectWidth", d, 1)} onEnd={endDrag} />}
            <div className={`main-area dock-${L.propsDock}`}>
            <main className="center">
              {totals && (
                <LvTable
                  lv={lv}
                  totals={totals}
                  prices={prices!}
                  selection={sel}
                  onSelect={setSel}
                  collapsed={collapsed}
                  onToggle={(id) => setCollapsed((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; })}
                  columns={L.columns}
                  onColumnsChange={(columns) => setLayout({ columns })}
                  compact={L.density === "compact"}
                  enterMovesDown={prefs.enterMovesDown}
                  canEditStructure={canStruct}
                  canEditPrices={canPrices}
                  onEdit={onEdit}
                  onMove={(ids, anchor, mode) => mutate((d) => moveNodes(d, ids, anchor, mode))}
                  onOpenProperties={() => setLayout({ props: true })}
                  onKey={onKey}
                  onError={(m) => fail(new Error(m))}
                />
              )}
            </main>

            {L.props && totals && (
              <Splitter dir={L.propsDock === "right" ? "x" : "y"} title={t("view.dragResize")}
                onDrag={(d) => (L.propsDock === "right" ? dragTo("propsWidth", d, -1) : dragTo("propsHeight", d, -1))} onEnd={endDrag} />
            )}
            {L.props && totals && (
              <aside className="properties" style={L.propsDock === "right" ? { width: L.propsWidth } : { height: L.propsHeight }}>
                <PropertiesPanel
                  lv={lv}
                  totals={totals}
                  node={selectedNode as never}
                  readOnly={doc.readOnly}
                  canEditStructure={canStruct}
                  canEditPrices={canPrices}
                  canEditSettings={can(P, "editSettings")}
                  stripPaste={prefs.stripPasteFormatting}
                  update={mutate}
                  prices={prices!}
                  projectMarkup={proj ? { value: projectMarkup, onChange: (v) => void updateProjectExtras((ex) => { ex.markup = v; }) } : null}
                />
              </aside>
            )}
            </div>
          </div>
        )}

        <footer className="statusbar">
          <span className="file">{lv ? doc.name || t("app.untitled") : ""}{(doc.dirty || proj?.sidecarDirty) && <span className="dirty" title={t("app.unsaved")}> ●</span>}</span>
          <div className="spacer" />
          {lv && totals && cur && (
            <>
              <span>{t("sum.net")}: <b>{formatMoney(totals.net, cur, locale)}</b></span>
              <span>{t("sum.vat", { rate: formatNumber(lv.settings.vatRate, 1, locale) })}: {formatMoney(totals.vat, cur, locale)}</span>
              <span>{t("sum.gross")}: <b>{formatMoney(totals.gross, cur, locale)}</b></span>
              {prices && (
                <>
                  <span className="calc-sum" title={t("calc.statusHint")}>{t("calc.purchaseNet")}: {formatMoney(prices.purchaseNet, cur, locale)}</span>
                  <span>{t("calc.clientNet")}: <b>{formatMoney(prices.clientNet, cur, locale)}</b></span>
                  <span className={prices.markupAmount.isNegative() ? "margin-neg" : ""}>{t("calc.margin")}: {formatMoney(prices.markupAmount, cur, locale)}{!prices.purchaseNet.isZero() && ` (${formatNumber(prices.markupAmount.div(prices.purchaseNet).mul(100).toString(), 1, locale)} %)`}</span>
                </>
              )}
              <span className="disp">
                {t("sum.displayIn")}{" "}
                <select
                  value={disp?.code ?? cur.code}
                  onChange={(e) => {
                    const code = e.target.value;
                    mutate((d) => {
                      if (code === d.settings.currency.code) d.settings.displayCurrency = undefined;
                      else {
                        const preset = CURRENCY_PRESETS.find((c) => c.code === code)!;
                        d.settings.displayCurrency = { ...preset, rate: d.settings.displayCurrency?.rate ?? "1" };
                      }
                    });
                  }}
                >
                  {[cur, ...CURRENCY_PRESETS.filter((c) => c.code !== cur.code)].map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
                </select>
                {disp && (
                  <>
                    {" "}{t("sum.rate")}{" "}
                    <input
                      className="rate"
                      defaultValue={disp.rate}
                      key={disp.code}
                      onBlur={(e) => {
                        const v = e.target.value.replace(",", ".");
                        if (Number(v) > 0) mutate((d) => void (d.settings.displayCurrency = { ...d.settings.displayCurrency!, rate: v }));
                      }}
                    />
                    {" = "}{formatMoney(totals.gross.mul(D(disp.rate)), disp, locale)}
                  </>
                )}
              </span>
            </>
          )}
        </footer>

        {toast && <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>{toast.msg}</div>}

        {dialog === "check" && lv && <CheckDialog lv={lv} onClose={() => setDialog(null)} onJump={jumpTo} />}
        {dialog === "convert" && lv && (
          <ConvertDialog lv={lv} onClose={() => setDialog(null)} onConvert={(c, rate) => {
            setDialog(null);
            try {
              const next = convertLv(lv, c, rate);
              mutate((d) => Object.assign(d, next));
            } catch (e) { fail(e); }
          }} />
        )}
        {dialog === "bulk" && <BulkDialog hasSelection={sel.ids.length > 0} onClose={() => setDialog(null)} onApply={applyBulk} />}
        {dialog === "excelExport" && <ExcelExportDialog onClose={() => setDialog(null)} onExport={exportExcel} />}
        {dialog === "partial" && <PartialImportDialog onClose={() => setDialog(null)} onPick={partialImport} />}
        {dialog === "settings" && <SettingsDialog prefs={prefs} onClose={() => setDialog(null)} onChange={setPrefs} />}
        {dialog === "budget" && lv && (
          <BudgetDialog project={proj?.project ?? null} onClose={() => setDialog(null)} onExport={exportBudget}
            initial={initialBudgetForm(proj?.project ?? null, lv.settings.currency.code, { client: lv.meta.client, creator: lv.meta.author, vat: lv.settings.vatRate })} />
        )}
        {dialog === "offer" && (
          <OfferImportDialog lv={doc.readOnly ? null : lv} project={proj?.project ?? null} onClose={() => setDialog(null)} onImport={importOffer} onError={fail} />
        )}
        {dialog === "about" && (
          <Modal title={t("help.about")} onClose={() => setDialog(null)}>
            <p>{t("dlg.aboutText", { v: version })}</p>
          </Modal>
        )}
      </div>
    </LayoutContext.Provider>
    </I18nContext.Provider>
  );
}
