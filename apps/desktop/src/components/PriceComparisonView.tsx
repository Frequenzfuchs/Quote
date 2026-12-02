import { Fragment, useMemo, useState } from "react";
import { D, formatNumber, parseDecimalInput, type Id, type Lv, type LvNode } from "@ava/core";
import { useI18n } from "../i18n";
import { confirmDialog, pickAndReadBytes, writeBytesAs } from "../platform";
import {
  addBidder, applyBidderPrices, bidderPricesFromExcel, DEFAULT_DEVIATION_THRESHOLD, exportPriceComparisonXlsx, getThreshold,
  priceComparison, removeBidder, renameBidder, setBidderPrice, setThreshold, type BidderCell, type GroupComparison, type PositionComparison,
} from "./priceTypes";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface Props {
  lv: Lv;
  readOnly: boolean;
  update: (fn: (d: Lv) => void) => void;
  onError: (e: unknown) => void;
  onInfo: (msg: string) => void;
  /** Suggested file name of the Excel export. */
  exportName: () => string;
}

type Row = { kind: "group"; g: GroupComparison } | { kind: "pos"; p: PositionComparison; depth: number };

/** Preisspiegel: cost estimate and all bidders side by side, cheapest value green, outliers red. */
export function PriceComparisonView({ lv, readOnly, update, onError, onInfo, exportName }: Props) {
  const { t, locale, lang } = useI18n();
  const [thr, setThr] = useState(() => getThreshold(DEFAULT_DEVIATION_THRESHOLD));
  const [active, setActive] = useState<Id | null>(lv.bidders[0]?.id ?? null);
  const cmp = useMemo(() => priceComparison(lv, { threshold: thr }), [lv, thr]);
  const s = lv.settings;
  const sym = s.currency.symbol;
  const money = (v: string | null | undefined, dec = s.currency.decimals) => (v === null || v === undefined || v === "" ? "" : formatNumber(v, dec, locale));
  const ep = (v: string | null | undefined) => money(v, s.unitPriceDecimals);
  const activeId = lv.bidders.some((b) => b.id === active) ? active : lv.bidders[0]?.id ?? null;

  const rows = useMemo(() => {
    const pos = new Map(cmp.positions.map((p) => [p.id, p]));
    const grp = new Map(cmp.groups.map((g) => [g.id, g]));
    const out: Row[] = [];
    const walk = (nodes: LvNode[], depth: number) => {
      for (const n of nodes) {
        if (n.type === "group") {
          const g = grp.get(n.id);
          if (g) out.push({ kind: "group", g });
          walk(n.children, depth + 1);
        } else if (n.type === "position") {
          const p = pos.get(n.id);
          if (p) out.push({ kind: "pos", p, depth });
        }
      }
    };
    walk(lv.nodes, 0);
    return out;
  }, [cmp, lv.nodes]);

  const bidders = cmp.bidders;
  const multi = bidders.length > 1;
  const minOf = (vals: (string | undefined)[]) => {
    const ds = vals.filter((v): v is string => v !== undefined && v !== "").map((v) => D(v));
    if (ds.length < 2 || ds.every((x) => x.eq(ds[0]))) return null;
    return ds.reduce((a, b) => (b.lt(a) ? b : a));
  };

  const add = () => {
    const name = window.prompt(t("pc.bidderName"), t("pc.bidderDefault", { n: lv.bidders.length + 1 }));
    if (name === null) return;
    let id: Id | null = null;
    update((d) => { id = addBidder(d, name).id; });
    if (id) setActive(id);
  };
  const rename = (id: Id, old: string) => {
    const name = window.prompt(t("pc.bidderName"), old);
    if (name) update((d) => renameBidder(d, id, name));
  };
  const remove = async (id: Id, name: string) => {
    if (await confirmDialog(t("pc.removeConfirm", { name }))) update((d) => void removeBidder(d, id));
  };
  const importExcel = async () => {
    if (!activeId) return;
    try {
      const f = await pickAndReadBytes([{ name: "Excel", extensions: ["xlsx", "xls", "csv"] }]);
      if (!f) return;
      const prices = bidderPricesFromExcel(lv, f.bytes, f.name);
      let n = 0;
      update((d) => { n = applyBidderPrices(d, activeId, prices, { overwrite: true }); });
      onInfo(t("pc.imported", { n }));
    } catch (e) {
      onError(e);
    }
  };
  const exportXlsx = async () => {
    try {
      const bytes = await exportPriceComparisonXlsx(lv, { threshold: thr, language: lang === "de" ? "de" : "en", title: lv.meta.lvName });
      await writeBytesAs(exportName(), bytes, [{ name: "Excel", extensions: ["xlsx"] }], XLSX_MIME);
    } catch (e) {
      onError(e);
    }
  };
  const setEp = (bidderId: Id, posId: Id, raw: string) => {
    const v = raw.trim() === "" ? "" : parseDecimalInput(raw);
    if (v === null) return onError(new Error(`"${raw}"?`));
    update((d) => setBidderPrice(d, bidderId, posId, { unitPrice: v }));
  };

  const cell = (c: BidderCell | undefined, p: PositionComparison, bidderId: Id) => {
    const cls = (x: boolean) => (x ? "best" : "");
    if (!c) return <><td /><td /></>;
    const flag = c.flagged ? "outlier" : "";
    const tip = [c.devCostPct !== null ? t("pc.devCost", { pct: formatNumber(String(c.devCostPct), 1, locale) }) : "", c.devMeanPct !== null ? t("pc.devMean", { pct: formatNumber(String(c.devMeanPct), 1, locale) }) : ""].filter(Boolean).join("\n");
    return (
      <>
        <td className={`num ep ${multi ? cls(c.isMin) : ""} ${flag}`} title={tip || undefined}>
          {readOnly ? (c.missing ? <span className="muted">{t("pc.missingShort")}</span> : ep(c.unitPrice)) : (
            <input className="cell-input num" defaultValue={c.missing ? "" : ep(c.unitPrice)} key={`${bidderId}:${c.unitPrice}`} placeholder={t("pc.missingShort")}
              title={t("tip.pc.editEp")} onBlur={(e) => { if (e.target.value !== (c.missing ? "" : ep(c.unitPrice))) setEp(bidderId, p.id, e.target.value); }}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          )}
        </td>
        <td className={`num ${multi ? cls(c.isMin) : ""} ${flag} ${p.summed ? "" : "muted"}`}>{p.summed ? money(c.total) : c.total ? `(${money(c.total)})` : ""}</td>
      </>
    );
  };

  const totalFor = (id: Id) => cmp.totals.find((x) => x.bidderId === id);
  const bestNet = minOf(cmp.totals.map((x) => x.net));

  return (
    <div className="module-view pcmp">
      <div className="module-bar">
        <b>{t("tab.comparison")}</b>
        <div className="bidder-chips">
          {lv.bidders.map((b) => (
            <span key={b.id} className={`chip ${b.id === activeId ? "on" : ""}`}>
              <button onClick={() => setActive(b.id)} onDoubleClick={() => !readOnly && rename(b.id, b.name)} title={t("tip.pc.bidder")}>{b.name || b.legacyId || b.id}</button>
              <button className="icon-btn" disabled={readOnly} title={t("tip.pc.rename")} onClick={() => rename(b.id, b.name)}>✎</button>
              <button className="icon-btn" disabled={readOnly} title={t("tip.pc.remove")} onClick={() => remove(b.id, b.name)}>✕</button>
            </span>
          ))}
          <button disabled={readOnly} onClick={add} title={readOnly ? `${t("tip.pc.add")} ${t("why.noEdit")}` : t("tip.pc.add")}>+ {t("pc.addBidder")}</button>
        </div>
        <div className="spacer" />
        <button disabled={readOnly || !activeId} onClick={importExcel} title={`${t("tip.pc.importExcel")}${!activeId ? ` ${t("why.needBidder")}` : ""}`}>{t("pc.importExcel")}</button>
        <label className="thr" title={t("tip.pc.threshold")}>{t("pc.threshold")} <input className="num" type="number" min={1} max={500} value={thr} onChange={(e) => { const v = Math.max(1, Number(e.target.value) || DEFAULT_DEVIATION_THRESHOLD); setThr(v); setThreshold(v); }} /> %</label>
        <button className="primary" onClick={exportXlsx} disabled={!bidders.length} title={`${t("tip.pc.export")}${!bidders.length ? ` ${t("why.needBidder")}` : ""}`}>{t("pc.export")}</button>
      </div>
      {!bidders.length ? (
        <div className="module-empty"><p>{t("pc.noBidders")}</p></div>
      ) : (
        <div className="pcmp-scroll">
          <table className="pcmp-table">
            <thead>
              <tr>
                <th rowSpan={2}>OZ</th><th rowSpan={2} className="txt">{t("col.shortText")}</th><th rowSpan={2}>{t("col.quantity")}</th><th rowSpan={2}>{t("col.unit")}</th>
                <th colSpan={2} className="grp cost">{t("pc.cost")}</th>
                {bidders.map((b) => <th key={b.id} colSpan={2} className="grp">{b.name}<small> · {t("pc.rank")} {totalFor(b.id)?.rank ?? "-"}</small></th>)}
                <th colSpan={3} className="grp">{t("pc.stats")}</th>
              </tr>
              <tr>
                <th>EP [{sym}]</th><th>GB [{sym}]</th>
                {bidders.map((b) => <Fragment key={b.id}><th>EP</th><th key={`${b.id}g`}>GB</th></Fragment>)}
                <th>{t("pc.min")}</th><th>{t("pc.max")}</th><th>{t("pc.mean")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                if (r.kind === "group") {
                  const g = r.g;
                  const best = minOf(bidders.map((b) => g.bidders[b.id]));
                  return (
                    <tr key={g.id} className={`grp-row d${g.depth}`}>
                      <td>{g.oz}</td><td className="txt" colSpan={3}>{g.title}</td>
                      <td /><td className="num">{money(g.cost)}</td>
                      {bidders.map((b) => <Fragment key={b.id}><td /><td className={`num ${best && g.bidders[b.id] && D(g.bidders[b.id]).eq(best) ? "best" : ""}`}>{money(g.bidders[b.id])}</td></Fragment>)}
                      <td colSpan={3} />
                    </tr>
                  );
                }
                const p = r.p;
                return (
                  <tr key={p.id} className={p.flagged ? "flagged" : ""}>
                    <td>{p.oz}</td>
                    <td className="txt" style={{ paddingLeft: 6 + r.depth * 12 }} title={p.shortText}>{p.shortText}{!p.summed && <span className="muted"> ({t("pc.notSummed")})</span>}</td>
                    <td className="num">{formatNumber(p.quantity, s.quantityDecimals, locale)}</td>
                    <td>{p.unit}</td>
                    <td className="num">{ep(p.cost.unitPrice)}</td>
                    <td className="num">{money(p.cost.total)}</td>
                    {bidders.map((b) => <Fragment key={b.id}>{cell(p.bidders.find((c) => c.bidderId === b.id), p, b.id)}</Fragment>)}
                    <td className="num">{ep(p.min)}</td><td className="num">{ep(p.max)}</td><td className="num">{ep(p.mean)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="sum-row-net">
                <td colSpan={4}>{t("pc.sumNet")}</td>
                <td /><td className="num">{money(cmp.cost.net)}</td>
                {bidders.map((b) => { const x = totalFor(b.id); return <Fragment key={b.id}><td /><td className={`num ${bestNet && x && D(x.net).eq(bestNet) ? "best" : ""}`}>{money(x?.net)}</td></Fragment>; })}
                <td colSpan={3} />
              </tr>
              <tr>
                <td colSpan={4}>{t("pc.sumGross")}</td>
                <td /><td className="num">{money(cmp.cost.gross)}</td>
                {bidders.map((b) => <Fragment key={b.id}><td /><td className="num">{money(totalFor(b.id)?.gross)}</td></Fragment>)}
                <td colSpan={3} />
              </tr>
              <tr>
                <td colSpan={4}>{t("pc.rank")} / {t("pc.devCostShort")}</td>
                <td colSpan={2} />
                {bidders.map((b) => { const x = totalFor(b.id); return <td key={b.id} colSpan={2} className="num">{x ? `${x.rank}.` : ""}{x?.devCostPct !== null && x?.devCostPct !== undefined ? `  ${x.devCostPct > 0 ? "+" : ""}${formatNumber(String(x.devCostPct), 1, locale)} %` : ""}{x && x.missingCount > 0 ? <span className="bad"> · {t("pc.missingCount", { n: x.missingCount })}</span> : null}</td>; })}
                <td colSpan={3} />
              </tr>
              <tr>
                <td colSpan={4}>{t("pc.ideal")}</td><td colSpan={2} className="num">{money(cmp.bestCombination)}</td>
                <td colSpan={bidders.length * 2 + 3} className="muted">{t("pc.meanBidder")}: {money(cmp.meanBidder)} {sym}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
