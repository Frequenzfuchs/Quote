import { useEffect, useMemo, useRef, useState } from "react";
import {
  convertAmount, D, formatNumber, parseDecimalInput, type GroupNode, type Id, type Lv, type LvNode, type LvTotals, type PositionNode,
} from "@ava/core";
import { useI18n } from "../i18n";
import type { Selection } from "../store";

type Col = "oz" | "shortText" | "quantity" | "unit" | "unitPrice" | "total" | "costGroup" | "note";

interface Row {
  node: LvNode | null; // null = LV root
  depth: number;
}

interface Props {
  lv: Lv;
  totals: LvTotals;
  selection: Selection;
  onSelect: (s: Selection) => void;
  collapsed: Set<Id>;
  onToggle: (id: Id) => void;
  showCostGroup: boolean;
  showNote: boolean;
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
  const [editing, setEditingState] = useState<{ id: Id; col: Col; value: string } | null>(null);
  // Ref mirrors the editor so blur after Enter/Escape cannot commit twice.
  const editRef = useRef<{ id: Id; col: Col; value: string } | null>(null);
  const setEditing = (e: { id: Id; col: Col; value: string } | null) => {
    editRef.current = e;
    setEditingState(e);
  };
  const [dragOver, setDragOver] = useState<Id | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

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

  const cols: Col[] = ["oz", "shortText", "quantity", "unit", "unitPrice", "total", ...(p.showCostGroup ? (["costGroup"] as Col[]) : []), ...(p.showNote ? (["note"] as Col[]) : [])];

  const money = (v: string | null | undefined, decimals: number) => {
    if (v === null || v === undefined) return "";
    if (disp) return formatNumber(convertAmount(v, disp.rate, disp.decimals), disp.decimals, locale);
    return formatNumber(v, decimals, locale);
  };

  const editable = (n: LvNode | null, col: Col): boolean => {
    if (!n) return false;
    if (n.type === "position") {
      if (col === "unitPrice") return p.canEditPrices && !disp && n.kind !== "surcharge";
      if (col === "total" || col === "oz") return col === "oz" && p.canEditStructure;
      return p.canEditStructure;
    }
    if (n.type === "group") return p.canEditStructure && (col === "shortText" || col === "oz");
    if (n.type === "text") return p.canEditStructure && col === "shortText";
    return false;
  };

  const rawValue = (n: LvNode, col: Col): string => {
    if (n.type === "position") {
      switch (col) {
        case "oz": return n.oz;
        case "shortText": return n.shortText;
        case "quantity": return formatNumber(n.quantity, s.quantityDecimals, locale);
        case "unit": return n.unit;
        case "unitPrice": return formatNumber(n.unitPrice, s.unitPriceDecimals, locale);
        case "costGroup": return n.costGroup;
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
      if (col === "unitPrice" && disp) p.onError(t("error.displayCurrency"));
      return;
    }
    setEditing({ id: n.id, col, value: initial ?? rawValue(n, col) });
  };

  const storedValue = (id: Id, col: Col): string | undefined => {
    const r = rows.find((x) => x.node?.id === id)?.node;
    if (!r) return undefined;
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
    if (editing.col === "quantity" || editing.col === "unitPrice") {
      const parsed = parseDecimalInput(value);
      if (parsed === null) {
        p.onError(`"${value}"?`);
        editRef.current = editing;
        return;
      }
      value = parsed;
    }
    const old = storedValue(editing.id, editing.col);
    const changed = editing.col === "quantity" || editing.col === "unitPrice" ? old === undefined || !D(old).eq(D(value)) : old !== value;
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
      return null;
    }
    if (n.type === "group") {
      const tt = totals.nodes.get(n.id);
      if (col === "oz") return n.oz;
      if (col === "shortText")
        return (
          <span className="group-title">
            <button className={`twisty ${p.collapsed.has(n.id) ? "" : "open"}`} onClick={(e) => { e.stopPropagation(); p.onToggle(n.id); }}>▸</button>
            {n.title || <i className="muted">{s.ozMask.levels[r.depth]?.name}</i>}
            {n.bookmark && <span className="bookmark" title="Lesezeichen">●</span>}
          </span>
        );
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
      case "costGroup": return pos.costGroup;
      case "note": return <span className="note-cell">{pos.note}</span>;
    }
  };

  return (
    <div className="lv-table">
      <div className="lv-head">
        {cols.map((c) => (
          <div key={c} className={`c c-${c}`}>{t(`col.${c}`)}{(c === "unitPrice" || c === "total") && ` [${disp ? disp.symbol : s.currency.symbol}]`}</div>
        ))}
      </div>
      <div className="lv-body" tabIndex={0} ref={bodyRef} onKeyDown={onBodyKey}>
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
