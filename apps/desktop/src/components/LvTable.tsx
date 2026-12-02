import { useEffect, useMemo, useRef, useState } from "react";
import {
  convertAmount, D, formatNumber, parseDecimalInput, type GroupNode, type Id, type Lv, type LvNode, type LvTotals, type PositionNode, type ClientPrices,
} from "@ava/core";
import { useI18n } from "../i18n";
import type { Selection } from "../store";
import { DEFAULT_COLUMNS, type Col, type ColPref } from "../layout";


interface Row {
  node: LvNode | null; // null = LV root
  depth: number;
}

interface Props {
  lv: Lv;
  totals: LvTotals;
  /** Client prices (purchase price plus markup). */
  prices: ClientPrices;
  selection: Selection;
  onSelect: (s: Selection) => void;
  collapsed: Set<Id>;
  onToggle: (id: Id) => void;
  columns: ColPref[];
  onColumnsChange: (c: ColPref[]) => void;
  compact?: boolean;
  enterMovesDown: boolean;
  canEditStructure: boolean;
  canEditPrices: boolean;
  onEdit: (id: Id, field: Col, value: string) => void;
  onMove: (ids: Id[], anchor: Id, mode: "after" | "inside") => void;
  onOpenProperties: () => void;
  onKey: (e: React.KeyboardEvent) => void;
  onError: (msg: string) => void;
}

const ICON: Record<string, string> = {
  group: "▸",
  hint: "ⓘ",
  execution: "≡",
  preamble: "§",
};

export function LvTable(p: Props) {
  const { t, locale } = useI18n();
  const { lv, totals } = p;
  const s = lv.settings;
  const disp = s.displayCurrency;
  /** orig: the shown value when editing started; unchanged text never overwrites a more precise stored value. */
  type Editing = { id: Id; col: Col; value: string; orig?: string };
  const [editing, setEditingState] = useState<Editing | null>(null);
  // Ref mirrors the editor so blur after Enter/Escape cannot commit twice.
  const editRef = useRef<Editing | null>(null);
  const setEditing = (e: Editing | null) => {
    editRef.current = e;
    setEditingState(e);
  };
  const [dragOver, setDragOver] = useState<Id | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const out: Row[] = [{ node: null, depth: -1 }];
    const walk = (nodes: LvNode[], depth: number) => {
      for (const n of nodes) {
        out.push({ node: n, depth });
        if (n.type === "group" && !p.collapsed.has(n.id)) walk(n.children, depth + 1);
      }
    };
    walk(lv.nodes, 0);
    return out;
  }, [lv, p.collapsed]);

  const visible = p.columns.filter((c) => c.visible);
  const cols: Col[] = visible.map((c) => c.id);
  // Short text stretches to fill the width; all other columns keep their pixel width.
  const template = visible.map((c) => (c.id === "shortText" ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(" ");
  const [menu, setMenu] = useState<{ x: number; y: number; col: Col } | null>(null);
  const [colOver, setColOver] = useState<Col | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("click", close); window.removeEventListener("blur", close); };
  }, [menu]);

  const setCol = (id: Col, patch: Partial<ColPref>) => p.onColumnsChange(p.columns.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const moveCol = (from: Col, to: Col) => {
    if (from === to) return;
    const next = p.columns.filter((c) => c.id !== from);
    const i = next.findIndex((c) => c.id === to);
    const fromIdx = p.columns.findIndex((c) => c.id === from);
    const toIdx = p.columns.findIndex((c) => c.id === to);
    next.splice(fromIdx < toIdx ? i + 1 : i, 0, p.columns[fromIdx]);
    p.onColumnsChange(next);
  };
  const startResize = (e: React.PointerEvent, c: ColPref) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().width;
    const head = e.currentTarget.closest(".lv-table") as HTMLElement;
    let w = c.width;
    const onMove = (ev: PointerEvent) => {
      w = Math.max(40, Math.min(1200, Math.round(w0 + ev.clientX - x0)));
      head.style.setProperty("--cols", visible.map((v) => (v.id === c.id ? (v.id === "shortText" ? `minmax(${w}px, 1fr)` : `${w}px`) : v.id === "shortText" ? `minmax(${v.width}px, 1fr)` : `${v.width}px`)).join(" "));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("resizing-col");
      setCol(c.id, { width: w });
    };
    document.body.classList.add("resizing-col");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const money = (v: string | null | undefined, decimals: number) => {
    if (v === null || v === undefined) return "";
    if (disp) return formatNumber(convertAmount(v, disp.rate, disp.decimals), disp.decimals, locale);
    return formatNumber(v, decimals, locale);
  };

  const editable = (n: LvNode | null, col: Col): boolean => {
    if (!n) return false;
    if (col === "markup") return p.canEditPrices && (n.type === "position" || n.type === "group");
    if (col === "clientUnitPrice" || col === "clientTotal") {
      if (n.type !== "position" || n.kind === "surcharge" || !p.canEditPrices || disp) return false;
      return col === "clientUnitPrice" || !D(n.quantity || "0").isZero();
    }
    if (n.type === "position") {
      if (col === "unitPrice") return p.canEditPrices && !disp && n.kind !== "surcharge";
      if (col === "total" || col === "oz") return col === "oz" && p.canEditStructure;
      return p.canEditStructure;
    }
    if (n.type === "group") return p.canEditStructure && (col === "shortText" || col === "oz");
    if (n.type === "text") return p.canEditStructure && col === "shortText";
    return false;
  };

  const ownMarkup = (id: Id) => lv.quote?.nodeMarkups[id];
  const rawValue = (n: LvNode, col: Col): string => {
    if (col === "markup") { const m = ownMarkup(n.id); return m === undefined || m === "" ? "" : formatNumber(m, 2, locale); }
    if (col === "clientUnitPrice") { const v = p.prices.positions.get(n.id)?.clientUnitPrice; return v ? formatNumber(v.toString(), s.unitPriceDecimals, locale) : ""; }
    if (col === "clientTotal") { const v = p.prices.positions.get(n.id)?.clientTotal; return v ? formatNumber(v.toString(), s.currency.decimals, locale) : ""; }
    if (n.type === "position") {
      switch (col) {
        case "oz": return n.oz;
        case "shortText": return n.shortText;
        case "quantity": return formatNumber(n.quantity, s.quantityDecimals, locale);
        case "unit": return n.unit;
        case "unitPrice": return formatNumber(n.unitPrice, s.unitPriceDecimals, locale);
        case "note": return n.note;
        default: return "";
      }
    }
    if (n.type === "group") return col === "oz" ? n.oz : n.title;
    return n.title;
  };

  const startEdit = (n: LvNode | null, col: Col, initial?: string) => {
    if (!n) return;
    if (!editable(n, col)) {
      if ((col === "unitPrice" || col === "clientUnitPrice" || col === "clientTotal") && disp) p.onError(t("error.displayCurrency"));
      return;
    }
    const orig = rawValue(n, col);
    setEditing({ id: n.id, col, value: initial ?? orig, orig });
  };

  const storedValue = (id: Id, col: Col): string | undefined => {
    const r = rows.find((x) => x.node?.id === id)?.node;
    if (!r) return undefined;
    if (col === "markup") return ownMarkup(id) ?? "";
    if (col === "clientUnitPrice") return p.prices.positions.get(id)?.clientUnitPrice?.toString();
    if (col === "clientTotal") return p.prices.positions.get(id)?.clientTotal?.toString();
    if (r.type === "position") {
      if (col === "quantity") return r.kind === "surcharge" ? r.surchargePercent : r.quantity;
      return (r as unknown as Record<string, string>)[col];
    }
    if (r.type === "group") return col === "oz" ? r.oz : r.title;
    return r.title;
  };

  const commit = (move: 0 | 1 | -1 = 0) => {
    const editing = editRef.current;
    if (!editing) return;
    editRef.current = null;
    let value = editing.value;
    if (editing.col === "markup") {
      const v = value.replace("%", "").trim();
      const parsed = v === "" ? "" : parseDecimalInput(v);
      if (parsed === null) {
        p.onError(`"${value}"?`);
        editRef.current = editing;
        return;
      }
      value = parsed;
    } else if ((editing.col === "clientUnitPrice" || editing.col === "clientTotal") && value.trim() === "") {
      // Empty: the position inherits its markup again.
      value = "";
    } else if (editing.col === "quantity" || editing.col === "unitPrice" || editing.col === "clientUnitPrice" || editing.col === "clientTotal") {
      const parsed = parseDecimalInput(value);
      if (parsed === null) {
        p.onError(`"${value}"?`);
        editRef.current = editing;
        return;
      }
      value = parsed;
    }
    const old = storedValue(editing.id, editing.col);
    const clientCol = editing.col === "clientUnitPrice" || editing.col === "clientTotal";
    const multiEdit = clientCol && p.selection.ids.length > 1 && p.selection.ids.includes(editing.id);
    const untouched = editing.orig !== undefined && editing.value === editing.orig && (editing.col === "markup" || clientCol);
    const changed = untouched ? false : editing.col === "markup" ? (old ?? "") !== value
      : clientCol ? value === "" || multiEdit || old === undefined || !D(old).eq(D(value))
      : editing.col === "quantity" || editing.col === "unitPrice" ? old === undefined || !D(old).eq(D(value)) : old !== value;
    if (changed) p.onEdit(editing.id, editing.col, value);
    const col = editing.col;
    setEditing(null);
    if (move) {
      const idx = rows.findIndex((r) => r.node?.id === editing.id);
      for (let i = idx + move; i >= 0 && i < rows.length; i += move) {
        const n = rows[i].node;
        if (n && n.type === "position") {
          p.onSelect({ primary: n.id, ids: [n.id] });
          if (p.enterMovesDown) setTimeout(() => startEdit(n, col), 0);
          break;
        }
      }
    }
    bodyRef.current?.focus();
  };

  // Keep the selected row visible.
  useEffect(() => {
    const el = bodyRef.current?.querySelector(`[data-id="${p.selection.primary}"]`);
    (el as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
  }, [p.selection.primary]);

  const onBodyKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    const idx = rows.findIndex((r) => (r.node ? r.node.id : "lv") === p.selection.primary);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)))];
      const id = next.node ? next.node.id : "lv";
      if (e.shiftKey && next.node) p.onSelect({ primary: id, ids: [...new Set([...p.selection.ids, id])] });
      else p.onSelect({ primary: id, ids: next.node ? [id] : [] });
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const n = rows[idx]?.node;
      if (n?.type === "group") {
        const isCollapsed = p.collapsed.has(n.id);
        if ((e.key === "ArrowLeft") !== isCollapsed) p.onToggle(n.id);
      }
      return;
    }
    if (e.key === "F2" || (e.key === "Enter" && !e.ctrlKey)) {
      e.preventDefault();
      const n = rows[idx]?.node ?? null;
      startEdit(n, n?.type === "position" ? "quantity" : "shortText");
      return;
    }
    p.onKey(e);
  };

  const rowClick = (e: React.MouseEvent, n: LvNode | null) => {
    const id = n ? n.id : "lv";
    if (!n) return p.onSelect({ primary: "lv", ids: [] });
    if (e.ctrlKey || e.metaKey) {
      const has = p.selection.ids.includes(id);
      p.onSelect({ primary: id, ids: has ? p.selection.ids.filter((x) => x !== id) : [...p.selection.ids, id] });
    } else if (e.shiftKey && p.selection.primary !== "lv") {
      const a = rows.findIndex((r) => r.node?.id === p.selection.primary);
      const b = rows.findIndex((r) => r.node?.id === id);
      const [from, to] = a < b ? [a, b] : [b, a];
      p.onSelect({ primary: id, ids: rows.slice(from, to + 1).filter((r) => r.node).map((r) => r.node!.id) });
    } else p.onSelect({ primary: id, ids: [id] });
  };

  /** Own markup in normal style, inherited markup muted with its source as tooltip. */
  const markupCell = (id: Id) => {
    const own = ownMarkup(id);
    if (own !== undefined && own !== "") return <span className="markup-own">{formatNumber(own, 2, locale)} %</span>;
    const cp = p.prices.positions.get(id);
    if (!cp || cp.markupSource === "none") return null;
    return <span className="muted" title={t(`calc.source.${cp.markupSource}`)}>{formatNumber(cp.markupPercent.toString(), 2, locale)} %</span>;
  };

  const renderCell = (r: Row, col: Col) => {
    const n = r.node;
    if (editing && n && editing.id === n.id && editing.col === col) {
      return (
        <input
          className="cell-input"
          autoFocus
          value={editing.value}
          maxLength={col === "unit" ? 4 : undefined}
          onChange={(e) => setEditing({ ...editing, value: e.target.value })}
          onBlur={() => commit(0)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commit(p.enterMovesDown ? 1 : 0);
            else if (e.key === "Escape") {
              setEditing(null);
              bodyRef.current?.focus();
            } else if (e.key === "Tab") {
              e.preventDefault();
              const i = cols.indexOf(col);
              const nextCol = cols[(i + (e.shiftKey ? cols.length - 1 : 1)) % cols.length];
              commit(0);
              setTimeout(() => startEdit(n, nextCol), 0);
            }
          }}
        />
      );
    }
    if (!n) {
      if (col === "shortText") return <b>{lv.meta.lvName || t("node.lv")}</b>;
      if (col === "total") return <b>{money(totals.net.toString(), s.currency.decimals)}</b>;
      if (col === "clientTotal") return <b>{money(p.prices.clientNet.toString(), s.currency.decimals)}</b>;
      if (col === "markup") return lv.quote?.markup ? <span>{formatNumber(lv.quote.markup, 2, locale)} %</span> : null;
      return null;
    }
    if (n.type === "group") {
      const tt = totals.nodes.get(n.id);
      if (col === "oz") return n.oz;
      if (col === "shortText")
        return (
          <span className="group-title">
            <button className={`twisty ${p.collapsed.has(n.id) ? "" : "open"}`} title={t("tip.twisty")} onClick={(e) => { e.stopPropagation(); p.onToggle(n.id); }}>▸</button>
            {n.title || <i className="muted">{s.ozMask.levels[r.depth]?.name}</i>}
            {n.bookmark && <span className="bookmark" title={t("edit.bookmark")}>●</span>}
          </span>
        );
      if (col === "markup") return markupCell(n.id);
      if (col === "clientTotal") return money(p.prices.groups.get(n.id)?.client.toString(), s.currency.decimals);
      if (col === "total") return <span title={tt && !tt.discount.isZero() ? `${t("sum.discount")}: ${money(tt.discount.toString(), s.currency.decimals)}` : undefined}>{money(tt?.net?.toString(), s.currency.decimals)}{tt && !tt.discount.isZero() && <span className="tri-green" />}</span>;
      return null;
    }
    if (n.type === "text") {
      if (col === "shortText")
        return (
          <span className="text-row">
            <span className="kind-icon">{ICON[n.textKind]}</span>
            {n.textKind === "execution" && `${t("text.execution")} ${n.number ?? ""}: `}
            {n.title || <i className="muted">{t(`text.${n.textKind}`)}</i>}
          </span>
        );
      return null;
    }
    const pos = n as PositionNode;
    const tt = totals.nodes.get(pos.id);
    switch (col) {
      case "oz": return pos.oz;
      case "shortText":
        return (
          <span className={`pos-title ${pos.omitted ? "omitted" : ""}`}>
            <PosBadge pos={pos} />
            {pos.shortText || <i className="muted">{t("node.position")}</i>}
            {/class="bt"/.test(pos.longText) && <span className="flag bt-flag" title={t("editor.bidderText")}>✎</span>}
            {pos.note && <span className="flag" title={pos.note}>✉</span>}
            {pos.bookmark && <span className="bookmark">●</span>}
          </span>
        );
      case "quantity":
        return pos.kind === "surcharge" ? `${formatNumber(pos.surchargePercent ?? "0", 2, locale)} %` : <>{formatNumber(pos.quantity, s.quantityDecimals, locale)}{pos.freeQuantity && <span className="flag">✎</span>}</>;
      case "unit": return pos.unit;
      case "unitPrice":
        return pos.kind === "surcharge" ? "" : <>{money(pos.unitPrice, s.unitPriceDecimals)}{pos.priceShares && <span className="tri-red" title={s.priceShareNames.map((nm, i) => `${nm}: ${pos.priceShares![i] ?? 0}`).join("\n")} />}</>;
      case "total":
        if (pos.kind === "contingent") return <span className="muted">{t("cell.onlyUnitPrice")}</span>;
        return <span className={tt && !tt.summed ? "muted paren" : ""}>{money(tt?.net?.toString(), s.currency.decimals)}{tt && !tt.discount.isZero() && <span className="tri-green" />}</span>;
      case "note": return <span className="note-cell">{pos.note}</span>;
      case "markup": return pos.kind === "surcharge" ? "" : markupCell(pos.id);
      case "clientUnitPrice": {
        const cp = p.prices.positions.get(pos.id);
        if (pos.kind === "surcharge") return "";
        if (!cp || cp.missing) return <span className="muted" title={`${t("calc.missing")} ${t("tip.cell.clientPrice")}`}>?</span>;
        if (cp.fixed) return <span className="price-fixed" title={t("calc.fixedPrice")}>{money(cp.clientUnitPrice?.toString(), s.unitPriceDecimals)}</span>;
        return money(cp.clientUnitPrice?.toString(), s.unitPriceDecimals);
      }
      case "clientTotal": {
        const cp = p.prices.positions.get(pos.id);
        if (!cp || cp.missing || pos.kind === "surcharge") return "";
        if (cp.optional) return <span className="muted">{t("cell.onlyUnitPrice")}</span>;
        return <span className={cp.summed ? "" : "muted paren"}>{money(cp.clientTotal?.toString(), s.currency.decimals)}</span>;
      }
    }
  };

  return (
    <div className={`lv-table ${p.compact ? "compact" : ""}`} style={{ "--cols": template } as React.CSSProperties}>
      <div className="lv-head" ref={headRef} onContextMenu={(e) => { e.preventDefault(); const c = (e.target as HTMLElement).closest("[data-col]")?.getAttribute("data-col") as Col | null; setMenu({ x: e.clientX, y: e.clientY, col: c ?? "oz" }); }}>
        {visible.map((c) => (
          <div key={c.id} data-col={c.id} className={`c c-${c.id} ${colOver === c.id ? "col-over" : ""}`} draggable
            title={`${t(`col.long.${c.id}`)}. ${t("col.dragHint")}`}
            onDragStart={(e) => { e.dataTransfer.setData("application/x-quote-col", c.id); e.dataTransfer.effectAllowed = "move"; }}
            onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-quote-col")) { e.preventDefault(); setColOver(c.id); } }}
            onDragLeave={() => setColOver(null)}
            onDrop={(e) => { setColOver(null); const from = e.dataTransfer.getData("application/x-quote-col") as Col; if (from) { e.preventDefault(); moveCol(from, c.id); } }}>
            <span className="h-label">{t(`col.${c.id}`)}{(c.id === "unitPrice" || c.id === "total" || c.id === "clientUnitPrice" || c.id === "clientTotal") && ` [${disp ? disp.symbol : s.currency.symbol}]`}</span>
            <span className="col-resize" onPointerDown={(e) => startResize(e, c)} onClick={(e) => e.stopPropagation()} onDoubleClick={() => setCol(c.id, { width: DEFAULT_COLUMNS.find((d) => d.id === c.id)!.width })} />
          </div>
        ))}
      </div>
      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <button title={t("tip.col.hide")} disabled={menu.col === "shortText" || visible.length <= 1} onClick={() => { setCol(menu.col, { visible: false }); setMenu(null); }}>{t("col.hide", { col: t(`col.${menu.col}`) })}</button>
          <hr />
          {p.columns.map((c) => (
            <button key={c.id} title={c.id === "shortText" ? t("tip.col.required") : t("tip.col.toggle")} disabled={c.id === "shortText"} onClick={() => setCol(c.id, { visible: !c.visible })}>
              <span className="mi-check">{c.visible ? "✓" : ""}</span>{t(`col.long.${c.id}`)}
            </button>
          ))}
          <hr />
          <button title={t("tip.col.reset")} onClick={() => { p.onColumnsChange(DEFAULT_COLUMNS.map((c) => ({ ...c }))); setMenu(null); }}>{t("col.reset")}</button>
        </div>
      )}
      <div className="lv-body" tabIndex={0} ref={bodyRef} onKeyDown={onBodyKey} onScroll={(e) => { if (headRef.current) headRef.current.scrollLeft = e.currentTarget.scrollLeft; }}>
        {rows.map((r) => {
          const n = r.node;
          const id = n ? n.id : "lv";
          const selected = p.selection.ids.includes(id) || p.selection.primary === id;
          const cls = ["row", n ? n.type : "root", n?.type === "text" ? `t-${n.textKind}` : "", n?.type === "group" ? `d${r.depth}` : "", selected ? "sel" : "", p.selection.primary === id ? "primary" : "", dragOver === id ? "drag-over" : ""].join(" ");
          return (
            <div
              key={id}
              data-id={id}
              className={cls}
              draggable={!!n && p.canEditStructure && !editing}
              onDragStart={(e) => {
                const ids = p.selection.ids.includes(id) ? p.selection.ids : [id];
                e.dataTransfer.setData("application/x-ava-ids", JSON.stringify(ids));
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (n && e.dataTransfer.types.includes("application/x-ava-ids")) {
                  e.preventDefault();
                  setDragOver(id);
                }
              }}
              onDragLeave={() => setDragOver(null)}
              onDrop={(e) => {
                setDragOver(null);
                const raw = e.dataTransfer.getData("application/x-ava-ids");
                if (!raw || !n) return;
                e.preventDefault();
                const ids = JSON.parse(raw) as Id[];
                // Alt key or an empty group drops inside the group (as in AVAPLAN), otherwise below the row.
                const toInside = n.type === "group" && (e.altKey || (n as GroupNode).children.length === 0);
                p.onMove(ids, n.id, toInside ? "inside" : "after");
              }}
              onClick={(e) => rowClick(e, n)}
              onDoubleClick={(e) => {
                const col = (e.target as HTMLElement).closest("[data-col]")?.getAttribute("data-col") as Col | null;
                if (col && editable(n, col)) startEdit(n, col);
                else p.onOpenProperties();
              }}
            >
              {cols.map((c) => (
                <div key={c} data-col={c} className={`c c-${c}`} style={c === "shortText" && r.depth > 0 ? { paddingLeft: 6 + r.depth * 16 } : undefined}>
                  {renderCell(r, c)}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PosBadge({ pos }: { pos: PositionNode }) {
  const { t } = useI18n();
  const map: Record<string, string> = { contingent: "B", contingentWithTotal: "B+", base: "G", alternative: "A", surcharge: "Z" };
  const b = map[pos.kind];
  return (
    <>
      {b && <span className={`badge k-${pos.kind}`} title={t(`kind.${pos.kind}`)}>{b}</span>}
      {pos.surcharged && <span className="badge k-surcharged" title={t("f.surcharged")}>z</span>}
    </>
  );
}
