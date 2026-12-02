import { useEffect, useMemo, useRef, useState } from "react";
import {
  D, formatNumber, parseDecimalInput, parseOfferText, walk, type Id, type Lv, type OfferItem, type OfferParseResult, type Project,
} from "@ava/core";
import { useI18n } from "../i18n";
import { pickFile } from "../platform";
import { extractPdfText } from "../pdfText";
import { Modal } from "./Dialogs";

/** Editable copy of one parsed item. Numbers are kept as typed text. */
interface Row {
  on: boolean;
  item: OfferItem;
  oz: string;
  shortText: string;
  qty: string;
  unit: string;
  unitPrice: string;
  total: string;
}

export type OfferTarget = { kind: "current"; parentId?: Id } | { kind: "newLv"; name: string };

export interface OfferImportResult {
  result: OfferParseResult;
  target: OfferTarget;
  markup?: string;
  source: "pdf" | "text";
  file?: string;
}

const OFFER_FILTERS = [{ name: "PDF / Text", extensions: ["pdf", "txt", "csv"] }];

export function OfferImportDialog({ lv, project, onClose, onImport, onError }: {
  lv: Lv | null;
  project: Project | null;
  onClose: () => void;
  onImport: (r: OfferImportResult) => void;
  onError: (e: unknown) => void;
}) {
  const { t, locale } = useI18n();
  const [stage, setStage] = useState<"source" | "review">("source");
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState("");
  const [raw, setRaw] = useState("");
  const [source, setSource] = useState<"pdf" | "text">("text");
  const [file, setFile] = useState<string | undefined>();
  const [parsed, setParsed] = useState<OfferParseResult | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [meta, setMeta] = useState({ supplier: "", offerNo: "", date: "" });
  const [hot, setHot] = useState<number | null>(null);
  const [markup, setMarkup] = useState("");
  const [targetKind, setTargetKind] = useState<"current" | "newLv">(lv ? "current" : "newLv");
  const [parentId, setParentId] = useState<string>("");
  const [newName, setNewName] = useState("");
  const rawRef = useRef<HTMLDivElement>(null);

  const fmt = (v: string | undefined, dec: number) => (v === undefined || v === "" ? "" : formatNumber(v, dec, locale));

  const analyse = (text: string, src: "pdf" | "text", name?: string) => {
    const r = parseOfferText(text);
    setRaw(text);
    setSource(src);
    setFile(name);
    setParsed(r);
    setMeta({ supplier: r.supplier ?? "", offerNo: r.offerNo ?? "", date: r.date ?? "" });
    setNewName([r.supplier, r.offerNo].filter(Boolean).join(" ") || name?.replace(/\.[^.]+$/, "") || t("offer.newLvDefault"));
    setRows(r.items.map((it) => ({
      on: true, item: it, oz: it.oz ?? "", shortText: it.shortText, qty: fmt(it.qty, 3), unit: it.unit ?? "",
      unitPrice: fmt(it.unitPrice, 2), total: fmt(it.total, 2),
    })));
    setStage("review");
  };

  const pick = async () => {
    try {
      const f = await pickFile(OFFER_FILTERS);
      if (!f) return;
      setBusy(true);
      const isPdf = /\.pdf$/i.test(f.name) || (f.bytes[0] === 0x25 && f.bytes[1] === 0x50);
      const text = isPdf ? await extractPdfText(f.bytes) : new TextDecoder().decode(f.bytes);
      if (!text.trim()) throw new Error("offer.emptyText");
      analyse(text, isPdf ? "pdf" : "text", f.name);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };

  const lines = useMemo(() => raw.split(/\r?\n/), [raw]);
  const hit = useMemo(() => {
    const s = new Set<number>();
    rows.forEach((r) => { if (r.on) for (let i = r.item.sourceLines[0]; i <= r.item.sourceLines[1]; i++) s.add(i); });
    return s;
  }, [rows]);
  const hotLines = hot === null ? null : rows[hot]?.item.sourceLines;
  useEffect(() => {
    if (!hotLines) return;
    rawRef.current?.querySelector(`[data-ln="${hotLines[0]}"]`)?.scrollIntoView({ block: "center" });
  }, [hotLines]);

  const num = (s: string) => (s.trim() === "" ? undefined : parseDecimalInput(s) ?? undefined);
  const sum = rows.reduce((a, r) => {
    if (!r.on || r.item.isHeading || r.item.optional) return a;
    const tot = num(r.total) ?? (num(r.qty) && num(r.unitPrice) ? D(num(r.qty)!).mul(D(num(r.unitPrice)!)).toDecimalPlaces(2).toString() : undefined);
    return tot ? a.plus(D(tot)) : a;
  }, D(0));
  const net = parsed?.totals.net;
  const sumOk = net === undefined || sum.minus(D(net)).abs().lte(0.05);

  const groups = useMemo(() => {
    const out: { id: Id; label: string; ok: boolean }[] = [];
    if (!lv) return out;
    const levels = lv.settings.ozMask.levels.length;
    const visit = (ns: Lv["nodes"], depth: number) => {
      for (const n of ns) if (n.type === "group") {
        out.push({ id: n.id, label: `${"\u00a0\u00a0".repeat(depth)}${n.oz} ${n.title}`, ok: depth + 1 < levels });
        visit(n.children, depth + 1);
      }
    };
    visit(lv.nodes, 0);
    void walk;
    return out;
  }, [lv]);

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const badNumber = rows.some((r) => r.on && [r.qty, r.unitPrice, r.total].some((x) => x.trim() !== "" && parseDecimalInput(x) === null));
  const anyOn = rows.some((r) => r.on && !r.item.isHeading);
  const markupOk = markup.trim() === "" || parseDecimalInput(markup) !== null;
  const canImport = anyOn && !badNumber && markupOk && (targetKind === "current" ? !!lv : !!newName.trim());

  const doImport = () => {
    if (!parsed) return;
    const items: OfferItem[] = rows.filter((r) => r.on).map((r) => ({
      ...r.item,
      oz: r.oz.trim() || undefined,
      shortText: r.shortText,
      qty: num(r.qty),
      unit: r.unit.trim() || undefined,
      unitPrice: num(r.unitPrice) ?? (num(r.total) && num(r.qty) && !D(num(r.qty)!).isZero() ? D(num(r.total)!).div(D(num(r.qty)!)).toDecimalPlaces(2).toString() : undefined),
      total: num(r.total),
    }));
    const result: OfferParseResult = { ...parsed, supplier: meta.supplier.trim() || undefined, offerNo: meta.offerNo.trim() || undefined, date: meta.date.trim() || undefined, items };
    onImport({
      result,
      target: targetKind === "current" ? { kind: "current", parentId: parentId || undefined } : { kind: "newLv", name: newName.trim() },
      markup: markup.trim() === "" ? undefined : parseDecimalInput(markup)!,
      source,
      file,
    });
  };

  const conf = (c: number) => <span className={`conf ${c >= 0.8 ? "hi" : c >= 0.5 ? "mid" : "lo"}`}>{Math.round(c * 100)}</span>;

  if (stage === "source") {
    return (
      <Modal title={t("offer.title")} onClose={onClose} className="mid"
        footer={<>
          <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
          <button className="primary" disabled={!paste.trim() || busy} title={paste.trim() ? t("tip.offer.analyse") : t("why.pasteText")} onClick={() => analyse(paste, "text")}>{t("offer.analyse")}</button>
        </>}>
        <p>
          <button className="primary" disabled={busy} title={t("tip.offer.pick")} onClick={pick}>{busy ? t("offer.reading") : t("offer.pickFile")}</button>{" "}
          <small className="hint">{t("offer.fileTypes")}</small>
        </p>
        <label className="field wide"><span>{t("offer.pasteLabel")}</span>
          <textarea className="offer-paste" value={paste} placeholder={t("offer.pastePlaceholder")} onChange={(e) => setPaste(e.target.value)} />
        </label>
        <div className="note-box">{t("offer.remixNote")}</div>
      </Modal>
    );
  }

  return (
    <Modal title={t("offer.reviewTitle", { file: file ?? t("offer.pasted") })} onClose={onClose} className="wide"
      footer={<>
        <button title={t("tip.offer.back")} onClick={() => setStage("source")}>{t("offer.back")}</button>
        <div className="spacer" />
        <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
        <button className="primary" disabled={!canImport} title={t("tip.offer.import")} onClick={doImport}>{t("offer.import", { n: rows.filter((r) => r.on && !r.item.isHeading).length })}</button>
      </>}>
      <div className="offer-split">
        <div className="offer-raw" ref={rawRef} aria-label={t("offer.rawText")}>
          {lines.map((l, i) => (
            <div key={i} data-ln={i} className={hotLines && i >= hotLines[0] && i <= hotLines[1] ? "hot" : hit.has(i) ? "hit" : ""}>
              <span className="ln">{i + 1}</span>{l || " "}
            </div>
          ))}
        </div>
        <div className="offer-right">
          <div className="offer-head">
            <label className="field"><span>{t("offer.supplier")}</span><input value={meta.supplier} onChange={(e) => setMeta({ ...meta, supplier: e.target.value })} /></label>
            <label className="field"><span>{t("offer.offerNo")}</span><input value={meta.offerNo} onChange={(e) => setMeta({ ...meta, offerNo: e.target.value })} /></label>
            <label className="field"><span>{t("offer.date")}</span><input value={meta.date} onChange={(e) => setMeta({ ...meta, date: e.target.value })} /></label>
          </div>
          {parsed && parsed.warnings.length > 0 && <div className="warn-cell">{parsed.warnings.map((w) => t(w)).join(" · ")}</div>}
          <div className="offer-items">
            <table>
              <thead><tr>
                <th /><th>{t("col.oz")}</th><th>{t("col.shortText")}</th><th>{t("col.quantity")}</th><th>{t("col.unit")}</th>
                <th>{t("col.unitPrice")}</th><th>{t("col.total")}</th><th title={t("offer.confidence")}>%</th><th>{t("offer.warnings")}</th>
              </tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={`${r.on ? "" : "off"} ${r.item.isHeading ? "head" : ""} ${hot === i ? "sel" : ""}`} onFocus={() => setHot(i)} onClick={() => setHot(i)}>
                    <td><input type="checkbox" checked={r.on} aria-label={t("offer.include")} onChange={(e) => setRow(i, { on: e.target.checked })} /></td>
                    <td style={{ width: 64 }}><input value={r.oz} onChange={(e) => setRow(i, { oz: e.target.value })} /></td>
                    <td><input value={r.shortText} onChange={(e) => setRow(i, { shortText: e.target.value })} title={r.item.longText} /></td>
                    {r.item.isHeading ? <td colSpan={4} className="muted"><small>{t("offer.heading")}</small></td> : <>
                      <td className="num" style={{ width: 70 }}><input value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} /></td>
                      <td style={{ width: 52 }}><input value={r.unit} maxLength={4} onChange={(e) => setRow(i, { unit: e.target.value })} /></td>
                      <td className="num" style={{ width: 86 }}><input value={r.unitPrice} onChange={(e) => setRow(i, { unitPrice: e.target.value })} /></td>
                      <td className="num" style={{ width: 92 }}><input value={r.total} onChange={(e) => setRow(i, { total: e.target.value })} /></td>
                    </>}
                    <td>{conf(r.item.confidence)}</td>
                    <td className="warn-cell">{[r.item.optional ? t("offer.optional") : "", ...r.item.warnings.map((w) => t(w))].filter(Boolean).join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="offer-foot">
            <span>{t("offer.sumItems")}: <b>{formatNumber(sum.toString(), 2, locale)}</b></span>
            {net !== undefined && <span className={sumOk ? "sum-ok" : "sum-bad"}>{t("offer.sumOffer")}: <b>{formatNumber(net, 2, locale)}</b> {sumOk ? "✓" : `(${formatNumber(sum.minus(D(net)).toString(), 2, locale)})`}</span>}
            <label className="field"><span>{t("offer.markup")}</span><input className="num" style={{ width: 70 }} value={markup} onChange={(e) => setMarkup(e.target.value)} placeholder="0" /></label>
            <label className="field"><span>{t("offer.target")}</span>
              <select value={targetKind} onChange={(e) => setTargetKind(e.target.value as "current" | "newLv")}>
                <option value="current" disabled={!lv}>{t("offer.target.current")}</option>
                <option value="newLv">{project ? t("offer.target.newLvProject") : t("offer.target.newLv")}</option>
              </select>
            </label>
            {targetKind === "current" ? (
              <label className="field"><span>{t("offer.group")}</span>
                <select value={parentId} onChange={(e) => setParentId(e.target.value)}>
                  <option value="">{t("offer.group.top")}</option>
                  {groups.map((g) => <option key={g.id} value={g.id} disabled={!g.ok}>{g.label}</option>)}
                </select>
              </label>
            ) : (
              <label className="field"><span>{t("offer.newLvName")}</span><input value={newName} onChange={(e) => setNewName(e.target.value)} /></label>
            )}
          </div>
          <div className="note-box">{t("offer.remixNote")}</div>
        </div>
      </div>
    </Modal>
  );
}
