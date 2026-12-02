import { useEffect, useMemo, useRef, useState } from "react";
import {
  bidderPricesFromOfferCsv, buildOfferPrompt, D, formatNumber, parseDecimalInput, parseOfferCsv,
  type Id, type Lv, type OfferCsvIssue, type OfferCsvResult, type Project,
} from "@ava/core";
import { useI18n } from "../i18n";
import { Modal } from "./Dialogs";

export type OfferTarget =
  | { kind: "current"; parentId?: Id }
  | { kind: "newLv"; name: string }
  | { kind: "bidder"; bidderId?: Id; newName?: string };

export interface OfferImportResult {
  csv: OfferCsvResult;
  excludedLines: number[];
  target: OfferTarget;
  markup?: string;
}

type TargetKind = OfferTarget["kind"];

export function OfferImportDialog({ lv, project, onClose, onImport }: {
  lv: Lv | null;
  project: Project | null;
  onClose: () => void;
  onImport: (r: OfferImportResult) => void;
  onError?: (e: unknown) => void;
}) {
  const { t, locale } = useI18n();
  const [stage, setStage] = useState<"input" | "review">("input");
  const [promptLang, setPromptLang] = useState<"de" | "en">(locale.startsWith("de") ? "de" : "en");
  const [copied, setCopied] = useState(false);
  const [paste, setPaste] = useState("");
  const [csvText, setCsvText] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [meta, setMeta] = useState({ supplier: "", offerNo: "", date: "", currency: "" });
  const [hot, setHot] = useState<number | null>(null);
  const [markup, setMarkup] = useState("");
  const [targetKind, setTargetKind] = useState<TargetKind>(lv ? "current" : "newLv");
  const [parentId, setParentId] = useState("");
  const [newName, setNewName] = useState("");
  const [bidderId, setBidderId] = useState("__new");
  const [bidderName, setBidderName] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const rawRef = useRef<HTMLDivElement>(null);

  const prompt = useMemo(() => buildOfferPrompt(promptLang), [promptLang]);
  const fmt = (v: string | undefined, dec = 2) => (v === undefined || v === "" ? "" : formatNumber(v, dec, locale));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const el = promptRef.current;
      el?.focus();
      el?.select();
      try { document.execCommand("copy"); } catch { /* text stays selected for Ctrl+C */ }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const check = () => {
    const r = parseOfferCsv(paste);
    setCsvText(paste);
    setExcluded([]);
    setIgnored(new Set());
    setMeta({ supplier: r.meta.supplier ?? "", offerNo: r.meta.offerNo ?? "", date: r.meta.date ?? "", currency: r.meta.currency ?? "" });
    setNewName([r.meta.supplier, r.meta.offerNo].filter(Boolean).join(" ") || t("offer.newLvDefault"));
    setBidderName(r.meta.supplier ?? "");
    setHot(null);
    setStage("review");
  };

  const result = useMemo(() => (csvText ? parseOfferCsv(csvText, { excludedLines: excluded }) : null), [csvText, excluded]);
  const exSet = useMemo(() => new Set(excluded), [excluded]);
  const lines = useMemo(() => (result ? result.text.split("\n") : []), [result]);
  const openIssues = (result?.issues ?? []).filter((i) => !ignored.has(i.id) && !exSet.has(i.line));
  const blocking = openIssues.filter((i) => i.severity === "error");
  const lineClass = useMemo(() => {
    const m = new Map<number, string>();
    for (const i of openIssues) if (i.line > 0 && m.get(i.line) !== "err") m.set(i.line, i.severity === "error" ? "err" : "warnl");
    return m;
  }, [openIssues]);

  useEffect(() => {
    if (hot) rawRef.current?.querySelector(`[data-ln="${hot}"]`)?.scrollIntoView({ block: "center" });
  }, [hot]);

  const toggleLine = (line: number, off: boolean) => setExcluded((ex) => (off ? [...new Set([...ex, line])] : ex.filter((x) => x !== line)));
  const ignore = (i: OfferCsvIssue) => setIgnored((s) => new Set(s).add(i.id));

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
    return out;
  }, [lv]);

  const match = useMemo(() => (lv && result && targetKind === "bidder" ? bidderPricesFromOfferCsv(lv, result, { excludedLines: excluded }) : null), [lv, result, targetKind, excluded]);

  const rows = useMemo(() => {
    if (!result) return [];
    const out: ({ kind: "group"; line: number; oz?: string; title: string; subtotal?: string; computed: string } | { kind: "item"; it: OfferCsvResult["items"][number] })[] = [];
    for (const g of result.groups) out.push({ kind: "group", line: g.line, oz: g.oz, title: g.title, subtotal: g.subtotal, computed: g.computed });
    for (const it of result.items) out.push({ kind: "item", it });
    return out.sort((a, b) => (a.kind === "group" ? a.line : a.it.line) - (b.kind === "group" ? b.line : b.it.line));
  }, [result]);

  const itemCount = result ? result.items.filter((i) => !exSet.has(i.line)).length : 0;
  const net = result?.meta.net ?? result?.total;
  const sumOk = !result || net === undefined || D(result.computedNet).minus(D(net)).abs().lte(0.01);
  const markupOk = markup.trim() === "" || parseDecimalInput(markup) !== null;
  const targetOk = targetKind === "current" ? !!lv : targetKind === "newLv" ? !!newName.trim() : !!lv && (bidderId !== "__new" || !!bidderName.trim());
  const canImport = !!result && itemCount > 0 && blocking.length === 0 && markupOk && targetOk;
  const importWhy = !result ? "" : blocking.length ? t("aiOffer.why.blocking", { n: blocking.length }) : itemCount === 0 ? t("offer.noItems") : !targetOk ? t("aiOffer.why.target") : !markupOk ? t("aiOffer.why.markup") : "";

  const doImport = () => {
    if (!result) return;
    const csv: OfferCsvResult = {
      ...result,
      meta: { ...result.meta, supplier: meta.supplier.trim() || undefined, offerNo: meta.offerNo.trim() || undefined, date: meta.date.trim() || undefined, currency: meta.currency.trim() || undefined },
    };
    const target: OfferTarget = targetKind === "current" ? { kind: "current", parentId: parentId || undefined }
      : targetKind === "newLv" ? { kind: "newLv", name: newName.trim() }
      : bidderId === "__new" ? { kind: "bidder", newName: bidderName.trim() } : { kind: "bidder", bidderId };
    onImport({ csv, excludedLines: excluded, target, markup: targetKind !== "bidder" && markup.trim() !== "" ? parseDecimalInput(markup)! : undefined });
  };

  if (stage === "input") {
    return (
      <Modal title={t("aiOffer.title")} onClose={onClose} className="mid"
        footer={<>
          <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
          <button className="primary" disabled={!paste.trim()} title={paste.trim() ? t("tip.aiOffer.check") : t("aiOffer.why.paste")} onClick={check}>{t("aiOffer.check")}</button>
        </>}>
        <h4 className="ai-step">{t("aiOffer.step1")}</h4>
        <p className="ai-intro">{t("aiOffer.intro")}</p>
        <div className="ai-prompt-bar">
          <label className="field"><span>{t("aiOffer.promptLang")}</span>
            <select value={promptLang} onChange={(e) => setPromptLang(e.target.value as "de" | "en")} title={t("tip.aiOffer.promptLang")}>
              <option value="de">Deutsch</option>
              <option value="en">English</option>
            </select>
          </label>
          <button className="primary" onClick={copy} title={t("tip.aiOffer.copy")}>{t("aiOffer.copy")}</button>
          {copied && <span className="sum-ok" role="status">✓ {t("aiOffer.copied")}</span>}
        </div>
        <textarea ref={promptRef} className="ai-prompt" readOnly value={prompt} aria-label={t("aiOffer.prompt")} onFocus={(e) => e.currentTarget.select()} />
        <h4 className="ai-step">{t("aiOffer.step2")}</h4>
        <textarea className="offer-paste" value={paste} placeholder={t("aiOffer.pastePlaceholder")} aria-label={t("aiOffer.pasteLabel")} onChange={(e) => setPaste(e.target.value)} />
      </Modal>
    );
  }

  return (
    <Modal title={t("aiOffer.reviewTitle")} onClose={onClose} className="wide"
      footer={<>
        <button title={t("tip.aiOffer.back")} onClick={() => setStage("input")}>{t("offer.back")}</button>
        <div className="spacer" />
        <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
        <button className="primary" disabled={!canImport} title={canImport ? t("tip.offer.import") : importWhy} onClick={doImport}>{t("offer.import", { n: itemCount })}</button>
      </>}>
      <div className="offer-split">
        <div className="offer-raw" ref={rawRef} aria-label={t("aiOffer.csvText")}>
          {lines.map((l, i) => {
            const ln = i + 1;
            return (
              <div key={ln} data-ln={ln} className={[hot === ln ? "hot" : lineClass.get(ln) ?? "", exSet.has(ln) ? "excl" : ""].join(" ")} onClick={() => setHot(ln)}>
                <span className="ln">{ln}</span>{l || " "}
              </div>
            );
          })}
        </div>
        <div className="offer-right">
          <div className="offer-head ai">
            <label className="field"><span>{t("offer.supplier")}</span><input value={meta.supplier} onChange={(e) => setMeta({ ...meta, supplier: e.target.value })} /></label>
            <label className="field"><span>{t("offer.offerNo")}</span><input value={meta.offerNo} onChange={(e) => setMeta({ ...meta, offerNo: e.target.value })} /></label>
            <label className="field"><span>{t("offer.date")}</span><input value={meta.date} onChange={(e) => setMeta({ ...meta, date: e.target.value })} /></label>
            <label className="field"><span>{t("aiOffer.currency")}</span><input value={meta.currency} maxLength={3} onChange={(e) => setMeta({ ...meta, currency: e.target.value.toUpperCase() })} /></label>
          </div>
          <div className="offer-items">
            <table>
              <thead><tr>
                <th /><th>{t("col.oz")}</th><th>{t("col.shortText")}</th><th>{t("col.quantity")}</th><th>{t("col.unit")}</th>
                <th>{t("col.unitPrice")}</th><th>{t("col.total")}</th><th>{t("offer.warnings")}</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => r.kind === "group" ? (
                  <tr key={r.line} className={`head ${hot === r.line ? "sel" : ""}`} onClick={() => setHot(r.line)}>
                    <td /><td><b>{r.oz}</b></td><td colSpan={4}><b>{r.title}</b></td>
                    <td className="num"><b>{fmt(r.computed)}</b></td>
                    <td className="warn-cell">{r.subtotal !== undefined ? `${t("aiOffer.subtotal")}: ${fmt(r.subtotal)}` : ""}</td>
                  </tr>
                ) : (
                  <tr key={r.it.line} className={`${exSet.has(r.it.line) ? "off" : ""} ${hot === r.it.line ? "sel" : ""}`} onClick={() => setHot(r.it.line)}>
                    <td><input type="checkbox" checked={!exSet.has(r.it.line)} aria-label={t("offer.include")} title={t("tip.aiOffer.include")} onChange={(e) => toggleLine(r.it.line, !e.target.checked)} /></td>
                    <td>{r.it.oz}</td>
                    <td title={r.it.longText}>{r.it.shortText}{r.it.optional && <span className="tag-opt" title={t("aiOffer.optionalTip")}>{t("aiOffer.optional")}</span>}</td>
                    <td className="num">{fmt(r.it.qty, 3)}</td>
                    <td>{r.it.unit}</td>
                    <td className="num">{fmt(r.it.unitPrice)}</td>
                    <td className={`num ${r.it.optional ? "paren" : ""}`}>{fmt(r.it.total)}</td>
                    <td className="warn-cell">{openIssues.filter((i) => i.line === r.it.line).map((i) => i.message).join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ai-issues">
            <div className="ai-issues-head">
              {t("aiOffer.issues")}: {openIssues.length === 0 ? <span className="sum-ok">✓ {t("aiOffer.noIssues")}</span> : <span className={blocking.length ? "sum-bad" : ""}>{t("aiOffer.issueCount", { e: blocking.length, w: openIssues.length - blocking.length })}</span>}
              {ignored.size > 0 && <small className="hint"> {t("aiOffer.ignoredCount", { n: ignored.size })}</small>}
            </div>
            {openIssues.length > 0 && (
              <table>
                <thead><tr><th>{t("aiOffer.line")}</th><th>{t("aiOffer.message")}</th><th>{t("aiOffer.expected")}</th><th>{t("aiOffer.actual")}</th><th /></tr></thead>
                <tbody>
                  {openIssues.map((i) => (
                    <tr key={i.id} className={i.severity === "error" ? "err" : "warnl"} onClick={() => i.line > 0 && setHot(i.line)}>
                      <td>{i.line || t("aiOffer.wholeOffer")}</td>
                      <td>{i.message}</td>
                      <td className="num">{fmt(i.expected)}</td>
                      <td className="num">{fmt(i.actual)}</td>
                      <td className="ai-issue-btns">
                        <button onClick={(e) => { e.stopPropagation(); ignore(i); }} title={t("tip.aiOffer.skip")}>{t("aiOffer.skip")}</button>
                        <button disabled={i.line === 0 || !result?.items.some((x) => x.line === i.line)} onClick={(e) => { e.stopPropagation(); toggleLine(i.line, true); }}
                          title={result?.items.some((x) => x.line === i.line) ? t("tip.aiOffer.exclude") : t("aiOffer.why.noItemLine")}>{t("aiOffer.exclude")}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="offer-foot">
            <span>{t("offer.sumItems")}: <b>{fmt(result?.computedNet)}</b></span>
            {net !== undefined && <span className={sumOk ? "sum-ok" : "sum-bad"}>{t("offer.sumOffer")}: <b>{fmt(net)}</b> {sumOk ? "✓" : `(${fmt(D(result!.computedNet).minus(D(net)).toString())})`}</span>}
            <label className="field"><span>{t("offer.markup")}</span>
              <input className="num" style={{ width: 70 }} value={markup} disabled={targetKind === "bidder"} title={targetKind === "bidder" ? t("aiOffer.why.markupBidder") : t("tip.aiOffer.markup")} onChange={(e) => setMarkup(e.target.value)} placeholder="0" />
            </label>
            <label className="field"><span>{t("offer.target")}</span>
              <select value={targetKind} onChange={(e) => setTargetKind(e.target.value as TargetKind)} title={t("tip.aiOffer.target")}>
                <option value="current" disabled={!lv}>{t("offer.target.current")}</option>
                <option value="newLv">{project ? t("offer.target.newLvProject") : t("offer.target.newLv")}</option>
                <option value="bidder" disabled={!lv}>{t("aiOffer.target.bidder")}</option>
              </select>
            </label>
            {targetKind === "current" && (
              <label className="field"><span>{t("offer.group")}</span>
                <select value={parentId} onChange={(e) => setParentId(e.target.value)}>
                  <option value="">{t("offer.group.top")}</option>
                  {groups.map((g) => <option key={g.id} value={g.id} disabled={!g.ok}>{g.label}</option>)}
                </select>
              </label>
            )}
            {targetKind === "newLv" && <label className="field"><span>{t("offer.newLvName")}</span><input value={newName} onChange={(e) => setNewName(e.target.value)} /></label>}
            {targetKind === "bidder" && lv && <>
              <label className="field"><span>{t("aiOffer.bidder")}</span>
                <select value={bidderId} onChange={(e) => setBidderId(e.target.value)}>
                  {lv.bidders.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  <option value="__new">{t("aiOffer.newBidder")}</option>
                </select>
              </label>
              {bidderId === "__new" && <label className="field"><span>{t("aiOffer.bidderName")}</span><input value={bidderName} onChange={(e) => setBidderName(e.target.value)} /></label>}
            </>}
          </div>
          {match && (
            <div className={match.unmatchedLines.length ? "warn-cell" : "sum-ok"}>
              {t("aiOffer.matched", { n: Object.keys(match.prices).length })}
              {match.unmatchedLines.length > 0 && <> {t("aiOffer.unmatched", { list: match.unmatchedLines.map((l) => { const it = result?.items.find((x) => x.line === l); return `${l} ${it?.oz ?? ""} ${it?.shortText ?? ""}`.trim(); }).join("; ") })}</>}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
