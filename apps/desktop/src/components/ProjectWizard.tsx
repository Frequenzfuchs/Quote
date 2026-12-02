import { useEffect, useMemo, useState } from "react";
import { CURRENCY_PRESETS } from "@ava/core";
import { useI18n } from "../i18n";
import { Modal } from "./Dialogs";
import { lvFileName, projectFileBase, projectFileName, type ProjectMaster } from "../coreBridge";
import { fileExists, isTauri, joinDir, pickDirectory } from "../platform";

export interface WizardResult {
  master: ProjectMaster;
  /** Contact person (optional), stored as an address line "z. Hd." in the client address. */
  contact: string;
  lvNames: string[];
  /** Target folder (desktop) or null (browser: zip download). */
  dir: string | null;
  subfolder: boolean;
  /** The first LV takes over the content of the open LV ("Neues Projekt mit diesem LV"). */
  adopt?: boolean;
}

/** Prefill for the wizard, e.g. from an open LV without project. */
export interface WizardInitial {
  client?: string;
  clientAddress?: string;
  project?: string;
  creator?: string;
  vatRate?: string;
  currency?: string;
  lvNames?: string[];
  /** File name of the LV the first LV takes over; shows a hint on step 3. */
  adoptName?: string;
}

/** Folder the files go to, with the optional sub folder. */
export function targetDir(dir: string | null, subfolder: boolean, base: string): string | null {
  return dir ? (subfolder ? joinDir(dir, base) : dir) : null;
}

/** Fields of the project master data, used by the wizard (steps 1 and 2) and the edit dialog. */
function MasterFields({ m, set, step, contact, setContact }: { m: ProjectMaster; set: (p: Partial<ProjectMaster>) => void; step: 1 | 2; contact?: string; setContact?: (v: string) => void }) {
  const { t } = useI18n();
  if (step === 1) {
    return (
      <div className="form-grid">
        <label className="field span2" title={t("tip.wiz.client")}>
          <span>{t("wiz.client")} *</span>
          <input autoFocus value={m.client} onChange={(e) => set({ client: e.target.value })} />
        </label>
        <label className="field span2" title={t("tip.wiz.address")}>
          <span>{t("wiz.address")}</span>
          <textarea rows={4} value={m.clientAddress} onChange={(e) => set({ clientAddress: e.target.value })} />
        </label>
        {setContact && (
          <label className="field span2" title={t("tip.wiz.contact")}>
            <span>{t("wiz.contact")}</span>
            <input value={contact} onChange={(e) => setContact(e.target.value)} />
          </label>
        )}
      </div>
    );
  }
  return (
    <div className="form-grid">
      <label className="field span2" title={t("tip.wiz.project")}>
        <span>{t("wiz.project")} *</span>
        <input autoFocus value={m.project} onChange={(e) => set({ project: e.target.value })} />
      </label>
      <label className="field span2" title={t("tip.wiz.description")}>
        <span>{t("wiz.description")}</span>
        <textarea rows={3} value={m.description} onChange={(e) => set({ description: e.target.value })} />
      </label>
      <label className="field" title={t("tip.wiz.creator")}>
        <span>{t("wiz.creator")}</span>
        <input value={m.creator} onChange={(e) => set({ creator: e.target.value })} />
      </label>
      <label className="field" title={t("tip.wiz.vat")}>
        <span>{t("wiz.vat")}</span>
        <input inputMode="decimal" value={m.vatRate} onChange={(e) => set({ vatRate: e.target.value })} />
      </label>
      <label className="field" title={t("tip.wiz.currency")}>
        <span>{t("wiz.currency")}</span>
        <select value={m.currency} onChange={(e) => set({ currency: e.target.value })}>
          {CURRENCY_PRESETS.map((c) => <option key={c.code} value={c.code}>{c.code} ({c.symbol})</option>)}
        </select>
      </label>
    </div>
  );
}

const vatOk = (v: string) => /^\d+([.,]\d+)?$/.test(v.trim());

export function ProjectWizard({ defaultCreator, onClose, onFinish, initial }: { defaultCreator: string; onClose: () => void; onFinish: (r: WizardResult) => void; initial?: WizardInitial }) {
  const { t } = useI18n();
  const [step, setStep] = useState(1);
  const [m, setM] = useState<ProjectMaster>({
    client: initial?.client ?? "", clientAddress: initial?.clientAddress ?? "", project: initial?.project ?? "", description: "",
    creator: initial?.creator || defaultCreator, vatRate: initial?.vatRate || "19", currency: initial?.currency || "EUR", date: new Date(),
  });
  const [contact, setContact] = useState("");
  const [lvs, setLvs] = useState<string[]>(initial?.lvNames?.length ? initial.lvNames : ["LV 1"]);
  const [dir, setDir] = useState<string | null>(null);
  const [subfolder, setSubfolder] = useState(true);
  const [existing, setExisting] = useState<string[]>([]);
  const set = (p: Partial<ProjectMaster>) => setM((x) => ({ ...x, ...p }));

  const base = projectFileBase(m, m.date);
  const files = useMemo(() => [projectFileName(m, m.date), ...lvs.map((n) => lvFileName(base, n))], [m, lvs, base]);
  const folder = targetDir(dir, subfolder, base);
  const dupes = lvs.map((n) => lvFileName(base, n).toLowerCase()).filter((n, i, a) => a.indexOf(n) !== i);

  useEffect(() => {
    let alive = true;
    if (!folder) return setExisting([]);
    Promise.all(files.map(async (f) => ((await fileExists(joinDir(folder, f))) ? f : null))).then((r) => alive && setExisting(r.filter((x): x is string => !!x)));
    return () => { alive = false; };
  }, [folder, files]);

  const valid = [
    !!m.client.trim(),
    !!m.project.trim() && vatOk(m.vatRate),
    lvs.length > 0 && lvs.every((n) => n.trim()) && dupes.length === 0,
    !isTauri || !!dir,
  ];
  const stepTitles = [t("wiz.step1"), t("wiz.step2"), t("wiz.step3"), t("wiz.step4")];
  const move = (i: number, d: -1 | 1) => setLvs((a) => { const b = [...a]; const j = i + d; if (j < 0 || j >= b.length) return a; [b[i], b[j]] = [b[j], b[i]]; return b; });
  const finish = () => onFinish({ master: { ...m, clientAddress: [m.clientAddress.trim(), contact.trim() ? `${t("wiz.attn")} ${contact.trim()}` : ""].filter(Boolean).join("\n") }, contact, lvNames: lvs.map((x) => x.trim()), dir, subfolder, adopt: !!initial?.adoptName });

  const footer = (
    <>
      <span className="hint wiz-count">{t("wiz.stepOf", { n: step, m: 4 })}</span>
      <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
      <button disabled={step === 1} onClick={() => setStep(step - 1)} title={t("tip.wiz.back")}>{t("wiz.back")}</button>
      {step < 4 ? (
        <button className="primary" disabled={!valid[step - 1]} onClick={() => setStep(step + 1)} title={valid[step - 1] ? t("tip.wiz.next") : `${t("tip.wiz.next")} ${t("why.wizRequired")}`}>{t("wiz.next")}</button>
      ) : (
        <button className="primary" disabled={!valid.every(Boolean)} onClick={finish} title={valid.every(Boolean) ? t("tip.wiz.finish") : `${t("tip.wiz.finish")} ${t("why.wizRequired")}`}>{t("wiz.finish")}</button>
      )}
    </>
  );

  return (
    <Modal title={t("wiz.title")} onClose={onClose} className="mid wizard" footer={footer}>
      <ol className="wiz-steps">
        {stepTitles.map((s, i) => (
          <li key={s} className={i + 1 === step ? "on" : i + 1 < step ? "done" : ""}>
            <button disabled={i + 1 > step && !valid.slice(0, i).every(Boolean)} onClick={() => setStep(i + 1)} title={t("tip.wiz.jump")}><b>{i + 1}</b> {s}</button>
          </li>
        ))}
      </ol>
      {step === 1 && <MasterFields m={m} set={set} step={1} contact={contact} setContact={setContact} />}
      {step === 2 && (
        <>
          <MasterFields m={m} set={set} step={2} />
          {!vatOk(m.vatRate) && <p className="hint err">{t("wiz.vatInvalid")}</p>}
        </>
      )}
      {step === 3 && (
        <>
          <p className="hint">{t("wiz.lvHint")}</p>
          {initial?.adoptName && <p className="hint">{t("wiz.adoptHint", { file: initial.adoptName })}</p>}
          <div className="wiz-lvs">
            {lvs.map((n, i) => (
              <div className="wiz-lv" key={i}>
                <span className="wiz-num">{i + 1}</span>
                <input value={n} autoFocus={i === lvs.length - 1} title={t("tip.wiz.lvName")} onChange={(e) => setLvs(lvs.map((x, k) => (k === i ? e.target.value : x)))} />
                <button className="icon-btn" disabled={i === 0} title={t("tip.wiz.lvUp")} onClick={() => move(i, -1)}>↑</button>
                <button className="icon-btn" disabled={i === lvs.length - 1} title={t("tip.wiz.lvDown")} onClick={() => move(i, 1)}>↓</button>
                <button className="icon-btn" disabled={lvs.length <= 1} title={lvs.length <= 1 ? `${t("tip.wiz.lvRemove")} ${t("why.wizOneLv")}` : t("tip.wiz.lvRemove")} onClick={() => setLvs(lvs.filter((_, k) => k !== i))}>✕</button>
                <small className="wiz-file">{lvFileName(base, n)}</small>
              </div>
            ))}
          </div>
          <div><button onClick={() => setLvs([...lvs, `LV ${lvs.length + 1}`])} title={t("tip.wiz.lvAdd")}>+ {t("wiz.lvAdd")}</button></div>
          {dupes.length > 0 && <p className="hint err">{t("wiz.lvDupes")}</p>}
        </>
      )}
      {step === 4 && (
        <>
          {isTauri ? (
            <div className="wiz-dir">
              <input readOnly value={dir ?? ""} placeholder={t("wiz.noDir")} title={dir ?? t("wiz.noDir")} />
              <button onClick={async () => { const d = await pickDirectory(dir ?? undefined); if (d) setDir(d); }} title={t("tip.wiz.pickDir")}>{t("wiz.pickDir")}</button>
            </div>
          ) : (
            <p className="hint">{t("wiz.browserZip")}</p>
          )}
          <label className="check" title={t("tip.wiz.subfolder")}><input type="checkbox" checked={subfolder} onChange={(e) => setSubfolder(e.target.checked)} /> {t("wiz.subfolder")}</label>
          <div className="wiz-preview">
            <small>{t("wiz.preview")}</small>
            {folder && <code className="wiz-folder">{folder}</code>}
            {!folder && subfolder && <code className="wiz-folder">{base}/</code>}
            <ul>
              {files.map((f, i) => (
                <li key={f} className={existing.includes(f) ? "exists" : ""}>
                  <span className="recent-kind">{i === 0 ? t("recent.project") : t("recent.lv")}</span> <code>{f}</code>
                  {existing.includes(f) && <b className="err"> {t("wiz.exists")}</b>}
                </li>
              ))}
            </ul>
          </div>
          {existing.length > 0 && <p className="hint err">{t("wiz.existsWarn", { n: existing.length })}</p>}
        </>
      )}
    </Modal>
  );
}

/** Edit the project master data; optional sync into all LVs. */
export function ProjectMasterDialog({ initial, onClose, onSave }: { initial: ProjectMaster; onClose: () => void; onSave: (m: ProjectMaster, syncLvs: boolean) => void }) {
  const { t } = useI18n();
  const [m, setM] = useState(initial);
  const [sync, setSync] = useState(true);
  const set = (p: Partial<ProjectMaster>) => setM((x) => ({ ...x, ...p }));
  const ok = !!m.client.trim() && !!m.project.trim() && vatOk(m.vatRate);
  return (
    <Modal title={t("pm.title")} onClose={onClose} className="mid" footer={
      <>
        <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
        <button className="primary" disabled={!ok} onClick={() => onSave(m, sync)} title={ok ? t("tip.pm.save") : `${t("tip.pm.save")} ${t("why.wizRequired")}`}>{t("dlg.ok")}</button>
      </>
    }>
      <MasterFields m={m} set={set} step={1} />
      <MasterFields m={m} set={set} step={2} />
      <label className="check" title={t("tip.pm.sync")}><input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} /> {t("pm.sync")}</label>
    </Modal>
  );
}

/** Small dialog asking for one name (new LV, rename LV). */
export function NameDialog({ title, label, initial, hint, onClose, onOk, preview }: { title: string; label: string; initial: string; hint?: string; onClose: () => void; onOk: (v: string) => void; preview?: (v: string) => string }) {
  const { t } = useI18n();
  const [v, setV] = useState(initial);
  const ok = !!v.trim();
  return (
    <Modal title={title} onClose={onClose} footer={
      <>
        <button onClick={onClose} title={t("tip.dlg.cancel")}>{t("dlg.cancel")}</button>
        <button className="primary" disabled={!ok} onClick={() => onOk(v.trim())} title={t("tip.dlg.ok")}>{t("dlg.ok")}</button>
      </>
    }>
      <label className="field">
        <span>{label}</span>
        <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ok && onOk(v.trim())} />
      </label>
      {preview && ok && <p className="hint">{t("wiz.fileName")}: <code>{preview(v.trim())}</code></p>}
      {hint && <p className="hint">{hint}</p>}
    </Modal>
  );
}

/** First start: choose the UI language. */
export function LanguageDialog({ initial, onChoose }: { initial: "de" | "en" | "ko"; onChoose: (l: "de" | "en" | "ko") => void }) {
  const [l, setL] = useState(initial);
  const labels = { de: "Deutsch", en: "English", ko: "한국어" } as const;
  const ok = { de: "Weiter", en: "Continue", ko: "계속" } as const;
  return (
    <div className="modal-bg">
      <div className="modal lang-first" role="dialog">
        <div className="modal-head"><span>Sprache wählen / Choose language / 언어 선택</span></div>
        <div className="modal-body">
          {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
            <label className={`lang-choice ${l === k ? "on" : ""}`} key={k} title={labels[k]}>
              <input type="radio" name="lang" checked={l === k} onChange={() => setL(k)} onDoubleClick={() => onChoose(k)} /> {labels[k]}
            </label>
          ))}
          <p className="hint">Später änderbar unter Extras &gt; Einstellungen. / Can be changed later in Extras &gt; Settings. / 나중에 도구 &gt; 설정에서 변경할 수 있습니다.</p>
        </div>
        <div className="modal-foot"><button className="primary" autoFocus onClick={() => onChoose(l)} title={ok[l]}>{ok[l]}</button></div>
      </div>
    </div>
  );
}
