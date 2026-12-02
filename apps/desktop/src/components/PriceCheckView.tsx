import { useMemo, useState } from "react";
import { formatMoney, formatNumber, type Id, type Lv } from "@ava/core";
import { useI18n } from "../i18n";
import { DEFAULT_DEVIATION_THRESHOLD, getThreshold, priceCheck, setThreshold, type PriceCheckIssue } from "./priceTypes";

/** Preisprüfung of one bidder: list of findings, a click jumps to the position. */
export function PriceCheckView({ lv, onJump }: { lv: Lv; onJump: (id: Id) => void }) {
  const { t, locale } = useI18n();
  const [bidder, setBidder] = useState<Id | null>(lv.bidders[0]?.id ?? null);
  const [thr, setThr] = useState(() => getThreshold(DEFAULT_DEVIATION_THRESHOLD));
  const id = lv.bidders.some((b) => b.id === bidder) ? bidder : lv.bidders[0]?.id ?? null;
  const res = useMemo(() => (id ? priceCheck(lv, id, { threshold: thr }) : null), [lv, id, thr]);
  const order = { error: 0, warning: 1, info: 2 } as const;
  const issues = res ? [...res.issues].sort((a, b) => order[a.severity] - order[b.severity]) : [];
  const msg = (i: PriceCheckIssue) => t(`pc.kind.${i.kind}`, {
    oz: i.oz ?? "", expected: i.expected ?? "", actual: i.actual ?? "", pct: i.deviationPct !== undefined ? formatNumber(String(i.deviationPct), 1, locale) : "",
  });
  const c = lv.settings.currency;
  return (
    <div className="module-view pcheck">
      <div className="module-bar">
        <b>{t("tab.bids")}</b>
        <label title={t("tip.pc.pickBidder")}>{t("pc.bidder")}{" "}
          <select value={id ?? ""} disabled={!lv.bidders.length} onChange={(e) => setBidder(e.target.value)}>
            {lv.bidders.map((b) => <option key={b.id} value={b.id}>{b.name || b.legacyId || b.id}</option>)}
          </select>
        </label>
        <label className="thr" title={t("tip.pc.threshold")}>{t("pc.threshold")} <input className="num" type="number" min={1} max={500} value={thr} onChange={(e) => { const v = Math.max(1, Number(e.target.value) || DEFAULT_DEVIATION_THRESHOLD); setThr(v); setThreshold(v); }} /> %</label>
        <div className="spacer" />
        {res && (
          <span className="pc-counts">
            <span className="sev sev-error">{res.counts.error} {t("sev.error")}</span>
            <span className="sev sev-warning">{res.counts.warning} {t("sev.warning")}</span>
            <span className="sev sev-info">{res.counts.info} {t("sev.info")}</span>
            <span>{t("sum.net")}: <b>{formatMoney(res.totals.net, c, locale)}</b></span>
          </span>
        )}
      </div>
      {!res ? (
        <div className="module-empty"><p>{t("pc.noBidders")}</p></div>
      ) : issues.length === 0 ? (
        <div className="module-empty"><p>{t("pc.noIssues")}</p></div>
      ) : (
        <div className="pcheck-scroll">
          <table className="pcheck-table">
            <thead><tr><th style={{ width: 90 }}>{t("pc.severity")}</th><th style={{ width: 110 }}>OZ</th><th className="txt">{t("pc.message")}</th></tr></thead>
            <tbody>
              {issues.map((i) => (
                <tr key={i.id} className={i.nodeId ? "jump" : ""} onClick={() => i.nodeId && onJump(i.nodeId)} title={i.nodeId ? t("tip.pc.jump") : undefined}>
                  <td><span className={`sev sev-${i.severity}`}>{t(`sev1.${i.severity}`)}</span></td>
                  <td>{i.oz ?? ""}</td>
                  <td className="txt">{msg(i)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
