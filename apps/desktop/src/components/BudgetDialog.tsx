import { useState } from "react";
import { CURRENCY_PRESETS, D, formatNumber, parseDecimalInput, type Project } from "@ava/core";
import { useI18n } from "../i18n";
import { CurrencyInput } from "./CurrencyInput";
import { Modal } from "./Dialogs";

export interface BudgetForm {
  layout: "international" | "local";
  /** Per LV file name; only used with a project. */
  include: Record<string, boolean>;
  language: "en" | "de";
  /** Free currency text ("€", "GBP", "Eimer"); older sidecars hold an ISO code. */
  currencyCode: string;
  foreign: { code: string; rate: string } | null;
  client: string;
  creator: string;
  /** yyyy-mm-dd */
  date: string;
  vatRate: string;
  notIncluded: string;
  includeGate: boolean;
  footer: string;
}

/** Initial form from the project sidecar, the project and the current LV. */
export function initialBudgetForm(project: Project | null, lvCurrency: string, fallback: { client: string; creator: string; vat: string; footer: string }): BudgetForm {
  const b = project?.quote?.budget ?? {};
  const include: Record<string, boolean> = {};
  for (const r of project?.lvs ?? []) include[r.fileName] = project?.quote?.lvs[r.fileName]?.include !== false;
  return {
    layout: b.layout ?? "international",
    include,
    language: b.language ?? "en",
    // Older sidecars store an ISO code ("EUR"): show its symbol, the field is free text now.
    currencyCode: b.currencyCode !== undefined ? CURRENCY_PRESETS.find((c) => c.code === b.currencyCode)?.symbol ?? b.currencyCode : lvCurrency,
    foreign: b.foreignCurrency ? { code: b.foreignCurrency.code, rate: String(b.foreignCurrency.rate) } : null,
    client: b.client ?? (project?.client || fallback.client),
    creator: b.creator ?? (project?.author || fallback.creator),
    date: new Date().toISOString().slice(0, 10),
    vatRate: String(b.vatRate ?? (project?.vatRate || fallback.vat)),
    notIncluded: (b.notIncluded ?? []).join("\n"),
    includeGate: b.includeGate ?? true,
    // Company details from Extras > Einstellungen > Firmendaten unless the project stores its own text.
    footer: b.footer || fallback.footer,
  };
}

export function BudgetDialog({ project, initial, onClose, onExport }: {
  project: Project | null;
  initial: BudgetForm;
  onClose: () => void;
  onExport: (f: BudgetForm) => void;
}) {
  const { t, locale } = useI18n();
  const [f, setF] = useState<BudgetForm>(initial);
  const set = <K extends keyof BudgetForm>(k: K, v: BudgetForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const rateOk = !f.foreign || (parseDecimalInput(f.foreign.rate) !== null && D(parseDecimalInput(f.foreign.rate)!).gt(0));
  const vatOk = parseDecimalInput(f.vatRate) !== null;
  const anyLv = !project || project.lvs.some((r) => f.include[r.fileName]);
  const ok = rateOk && vatOk && anyLv;

  return (
    <Modal title={t("budget.title")} onClose={onClose} className="mid"
      footer={<>
        <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
        <button className="primary" disabled={!ok} title={ok ? t("tip.budget.export") : t(!anyLv ? "why.pickLv" : "why.badNumber")} onClick={() => onExport(f)}>{t("budget.export")}</button>
      </>}>
      <div className="form-grid">
        <div className="field wide span2">
          <span>{t("budget.layout")}</span>
          <div className="seg" role="radiogroup">
            <button className={f.layout === "international" ? "on" : ""} title={t("budget.layout.internationalHint")} onClick={() => set("layout", "international")}>{t("budget.layout.international")}</button>
            <button className={f.layout === "local" ? "on" : ""} title={t("budget.layout.localHint")} onClick={() => set("layout", "local")}>{t("budget.layout.local")}</button>
          </div>
          <small className="hint">{t(f.layout === "international" ? "budget.layout.internationalHint" : "budget.layout.localHint")}</small>
        </div>

        <div className="field wide span2">
          <span>{t("budget.lvs")}</span>
          {project ? (
            <div className="lv-pick">
              {project.lvs.map((r) => (
                <label key={r.fileName}>
                  <span><input type="checkbox" checked={!!f.include[r.fileName]} onChange={(e) => set("include", { ...f.include, [r.fileName]: e.target.checked })} /> {r.title || r.fileName}</span>
                  <small>{formatNumber(D(r.net || 0), 2, locale)} {project.currencySymbol}</small>
                </label>
              ))}
            </div>
          ) : <small className="hint">{t("budget.onlyCurrent")}</small>}
        </div>

        <label className="field"><span>{t("budget.language")}</span>
          <select value={f.language} onChange={(e) => set("language", e.target.value as "en" | "de")}>
            <option value="en">English</option><option value="de">Deutsch</option>
          </select>
        </label>
        <label className="field"><span>{t("budget.date")}</span>
          <input type="date" value={f.date} onChange={(e) => set("date", e.target.value)} />
        </label>
        <label className="field"><span>{t("budget.client")}</span>
          <input value={f.client} onChange={(e) => set("client", e.target.value)} />
        </label>
        <label className="field"><span>{t("budget.creator")}</span>
          <input value={f.creator} onChange={(e) => set("creator", e.target.value)} />
        </label>
        <label className="field"><span>{t("budget.currency")}</span>
          <CurrencyInput value={f.currencyCode} immediate onChange={(v) => set("currencyCode", v)} />
        </label>
        <label className="field"><span>{t("budget.vat")}</span>
          <input className="num" value={f.vatRate} onChange={(e) => set("vatRate", e.target.value)} />
        </label>
        <div className="field">
          <label className="check"><input type="checkbox" checked={!!f.foreign} onChange={(e) => set("foreign", e.target.checked ? { code: CURRENCY_PRESETS.find((c) => c.symbol !== f.currencyCode && c.code !== f.currencyCode)?.symbol ?? "$", rate: "1" } : null)} /> {t("budget.foreign")}</label>
          {f.foreign && (
            <div className="row3">
              <CurrencyInput value={f.foreign.code} immediate onChange={(v) => set("foreign", { ...f.foreign!, code: v })} />
              <input className="num" value={f.foreign.rate} title={t("budget.rateHint", { from: f.currencyCode, to: f.foreign.code })} onChange={(e) => set("foreign", { ...f.foreign!, rate: e.target.value })} />
            </div>
          )}
          {f.foreign && <small className="hint">{t("budget.rateHint", { from: f.currencyCode, to: f.foreign.code })}</small>}
        </div>
        <div className="field">
          <label className="check" title={f.layout !== "local" ? t("budget.gateLocalOnly") : undefined}>
            <input type="checkbox" checked={f.includeGate} disabled={f.layout !== "local"} onChange={(e) => set("includeGate", e.target.checked)} /> {t("budget.gate")}
          </label>
        </div>
        <label className="field wide span2"><span>{t("budget.notIncluded")}</span>
          <textarea rows={4} value={f.notIncluded} placeholder={t("budget.notIncludedHint")} onChange={(e) => set("notIncluded", e.target.value)} />
        </label>
        <label className="field wide span2"><span>{t("budget.footer")}</span>
          <textarea rows={4} value={f.footer} title={t("tip.budget.footer")} onChange={(e) => set("footer", e.target.value)} />
        </label>
      </div>
      <p className="hint">{t("budget.saveHint")}</p>
    </Modal>
  );
}
