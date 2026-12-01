import { useCallback, useEffect, useMemo, useState } from "react";
import {
  bulkEdit, cloneWithNewIds, codecForExtension, convertLv, createGroup, createLv, createPosition, createText, CURRENCY_PRESETS,
  D, exportLvToExcel, findNode, formatMoney, formatNumber, importLvFromExcel, insertNode, jsonCodec, locate, moveNodes,
  partialImportFromExcel, readLv, removeNodes, renumber, renumberExecutionTexts, sampleLv, splitShares, StructureError, suggestOz, walk,
  type Id, type Lv, type LvNode, type TextKind,
} from "@ava/core";
import { I18nContext, translator } from "./i18n";
import { can, loadPrefs, savePrefs, type Prefs } from "./prefs";
import { appInfo, closeDoc, confirmDialog, isTauri, pickAndOpenDoc, pickAndReadBytes, saveDoc, writeBytesAs } from "./platform";
import { useDocument, type Selection } from "./store";
import { LvTable } from "./components/LvTable";
import { Icon } from "./components/Icon";
import { PropertiesPanel } from "./components/PropertiesPanel";
import { BulkDialog, CheckDialog, ConvertDialog, ExcelExportDialog, Modal, PartialImportDialog, SettingsDialog } from "./components/Dialogs";

type MenuItem = { label: string; action?: () => void; disabled?: boolean; shortcut?: string; checked?: boolean } | "sep";
type DialogKind = null | "check" | "convert" | "bulk" | "excelExport" | "partial" | "settings" | "about";

const DOC_FILTERS = [
  { name: "AVA Desk LV", extensions: ["avalv"] },
  { name: "AVAPLAN", extensions: ["aslv", "asproj"] },
];
const XLS_FILTERS = [{ name: "Excel / CSV", extensions: ["xlsx", "xls", "csv"] }];
const CLIP_TAG = "ava-desk-nodes";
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

export default function App() {
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const setPrefs = (p: Prefs) => { setPrefsState(p); savePrefs(p); };
  const i18n = useMemo(() => translator(prefs.lang), [prefs.lang]);
  const { t, locale } = i18n;
  const docApi = useDocument();
  const { doc, totals, update } = docApi;
  const lv = doc.lv;
  const [sel, setSel] = useState<Selection>({ primary: "lv", ids: [] });
  const [collapsed, setCollapsed] = useState<Set<Id>>(new Set());
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const [version, setVersion] = useState("0.1.0");

  const P = prefs.profile;
  const canStruct = can(P, "editStructure") && !doc.readOnly;
  const canPrices = can(P, "editPrices") && !doc.readOnly;

  useEffect(() => { appInfo().then((i) => setVersion(i.version)).catch(() => undefined); }, []);
  useEffect(() => {
    document.title = `${doc.name || (lv ? t("app.untitled") : "")}${doc.dirty ? " •" : ""} – ${t("app.title")}`;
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

  const fileOpen = async () => {
    if (!(await confirmDiscard())) return;
    try {
      const r = await pickAndOpenDoc(DOC_FILTERS);
      if (!r) return;
      const ext = r.name.split(".").pop()?.toLowerCase() ?? "";
      if ((ext === "aslv" || ext === "asproj") && !codecForExtension(ext)) {
        await closeDoc(r.path);
        return fail(new Error("dlg.legacyAslv"));
      }
      const next = readLv(r.content);
      await closeDoc(doc.path);
      docApi.load(next, { path: isTauri ? r.path : null, name: r.name, readOnly: r.readOnly, lockedBy: r.lockedBy });
      setSel({ primary: "lv", ids: [] });
      if (r.readOnly) info(t("app.lockedBy", { who: r.lockedBy ?? "?" }));
    } catch (e) {
      fail(e);
    }
  };

  const fileSave = async (as = false) => {
    if (!lv) return;
    if (doc.readOnly && !as) return fail(new Error("error.readOnly"));
    try {
      const suggested = `${(lv.meta.lvName || "LV").replace(/[\\/:*?"<>|]/g, "_")}.avalv`;
      const path = await saveDoc(as ? null : doc.path, suggested, jsonCodec.write(lv) as string, [DOC_FILTERS[0]]);
      if (!path) return;
      if (as && doc.path && doc.path !== path) await closeDoc(doc.path);
      docApi.markSaved(isTauri ? path : (null as unknown as string), path.split(/[\\/]/).pop() ?? path);
      info(t("app.saved"));
    } catch (e) {
      fail(e);
    }
  };

  const fileClose = async () => {
    if (!(await confirmDiscard())) return;
    await closeDoc(doc.path);
    docApi.close();
  };

  const importExcel = async () => {
    try {
      const f = await pickAndReadBytes(XLS_FILTERS);
      if (!f) return;
      const next = importLvFromExcel(f.bytes, lv ?? undefined);
      if (lv) next.meta = { ...lv.meta };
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
      mutate((d) => { result = partialImportFromExcel(d, f.bytes, fields); });
      info(t("dlg.partialDone", { n: result.updated, m: result.unmatched.length }));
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
      mutate((d) => {
        let anchor: Id | null = sel.primary === "lv" ? null : sel.primary;
        for (const n of nodes) {
          const anchorNode = anchor ? findNode(d, anchor) : null;
          if (anchorNode?.type === "group" && n.type !== "group" && anchor === sel.primary) insertNode(d, n, anchor, "inside");
          else insertNode(d, n, anchor, "after");
          anchor = n.id;
        }
      });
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
        priceShares: b.priceShares,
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
        { label: t("file.importGaeb"), disabled: true },
        { label: t("file.exportGaeb"), disabled: true },
        { label: t("file.print"), disabled: true },
        "sep",
        { label: t("file.close"), action: fileClose, disabled: !has },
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
        { label: t("view.properties"), checked: prefs.showProperties, action: () => setPrefs({ ...prefs, showProperties: !prefs.showProperties }) },
        { label: t("view.columns.costGroup"), checked: prefs.showCostGroup, action: () => setPrefs({ ...prefs, showCostGroup: !prefs.showCostGroup }) },
        { label: t("view.columns.note"), checked: prefs.showNote, action: () => setPrefs({ ...prefs, showNote: !prefs.showNote }) },
        "sep",
        { label: t("view.expandAll"), action: () => setCollapsed(new Set()), disabled: !has },
        { label: t("view.collapseAll"), action: () => setCollapsed(new Set(allGroupIds())), disabled: !has },
      ],
    },
    {
      label: t("menu.extras"),
      items: [
        { label: t("extras.check"), action: () => setDialog("check"), disabled: !has },
        { label: t("extras.convert"), action: () => setDialog("convert"), disabled: !has || !can(P, "convertCurrency") || doc.readOnly },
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
      <div className={`app profile-${P}`}>
        <header className="menubar">
          <div className="brand">AVA<span>Desk</span></div>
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
              <h1>AVA<span>Desk</span></h1>
              <p>{t("dlg.aboutText", { v: version })}</p>
              <div className="empty-actions">
                <button className="primary" onClick={fileNew} disabled={!can(P, "editStructure")}>{t("file.new")}</button>
                <button onClick={fileOpen}>{t("file.open")}</button>
                <button onClick={fileSample}>{t("file.sample")}</button>
                <button onClick={importExcel} disabled={!can(P, "excelImport")}>{t("file.importExcel")}</button>
              </div>
              {!isTauri && <p className="hint">{t("app.browserMode")}</p>}
            </div>
          </div>
        ) : (
          <div className="workspace">
            <aside className="toolbar">
              <button title={t("tool.newGroup")} disabled={!canStruct} onClick={() => newGroup(false)}><Icon name="group" /></button>
              <button title={t("tool.newSubGroup")} disabled={!canStruct} onClick={() => newGroup(true)}><Icon name="subgroup" /></button>
              <button title={t("tool.newPosition")} disabled={!canStruct} onClick={newPosition}><Icon name="plus" /></button>
              <hr />
              <button title={t("tool.newHint")} disabled={!canStruct} onClick={() => newText("hint")}><Icon name="info" /></button>
              <button title={t("tool.newExecution")} disabled={!canStruct} onClick={() => newText("execution")}><Icon name="exec" /></button>
              <button title={t("tool.newPreamble")} disabled={!canStruct} onClick={() => newText("preamble")}><Icon name="para" /></button>
              <hr />
              <button title={t("edit.undo")} disabled={!docApi.canUndo} onClick={docApi.undo}><Icon name="undo" /></button>
              <button title={t("edit.redo")} disabled={!docApi.canRedo} onClick={docApi.redo}><Icon name="redo" /></button>
              <button title={t("edit.delete")} disabled={!sel.ids.length || !canStruct} onClick={() => deleteSelected()}><Icon name="trash" /></button>
              <hr />
              <button title={t("edit.renumber")} disabled={!canStruct} onClick={() => doRenumber(false)}><Icon name="renumber" /></button>
              <button title={t("edit.bulk")} disabled={!canStruct} onClick={() => setDialog("bulk")}><Icon name="gear" /></button>
              <button title={t("extras.check")} onClick={() => setDialog("check")}><Icon name="check" /></button>
            </aside>

            <main className="center">
              {totals && (
                <LvTable
                  lv={lv}
                  totals={totals}
                  selection={sel}
                  onSelect={setSel}
                  collapsed={collapsed}
                  onToggle={(id) => setCollapsed((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; })}
                  showCostGroup={prefs.showCostGroup}
                  showNote={prefs.showNote}
                  enterMovesDown={prefs.enterMovesDown}
                  canEditStructure={canStruct}
                  canEditPrices={canPrices}
                  onEdit={onEdit}
                  onMove={(ids, anchor, mode) => mutate((d) => moveNodes(d, ids, anchor, mode))}
                  onOpenProperties={() => setPrefs({ ...prefs, showProperties: true })}
                  onKey={onKey}
                  onError={(m) => fail(new Error(m))}
                />
              )}
            </main>

            {prefs.showProperties && totals && (
              <aside className="properties">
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
                />
              </aside>
            )}
          </div>
        )}

        <footer className="statusbar">
          <span className="file">{lv ? doc.name || t("app.untitled") : ""}{doc.dirty && <span className="dirty" title={t("app.unsaved")}> ●</span>}</span>
          <div className="spacer" />
          {lv && totals && cur && (
            <>
              <span>{t("sum.net")}: <b>{formatMoney(totals.net, cur, locale)}</b></span>
              <span>{t("sum.vat", { rate: formatNumber(lv.settings.vatRate, 1, locale) })}: {formatMoney(totals.vat, cur, locale)}</span>
              <span>{t("sum.gross")}: <b>{formatMoney(totals.gross, cur, locale)}</b></span>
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
        {dialog === "about" && (
          <Modal title={t("help.about")} onClose={() => setDialog(null)}>
            <p>{t("dlg.aboutText", { v: version })}</p>
          </Modal>
        )}
      </div>
    </I18nContext.Provider>
  );
}
