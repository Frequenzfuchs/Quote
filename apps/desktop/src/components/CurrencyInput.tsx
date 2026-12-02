import { useId, useState } from "react";
import { CURRENCY_MAX, CURRENCY_SUGGESTIONS, normalizeCurrencyText } from "@ava/core";
import { useI18n } from "../i18n";

/**
 * Free currency text with suggestions (EUR €, GBP £, USD $, CHF, KRW ₩).
 * Any text up to CURRENCY_MAX characters is allowed ("Eimer" too). Commits on
 * blur or Enter; immediate = true commits on every keystroke (forms with own OK button).
 */
export function CurrencyInput({ value, onChange, disabled, title, immediate }: { value: string; onChange: (text: string) => void; disabled?: boolean; title?: string; immediate?: boolean }) {
  const { t } = useI18n();
  const listId = useId();
  const [v, setV] = useState(value);
  const [orig, setOrig] = useState(value);
  if (value !== orig) {
    setOrig(value);
    setV(value);
  }
  const commit = (raw = v) => {
    const r = normalizeCurrencyText(raw);
    if (r.text !== raw) setV(r.text);
    if (r.text !== value) onChange(r.text);
  };
  const atMax = Array.from(v).length >= CURRENCY_MAX;
  return (
    <span className="cur-input">
      <input list={listId} value={v} disabled={disabled} maxLength={CURRENCY_MAX} title={title ?? t("tip.currency.free")}
        onChange={(e) => { setV(e.target.value); if (immediate) onChange(e.target.value); }}
        onBlur={() => commit()} onKeyDown={(e) => e.key === "Enter" && commit()} />
      <datalist id={listId}>{CURRENCY_SUGGESTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</datalist>
      {atMax && <small className="hint">{t("currency.max", { n: CURRENCY_MAX })}</small>}
    </span>
  );
}
