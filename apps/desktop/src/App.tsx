import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  bulkEdit, cloneWithNewIds, codecForExtension, convertLv, createGroup, createLv, createPosition, createText, CURRENCY_PRESETS,
  D, exportLvToExcel, findNode, formatMoney, formatNumber, importLvFromExcel, insertNode, locate, moveNodes,
  aslvCodec, isAsproj, normalizeForAslv, readAsproj, updateProjectLv, writeAsproj, type Project,
  partialImportFromExcel, readLv, removeNodes, renumber, renumberExecutionTexts, splitShares, StructureError, suggestOz, walk,
  type Id, type Lv, type LvNode, type TextKind, type GroupNode, canInsert,
  walk as walkNodes, addBidder, addOfferCsvToLv, applyBidderPrices, bidderPricesFromOfferCsv, errorInfo, log, applyClientPricesToCostEstimate, applyProjectSidecar, applySidecar, computeClientPrices, createProject, emptyLvExtras,
  DEFAULT_COMPANY_FOOTER, emptyProjectExtras, exportBudgetXlsx, extractProjectSidecar, extractSidecar, lvSidecarText, readSidecar, writeSidecar,
  type ForeignCurrency, type ProjectExtras, missingProjectMaster, currencyFromText, resetClientPrice, setClientTotal, setClientUnitPrice,
} from "@ava/core";
import { I18nContext, translator } from "./i18n";
import { can, formatSupports, isFirstRun, loadPrefs, savePrefs, touchRecent, type Prefs, type RecentFile } from "./prefs";
import { clamp, defaultLayout, LayoutContext, normalizeLayout, presetViews, type Layout, type LayoutApi } from "./layout";
import { unzipSync, zipSync } from "fflate";
import {
  appInfo, baseName, type OpenedBytes, closeDoc, confirmDialog, dirOf, isTauri, joinPath, openBytesAt, pickAndOpenBytes, pickAndReadBytes, logOpenDir, logExportBundle,
  saveDocBytes, saveTextAt, writeBytesAs, readBytesAt, writeBytesAt, downloadFile, dirCreate, fileExists, joinDir,
} from "./platform";
import {
  addLvToProject, baseOfProjectPath, budgetFileName, createLvForProject, createProjectFromMaster, legacySidecarPaths, lvFileName, projectFileBase,
  projectFileName, projectMaster, importLvIntoProject, moveLvInProject, uniqueLvFileName, removeLvFromProject, renameProjectLv, sidecarPath as sidecarName, syncProjectMasterToLv, updateProjectMaster, type ProjectMaster,
} from "./coreBridge";
import { LanguageDialog, NameDialog, ProjectMasterDialog, ProjectWizard, targetDir, type WizardInitial, type WizardResult } from "./components/ProjectWizard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import {
  base64ToBytes, bytesToBase64, deleteSnapshot, heartbeat, installBrowserCleanExit, listSnapshots, RECOVERY_INTERVAL_MS, registerSnapshotBuilder, SESSION, snapshotNow,
  type RecoverySnapshot,
} from "./recovery";
import { BudgetDialog, initialBudgetForm, type BudgetForm } from "./components/BudgetDialog";
import { OfferImportDialog, type OfferImportResult } from "./components/OfferImportDialog";

/** Number of positions in an LV, for log entries. */
const positionCount = (l: Lv) => { let n = 0; walkNodes(l.nodes, (x) => { if (x.type === "position") n++; }); return n; };
import { useDocument, type Selection } from "./store";
import { LvTable } from "./components/LvTable";
import { Icon } from "./components/Icon";
import { renderFooterImage } from "./footerImage";
import { PropertiesPanel } from "./components/PropertiesPanel";
import { PriceCheckView } from "./components/PriceCheckView";
import { PriceComparisonView } from "./components/PriceComparisonView";
import { BulkDialog, CheckDialog, ConvertDialog, ExcelExportDialog, Modal, PartialImportDialog, SettingsDialog } from "./components/Dialogs";

type MenuItem = { label: string; action?: () => void; disabled?: boolean; shortcut?: string; checked?: boolean; title?: string } | "sep";
type Module = "lv" | "bids" | "comparison";
/** Long exports and imports are cancelled after this time instead of freezing the window. */
export const TASK_TIMEOUT_MS = 60_000;
/** Guard dialogs for client exports. */
type Guard = { kind: "noProject" } | { kind: "master"; missing: string[] };
type DialogKind = null | "importLv" | "check" | "convert" | "bulk" | "excelExport" | "partial" | "settings" | "about" | "budget" | "offer" | "wizard" | "addLv" | "projectMaster";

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
  /** File name of the .asproj (also for zip and browser projects). */
  fileName?: string;
  /** Browser only: LV order changed, the .asproj is downloaded with the next save. */
  projDirty?: boolean;
}

/** Sidecar bytes from an in-memory file map: "_quote" first, then the old names. */
function sidecarFromFiles(files: Map<string, Uint8Array>, name: string): Uint8Array | undefined {
  for (const n of [sidecarName(name), ...legacySidecarPaths(name)]) {
    const b = files.get(n.toLowerCase());
    if (b) return b;
  }
  return undefined;
}

/** Sidecar bytes next to a file on disk: "_quote" first, then the old names (desktop only). */
async function sidecarAt(path: string): Promise<Uint8Array | null> {
  for (const n of [sidecarName(path), ...legacySidecarPaths(path)]) {
    const b = await readBytesAt(n);
    if (b) return b;
  }
  return null;
}

/** Decodes a data URL (logo in the prefs) to bytes. */
function dataUrlBytes(url: string): Uint8Array {
  const b = atob(url.slice(url.indexOf(",") + 1));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();
const XLS_FILTERS = [{ name: "Excel / CSV", extensions: ["xlsx", "xls", "csv"] }];
const CLIP_TAG = "quote-nodes";
let clipFallback = "";

function Menu({ label, items, title }: { label: string; items: MenuItem[]; title?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu" onMouseLeave={() => setOpen(false)}>
      <button className={open ? "on" : ""} onClick={() => setOpen(!open)} title={title}>{label}</button>
      {open && (
        <div className="menu-pop">
          {items.map((it, i) =>
            it === "sep" ? <hr key={i} /> : (
              <button key={i} disabled={it.disabled} title={it.title} onClick={() => { setOpen(false); it.action?.(); }}>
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

/** Bytes of a codec result (string or bytes). */
const asBytes = (x: string | Uint8Array) => (typeof x === "string" ? new TextEncoder().encode(x) : x);

export default function App({ recoverOwn = false }: { recoverOwn?: boolean }) {
  const [firstRun, setFirstRun] = useState(isFirstRun);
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
    setSectionOrder: (scope, order) => setLayout({ sections: { ...L.sections, [scope]: order } }),
    activeTab: (scope) => L.activeTab[scope],
    setActiveTab: (scope, id) => setLayout({ activeTab: { ...L.activeTab, [scope]: id } }),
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
  const [module, setModule] = useState<Module>("lv");

  /** Updates the "recently used" list (start page). */
  const addRecent = (path: string, name: string, kind: RecentFile["kind"]) => setPrefsState((cur) => {
    const next = { ...cur, recent: touchRecent(cur.recent, { path, name, kind }) };
    savePrefs(next);
    return next;
  });
  const setRecent = (recent: RecentFile[]) => setPrefsState((cur) => {
    const next = { ...cur, recent };
    savePrefs(next);
    return next;
  });

  layoutApi.unsupportedTitle = t("fmt.unsupported");
  const projectMarkup = proj?.project.quote?.markup;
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
  /** Shows the error and writes it to the log with area and file name. */
  const fail = (e: unknown, area = "ui", context: Record<string, unknown> = {}) => {
    const raw = e instanceof Error ? e.message : String(e);
    log.error(area, t(raw), { file: doc.name || undefined, ...context, ...errorInfo(e) });
    setToast({ msg: t(raw), kind: "error" });
  };
  const openLogDir = () => logOpenDir().catch((e) => setToast({ msg: String(e), kind: "error" }));

  /* ---------- long tasks: wait hint and timeout ---------- */

  const [busy, setBusy] = useState<string | null>(null);
  /**
   * Runs a long computation (export, import) with a wait hint. After TASK_TIMEOUT_MS
   * it rejects with "error.timeout" so the window stays usable. File dialogs stay
   * outside, the user may take as long as needed to pick a file.
   */
  const withBusy = async <T,>(label: string, fn: () => Promise<T> | T, timeoutMs = TASK_TIMEOUT_MS): Promise<T> => {
    setBusy(label);
    // Let the browser paint the wait hint before synchronous work starts.
    await new Promise((r) => setTimeout(r, 30));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("error.timeout")), timeoutMs); }),
      ]);
    } catch (e) {
      if (e instanceof Error && e.message === "error.timeout") log.error("app", "Zeitüberschreitung", { task: label, ms: Date.now() - started });
      throw e;
    } finally {
      clearTimeout(timer);
      setBusy(null);
    }
  };

  /* ---------- guards for client exports ---------- */

  const [guard, setGuard] = useState<Guard | null>(null);
  const [wizardInit, setWizardInit] = useState<WizardInitial | undefined>(undefined);

  /* ---------- automatic recovery ---------- */

  const stateRef = useRef({ doc, proj });
  stateRef.current = { doc, proj };
  const buildSnapshot = (reason: string): RecoverySnapshot | null => {
    const { doc: d, proj: p } = stateRef.current;
    if (!d.lv && !p) return null;
    let docPart: RecoverySnapshot["doc"] = null;
    if (d.lv) {
      try {
        docPart = { name: d.name, path: d.path, dirty: d.dirty, aslv: bytesToBase64(asBytes(aslvCodec.write(d.lv))), sidecar: lvSidecarText(d.lv) };
      } catch (e) {
        log.warn("recovery", "LV nicht für die Wiederherstellung lesbar", { reason, ...errorInfo(e) });
      }
    }
    let projPart: RecoverySnapshot["project"] = null;
    if (p) {
      try {
        projPart = { fileName: p.fileName ?? null, path: p.path, asproj: writeAsproj(p.project), sidecar: writeSidecar(extractProjectSidecar(p.project)) };
      } catch (e) {
        log.warn("recovery", "Projekt nicht für die Wiederherstellung lesbar", { reason, ...errorInfo(e) });
      }
    }
    if (!docPart && !projPart) return null;
    return { version: 1, session: SESSION, savedAt: new Date().toISOString(), reason, doc: docPart, project: projPart };
  };
  useEffect(() => {
    registerSnapshotBuilder(buildSnapshot);
    installBrowserCleanExit();
    void heartbeat();
    const beat = setInterval(() => void heartbeat(), 20_000);
    const timer = setInterval(() => void snapshotNow("timer"), RECOVERY_INTERVAL_MS);
    return () => { clearInterval(beat); clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [recoverList, setRecoverList] = useState<RecoverySnapshot[] | null>(null);
  useEffect(() => {
    void listSnapshots(recoverOwn).then((list) => {
      if (list.length) {
        log.warn("recovery", "Wiederherstellungsstände gefunden", { count: list.length, own: recoverOwn });
        setRecoverList(list);
      }
    });
  }, [recoverOwn]);
  const exportLogs = async () => {
    try {
      const d = new Date();
      const n = await logExportBundle(`quote-logs-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.zip`);
      if (n !== null) info(t("log.exported", { n }));
    } catch (e) {
      fail(e, "app", { op: "log_export_bundle" });
    }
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
        return await loadLvBytes(b, { path: null, name: fileName, readOnly: false, lockedBy: null }, sidecarFromFiles(proj.files, fileName));
      }
      if (!proj.path) return;
      const r = await openBytesAt(joinPath(dirOf(proj.path), fileName));
      await loadLvBytes(r.bytes, { path: r.path, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy }, await sidecarAt(r.path));
    } catch (e) {
      fail(e, "file", { op: "openProjectLv", lv: fileName });
    }
  };

  const openProject = async (project: Project, path: string | null, files?: Map<string, Uint8Array>, projFile?: string) => {
    if (proj?.path && proj.path !== path) await closeDoc(proj.path);
    const sc = files && projFile ? sidecarFromFiles(files, projFile) : path ? await sidecarAt(path) : null;
    applyProjectSidecar(project, readSidecar(sc));
    setProj({ project, path, files, fileName: path ? baseName(path) : projFile });
    const first = project.lvs[0]?.fileName;
    if (!first) return;
    if (files) {
      const b = files.get(first.toLowerCase());
      if (b) await loadLvBytes(b, { path: null, name: first, readOnly: false, lockedBy: null }, sidecarFromFiles(files, first));
    } else if (path) {
      const r = await openBytesAt(joinPath(dirOf(path), first));
      await loadLvBytes(r.bytes, { path: r.path, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy }, await sidecarAt(r.path));
    }
  };

  const fileOpen = async () => {
    if (!(await confirmDiscard())) return;
    try {
      const r = await pickAndOpenBytes(DOC_FILTERS);
      if (!r) return;
      await openOpened(r);
      log.info("file", "Datei geöffnet", { file: r.name });
    } catch (e) {
      fail(e, "file", { op: "open" });
    }
  };

  /** Opens a recent entry by path (desktop app only). A missing file can be removed from the list. */
  const openRecent = async (e: RecentFile) => {
    if (!isTauri) return info(t("recent.browserHint"));
    if (!(await confirmDiscard())) return;
    let r: OpenedBytes;
    try {
      r = await openBytesAt(e.path);
    } catch {
      if (await confirmDialog(t("recent.missing", { path: e.path }))) setRecent(prefs.recent.filter((x) => x.path !== e.path));
      return;
    }
    try { await openOpened(r); } catch (err) { fail(err, "file", { op: "openRecent", path: e.path }); }
  };

  /** Shared open logic for a picked or recent file (zip, project or LV). */
  const openOpened = async (r: OpenedBytes) => {
    const recentPath = isTauri ? r.path : r.name;
    {
      const ext = r.name.split(".").pop()?.toLowerCase() ?? "";
      if (ext === "zip") {
        const files = new Map<string, Uint8Array>();
        const entries = Object.entries(unzipSync(r.bytes));
        for (const [k, v] of entries) files.set(baseName(k).toLowerCase(), v);
        const pf = [...files.keys()].find((k) => k.endsWith(".asproj"));
        // Keep the original case of the project file name, it is the base for new LV file names.
        const pfName = pf ? baseName(entries.find(([k]) => baseName(k).toLowerCase() === pf)![0]) : "";
        if (pf) { await openProject(readAsproj(files.get(pf)!), null, files, pfName); return addRecent(recentPath, r.name, "project"); }
        const lf = [...files.keys()].find((k) => k.endsWith(".aslv"));
        if (!lf) return fail(new Error("project.emptyZip"));
        setProj(null);
        await loadLvBytes(files.get(lf)!, { path: null, name: lf, readOnly: false, lockedBy: null }, sidecarFromFiles(files, lf));
        return addRecent(recentPath, r.name, "lv");
      }
      if (ext === "asproj" || isAsproj(r.bytes)) { await openProject(readAsproj(r.bytes), isTauri ? r.path : null); return addRecent(recentPath, r.name, "project"); }
      if (proj && !proj.project.lvs.some((x) => x.fileName.toLowerCase() === r.name.toLowerCase())) setProj(null);
      await loadLvBytes(r.bytes, { path: isTauri ? r.path : null, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy }, isTauri ? await sidecarAt(r.path) : null);
      addRecent(recentPath, r.name, "lv");
    }
  };

  const fileSave = async (as = false) => {
    if (!lv) return;
    if (doc.readOnly && !as) return fail(new Error("error.readOnly"));
    try {
      const legacyPath = doc.path && /\.aslv$/i.test(doc.path) ? doc.path : null;
      const base = (lv.meta.lvName || "LV").replace(/[\\/:*?"<>|]/g, "_");
      const inProject = proj?.project.lvs.find((r) => r.fileName.toLowerCase() === doc.name.toLowerCase())?.fileName;
      const file = inProject ?? `${base}.aslv`;
      const suggested = proj?.path ? joinPath(dirOf(proj.path), file) : file;
      const path = await saveDocBytes(as ? null : legacyPath, suggested, aslvCodec.write(lv) as Uint8Array, SAVE_FILTERS);
      if (!path) return;
      if (doc.path && doc.path !== path) await closeDoc(doc.path);
      const name = baseName(path);
      await saveLvSidecar(path, name, lv);
      docApi.markSaved(isTauri ? path : (null as unknown as string), name);
      addRecent(isTauri ? path : name, name, "lv");
      if (proj && (!proj.path || dirOf(proj.path) === dirOf(path))) {
        const project = updateProjectLv(proj.project, name, lv);
        if (!isTauri && proj.projDirty) downloadFile(proj.fileName || `${safeName(project.name || "Projekt")}.asproj`, writeAsproj(project), "application/xml");
        if (!isTauri && proj.sidecarDirty) {
          const pName = proj.path ? baseName(proj.path) : `${safeName(project.name || "Projekt")}.asproj`;
          downloadFile(sidecarName(pName), writeSidecar(extractProjectSidecar(project)), "application/json");
        }
        setProj({ ...proj, project, sidecarDirty: false, projDirty: false });
        if (proj.path) await saveTextAt(proj.path, writeAsproj(project));
      }
      log.info("file", "LV gespeichert", { file: name, positions: positionCount(lv), net: totals?.net?.toString() });
      info(t("app.saved"));
    } catch (e) {
      fail(e, "file", { op: "save", path: doc.path });
    }
  };

  /** Writes "<file>_quote" next to the .aslv. An existing sidecar is emptied rather than left stale. */
  const saveLvSidecar = async (path: string, name: string, l: Lv) => {
    const text = lvSidecarText(l);
    if (isTauri) {
      const sc = sidecarName(path);
      if (text) await writeBytesAt(sc, text);
      else if (await sidecarAt(path)) await writeBytesAt(sc, writeSidecar(extractSidecar(l)));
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
    const ex: ProjectExtras = structuredClone(proj.project.quote ?? emptyProjectExtras());
    fn(ex);
    const project = { ...proj.project, quote: ex };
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
    if (!proj) void deleteSnapshot();
  };

  const closeProject = async () => {
    if (!(await confirmDiscard())) return;
    await closeDoc(doc.path);
    if (proj?.path) await closeDoc(proj.path);
    docApi.close();
    setProj(null);
    void deleteSnapshot();
  };

  /* ---------- projects: wizard, add / rename / remove LV, master data ---------- */

  const [renameLv, setRenameLv] = useState<{ fileName: string; title: string } | null>(null);

  /** Creates the project and its LVs from the wizard, saves them and opens the first LV. */
  const createFromWizard = async (r: WizardResult) => {
    setDialog(null);
    setWizardInit(undefined);
    // Adopting the open LV keeps its content, so no discard question for it.
    const adopt = r.adopt && lv ? structuredClone(lv) : null;
    if (!adopt && !(await confirmDiscard())) return;
    await snapshotNow("project-create");
    try {
      setPrefsState((cur) => { const next = { ...cur, creator: r.master.creator }; savePrefs(next); return next; });
      const date = r.master.date;
      const base = projectFileBase(r.master, date);
      let project = createProjectFromMaster(r.master);
      const lvs = r.lvNames.map((n, i) => {
        const name = lvFileName(base, n);
        if (i === 0 && adopt) {
          // "Neues Projekt mit diesem LV": master data from the project, content from the open LV.
          const res = importLvIntoProject(project, adopt, n, name);
          return { name, lv: res.lv };
        }
        const l = createLvForProject(project, n);
        normalizeForAslv(l);
        return { name, lv: l };
      });
      for (const x of lvs) project = addLvToProject(project, x.name, x.lv);
      const pName = projectFileName(r.master, date);
      const projText = writeAsproj(project);
      if (isTauri && r.dir) {
        const folder = targetDir(r.dir, r.subfolder, base)!;
        await dirCreate(folder);
        for (const x of lvs) {
          const path = joinDir(folder, x.name);
          await saveDocBytes(path, x.name, aslvCodec.write(x.lv) as Uint8Array, SAVE_FILTERS);
          const sc = lvSidecarText(x.lv);
          if (sc) await writeBytesAt(sidecarName(path), sc);
          await closeDoc(path);
        }
        const pPath = joinDir(folder, pName);
        await saveTextAt(pPath, projText);
        await closeDoc(pPath);
        await closeDoc(doc.path);
        await openOpened(await openBytesAt(pPath));
      } else {
        const prefix = r.subfolder ? `${base}/` : "";
        const enc = new TextEncoder();
        const zipFiles: Record<string, Uint8Array> = { [prefix + pName]: enc.encode(projText) };
        const map = new Map<string, Uint8Array>([[pName.toLowerCase(), enc.encode(projText)]]);
        for (const x of lvs) {
          const b = aslvCodec.write(x.lv) as Uint8Array;
          zipFiles[prefix + x.name] = b;
          map.set(x.name.toLowerCase(), b);
          const sc = lvSidecarText(x.lv);
          if (sc) {
            zipFiles[prefix + sidecarName(x.name)] = enc.encode(sc);
            map.set(sidecarName(x.name).toLowerCase(), enc.encode(sc));
          }
        }
        downloadFile(`${base}.zip`, zipSync(zipFiles), "application/zip");
        await openProject(readAsproj(projText), null, map, pName);
        addRecent(`${base}.zip`, `${base}.zip`, "project");
      }
      log.info("project", "Projekt angelegt", { file: pName, lvs: lvs.length, folder: r.dir ?? "zip", adopted: !!adopt });
      info(t("wiz.done", { n: lvs.length }));
    } catch (e) {
      fail(e, "project", { op: "createProject" });
    }
  };

  /** Base for new LV file names: name of the project file without extension. */
  const projectBase = () => (proj?.fileName ? baseOfProjectPath(proj.fileName) : proj ? projectFileBase(projectMaster(proj.project), new Date()) : "");

  /** Saves the project file (desktop: with backup and lock check; browser: download). */
  const writeProject = async (project: Project, files?: Map<string, Uint8Array>) => {
    if (!proj) return;
    const text = writeAsproj(project);
    if (isTauri && proj.path) await saveTextAt(proj.path, text);
    else {
      files?.set((proj.fileName ?? "").toLowerCase(), new TextEncoder().encode(text));
      downloadFile(proj.fileName || `${projectBase()}.asproj`, text, "application/xml");
    }
  };

  const addLvToOpenProject = async (lvName: string) => {
    setDialog(null);
    if (!proj || !(await confirmDiscard())) return;
    await snapshotNow("project");
    try {
      const taken = new Set(proj.project.lvs.map((r) => r.fileName.toLowerCase()));
      const base = projectBase();
      let fileName = lvFileName(base, lvName);
      for (let i = 2; taken.has(fileName.toLowerCase()) || (isTauri && proj.path && (await fileExists(joinPath(dirOf(proj.path), fileName)))); i++) fileName = lvFileName(base, `${lvName} ${i}`);
      const next = createLvForProject(proj.project, lvName);
      normalizeForAslv(next);
      const project = addLvToProject(proj.project, fileName, next);
      await closeDoc(doc.path);
      if (isTauri && proj.path) {
        const path = joinPath(dirOf(proj.path), fileName);
        await saveDocBytes(path, fileName, aslvCodec.write(next) as Uint8Array, SAVE_FILTERS);
        await writeProject(project);
        setProj({ ...proj, project });
        docApi.load(next, { path, name: fileName });
        addRecent(path, fileName, "lv");
      } else {
        proj.files?.set(fileName.toLowerCase(), aslvCodec.write(next) as Uint8Array);
        await writeProject(project, proj.files);
        setProj({ ...proj, project });
        docApi.load(next, { path: null, name: fileName, dirty: true });
      }
      setSel({ primary: "lv", ids: [] });
      setCollapsed(new Set());
      log.info("project", "LV zum Projekt hinzugefügt", { file: fileName, project: proj.fileName });
      info(t("project.lvAdded", { file: fileName }));
    } catch (e) {
      fail(e, "project", { op: "addLv", lv: lvName });
    }
  };

  /* ---------- existing LV into the project, LV order ---------- */

  const [importSrc, setImportSrc] = useState<{ lv: Lv; srcName: string } | null>(null);

  /** Step 1: pick an .aslv (desktop: with its companion file). The original is only read. */
  const pickLvToImport = async () => {
    if (!proj) return;
    try {
      const r = await pickAndOpenBytes([{ name: "AVAPLAN LV", extensions: ["aslv"] }]);
      if (!r) return;
      const sc = isTauri ? await sidecarAt(r.path) : null;
      if (isTauri) await closeDoc(r.path);
      const l = applySidecar(readLv(r.bytes), readSidecar(sc));
      setImportSrc({ lv: l, srcName: r.name });
      setDialog("importLv");
    } catch (e) {
      fail(e, "project", { op: "pickImportLv" });
    }
  };

  /** File name for an imported or new LV that is free in the project (and on disk). */
  const freeLvFileName = async (lvName: string) => {
    if (!proj) return "";
    let name = uniqueLvFileName(proj.project, lvFileName(projectBase(), lvName));
    if (isTauri && proj.path) {
      const taken: string[] = [];
      while (await fileExists(joinPath(dirOf(proj.path), name))) {
        taken.push(name);
        name = uniqueLvFileName(proj.project, lvFileName(projectBase(), lvName), taken);
      }
    }
    return name;
  };

  /** Step 2: copy under the standard name, master data from the project, add to the .asproj, open. */
  const importLvToProject = async (lvName: string) => {
    setDialog(null);
    const src = importSrc;
    setImportSrc(null);
    if (!proj || !src || !(await confirmDiscard())) return;
    await snapshotNow("project");
    try {
      const fileName = await freeLvFileName(lvName);
      const { project, lv: next } = importLvIntoProject(proj.project, src.lv, lvName, fileName);
      await closeDoc(doc.path);
      const bytes = aslvCodec.write(next) as Uint8Array;
      if (isTauri && proj.path) {
        const path = joinPath(dirOf(proj.path), fileName);
        await saveDocBytes(path, fileName, bytes, SAVE_FILTERS);
        await saveLvSidecar(path, fileName, next);
        await writeProject(project);
        setProj({ ...proj, project });
        docApi.load(next, { path, name: fileName });
        addRecent(path, fileName, "lv");
      } else {
        proj.files?.set(fileName.toLowerCase(), bytes);
        downloadFile(fileName, bytes);
        await saveLvSidecar(fileName, fileName, next);
        await writeProject(project, proj.files);
        setProj({ ...proj, project, projDirty: false });
        docApi.load(next, { path: null, name: fileName });
      }
      setSel({ primary: "lv", ids: [] });
      setCollapsed(new Set());
      log.info("project", "Bestehendes LV ins Projekt kopiert", { source: src.srcName, file: fileName, project: proj.fileName, positions: positionCount(next) });
      info(t("project.lvImported", { file: fileName }));
    } catch (e) {
      fail(e, "project", { op: "importLv", source: src.srcName });
    }
  };

  /** Moves an LV in the project list; desktop saves the .asproj at once, the browser marks it unsaved. */
  const moveProjectLv = async (from: number, to: number) => {
    if (!proj || from === to) return;
    await snapshotNow("project");
    try {
      const project = moveLvInProject(proj.project, from, to);
      if (project === proj.project) return;
      if (isTauri && proj.path) {
        await saveTextAt(proj.path, writeAsproj(project));
        setProj({ ...proj, project });
      } else {
        proj.files?.set((proj.fileName ?? "").toLowerCase(), new TextEncoder().encode(writeAsproj(project)));
        setProj({ ...proj, project, projDirty: true });
      }
      log.info("project", "LV-Reihenfolge geändert", { file: proj.project.lvs[from]?.fileName, from, to });
    } catch (e) {
      fail(e, "project", { op: "moveLv", from, to });
    }
  };
  const [dragLv, setDragLv] = useState<number | null>(null);
  const [addMenu, setAddMenu] = useState(false);

  /** Reads an LV of the project, changes it and writes it back (not the open one). Returns the changed LV. */
  const changeProjectLvFile = async (fileName: string, fn: (l: Lv) => void): Promise<Lv | null> => {
    if (!proj) return null;
    if (lv && fileName.toLowerCase() === doc.name.toLowerCase()) {
      let out: Lv | null = null;
      mutate((d) => { fn(d); out = d; });
      return out;
    }
    if (proj.files) {
      const b = proj.files.get(fileName.toLowerCase());
      if (!b) return null;
      const l = readLv(b);
      fn(l);
      proj.files.set(fileName.toLowerCase(), aslvCodec.write(l) as Uint8Array);
      return l;
    }
    if (!proj.path) return null;
    const path = joinPath(dirOf(proj.path), fileName);
    const b = await readBytesAt(path);
    if (!b) return null;
    const l = readLv(b);
    fn(l);
    await saveDocBytes(path, fileName, aslvCodec.write(l) as Uint8Array, SAVE_FILTERS);
    await closeDoc(path);
    return l;
  };

  const renameProjectLvTo = async (fileName: string, title: string) => {
    setRenameLv(null);
    if (!proj) return;
    await snapshotNow("project");
    try {
      await changeProjectLvFile(fileName, (l) => { l.meta.lvName = title; });
      const project = renameProjectLv(proj.project, fileName, title);
      await writeProject(project, proj.files);
      setProj({ ...proj, project, projDirty: false });
      log.info("project", "LV umbenannt", { file: fileName, title });
    } catch (e) {
      fail(e, "project", { op: "renameLv", lv: fileName });
    }
  };

  const removeProjectLv = async (fileName: string) => {
    if (!proj || !(await confirmDialog(t("project.removeConfirm", { file: fileName })))) return;
    await snapshotNow("project");
    try {
      const project = removeLvFromProject(proj.project, fileName);
      await writeProject(project, proj.files);
      setProj({ ...proj, project, projDirty: false });
      log.info("project", "LV aus Projekt entfernt", { file: fileName });
      info(t("project.lvRemoved", { file: fileName }));
    } catch (e) {
      fail(e, "project", { op: "removeLv", lv: fileName });
    }
  };

  const saveProjectMaster = async (m: ProjectMaster, syncLvs: boolean) => {
    setDialog(null);
    if (!proj) return;
    await snapshotNow("project");
    try {
      let project = updateProjectMaster(proj.project, m);
      const failed: string[] = [];
      if (syncLvs) {
        for (const r of project.lvs) {
          try {
            const l = await changeProjectLvFile(r.fileName, (x) => void syncProjectMasterToLv(project, x));
            if (l) project = addLvToProject(project, r.fileName, l); else failed.push(r.fileName);
          } catch (e) {
            failed.push(r.fileName);
            log.error("project", "Stammdaten nicht übernommen", { file: r.fileName, ...errorInfo(e) });
          }
        }
      }
      await writeProject(project, proj.files);
      setProj({ ...proj, project, projDirty: false });
      log.info("project", "Projekt-Stammdaten geändert", { file: proj.fileName, syncLvs, failed: failed.length });
      info(failed.length ? t("pm.partly", { list: failed.join(", ") }) : t("pm.done"));
    } catch (e) {
      fail(e, "project", { op: "projectMaster" });
    }
  };

  /** Master data for export file names: from the project, otherwise from the LV. */
  const exportMaster = () => {
    if (proj) return projectMaster(proj.project);
    return { client: (lv?.meta.client ?? "").split(/\r?\n/)[0] || "Kunde", project: lv?.meta.projectName || lv?.meta.lvName || "Projekt" };
  };

  const reportNormalized = (keys: string[]) => {
    if (keys.length) info(t("fmt.normalized", { list: keys.map((k) => t(k)).join(", ") }));
  };

  const importExcel = async () => {
    try {
      const f = await pickAndReadBytes(XLS_FILTERS);
      if (!f) return;
      await snapshotNow("import");
      const next = await withBusy(t("busy.import"), () => importLvFromExcel(f.bytes, lv ?? undefined));
      if (lv) next.meta = { ...lv.meta };
      reportNormalized(normalizeForAslv(next));
      log.info("excel", "Excel importiert", { file: f.name, positions: positionCount(next) });
      await startDoc(next, { name: "" });
    } catch (e) {
      fail(e, "excel", { op: "importExcel" });
    }
  };

  const partialImport = async (fields: Parameters<typeof partialImportFromExcel>[2]) => {
    setDialog(null);
    try {
      const f = await pickAndReadBytes(XLS_FILTERS);
      if (!f || !lv) return;
      await snapshotNow("import");
      let result = { updated: 0, unmatched: [] as string[] };
      let removed: string[] = [];
      mutate((d) => { result = partialImportFromExcel(d, f.bytes, fields); removed = normalizeForAslv(d); });
      log.info("excel", "Teilimport Excel", { file: f.name, updated: result.updated, unmatched: result.unmatched.length });
      info(t("dlg.partialDone", { n: result.updated, m: result.unmatched.length }));
      reportNormalized(removed);
    } catch (e) {
      fail(e, "excel", { op: "partialImport" });
    }
  };

  const exportExcel = async (o: { format: "xlsx" | "xls" | "csv"; includeLongText: boolean; includeFormulas: boolean }) => {
    setDialog(null);
    if (!lv) return;
    try {
      await snapshotNow("export");
      const bytes = await withBusy(t("busy.export"), () => exportLvToExcel(lv, o));
      if (await writeBytesAs(budgetFileName(exportMaster(), new Date()).replace(/\.xlsx$/, `.${o.format}`), bytes, [{ name: o.format.toUpperCase(), extensions: [o.format] }])) {
        log.info("excel", "Excel exportiert", { format: o.format, positions: positionCount(lv), bytes: bytes.length });
      }
    } catch (e) {
      fail(e, "excel", { op: "exportExcel" });
    }
  };

  /* ---------- client prices, budget, offers ---------- */

  const applyClientPrices = async () => {
    if (!lv || !prices) return;
    if (!(await confirmDialog(t("calc.applyConfirm", { from: formatMoney(prices.purchaseNet, lv.settings.currency, locale), to: formatMoney(prices.clientNet, lv.settings.currency, locale) })))) return;
    mutate((d) => {
      const next = applyClientPricesToCostEstimate(d, { defaultMarkup: projectMarkup, unitPriceDecimals: d.settings.unitPriceDecimals });
      // The project default would apply again on top of the new prices: neutralise it for this LV.
      if (projectMarkup && !D(projectMarkup).isZero() && next.quote) next.quote.markup = "0";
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
      return b ? applySidecar(readLv(b), readSidecar(sidecarFromFiles(proj.files, fileName))) : null;
    }
    if (!proj.path) return null;
    const path = joinPath(dirOf(proj.path), fileName);
    const b = await readBytesAt(path);
    return b ? applySidecar(readLv(b), readSidecar(await sidecarAt(path))) : null;
  };

  /** The open LV belongs to the open project (client exports need its master data). */
  const lvInProject = !!(lv && proj && proj.project.lvs.some((r) => r.fileName.toLowerCase() === doc.name.toLowerCase()));

  /** Opens the budget dialog, or explains why it is not possible (also for the shortcut). */
  const openBudget = () => {
    if (!lv) return;
    if (!proj || !lvInProject) {
      log.info("budget", "Budget ohne Projekt verhindert", { file: doc.name || undefined });
      return setGuard({ kind: "noProject" });
    }
    const missing = missingProjectMaster(proj.project);
    if (missing.length) return setGuard({ kind: "master", missing });
    setDialog("budget");
  };

  /** Guard dialog: start the project wizard with the open LV as the first LV. */
  const startProjectWithLv = () => {
    setGuard(null);
    if (!lv) return;
    const cur = lv.settings.currency.symbol;
    const [client = "", ...addr] = (lv.meta.client ?? "").split(/\r?\n/);
    setWizardInit({
      client: client.trim(), clientAddress: addr.join("\n").trim(), project: lv.meta.projectName ?? "", creator: lv.meta.author ?? "",
      vatRate: lv.settings.vatRate, currency: cur, lvNames: [lv.meta.lvName || doc.name.replace(/\.aslv$/i, "") || "LV 1"], adoptName: doc.name || t("app.untitled"),
    });
    setDialog("wizard");
  };

  const exportBudget = async (f: BudgetForm) => {
    setDialog(null);
    if (!lv) return;
    // Defensive: the menu is grey without project, but the dialog may be open from before.
    if (!proj || !lvInProject) return setGuard({ kind: "noProject" });
    await snapshotNow("export");
    try {
      // Free currency text: the LV currency when it matches, otherwise the typed text.
      const lvCur = lv.settings.currency;
      const budgetCur = f.currencyCode === lvCur.symbol || f.currencyCode === lvCur.code ? lvCur : currencyFromText(f.currencyCode, lvCur.decimals);
      const fc = f.foreign ? currencyFromText(f.foreign.code) : null;
      const foreign: ForeignCurrency | undefined = f.foreign && fc ? { code: fc.code, symbol: fc.symbol, rate: D(f.foreign.rate.replace(",", ".")).toString() } : undefined;
      const notIncluded = f.notIncluded.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const project = (await updateProjectExtras((ex) => {
        ex.budget = { ...ex.budget, layout: f.layout, language: f.language, client: f.client, creator: f.creator, foreignCurrency: foreign, notIncluded, footer: f.footer, includeGate: f.includeGate, vatRate: f.vatRate.replace(",", "."), currencyCode: f.currencyCode };
        for (const r of proj.project.lvs) ex.lvs[r.fileName] = { ...ex.lvs[r.fileName], include: !!f.include[r.fileName] };
        if (!foreign) delete ex.budget.foreignCurrency;
      })) ?? proj.project;
      const lvs: Lv[] = [];
      const bytes = await withBusy(t("busy.budget"), async () => {
        const missing: string[] = [];
        for (const r of proj.project.lvs) {
          if (!f.include[r.fileName]) continue;
          const l = await readProjectLv(r.fileName);
          if (l) lvs.push(l); else missing.push(r.fileName);
        }
        if (missing.length) info(t("budget.missing", { list: missing.join(", ") }));
        if (!lvs.length) throw new Error("budget.noLv");
        // Company text as picture in the page footer (Excel text footers are limited to 255 characters).
        const footerImage = f.layout === "local" ? await renderFooterImage(f.footer || DEFAULT_COMPANY_FOOTER) : null;
        return exportBudgetXlsx(project, lvs, f.layout, {
          footerImage,
          language: f.language,
          currency: budgetCur,
          foreignCurrency: foreign,
          date: f.date ? new Date(f.date + "T12:00:00") : new Date(),
          client: f.client,
          creator: f.creator,
          vatRate: D(f.vatRate.replace(",", ".")).toString(),
          notIncluded,
          includeGate: f.includeGate,
          footer: f.footer || undefined,
          defaultMarkup: project.quote?.markup,
          // undefined = default Cheil logo from the core, own logo from the prefs, null = no logo (Extras > Einstellungen > Firmendaten).
          ...(!prefs.company.showLogo ? { logo: null } : prefs.company.logo ? { logo: dataUrlBytes(prefs.company.logo) } : {}),
        });
      });
      if (await writeBytesAs(budgetFileName(projectMaster(project), new Date()), bytes, [{ name: "Excel", extensions: ["xlsx"] }], XLSX_MIME)) {
        log.info("budget", "Budget exportiert", { layout: f.layout, lvs: lvs.length, positions: lvs.reduce((a, l) => a + positionCount(l), 0), bytes: bytes.length });
        info(t("budget.done"));
      }
    } catch (e) {
      fail(e, "budget", { op: "exportBudget", layout: f.layout });
    }
  };

  /** Restores a recovery snapshot: LV as unsaved change, project with its sidecar. */
  const restoreSnapshot = async (snap: RecoverySnapshot) => {
    if (!(await confirmDiscard())) return;
    try {
      if (snap.project) {
        const project = readAsproj(snap.project.asproj);
        applyProjectSidecar(project, readSidecar(snap.project.sidecar));
        const onDisk = isTauri && !!snap.project.path;
        setProj({ project, path: onDisk ? snap.project.path : null, fileName: snap.project.fileName ?? undefined, files: onDisk ? undefined : new Map(), projDirty: !onDisk });
      } else setProj(null);
      if (snap.doc) {
        const next = applySidecar(readLv(base64ToBytes(snap.doc.aslv)), readSidecar(snap.doc.sidecar));
        await closeDoc(doc.path);
        docApi.load(next, { path: isTauri ? snap.doc.path : null, name: snap.doc.name, dirty: true });
        setSel({ primary: "lv", ids: [] });
        setCollapsed(new Set());
      }
      if (snap.session !== SESSION) await deleteSnapshot(snap.session);
      setRecoverList((l) => (l ? l.filter((x) => x.session !== snap.session) : l));
      log.info("recovery", "Wiederhergestellt", { session: snap.session, file: snap.doc?.name, project: snap.project?.fileName, savedAt: snap.savedAt });
      info(t("rec.restored"));
    } catch (e) {
      fail(e, "recovery", { op: "restore", session: snap.session });
    }
  };

  const discardSnapshots = async (list: RecoverySnapshot[]) => {
    for (const x of list) if (x.session !== SESSION) await deleteSnapshot(x.session);
    log.info("recovery", "Wiederherstellungsstände verworfen", { count: list.length });
    setRecoverList(null);
  };

  const importOffer = async (o: OfferImportResult) => {
    setDialog(null);
    const opts = { excludedLines: o.excludedLines };
    const n = o.csv.items.filter((x) => !o.excludedLines.includes(x.line)).length;
    const stats = { supplier: o.csv.meta.supplier, offerNo: o.csv.meta.offerNo, items: n, computedNet: o.csv.computedNet, offerNet: o.csv.meta.net ?? o.csv.total, excluded: o.excludedLines.length, target: o.target.kind };
    const tagMarkup = (d: Lv, groupId: Id) => {
      if (o.markup === undefined) return;
      d.quote ??= emptyLvExtras();
      d.quote.nodeMarkups[groupId] = o.markup;
    };
    await snapshotNow("import");
    try {
      if (o.target.kind === "bidder") {
        if (!lv) return;
        const tg = o.target;
        let applied = 0;
        let unmatched = 0;
        mutate((d) => {
          const id = tg.bidderId ?? addBidder(d, tg.newName || o.csv.meta.supplier || "Bieter").id;
          const m = bidderPricesFromOfferCsv(d, o.csv, { excludedLines: o.excludedLines });
          unmatched = m.unmatchedLines.length;
          applied = applyBidderPrices(d, id, m.prices, { overwrite: true });
        });
        log.info("offer-csv", "Angebot als Bieterpreise importiert", { ...stats, applied, unmatched });
        info(t("aiOffer.bidderDone", { n: applied, m: unmatched }));
        return;
      }
      if (o.target.kind === "current") {
        if (!lv) return;
        let gid: Id | null = null;
        const parentId = o.target.parentId;
        mutate((d) => {
          const g = addOfferCsvToLv(d, o.csv, { ...opts, parentId });
          tagMarkup(d, g.id);
          gid = g.id;
        });
        if (gid) jumpTo(gid);
        log.info("offer-csv", "Angebot importiert", stats);
        info(t("offer.done", { n }));
        return;
      }
      if (!(await confirmDiscard())) return;
      const next = applySidecar(createLv({ meta: { ...createLv().meta, lvName: o.target.name, projectName: proj?.project.name ?? "", client: proj?.project.client ?? "" } }), null);
      const g = addOfferCsvToLv(next, o.csv, opts);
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
      log.info("offer-csv", "Angebot als neues LV importiert", { ...stats, fileName });
      info(t("offer.done", { n }));
    } catch (e) {
      fail(e, "offer-csv", { op: "importOffer", target: o.target.kind, supplier: o.csv.meta.supplier });
    }
  };

  /* ---------- structure actions ---------- */

  const selectedNode = lv && sel.primary !== "lv" ? findNode(lv, sel.primary) : null;

  type Where = "auto" | "inside" | "sibling";
  /** Where insert() puts a node for the current selection: parent, depth and insertNode anchor. */
  const insertPlan = (d: Lv, node: LvNode, where: Where): { parent: GroupNode | null; depth: number; anchorId: Id | null; mode: "after" | "inside" } => {
    const anchor = sel.primary === "lv" ? null : findNode(d, sel.primary);
    const loc = anchor ? locate(d, anchor.id) : null;
    if (!anchor || !loc) return { parent: null, depth: 0, anchorId: null, mode: "after" };
    if (anchor.type === "group" && (where === "inside" || (where === "auto" && node.type !== "group"))) {
      if (node.type === "position") {
        // Descend to the deepest level: last group chain.
        let g = anchor;
        let dpt = loc.depth + 1;
        while (dpt < d.settings.ozMask.levels.length) {
          const last = [...g.children].reverse().find((c) => c.type === "group");
          if (!last || last.type !== "group") break;
          g = last;
          dpt++;
        }
        return { parent: g, depth: dpt, anchorId: g.id, mode: "inside" };
      }
      return { parent: anchor, depth: loc.depth + 1, anchorId: anchor.id, mode: "inside" };
    }
    return { parent: (loc.parent as GroupNode | null) ?? null, depth: loc.depth, anchorId: anchor.id, mode: "after" };
  };
  /** Reason why a node cannot be inserted at the selection, or "" (for grey buttons). */
  const insertBlock = (node: LvNode, where: Where): string => {
    if (!lv) return why.doc;
    if (where === "inside" && (selectedNode?.type !== "group")) return t("why.subNeedsGroup");
    if (node.type === "text" && node.textKind === "preamble") return "";
    const p = insertPlan(lv, node, where);
    const err = canInsert(lv, p.parent, node, p.depth);
    return err ? t(err) : "";
  };

  const insert = (make: () => LvNode, where: Where = "auto") => {
    if (!lv) return;
    const node = make();
    mutate((d) => {
      const p = insertPlan(d, node, where);
      insertNode(d, node, p.anchorId, p.mode);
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
    if (field === "clientUnitPrice" || field === "clientTotal") {
      // Typed client price: each selected position gets its own markup (or a fixed price without purchase price).
      const ids = sel.ids.length > 1 && sel.ids.includes(id) ? sel.ids : [id];
      let fixed = 0;
      let skipped = 0;
      mutate((d) => {
        const opts = { unitPriceDecimals: d.settings.unitPriceDecimals };
        for (const x of ids) {
          const n = findNode(d, x);
          if (!n || n.type !== "position" || n.kind === "surcharge") { skipped++; continue; }
          if (value === "") { resetClientPrice(d, x); continue; }
          if (field === "clientTotal" && D(n.quantity || "0").isZero()) { skipped++; continue; }
          const r = field === "clientUnitPrice" ? setClientUnitPrice(d, x, value, opts) : setClientTotal(d, x, value, opts);
          if (r.mode === "fixed") fixed++;
        }
      });
      log.info("calc", "Verkaufspreis manuell gesetzt", { field, positions: ids.length, fixed, skipped, reset: value === "" });
      if (fixed) info(t("calc.fixedSet", { n: fixed }));
      return;
    }
    if (field === "markup") {
      mutate((d) => {
        d.quote ??= emptyLvExtras();
        if (value === "") delete d.quote.nodeMarkups[id];
        else d.quote.nodeMarkups[id] = value;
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
      else if (k === "b" && e.shiftKey) { e.preventDefault(); openBudget(); }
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
  /** Sample nodes to test insert rules for the structure tool column. */
  const probe = useMemo(() => ({ group: createGroup(""), position: createPosition({ unit: "St" }), hint: createText("hint", ""), exec: createText("execution", "") }), []);
  /** Reasons shown in tooltips when an action is grey. */
  const why = {
    doc: t("why.needDoc"), sel: t("why.needSel"), edit: t("why.noEdit"), fmt: t("why.format"), later: t("why.later"),
    proj: t("why.needProject"), projLv: t("why.needProjectLv"), undo: t("why.nothingUndo"), redo: t("why.nothingRedo"), props: t("why.needProps"), view: t("why.needOwnView"),
  };
  /** First matching reason of [condition, reason] pairs. */
  const off = (...pairs: [boolean, string][]) => { const hit = pairs.find((x) => x[0]); return { disabled: !!hit, reason: hit?.[1] }; };
  const tip = (key: string, o: { disabled?: boolean; reason?: string } = {}) => [t(`tip.${key}`), o.disabled ? o.reason : ""].filter(Boolean).join(" ");
  const mi = (key: string, action: (() => void) | undefined, o: { disabled?: boolean; reason?: string; shortcut?: string; checked?: boolean; label?: string } = {}): MenuItem =>
    ({ label: o.label ?? t(key), action, disabled: o.disabled, shortcut: o.shortcut, checked: o.checked, title: tip(key, o) });
  const noStruct = (): [boolean, string] => [!canStruct, why.edit];
  const menus: { label: string; title: string; items: MenuItem[] }[] = [
    {
      label: t("menu.file"), title: t("tip.menu.file"),
      items: [
        mi("file.newProject", () => setDialog("wizard"), off([!can(P, "editStructure"), why.edit])),
        mi("file.addLv", () => setDialog("addLv"), off([!proj, why.proj], [!can(P, "editStructure"), why.edit])),
        mi("file.importLv", pickLvToImport, off([!proj, why.proj], [!can(P, "editStructure"), why.edit])),
        mi("file.new", fileNew, { shortcut: "Ctrl+N", ...off([!can(P, "editStructure"), why.edit]) }),
        mi("file.open", fileOpen, { shortcut: "Ctrl+O" }),
        mi("file.save", () => fileSave(false), { shortcut: "Ctrl+S", ...off([!has, why.doc]) }),
        mi("file.saveAs", () => fileSave(true), { shortcut: "Ctrl+Shift+S", ...off([!has, why.doc]) }),
        "sep",
        mi("file.importExcel", importExcel, off([!can(P, "excelImport"), why.edit])),
        mi("file.partialExcel", () => setDialog("partial"), off([!has, why.doc], noStruct())),
        mi("file.exportExcel", () => setDialog("excelExport"), off([!has, why.doc])),
        mi("file.importOffer", () => setDialog("offer"), off([!can(P, "editStructure") || (has && !canStruct), why.edit])),
        mi("file.exportBudget", openBudget, { shortcut: "Ctrl+Shift+B", ...off([!has, why.doc], [!lvInProject, why.projLv]) }),
        mi("file.importGaeb", undefined, off([true, why.later])),
        mi("file.exportGaeb", undefined, off([true, why.later])),
        mi("file.print", undefined, off([true, why.later])),
        "sep",
        mi("file.close", fileClose, off([!has, why.doc])),
        mi("project.close", closeProject, off([!proj, why.proj])),
      ],
    },
    {
      label: t("menu.edit"), title: t("tip.menu.edit"),
      items: [
        mi("edit.undo", docApi.undo, { shortcut: "Ctrl+Z", ...off([!docApi.canUndo, why.undo]) }),
        mi("edit.redo", docApi.redo, { shortcut: "Ctrl+Y", ...off([!docApi.canRedo, why.redo]) }),
        "sep",
        mi("edit.copy", copy, { shortcut: "Ctrl+C", ...off([!sel.ids.length, why.sel]) }),
        mi("edit.paste", paste, { shortcut: "Ctrl+V", ...off([!has, why.doc], noStruct()) }),
        mi("edit.delete", () => deleteSelected(), { shortcut: "Entf", ...off([!sel.ids.length, why.sel], noStruct()) }),
        "sep",
        mi("edit.renumber", () => doRenumber(false), off([!has, why.doc], noStruct())),
        mi("edit.renumberContinuous", () => doRenumber(true), off([!has, why.doc], noStruct())),
        mi("edit.bookmark", toggleBookmark, off([!sel.ids.length, why.sel], [doc.readOnly, why.edit])),
        mi("edit.bulk", () => setDialog("bulk"), off([!has, why.doc], [!canStruct || !can(P, "bulk"), why.edit])),
      ],
    },
    {
      label: t("menu.view"), title: t("tip.menu.view"),
      items: [
        mi("view.toolbar", () => setLayout({ toolbar: !L.toolbar }), { checked: L.toolbar }),
        mi("view.structureTools", () => setLayout({ structureTools: !L.structureTools }), { checked: L.structureTools }),
        mi("view.projectPanel", () => setLayout({ project: !L.project }), { checked: L.project && !!proj, ...off([!proj, why.proj]) }),
        mi("view.properties", () => setLayout({ props: !L.props }), { checked: L.props }),
        mi("view.dockRight", () => setLayout({ propsDock: "right" }), { checked: L.propsDock === "right", ...off([!L.props, why.props]) }),
        mi("view.dockBottom", () => setLayout({ propsDock: "bottom" }), { checked: L.propsDock === "bottom", ...off([!L.props, why.props]) }),
        mi("view.compact", () => setLayout({ density: L.density === "compact" ? "normal" : "compact" }), { checked: L.density === "compact" }),
        "sep",
        mi("view.columns.calc", () => {
          const on = !L.columns.some((c) => c.id === "clientTotal" && c.visible);
          setLayout({ columns: L.columns.map((c) => (["markup", "clientUnitPrice", "clientTotal"].includes(c.id) ? { ...c, visible: on } : c)) });
        }, { checked: L.columns.some((c) => c.id === "clientTotal" && c.visible) }),
        mi("view.columns.note", () => setLayout({ columns: L.columns.map((c) => (c.id === "note" ? { ...c, visible: !c.visible } : c)) }), { checked: L.columns.find((c) => c.id === "note")?.visible }),
        "sep",
        mi("view.expandAll", () => setCollapsed(new Set()), off([!has, why.doc])),
        mi("view.collapseAll", () => setCollapsed(new Set(allGroupIds())), off([!has, why.doc])),
        "sep",
        mi("view.preset.calc", () => applyView("calc", builtinViews.calc), { checked: prefs.activeView === "calc" }),
        mi("view.preset.compact", () => applyView("compact", builtinViews.compact), { checked: prefs.activeView === "compact" }),
        ...Object.entries(prefs.views).map(([name, l]) => mi("view.custom", () => applyView(name, l), { label: name, checked: prefs.activeView === name })),
        mi("view.saveAs", saveViewAs),
        mi("view.deleteView", deleteView, off([!prefs.activeView || !prefs.views[prefs.activeView], why.view])),
        "sep",
        mi("view.reset", () => setPrefs({ ...prefs, layout: defaultLayout(), activeView: null })),
      ],
    },
    {
      label: t("menu.extras"), title: t("tip.menu.extras"),
      items: [
        mi("extras.check", () => setDialog("check"), off([!has, why.doc])),
        mi("extras.convert", () => setDialog("convert"), off([!has, why.doc], [!can(P, "convertCurrency") || doc.readOnly, why.edit])),
        mi("extras.applyClientPrices", applyClientPrices, off([!has, why.doc], [!canPrices, why.edit])),
        "sep",
        mi("extras.settings", () => setDialog("settings")),
      ],
    },
    {
      label: t("menu.help"), title: t("tip.menu.help"),
      items: [
        mi("help.logDir", openLogDir, off([!isTauri, t("why.desktopOnly")])),
        mi("help.logExport", exportLogs, off([!isTauri, t("why.desktopOnly")])),
        "sep",
        mi("help.about", () => setDialog("about")),
      ],
    },
  ];

  /** Toolbar button props: tooltip with the reason when grey. */
  const tb = (key: string, ...pairs: [boolean, string][]) => { const o = off(...pairs); return { title: tip(key, o), disabled: o.disabled }; };

  // Modules 4 and 6 (Auftrag, Abrechnung, Projekt) are hidden until they exist.
  const mainTabs: { id: Module; label: string }[] = [
    { id: "lv", label: t("tab.lv") },
    { id: "bids", label: t("tab.bids") },
    { id: "comparison", label: t("tab.comparison") },
  ];
  const selNodes = lv && selectedNode ? sel.ids.map((id) => findNode(lv, id)).filter((n): n is LvNode => !!n && n.type === selectedNode.type) : [];
  if (selectedNode && !selNodes.some((n) => n.id === selectedNode.id)) selNodes.unshift(selectedNode);
  else if (selectedNode) selNodes.sort((x, y) => (x.id === selectedNode.id ? -1 : y.id === selectedNode.id ? 1 : 0));
  const recentSorted = [...prefs.recent].sort((x, y) => Number(!!y.pinned) - Number(!!x.pinned));
  const fmtDate = (iso: string) => { try { return new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }); } catch { return iso; } };

  const disp = lv?.settings.displayCurrency;
  const cur = lv?.settings.currency;

  return (
    <I18nContext.Provider value={i18n}>
    <LayoutContext.Provider value={layoutApi}>
      <div className={`app profile-${P} density-${L.density}`}>
        <header className="menubar">
          <div className="brand" title={t("tip.brand")}>Quote<span className="alpha-badge">Alpha</span></div>
          {menus.map((m) => <Menu key={m.label} label={m.label} title={m.title} items={m.items} />)}
          <div className="spacer" />
          {P === "bidder" && <span className="pill bidder">{t("app.bidderMode")}</span>}
          {doc.readOnly && <span className="pill warn">{doc.lockedBy ? t("app.lockedBy", { who: doc.lockedBy }) : t("app.readOnly")}</span>}
          <select className="lang" title={t("tip.lang")} value={prefs.lang} onChange={(e) => setPrefs({ ...prefs, lang: e.target.value as Prefs["lang"] })}>
            <option value="de">DE</option><option value="en">EN</option><option value="ko">KO</option>
          </select>
        </header>

        {L.toolbar && (
          <div className="topbar" role="toolbar">
            <button {...tb("file.newProject", [!can(P, "editStructure"), why.edit])} onClick={() => setDialog("wizard")}><Icon name="project" /></button>
            <button {...tb("file.new", [!can(P, "editStructure"), why.edit])} onClick={fileNew}><Icon name="file" /></button>
            <button {...tb("file.open")} onClick={fileOpen}><Icon name="open" /></button>
            <button {...tb("file.save", [!has, why.doc], [doc.readOnly, why.edit])} onClick={() => fileSave(false)}><Icon name="save" /></button>
            <span className="tb-sep" />
            <button {...tb("edit.undo", [!docApi.canUndo, why.undo])} onClick={docApi.undo}><Icon name="undo" /></button>
            <button {...tb("edit.redo", [!docApi.canRedo, why.redo])} onClick={docApi.redo}><Icon name="redo" /></button>
            <button {...tb("edit.delete", [!has, why.doc], [!sel.ids.length, why.sel], noStruct())} onClick={() => deleteSelected()}><Icon name="trash" /></button>
            <span className="tb-sep" />
            <button {...tb("edit.renumber", [!has, why.doc], noStruct())} onClick={() => doRenumber(false)}><Icon name="renumber" /></button>
            <button {...tb("edit.bulk", [!has, why.doc], [!canStruct || !can(P, "bulk"), why.edit])} onClick={() => setDialog("bulk")}><Icon name="bulk" /></button>
            <button {...tb("extras.check", [!has, why.doc])} onClick={() => setDialog("check")}><Icon name="check" /></button>
            <span className="tb-sep" />
            <button {...tb("file.exportBudget", [!has, why.doc], [!lvInProject, why.projLv])} onClick={openBudget}><Icon name="budget" /></button>
            <button {...tb("extras.settings")} onClick={() => setDialog("settings")}><Icon name="gear" /></button>
          </div>
        )}

        <nav className="maintabs">
          {mainTabs.map((m) => (
            <button key={m.id} className={m.id === module ? "on" : ""} title={t(`tip.tab.${m.id}`) + (m.id !== "lv" && !lv ? ` ${why.doc}` : "")} disabled={m.id !== "lv" && !lv} onClick={() => setModule(m.id)}>
              {m.label}
            </button>
          ))}
        </nav>

        {!lv ? (
          <div className="empty">
            <div className="empty-card">
              <h1>Quote<span className="alpha-badge">Alpha</span></h1>
              <p>{t("dlg.aboutText", { v: version })}</p>
              <div className="empty-actions">
                {([
                  ["file.newProject", () => setDialog("wizard"), !can(P, "editStructure"), "primary"],
                  ["file.new", fileNew, !can(P, "editStructure"), ""],
                  ["file.open", fileOpen, false, ""],
                  ["file.importExcel", importExcel, !can(P, "excelImport"), ""],
                  ["file.importOffer", () => setDialog("offer"), !can(P, "editStructure"), ""],
                ] as [string, () => void, boolean, string][]).map(([key, act, dis, cls]) => (
                  <div className="start-action" key={key}>
                    <button className={cls} onClick={act} disabled={dis} title={tip(key, { disabled: dis, reason: why.edit })}>{t(key)}</button>
                    <small>{t(`start.${key}`)}</small>
                  </div>
                ))}
              </div>
              <div className="recent">
                <h3>{t("recent.title")}</h3>
                {!recentSorted.length && <p className="hint">{t("recent.empty")}</p>}
                {recentSorted.map((r) => (
                  <div className={`recent-row ${isTauri ? "" : "browser"}`} key={r.path}>
                    <button className="recent-open" onClick={() => openRecent(r)} title={isTauri ? t("tip.recent.open", { path: r.path }) : t("recent.browserHint")}>
                      <span className="recent-kind">{r.kind === "project" ? t("recent.project") : t("recent.lv")}</span>
                      <b>{r.name}</b>
                      <small className="recent-path">{r.path}</small>
                      <small className="recent-date">{fmtDate(r.date)}</small>
                    </button>
                    <button className={`icon-btn ${r.pinned ? "on" : ""}`} title={r.pinned ? t("tip.recent.unpin") : t("tip.recent.pin")}
                      onClick={() => setRecent(prefs.recent.map((x) => (x.path === r.path ? { ...x, pinned: !x.pinned } : x)))}>{r.pinned ? "★" : "☆"}</button>
                    <button className="icon-btn" title={t("tip.recent.remove")} onClick={() => setRecent(prefs.recent.filter((x) => x.path !== r.path))}>✕</button>
                  </div>
                ))}
                {!isTauri && recentSorted.length > 0 && <p className="hint">{t("recent.browserHint")}</p>}
              </div>
              {!isTauri && <p className="hint">{t("app.browserMode")}</p>}
            </div>
          </div>
        ) : (
          <div className="workspace">

            {proj && L.project && (
              <ErrorBoundary name="panel:project">
              <nav className="project-panel" style={{ width: L.projectWidth }}>
                <button className="pp-head" title={[t("tip.project.head"), proj.project.description].filter(Boolean).join("\n")} onClick={() => setDialog("projectMaster")} disabled={!canStruct && !can(P, "editMeta")}>
                  <small>{t("project.title")} <span className="pp-edit">✎</span></small>
                  <b>{proj.project.name || "-"}</b>
                  {proj.project.client && <small>{proj.project.client.split(/\r?\n/)[0]}</small>}
                </button>
                {proj.project.lvs.map((r, i) => (
                  <div key={r.fileName} className={`pp-lv ${r.fileName.toLowerCase() === doc.name.toLowerCase() ? "on" : ""} ${dragLv !== null && dragLv !== i ? "drop-ok" : ""}`}
                    draggable={can(P, "editStructure")} title={can(P, "editStructure") ? t("tip.project.drag") : undefined}
                    onDragStart={(e) => { setDragLv(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", r.fileName); }}
                    onDragEnd={() => setDragLv(null)}
                    onDragOver={(e) => { if (dragLv !== null) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
                    onDrop={(e) => { e.preventDefault(); if (dragLv !== null) void moveProjectLv(dragLv, i); setDragLv(null); }}>
                    <button className="pp-lv-open" onClick={() => openProjectLv(r.fileName)} title={t("tip.project.lv", { file: r.fileName })}>
                      <span>{r.title || r.fileName}</span>
                      <small>{formatNumber(D(r.net || 0), 2, locale)} {proj.project.currencySymbol}</small>
                    </button>
                    <span className="pp-lv-tools">
                      <button className="icon-btn" {...tb("project.moveUp", [!can(P, "editStructure"), why.edit], [i === 0, t("why.isFirst")])} onClick={() => moveProjectLv(i, i - 1)}>↑</button>
                      <button className="icon-btn" {...tb("project.moveDown", [!can(P, "editStructure"), why.edit], [i === proj.project.lvs.length - 1, t("why.isLast")])} onClick={() => moveProjectLv(i, i + 1)}>↓</button>
                      <button className="icon-btn" {...tb("project.renameLv", [!can(P, "editStructure"), why.edit])} onClick={() => setRenameLv({ fileName: r.fileName, title: r.title || "" })}>✎</button>
                      <button className="icon-btn" {...tb("project.removeLv", [!can(P, "editStructure"), why.edit])} onClick={() => removeProjectLv(r.fileName)}>✕</button>
                    </span>
                  </div>
                ))}
                <div className="pp-add-wrap" onMouseLeave={() => setAddMenu(false)}>
                  <button className="pp-add" {...tb("project.addMenu", [!can(P, "editStructure"), why.edit])} onClick={() => setAddMenu(!addMenu)}>+ {t("project.addLvShort")} ▾</button>
                  {addMenu && (
                    <div className="menu-pop pp-add-pop">
                      <button title={t("tip.project.newLv")} onClick={() => { setAddMenu(false); setDialog("addLv"); }}><span className="mi-check" /><span className="mi-label">{t("project.newLv")}</span><span /></button>
                      <button title={t("tip.project.importLv")} onClick={() => { setAddMenu(false); void pickLvToImport(); }}><span className="mi-check" /><span className="mi-label">{t("project.importLv")}</span><span /></button>
                    </div>
                  )}
                </div>
                <div className="pp-sum">
                  <small>{t("project.netTotal")}</small>
                  <b>{formatNumber(proj.project.lvs.reduce((a, r) => a.plus(D(r.net || 0)), D(0)), 2, locale)} {proj.project.currencySymbol}</b>
                </div>
              </nav>
              </ErrorBoundary>
            )}
            {proj && L.project && <Splitter dir="x" title={t("view.dragResize")} onDrag={(d) => dragTo("projectWidth", d, 1)} onEnd={endDrag} />}
            {module === "lv" && L.structureTools && (
              <aside className="struct-tools" role="toolbar">
                {([
                  ["tool.newGroup", "group", () => newGroup(false), insertBlock(probe.group, "sibling")],
                  ["tool.newSubGroup", "subgroup", () => newGroup(true), insertBlock(probe.group, "inside")],
                  ["tool.newPosition", "plus", newPosition, insertBlock(probe.position, "auto")],
                  null,
                  ["tool.newHint", "info", () => newText("hint"), !formatSupports("newTexts") ? why.fmt : insertBlock(probe.hint, "auto")],
                  ["tool.newExecution", "exec", () => newText("execution"), !formatSupports("newTexts") ? why.fmt : insertBlock(probe.exec, "auto")],
                  ["tool.newPreamble", "para", () => newText("preamble"), !formatSupports("newTexts") ? why.fmt : ""],
                ] as ([string, string, () => void, string] | null)[]).map((x, i) => {
                  if (!x) return <hr key={i} />;
                  const [key, icon, act, block] = x;
                  const reason = !canStruct ? why.edit : block;
                  return (
                    <button key={key} disabled={!!reason} title={tip(key, { disabled: !!reason, reason })} onClick={act}>
                      <Icon name={icon} size={20} /><span>{t(key)}</span>
                    </button>
                  );
                })}
              </aside>
            )}
            {module === "bids" && <ErrorBoundary name="module:bids" onReset={() => setModule("lv")}><PriceCheckView lv={lv} onJump={(id) => { setModule("lv"); jumpTo(id); }} /></ErrorBoundary>}
            {module === "comparison" && <ErrorBoundary name="module:comparison" onReset={() => setModule("lv")}><PriceComparisonView lv={lv} exportName={() => budgetFileName(exportMaster(), new Date(), "Preisspiegel")} readOnly={doc.readOnly || !canPrices} update={mutate} onError={fail} onInfo={info} /></ErrorBoundary>}
            <div className={`main-area dock-${L.propsDock}`} style={module !== "lv" ? { display: "none" } : undefined}>
            <main className="center">
              <ErrorBoundary name="module:lv" onReset={() => { setSel({ primary: "lv", ids: [] }); setCollapsed(new Set()); }}>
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
              </ErrorBoundary>
            </main>

            {L.props && totals && (
              <Splitter dir={L.propsDock === "right" ? "x" : "y"} title={t("view.dragResize")}
                onDrag={(d) => (L.propsDock === "right" ? dragTo("propsWidth", d, -1) : dragTo("propsHeight", d, -1))} onEnd={endDrag} />
            )}
            {L.props && totals && (
              <aside className="properties" style={L.propsDock === "right" ? { width: L.propsWidth } : { height: L.propsHeight }}>
                <ErrorBoundary name="panel:properties" onReset={() => setSel({ primary: "lv", ids: [] })}>
                <PropertiesPanel
                  lv={lv}
                  totals={totals}
                  node={selectedNode as never}
                  nodes={selNodes}
                  readOnly={doc.readOnly}
                  canEditStructure={canStruct}
                  canEditPrices={canPrices}
                  canEditSettings={can(P, "editSettings")}
                  stripPaste={prefs.stripPasteFormatting}
                  update={mutate}
                  prices={prices!}
                  projectMarkup={proj ? { value: projectMarkup, onChange: (v) => void updateProjectExtras((ex) => { ex.markup = v; }) } : null}
                />
                </ErrorBoundary>
              </aside>
            )}
            </div>
          </div>
        )}

        <footer className="statusbar">
          <span className="file">{lv ? doc.name || t("app.untitled") : ""}{(doc.dirty || proj?.sidecarDirty || proj?.projDirty) && <span className="dirty" title={t("app.unsaved")}> ●</span>}</span>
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
                  {[cur, ...CURRENCY_PRESETS.filter((c) => c.code !== cur.code)].map((c) => <option key={c.code} value={c.code}>{c.code === c.symbol || !c.symbol ? c.code || "-" : `${c.code} (${c.symbol})`}</option>)}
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

        {toast && (
          <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
            {toast.msg}
            {toast.kind === "error" && isTauri && <button className="toast-link" title={t("tip.help.logDir")} onClick={(e) => { e.stopPropagation(); void openLogDir(); }}>{t("log.open")}</button>}
          </div>
        )}

        {busy && (
          <div className="busy-bg" role="status" aria-live="polite">
            <div className="busy"><span className="spinner" /> <span>{busy}</span><small className="hint">{t("busy.hint", { s: TASK_TIMEOUT_MS / 1000 })}</small></div>
          </div>
        )}

        <ErrorBoundary name={`dialog:${dialog ?? guard?.kind ?? "none"}`} key={dialog ?? guard?.kind ?? "none"} variant="overlay"
          onReset={() => { setDialog(null); setGuard(null); setRenameLv(null); setImportSrc(null); setWizardInit(undefined); }}>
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
        {dialog === "budget" && lv && proj && (
          <BudgetDialog project={proj?.project ?? null} onClose={() => setDialog(null)} onExport={exportBudget}
            initial={initialBudgetForm(proj?.project ?? null, lv.settings.currency.symbol, { client: lv.meta.client, creator: lv.meta.author, vat: lv.settings.vatRate, footer: prefs.company.footer })} />
        )}
        {dialog === "offer" && (
          <OfferImportDialog lv={doc.readOnly ? null : lv} project={proj?.project ?? null} onClose={() => setDialog(null)} onImport={importOffer} />
        )}
        {dialog === "about" && (
          <Modal title={t("help.about")} onClose={() => setDialog(null)}>
            <p><b>{t("about.name")}</b></p>
            <p>{t("dlg.aboutText", { v: version })}</p>
            <p className="hint">{t("about.alpha")}</p>
          </Modal>
        )}
        {dialog === "wizard" && <ProjectWizard defaultCreator={prefs.creator} initial={wizardInit} onClose={() => { setDialog(null); setWizardInit(undefined); }} onFinish={createFromWizard} />}
        {guard?.kind === "noProject" && (
          <Modal title={t("guard.noProject.title")} onClose={() => setGuard(null)}
            footer={<>
              <button onClick={() => setGuard(null)} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
              <button className="primary" disabled={!can(P, "editStructure")} title={can(P, "editStructure") ? t("tip.guard.newProject") : `${t("tip.guard.newProject")} ${why.edit}`} onClick={startProjectWithLv}>{t("guard.newProject")}</button>
            </>}>
            <p>{t("why.needProjectLv")}</p>
            <p className="hint">{t("guard.noProject.text")}</p>
          </Modal>
        )}
        {guard?.kind === "master" && (
          <Modal title={t("guard.master.title")} onClose={() => setGuard(null)}
            footer={<>
              <button onClick={() => setGuard(null)} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
              <button className="primary" title={t("tip.guard.editMaster")} onClick={() => { setGuard(null); setDialog("projectMaster"); }}>{t("guard.editMaster")}</button>
            </>}>
            <p>{t("guard.master.text")}</p>
            <ul>{guard.missing.map((m) => <li key={m}>{t(m === "client" ? "wiz.client" : "wiz.project")}</li>)}</ul>
          </Modal>
        )}
        {dialog === "addLv" && proj && (
          <NameDialog title={t("file.addLv")} label={t("wiz.lvName")} initial={`LV ${proj.project.lvs.length + 1}`} hint={t("project.addLvHint")}
            preview={(v) => lvFileName(projectBase(), v)} onClose={() => setDialog(null)} onOk={addLvToOpenProject} />
        )}
        {dialog === "importLv" && proj && importSrc && (
          <NameDialog title={t("project.importTitle")} label={t("wiz.lvName")} initial={importSrc.lv.meta.lvName || importSrc.srcName.replace(/\.aslv$/i, "")}
            hint={[t("project.importHint", { file: importSrc.srcName }), isTauri ? "" : t("project.importBrowserHint")].filter(Boolean).join(" ")}
            preview={(v) => uniqueLvFileName(proj.project, lvFileName(projectBase(), v))} onClose={() => { setDialog(null); setImportSrc(null); }} onOk={importLvToProject} />
        )}
        {renameLv && (
          <NameDialog title={t("project.renameLv")} label={t("wiz.lvName")} initial={renameLv.title} hint={t("project.renameHint", { file: renameLv.fileName })}
            onClose={() => setRenameLv(null)} onOk={(v) => renameProjectLvTo(renameLv.fileName, v)} />
        )}
        {dialog === "projectMaster" && proj && <ProjectMasterDialog initial={projectMaster(proj.project)} onClose={() => setDialog(null)} onSave={saveProjectMaster} />}
        </ErrorBoundary>
        {recoverList && !firstRun && (
          <Modal title={t("rec.title")} onClose={() => setRecoverList(null)} className="mid"
            footer={<>
              <button onClick={() => setRecoverList(null)} title={t("tip.rec.later")}>{t("rec.later")}</button>
              <button onClick={() => void discardSnapshots(recoverList)} title={t("tip.rec.discard")}>{t("rec.discard")}</button>
            </>}>
            <p>{t("rec.text")}</p>
            <div className="rec-list">
              {recoverList.map((x) => (
                <div className="rec-row" key={x.session}>
                  <span>
                    <b>{x.doc?.name || (x.doc ? t("app.untitled") : x.project?.fileName ?? "-")}</b>
                    {x.project?.fileName && x.doc && <small> {t("recent.project")}: {x.project.fileName}</small>}
                    <small className="hint"> {fmtDate(x.savedAt)}{x.doc?.dirty ? ` · ${t("app.unsaved")}` : ""}</small>
                  </span>
                  <button className="primary" title={t("tip.rec.restore")} onClick={() => void restoreSnapshot(x)}>{t("rec.restore")}</button>
                </div>
              ))}
            </div>
          </Modal>
        )}
        {firstRun && <LanguageDialog initial={prefs.lang} onChoose={(lang) => { setFirstRun(false); setPrefs({ ...prefs, lang }); }} />}
      </div>
    </LayoutContext.Provider>
    </I18nContext.Provider>
  );
}
