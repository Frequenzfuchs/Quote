import { useMemo, useState } from "react";
import { checkLv, CURRENCY_PRESETS, D, parseDecimalInput, type Currency, type Id, type Lv, type PartialField } from "@ava/core";
import { LANGUAGES, useI18n, type Lang } from "../i18n";
import { defaultCompany, formatSupports, LOGO_MAX_CHARS, type Prefs } from "../prefs";
import { fitLogoPx, LOGO_BOX } from "../coreBridge";
import { pickFile } from "../platform";
import { CHEIL_LOGO_PNG_BASE64 } from "@ava/core/src/assets/cheilLogo";

const DEFAULT_LOGO_URL = `data:image/png;base64,${[CHEIL_LOGO_PNG_BASE64].flat().join("")}`;

/** Scales a PNG or JPG into the logo box (height 120 px, max. width 500 px) and returns a PNG data URL. Transparency stays. */
export async function normalizeLogo(bytes: Uint8Array, name: string): Promise<string> {
  const mime = /\.png$/i.test(name) ? "image/png" : "image/jpeg";
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("settings.logoUnreadable")); i.src = url; });
    const { width, height } = fitLogoPx(img.naturalWidth, img.naturalHeight);
    if (!width || !height) throw new Error("settings.logoUnreadable");
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);
    return c.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function Modal({ title, onClose, children, footer, className }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; className?: string }) {
  const { t } = useI18n();
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className ?? ""}`} role="dialog" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <span>{title}</span>
          <button onClick={onClose} aria-label={t("dlg.close")} title={t("tip.dlg.close")}>✕</button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">{footer ?? <button onClick={onClose} title={t("tip.dlg.close")}>{t("dlg.close")}</button>}</div>
      </div>
    </div>
  );
}

export function CheckDialog({ lv, onClose, onJump }: { lv: Lv; onClose: () => void; onJump: (id: Id) => void }) {
  const { t } = useI18n();
  const r = useMemo(() => checkLv(lv), [lv]);
  const groups = (["error", "warning", "tip"] as const).map((sev) => ({ sev, items: r.issues.filter((i) => i.severity === sev) }));
  return (
    <Modal title={t("dlg.checkTitle")} onClose={onClose}>
      {r.issues.length === 0 && <p>{t("dlg.checkNone")}</p>}
      {groups.map((g) =>
        g.items.length ? (
          <details key={g.sev} open={g.sev !== "tip"} className={`check-${g.sev}`}>
            <summary>{t(`sev.${g.sev}`)} ({g.items.length})</summary>
            <ul>
              {g.items.map((i, k) => (
                <li key={k} onDoubleClick={() => i.nodeId && onJump(i.nodeId)} title={t("tip.check.jump")}>
                  <code>{i.oz ?? ""}</code> {t(i.code)}
                </li>
              ))}
            </ul>
          </details>
        ) : null,
      )}
      <h4>{t("dlg.stats")}</h4>
      <table className="stats">
        <tbody>
          {Object.entries(r.stats).map(([k, v]) => (
            <tr key={k}><td>{t(`stat.${k}`)}</td><td>{v}</td></tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

export function ConvertDialog({ lv, onClose, onConvert }: { lv: Lv; onClose: () => void; onConvert: (c: Currency, rate: string) => void }) {
  const { t } = useI18n();
  const [target, setTarget] = useState<Currency>(CURRENCY_PRESETS.find((c) => c.code !== lv.settings.currency.code)!);
  const [rate, setRate] = useState("1");
  const parsed = parseDecimalInput(rate);
  const valid = parsed !== null && D(parsed).gt(0);
  return (
    <Modal
      title={t("dlg.convertTitle")}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
          <button className="primary" disabled={!valid} title={valid ? t("tip.convert.apply") : t("why.rate")} onClick={() => onConvert(target, parsed!)}>{t("dlg.apply")}</button>
        </>
      }
    >
      <p className="hint">{t("dlg.convertHint")}</p>
      <CurrencyPicker value={target} onChange={setTarget} />
      <label className="field wide">
        <span>{t("dlg.rate", { from: lv.settings.currency.code, to: target.code })}</span>
        <input className="num" value={rate} onChange={(e) => setRate(e.target.value)} />
      </label>
    </Modal>
  );
}

export function CurrencyPicker({ value, onChange }: { value: Currency; onChange: (c: Currency) => void }) {
  const { t } = useI18n();
  return (
    <div className="row3">
      <label className="field">
        <span>{t("dlg.target")}</span>
        <input list="cur-presets-2" value={value.code} onChange={(e) => {
          const code = e.target.value.toUpperCase();
          onChange(CURRENCY_PRESETS.find((c) => c.code === code) ?? { ...value, code });
        }} />
        <datalist id="cur-presets-2">{CURRENCY_PRESETS.map((c) => <option key={c.code} value={c.code} />)}</datalist>
      </label>
      <label className="field">
        <span>{t("f.currencySymbol")}</span>
        <input value={value.symbol} onChange={(e) => onChange({ ...value, symbol: e.target.value })} />
      </label>
      <label className="field">
        <span>{t("f.decimals")}</span>
        <input type="number" min={0} max={4} value={value.decimals} onChange={(e) => onChange({ ...value, decimals: Number(e.target.value) })} />
      </label>
    </div>
  );
}

export interface BulkInput {
  scope: "selected" | "all";
  quantity?: string;
  unitPrice?: string;
  unit?: string;
  unitPriceSurchargePercent?: string;
  priceShares?: boolean;
  clearNotes?: boolean;
  resetKind?: boolean;
}

export function BulkDialog({ hasSelection, onClose, onApply }: { hasSelection: boolean; onClose: () => void; onApply: (b: BulkInput) => void }) {
  const { t } = useI18n();
  const [b, setB] = useState<BulkInput>({ scope: hasSelection ? "selected" : "all" });
  const num = (k: "quantity" | "unitPrice" | "unitPriceSurchargePercent", label: string) => (
    <label className="field">
      <span>{label}</span>
      <input className="num" placeholder={t("dlg.unchanged")} value={b[k] ?? ""} onChange={(e) => setB({ ...b, [k]: e.target.value || undefined })} />
    </label>
  );
  return (
    <Modal
      title={t("dlg.bulkTitle")}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
          <button className="primary" title={t("tip.bulk.apply")} onClick={() => onApply(b)}>{t("dlg.apply")}</button>
        </>
      }
    >
      <div className="field wide">
        <span>{t("dlg.bulkScope")}</span>
        <label className="check"><input type="radio" checked={b.scope === "selected"} disabled={!hasSelection} onChange={() => setB({ ...b, scope: "selected" })} /> {t("dlg.bulkSelected")}</label>
        <label className="check"><input type="radio" checked={b.scope === "all"} onChange={() => setB({ ...b, scope: "all" })} /> {t("dlg.bulkAll")}</label>
      </div>
      <div className="row3">
        {num("quantity", t("col.quantity"))}
        <label className="field">
          <span>{t("col.unit")}</span>
          <input maxLength={4} placeholder={t("dlg.unchanged")} value={b.unit ?? ""} onChange={(e) => setB({ ...b, unit: e.target.value || undefined })} />
        </label>
        {num("unitPrice", t("col.unitPrice"))}
      </div>
      <div className="row3">
        {num("unitPriceSurchargePercent", t("dlg.bulkEpPercent"))}
        <label className="field">
          <span>{t("dlg.bulkShares")}</span>
          <select disabled={!formatSupports("priceShares")} title={formatSupports("priceShares") ? undefined : t("fmt.unsupported")} value={b.priceShares === undefined ? "" : b.priceShares ? "set" : "rm"} onChange={(e) => setB({ ...b, priceShares: e.target.value === "" ? undefined : e.target.value === "set" })}>
            <option value="">{t("dlg.unchanged")}</option>
            <option value="set">{t("dlg.bulkSharesSet")}</option>
            <option value="rm">{t("dlg.bulkSharesRemove")}</option>
          </select>
        </label>
      </div>
      <label className="check"><input type="checkbox" checked={!!b.clearNotes} onChange={(e) => setB({ ...b, clearNotes: e.target.checked })} /> {t("dlg.bulkClearNotes")}</label>
      <label className="check"><input type="checkbox" checked={!!b.resetKind} onChange={(e) => setB({ ...b, resetKind: e.target.checked })} /> {t("dlg.bulkResetKind")}</label>
    </Modal>
  );
}

export function ExcelExportDialog({ onClose, onExport }: { onClose: () => void; onExport: (o: { format: "xlsx" | "xls" | "csv"; includeLongText: boolean; includeFormulas: boolean }) => void }) {
  const { t } = useI18n();
  const [o, setO] = useState({ format: "xlsx" as "xlsx" | "xls" | "csv", includeLongText: true, includeFormulas: false });
  return (
    <Modal title={t("dlg.excelTitle")} onClose={onClose} footer={<><button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button><button className="primary" title={t("tip.excel.export")} onClick={() => onExport(o)}>{t("dlg.ok")}</button></>}>
      <label className="field">
        <span>{t("dlg.excelFormat")}</span>
        <select value={o.format} onChange={(e) => setO({ ...o, format: e.target.value as "xlsx" })}>
          <option value="xlsx">Excel (.xlsx)</option>
          <option value="xls">Excel 97-2003 (.xls)</option>
          <option value="csv">CSV (.csv)</option>
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={o.includeLongText} onChange={(e) => setO({ ...o, includeLongText: e.target.checked })} /> {t("dlg.excelLongText")}</label>
      <label className="check"><input type="checkbox" checked={o.includeFormulas} disabled={o.format === "csv"} onChange={(e) => setO({ ...o, includeFormulas: e.target.checked })} /> {t("dlg.excelFormulas")}</label>
    </Modal>
  );
}

const PARTIAL = ["quantity", "unitPrice", "unit", "shortText", "longText", "discount"] as PartialField[];
const PARTIAL_LABEL: Record<string, string> = { quantity: "col.quantity", unitPrice: "col.unitPrice", unit: "col.unit", shortText: "f.shortText", longText: "f.longText", discount: "sum.discount" };

export function PartialImportDialog({ onClose, onPick }: { onClose: () => void; onPick: (fields: PartialField[]) => void }) {
  const { t } = useI18n();
  const [f, setF] = useState<PartialField[]>(["quantity"]);
  return (
    <Modal title={t("dlg.partialTitle")} onClose={onClose} footer={<><button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button><button className="primary" disabled={!f.length} title={f.length ? t("tip.partial.pick") : t("why.pickField")} onClick={() => onPick(f)}>{t("dlg.ok")}</button></>}>
      <p className="hint">{t("dlg.partialHint")}</p>
      {PARTIAL.map((k) => (
        <label className="check" key={k} title={k === "discount" && !formatSupports("discount") ? t("fmt.unsupported") : undefined}>
          <input type="checkbox" disabled={k === "discount" && !formatSupports("discount")} checked={f.includes(k)} onChange={(e) => setF(e.target.checked ? [...f, k] : f.filter((x) => x !== k))} /> {t(PARTIAL_LABEL[k])}
        </label>
      ))}
    </Modal>
  );
}

export function SettingsDialog({ prefs, onClose, onChange, initialTab }: { prefs: Prefs; onClose: () => void; onChange: (p: Prefs) => void; initialTab?: "general" | "company" }) {
  const { t } = useI18n();
  const [logoMsg, setLogoMsg] = useState<{ kind: "err" | "ok"; text: string } | null>(null);
  const changeLogo = async () => {
    setLogoMsg(null);
    try {
      const f = await pickFile([{ name: "PNG / JPG", extensions: ["png", "jpg", "jpeg"] }]);
      if (!f) return;
      if (!/\.(png|jpe?g)$/i.test(f.name)) return setLogoMsg({ kind: "err", text: t("settings.logoType") });
      const url = await normalizeLogo(f.bytes, f.name);
      if (url.length > LOGO_MAX_CHARS) return setLogoMsg({ kind: "err", text: t("settings.logoTooBig", { kb: Math.round(url.length / 1024), max: Math.round(LOGO_MAX_CHARS / 1024) }) });
      onChange({ ...prefs, company: { ...prefs.company, logo: url, showLogo: true } });
      setLogoMsg({ kind: "ok", text: t("settings.logoSaved", { name: f.name }) });
    } catch (e) {
      setLogoMsg({ kind: "err", text: t(e instanceof Error ? e.message : String(e)) });
    }
  };
  const [tab, setTab] = useState<"general" | "company">(initialTab ?? "general");
  const c = prefs.company;
  return (
    <Modal title={t("dlg.settingsTitle")} onClose={onClose} className="mid">
      <div className="seg dlg-tabs" role="tablist">
        <button className={tab === "general" ? "on" : ""} title={t("tip.settings.general")} onClick={() => setTab("general")}>{t("props.general")}</button>
        <button className={tab === "company" ? "on" : ""} title={t("tip.settings.company")} onClick={() => setTab("company")}>{t("settings.company")}</button>
      </div>
      {tab === "general" ? (
        <>
          <label className="field">
            <span>{t("dlg.uiLanguage")}</span>
            <select value={prefs.lang} title={t("tip.lang")} onChange={(e) => onChange({ ...prefs, lang: e.target.value as Lang })}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>{t("dlg.profile")}</span>
            <select value={prefs.profile} title={t("tip.settings.profile")} onChange={(e) => onChange({ ...prefs, profile: e.target.value as Prefs["profile"] })}>
              <option value="planner">{t("dlg.profilePlanner")}</option>
              <option value="bidder">{t("dlg.profileBidder")}</option>
            </select>
          </label>
          <label className="check" title={t("tip.settings.enter")}><input type="checkbox" checked={prefs.enterMovesDown} onChange={(e) => onChange({ ...prefs, enterMovesDown: e.target.checked })} /> {t("dlg.enterMovesDown")}</label>
          <label className="check" title={t("tip.settings.strip")}><input type="checkbox" checked={prefs.stripPasteFormatting} onChange={(e) => onChange({ ...prefs, stripPasteFormatting: e.target.checked })} /> {t("dlg.stripPaste")}</label>
        </>
      ) : (
        <>
          <p className="hint">{t("settings.companyHint")}</p>
          <label className="field wide">
            <span>{t("settings.footer")}</span>
            <textarea rows={5} value={c.footer} title={t("tip.settings.footer")} onChange={(e) => onChange({ ...prefs, company: { ...c, footer: e.target.value } })} />
          </label>
          <label className="check" title={t("tip.settings.logo")}><input type="checkbox" checked={c.showLogo} onChange={(e) => onChange({ ...prefs, company: { ...c, showLogo: e.target.checked } })} /> {t("settings.showLogo")}</label>
          <div className="logo-row">
            <div className={`logo-preview ${c.showLogo ? "" : "off"}`} title={t("tip.settings.logoPreview")}>
              <img src={c.logo || DEFAULT_LOGO_URL} alt={t("settings.logo")} />
            </div>
            <div className="logo-actions">
              <button onClick={changeLogo} title={t("tip.settings.logoChange")}>{t("settings.logoChange")}</button>
              <button onClick={() => { setLogoMsg(null); onChange({ ...prefs, company: { ...c, logo: null } }); }} disabled={!c.logo} title={c.logo ? t("tip.settings.logoDefault") : `${t("tip.settings.logoDefault")} ${t("why.logoIsDefault")}`}>{t("settings.logoDefault")}</button>
              <small className="hint">{c.logo ? t("settings.logoOwn") : t("settings.logoCheil")}</small>
            </div>
          </div>
          <p className="hint">{t("settings.logoRule", { h: LOGO_BOX.heightPx, w: LOGO_BOX.maxWidthPx, hc: String(LOGO_BOX.exportHeightCm).replace(".", ","), wc: String(LOGO_BOX.exportMaxWidthCm).replace(".", ","), kb: Math.round(LOGO_MAX_CHARS / 1024) })}</p>
          {logoMsg && <p className={`hint ${logoMsg.kind}`}>{logoMsg.text}</p>}
          <div><button title={t("tip.settings.restore")} onClick={() => onChange({ ...prefs, company: defaultCompany() })}>{t("settings.restore")}</button></div>
        </>
      )}
    </Modal>
  );
}
