import { useState } from "react";
import {
  CURRENCY_PRESETS, D, formatMoney, formatNumber, maskToString, parseDecimalInput, positions, splitShares, sumShares,
  emptyLvExtras, type ClientPrices, type Discount, type GroupNode, type Lv, type LvTotals, type PositionKind, type PositionNode, type TextNode,
} from "@ava/core";
import { LANGUAGES, useI18n } from "../i18n";
import { useLayout } from "../layout";
import { formatSupports } from "../prefs";
import { LongTextEditor } from "./LongTextEditor";

interface Props {
  lv: Lv;
  totals: LvTotals;
  node: PositionNode | GroupNode | TextNode | null;
  readOnly: boolean;
  canEditStructure: boolean;
  canEditPrices: boolean;
  canEditSettings: boolean;
  stripPaste: boolean;
  update: (fn: (lv: Lv) => void) => void;
  prices: ClientPrices;
  /** Project default markup; undefined without project. */
  projectMarkup?: { value?: string; onChange: (v?: string) => void } | null;
}

/** Sets or clears a markup override on a node (stored in the sidecar). */
function setNodeMarkup(d: Lv, id: string, v?: string) {
  d.wonga ??= emptyLvExtras();
  if (v === undefined || v === "") delete d.wonga.nodeMarkups[id];
  else d.wonga.nodeMarkups[id] = v;
}

function CalcSummary({ lv, prices }: { lv: Lv; prices: ClientPrices }) {
  const { t, locale } = useI18n();
  const c = lv.settings.currency;
  const pct = prices.purchaseNet.isZero() ? null : prices.markupAmount.div(prices.purchaseNet).mul(100);
  return (
    <div className="sums">
      <div className="sum-row"><span>{t("calc.purchaseNet")}</span><span>{formatMoney(prices.purchaseNet, c, locale)}</span></div>
      <div className="sum-row strong"><span>{t("calc.clientNet")}</span><span>{formatMoney(prices.clientNet, c, locale)}</span></div>
      <div className="sum-row"><span>{t("calc.margin")}</span><span>{formatMoney(prices.markupAmount, c, locale)}{pct ? ` (${formatNumber(pct.toString(), 1, locale)} %)` : ""}</span></div>
      <div className="sum-row"><span>{t("sum.vat", { rate: formatNumber(lv.settings.vatRate, 1, locale) })}</span><span>{formatMoney(prices.vat, c, locale)}</span></div>
      <div className="sum-row strong"><span>{t("calc.clientGross")}</span><span>{formatMoney(prices.clientGross, c, locale)}</span></div>
      {prices.missingCount > 0 && <div className="sum-row bad"><span>{t("calc.missingCount", { n: prices.missingCount })}</span><span /></div>}
    </div>
  );
}

/* ---------- small field helpers ---------- */

function Field({ label, children, wide, title }: { label: string; children: React.ReactNode; wide?: boolean; title?: string }) {
  return (
    <label className={`field ${wide ? "wide" : ""}`} title={title}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function Text({ value, onChange, disabled, maxLength, multiline }: { value: string; onChange: (v: string) => void; disabled?: boolean; maxLength?: number; multiline?: boolean }) {
  const [v, setV] = useState(value);
  const [orig, setOrig] = useState(value);
  if (value !== orig) {
    setOrig(value);
    setV(value);
  }
  const commit = () => v !== value && onChange(v);
  return multiline ? (
    <textarea value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={commit} rows={3} />
  ) : (
    <input value={v} disabled={disabled} maxLength={maxLength} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
  );
}

function Num({ value, onChange, disabled, decimals }: { value: string | undefined; onChange: (v: string | undefined) => void; disabled?: boolean; decimals: number }) {
  const { locale } = useI18n();
  const shown = value === undefined || value === "" ? "" : formatNumber(value, decimals, locale);
  const [v, setV] = useState(shown);
  const [orig, setOrig] = useState(shown);
  if (shown !== orig) {
    setOrig(shown);
    setV(shown);
  }
  const commit = () => {
    if (v.trim() === "") return value !== undefined && onChange(undefined);
    const p = parseDecimalInput(v);
    if (p === null) return setV(shown);
    if (p !== value) onChange(p);
  };
  return <input className="num" value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />;
}

function Check({ label, checked, onChange, disabled, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <label className="check" title={title}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

function Section({ scope, id, label, disabled, children }: { scope: string; id: string; label: string; disabled?: boolean; children: React.ReactNode }) {
  const L = useLayout();
  const order = L.sectionOrder(scope);
  const idx = order.indexOf(id);
  const open = !disabled && !L.isCollapsed(scope, id);
  const [over, setOver] = useState(false);
  return (
    <section className={`psec ${open ? "open" : ""} ${disabled ? "off" : ""} ${over ? "drag-over" : ""}`} style={{ order: idx < 0 ? 99 : idx }} data-sec={id}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-wonga-sec")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const from = e.dataTransfer.getData("application/x-wonga-sec");
        if (!from || from === id) return;
        e.preventDefault();
        const next = order.filter((x) => x !== from);
        next.splice(next.indexOf(id), 0, from);
        L.setSectionOrder(scope, next);
      }}>
      <header className="psec-head" draggable onDragStart={(e) => { e.dataTransfer.setData("application/x-wonga-sec", id); e.dataTransfer.effectAllowed = "move"; }}
        onClick={() => !disabled && L.toggleSection(scope, id)} title={disabled ? L.unsupportedTitle : undefined}>
        <span className="grip" aria-hidden>⋮⋮</span>
        <span className={`twisty ${open ? "open" : ""}`}>▸</span>
        <span className="psec-label">{label}</span>
      </header>
      {open && <div className="psec-body">{children}</div>}
    </section>
  );
}

function DiscountFields({ value, onChange, disabled, decimals }: { value?: Discount; onChange: (d?: Discount) => void; disabled?: boolean; decimals: number }) {
  const { t } = useI18n();
  const na = !formatSupports("discount");
  disabled = disabled || na;
  return (
    <div className="contents" title={na ? t("fmt.unsupported") : undefined}>
      <Field label={t("f.discountPercent")}>
        <Num value={value?.percent} decimals={2} disabled={disabled} onChange={(v) => onChange(v ? { percent: v } : undefined)} />
      </Field>
      <Field label={t("f.discountAbsolute")}>
        <Num value={value?.absolute} decimals={decimals} disabled={disabled || !!value?.percent} onChange={(v) => onChange(v ? { absolute: v } : undefined)} />
      </Field>
    </div>
  );
}

/* ---------- panels ---------- */

export function PropertiesPanel(p: Props) {
  const { t } = useI18n();
  if (!p.node) return <LvProps {...p} />;
  if (p.node.type === "group") return <GroupProps {...p} node={p.node} />;
  if (p.node.type === "text") return <TextProps {...p} node={p.node} />;
  return <PositionProps {...p} node={p.node} />;
  void t;
}

function Totals({ lv, totals }: { lv: Lv; totals: LvTotals }) {
  const { t, locale } = useI18n();
  const c = lv.settings.currency;
  const row = (label: string, v: string, strong = false) => (
    <div className={`sum-row ${strong ? "strong" : ""}`}><span>{label}</span><span>{v}</span></div>
  );
  return (
    <div className="sums">
      {row(t("sum.subtotal"), formatMoney(totals.subtotal, c, locale))}
      {!totals.discount.isZero() && row(t("sum.discount"), `- ${formatMoney(totals.discount, c, locale)}`)}
      {row(t("sum.net"), formatMoney(totals.net, c, locale), true)}
      {row(t("sum.vat", { rate: formatNumber(lv.settings.vatRate, 1, locale) }), formatMoney(totals.vat, c, locale))}
      {row(t("sum.gross"), formatMoney(totals.gross, c, locale), true)}
      {!totals.skonto.isZero() && row(t("sum.skonto"), `- ${formatMoney(totals.skonto, c, locale)}`)}
      {!totals.skonto.isZero() && row(t("sum.grossAfterSkonto"), formatMoney(totals.grossAfterSkonto, c, locale))}
    </div>
  );
}

function LvProps({ lv, totals, readOnly, update, canEditSettings, canEditPrices, prices, projectMarkup }: Props) {
  const { t } = useI18n();
  const ro = readOnly || !canEditSettings;
  const m = lv.meta;
  const s = lv.settings;
  const setMeta = (k: keyof typeof m) => (v: string) => update((d) => void ((d.meta as unknown as Record<string, string>)[k] = v));
  const metaField = (k: keyof typeof m, type: "text" | "date" | "time" = "text") => (
    <Field label={t(`f.${k}`)} key={k}>
      {type === "text" ? <Text value={(m[k] as string) ?? ""} onChange={setMeta(k)} disabled={ro} /> : <input type={type} value={(m[k] as string) ?? ""} disabled={ro} onChange={(e) => setMeta(k)(e.target.value)} />}
    </Field>
  );
  return (
    <div className="props">
      <div className="props-head">{t("node.lv")}</div>
      <div className="props-body">
        <Section scope="lv" id="general" label={t("props.general")}>
          <>
            {metaField("projectName")}
            {metaField("lvName")}
            {metaField("lvNumber")}
            {metaField("awardType")}
            {metaField("openingDate", "date")}
            {metaField("openingTime", "time")}
            {metaField("openingPlace")}
            {metaField("bindingPeriodEnd", "date")}
            {metaField("executionStart", "date")}
            {metaField("executionEnd", "date")}
          </>
        </Section>
        <Section scope="lv" id="more" label={t("props.more")}>
          <>
            {metaField("client")}
            {metaField("author")}
            {metaField("vobc")}
            <Field label={t("f.remark")} wide>
              <Text value={m.remark} onChange={setMeta("remark")} disabled={ro} multiline />
            </Field>
          </>
        </Section>
        <Section scope="lv" id="settings" label={t("props.settings")}>
          <>
            <fieldset>
              <legend>{t("f.currency")}</legend>
              <div className="row3">
                <Field label={t("f.currencyCode")}>
                  <input list="cur-presets" value={s.currency.code} disabled={ro} onChange={(e) => {
                    const preset = CURRENCY_PRESETS.find((c) => c.code === e.target.value.toUpperCase());
                    update((d) => void (d.settings.currency = preset ? { ...preset } : { ...d.settings.currency, code: e.target.value.toUpperCase() }));
                  }} />
                  <datalist id="cur-presets">{CURRENCY_PRESETS.map((c) => <option key={c.code} value={c.code} />)}</datalist>
                </Field>
                <Field label={t("f.currencySymbol")}>
                  <Text value={s.currency.symbol} disabled={ro} onChange={(v) => update((d) => void (d.settings.currency.symbol = v))} />
                </Field>
                <Field label={t("f.decimals")}>
                  <input type="number" min={0} max={4} value={s.currency.decimals} disabled={ro} onChange={(e) => update((d) => void (d.settings.currency.decimals = Number(e.target.value)))} />
                </Field>
              </div>
            </fieldset>
            <div className="row3">
              <Field label={t("f.vatRate")}>
                <Num value={s.vatRate} decimals={2} disabled={ro} onChange={(v) => update((d) => void (d.settings.vatRate = v ?? "0"))} />
              </Field>
              <Field label={t("f.unitPriceDecimals")}>
                <input type="number" min={0} max={4} value={s.unitPriceDecimals} disabled={ro} onChange={(e) => update((d) => void (d.settings.unitPriceDecimals = Number(e.target.value)))} />
              </Field>
              <Field label={t("f.quantityDecimals")}>
                <input type="number" min={0} max={4} value={s.quantityDecimals} disabled={ro} onChange={(e) => update((d) => void (d.settings.quantityDecimals = Number(e.target.value)))} />
              </Field>
            </div>
            <div className="row3">
              <Field label={t("f.din276")}>
                <select value={s.din276Edition} disabled={ro} onChange={(e) => update((d) => void (d.settings.din276Edition = e.target.value as "2018" | "2008"))}>
                  <option value="2018">DIN 276:2018-12</option>
                  <option value="2008">DIN 276-1:2008-12</option>
                </select>
              </Field>
              <Field label={t("f.printLanguage")}>
                <select value={s.printLanguage} disabled={ro} onChange={(e) => update((d) => void (d.settings.printLanguage = e.target.value))}>
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </Field>
            </div>
            <fieldset>
              <legend>{t("f.ozMask")}: {maskToString(s.ozMask)}</legend>
              <Field label={t("f.levelCount")}>
                <select value={s.ozMask.levels.length} disabled={ro || positions(lv).length > 0} onChange={(e) => update((d) => {
                  const n = Number(e.target.value);
                  const lv0 = d.settings.ozMask.levels;
                  d.settings.ozMask.levels = Array.from({ length: n }, (_, i) => lv0[i] ?? { name: `Ebene ${i + 1}`, digits: 2, step: 1 });
                })}>
                  {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </Field>
              <table className="mask">
                <thead><tr><th /><th>{t("f.levelName")}</th><th>{t("f.digits")}</th><th>{t("f.step")}</th></tr></thead>
                <tbody>
                  {s.ozMask.levels.map((l, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td><Text value={l.name} disabled={ro} onChange={(v) => update((d) => void (d.settings.ozMask.levels[i].name = v))} /></td>
                      <td><input type="number" min={1} max={4} value={l.digits} disabled={ro} onChange={(e) => update((d) => void (d.settings.ozMask.levels[i].digits = Number(e.target.value)))} /></td>
                      <td><input type="number" min={1} max={100} value={l.step} disabled={ro} onChange={(e) => update((d) => void (d.settings.ozMask.levels[i].step = Number(e.target.value)))} /></td>
                    </tr>
                  ))}
                  <tr>
                    <td>P</td>
                    <td>{t("node.position")}</td>
                    <td><input type="number" min={1} max={6} value={s.ozMask.positionDigits} disabled={ro} onChange={(e) => update((d) => void (d.settings.ozMask.positionDigits = Number(e.target.value)))} /></td>
                    <td><input type="number" min={1} max={1000} value={s.ozMask.positionStep} disabled={ro} onChange={(e) => update((d) => void (d.settings.ozMask.positionStep = Number(e.target.value)))} /></td>
                  </tr>
                </tbody>
              </table>
            </fieldset>
            <fieldset disabled={!formatSupports("priceShares")} title={formatSupports("priceShares") ? undefined : t("fmt.unsupported")}>
              <legend>{t("f.priceShares")}</legend>
              {s.priceShareNames.map((n, i) => (
                <div className="share-name" key={i}>
                  <Text value={n} disabled={ro} onChange={(v) => update((d) => void (d.settings.priceShareNames[i] = v))} />
                  <button disabled={ro || s.priceShareNames.length <= 1} onClick={() => update((d) => {
                    d.settings.priceShareNames.splice(i, 1);
                    positions(d).forEach((p) => p.priceShares?.splice(i, 1));
                  })}>✕</button>
                </div>
              ))}
              <button disabled={ro || s.priceShareNames.length >= 6} onClick={() => update((d) => {
                d.settings.priceShareNames.push(`Anteil ${d.settings.priceShareNames.length + 1}`);
                positions(d).forEach((p) => p.priceShares?.push("0"));
              })}>+ {t("f.addShare")}</button>
            </fieldset>
          </>
        </Section>
        <Section scope="lv" id="prices" label={t("props.prices")}>
          <>
            <DiscountFields value={lv.discount} decimals={s.currency.decimals} disabled={readOnly || !canEditSettings} onChange={(d) => update((x) => void (x.discount = d))} />
            <Field label={t("f.skonto")} title={formatSupports("discount") ? undefined : t("fmt.unsupported")}>
              <Num value={lv.skontoPercent} decimals={2} disabled={readOnly || !canEditSettings || !formatSupports("discount")} onChange={(v) => update((x) => void (x.skontoPercent = v))} />
            </Field>
            <Totals lv={lv} totals={totals} />
          </>
        </Section>
        <Section scope="lv" id="calc" label={t("props.calc")}>
          <>
            <p className="hint">{t("calc.hint")}</p>
            <div className="row3">
              {projectMarkup && (
                <Field label={t("calc.projectMarkup")}>
                  <Num value={projectMarkup.value} decimals={2} disabled={readOnly || !canEditPrices} onChange={projectMarkup.onChange} />
                </Field>
              )}
              <Field label={t("calc.lvMarkup")} title={t("calc.inheritHint")}>
                <Num value={lv.wonga?.markup} decimals={2} disabled={readOnly || !canEditPrices} onChange={(v) => update((d) => { d.wonga ??= emptyLvExtras(); d.wonga.markup = v; })} />
              </Field>
            </div>
            <Field label={t("calc.basis")} wide>
              <select value={basisKey(lv)} disabled={readOnly || !canEditPrices} onChange={(e) => update((d) => {
                d.wonga ??= emptyLvExtras();
                const [type, id] = e.target.value.split(":");
                d.wonga.priceBasis = type === "bidder" ? { type: "bidder", bidderId: id } : type === "offer" ? { type: "offer", offerId: id || undefined } : { type: "cost" };
              })}>
                <option value="cost">{t("calc.basis.cost")}</option>
                {lv.bidders.map((b) => <option key={b.id} value={`bidder:${b.id}`}>{t("calc.basis.bidder", { name: b.name || b.legacyId || b.id })}</option>)}
                {(lv.wonga?.offers.length ?? 0) > 0 && <option value="offer:">{t("calc.basis.offerAll")}</option>}
                {lv.wonga?.offers.map((o) => <option key={o.id} value={`offer:${o.id}`}>{t("calc.basis.offer", { name: [o.supplier, o.offerNo].filter(Boolean).join(" ") || o.id })}</option>)}
              </select>
            </Field>
            <CalcSummary lv={lv} prices={prices} />
          </>
        </Section>
      </div>
    </div>
  );
}

function GroupProps({ lv, totals, node, readOnly, update, canEditStructure, canEditPrices, prices }: Props & { node: GroupNode }) {
  const { t, locale } = useI18n();
  const tt = totals.nodes.get(node.id);
  const set = (fn: (g: GroupNode) => void) => update((d) => {
    const walk = (ns: typeof d.nodes): boolean => ns.some((n) => (n.id === node.id && n.type === "group" ? (fn(n), true) : n.type === "group" && walk(n.children)));
    walk(d.nodes);
  });
  return (
    <div className="props">
      <div className="props-head">{t("node.group")} {node.oz}</div>
      <div className="props-body">
        <Field label={t("f.title")} wide>
          <Text value={node.title} disabled={readOnly || !canEditStructure} onChange={(v) => set((g) => void (g.title = v))} />
        </Field>
        <DiscountFields value={node.discount} decimals={lv.settings.currency.decimals} disabled={readOnly || !canEditStructure} onChange={(d) => set((g) => void (g.discount = d))} />
        <div className="sums">
          <div className="sum-row"><span>{t("sum.subtotal")}</span><span>{formatMoney(tt?.amount, lv.settings.currency, locale)}</span></div>
          {tt && !tt.discount.isZero() && <div className="sum-row"><span>{t("sum.discount")}</span><span>- {formatMoney(tt.discount, lv.settings.currency, locale)}</span></div>}
          <div className="sum-row strong"><span>{t("sum.net")}</span><span>{formatMoney(tt?.net, lv.settings.currency, locale)}</span></div>
        </div>
        <Section scope="group" id="calc" label={t("props.calc")}>
          <>
            <Field label={t("calc.nodeMarkup")} title={t("calc.inheritHint")}>
              <Num value={lv.wonga?.nodeMarkups[node.id]} decimals={2} disabled={readOnly || !canEditPrices} onChange={(v) => update((d) => setNodeMarkup(d, node.id, v))} />
            </Field>
            <div className="sums">
              <div className="sum-row"><span>{t("calc.purchaseNet")}</span><span>{formatMoney(prices.groups.get(node.id)?.purchase, lv.settings.currency, locale)}</span></div>
              <div className="sum-row strong"><span>{t("calc.clientNet")}</span><span>{formatMoney(prices.groups.get(node.id)?.client, lv.settings.currency, locale)}</span></div>
            </div>
          </>
        </Section>
      </div>
    </div>
  );
}

function findAndSet<T extends { id: string }>(lv: Lv, id: string, fn: (n: T) => void) {
  const walk = (ns: Lv["nodes"]): boolean =>
    ns.some((n) => {
      if (n.id === id) {
        fn(n as unknown as T);
        return true;
      }
      return n.type === "group" && walk(n.children);
    });
  walk(lv.nodes);
}

function TextProps({ node, readOnly, update, canEditStructure, stripPaste }: Props & { node: TextNode }) {
  const { t } = useI18n();
  const ro = readOnly || !canEditStructure;
  return (
    <div className="props">
      <div className="props-head">{t(`text.${node.textKind}`)}{node.number ? ` ${node.number}` : ""}</div>
      <div className="props-body">
        <Field label={t("f.title")} wide>
          <Text value={node.title} disabled={ro} onChange={(v) => update((d) => findAndSet<TextNode>(d, node.id, (n) => void (n.title = v)))} />
        </Field>
        <LongTextEditor key={node.id} html={node.longText} readOnly={ro} stripPaste={stripPaste} onChange={(h) => update((d) => findAndSet<TextNode>(d, node.id, (n) => void (n.longText = h)))} />
      </div>
    </div>
  );
}

const KINDS: PositionKind[] = ["normal", "contingent", "contingentWithTotal", "base", "alternative", "surcharge"];

function PositionProps({ lv, totals, node, readOnly, update, canEditStructure, canEditPrices, stripPaste, prices }: Props & { node: PositionNode }) {
  const { t, locale } = useI18n();
  const s = lv.settings;
  const ro = readOnly || !canEditStructure;
  const roPrice = readOnly || !canEditPrices || !!s.displayCurrency;
  const set = (fn: (p: PositionNode) => void) => update((d) => findAndSet<PositionNode>(d, node.id, fn));
  const tt = totals.nodes.get(node.id);
  const bases = positions(lv).filter((x) => x.kind === "base");
  const sharesOk = !node.priceShares || sumShares(node.priceShares).eq(D(node.unitPrice));

  return (
    <div className="props">
      <div className="props-head">{t("node.position")} {node.oz}</div>
      <div className="props-body">
        <Section scope="pos" id="general" label={t("props.general")}>
          <>
            <Field label="OZ">
              <Text value={node.oz} disabled={ro} onChange={(v) => set((p) => void (p.oz = v))} />
            </Field>
            <Field label={t("f.kind")} wide>
              <select value={node.kind} disabled={ro} onChange={(e) => set((p) => {
                p.kind = e.target.value as PositionKind;
                if (p.kind !== "alternative") p.alternativeTo = undefined;
                if (p.kind === "surcharge") p.surchargePercent ??= "0";
              })}>
                {KINDS.map((k) => {
                  const off = ((k === "base" || k === "alternative") && !formatSupports("alternatives")) || (k === "surcharge" && !formatSupports("surcharge"));
                  return <option key={k} value={k} disabled={off && node.kind !== k} title={off ? t("fmt.unsupported") : undefined}>{t(`kind.${k}`)}</option>;
                })}
              </select>
            </Field>
            {node.kind === "alternative" && (
              <Field label={t("f.alternativeTo")} wide>
                <select value={node.alternativeTo ?? ""} disabled={ro} onChange={(e) => set((p) => void (p.alternativeTo = e.target.value || undefined))}>
                  <option value="">{t("f.none")}</option>
                  {bases.map((b) => <option key={b.id} value={b.id}>{b.oz} {b.shortText}</option>)}
                </select>
              </Field>
            )}
            {node.kind === "surcharge" && (
              <Field label={t("f.surchargePercent")}>
                <Num value={node.surchargePercent} decimals={2} disabled={ro} onChange={(v) => set((p) => void (p.surchargePercent = v ?? "0"))} />
              </Field>
            )}
            <Check label={t("f.surcharged")} checked={node.surcharged} title={formatSupports("surcharge") ? undefined : t("fmt.unsupported")} disabled={ro || node.kind === "surcharge" || !formatSupports("surcharge")} onChange={(v) => set((p) => void (p.surcharged = v))} />
            <Check label={t("f.freeQuantity")} checked={node.freeQuantity} disabled={ro} onChange={(v) => set((p) => void (p.freeQuantity = v))} />
            <Check label={t("f.omitted")} checked={node.omitted} title={formatSupports("omitted") ? undefined : t("fmt.unsupported")} disabled={ro || !formatSupports("omitted")} onChange={(v) => set((p) => void (p.omitted = v))} />
            <Check label={t("f.keepWithPrevious")} checked={!!node.keepWithPrevious} disabled={ro} onChange={(v) => set((p) => void (p.keepWithPrevious = v))} />
            <Field label={t("f.costGroup")}>
              <Text value={node.costGroup} disabled={ro} onChange={(v) => set((p) => void (p.costGroup = v))} />
            </Field>
          </>
        </Section>
        <Section scope="pos" id="texts" label={t("props.texts")}>
          <>
            <Field label={t("f.shortText")} wide>
              <Text value={node.shortText} disabled={ro} onChange={(v) => set((p) => void (p.shortText = v))} />
            </Field>
            <LongTextEditor
              key={node.id}
              html={node.longText}
              readOnly={ro}
              stripPaste={stripPaste}
              onChange={(h) => set((p) => void (p.longText = h))}
              onFirstLine={(txt) => set((p) => void (p.shortText = txt.slice(0, 70)))}
            />
          </>
        </Section>
        <Section scope="pos" id="prices" label={t("props.prices")}>
          <>
            <div className="row3">
              <Field label={t("col.quantity")}>
                <Num value={node.quantity} decimals={s.quantityDecimals} disabled={ro} onChange={(v) => set((p) => void (p.quantity = v ?? "0"))} />
              </Field>
              <Field label={t("col.unit")}>
                <Text value={node.unit} maxLength={4} disabled={ro} onChange={(v) => set((p) => void (p.unit = v))} />
              </Field>
              <Field label={`${t("f.unitPrice")} [${s.currency.symbol}]`}>
                <Num value={node.unitPrice} decimals={s.unitPriceDecimals} disabled={roPrice || !!node.priceShares || node.kind === "surcharge"} onChange={(v) => set((p) => void (p.unitPrice = v ?? "0"))} />
              </Field>
            </div>
            <Check label={t("f.useShares")} checked={!!node.priceShares} title={formatSupports("priceShares") ? undefined : t("fmt.unsupported")} disabled={roPrice || !formatSupports("priceShares")} onChange={(v) => set((p) => void (p.priceShares = v ? splitShares(p.unitPrice, s.priceShareNames.map(() => "1"), s.unitPriceDecimals) : null))} />
            {node.priceShares && (
              <div className="shares">
                {s.priceShareNames.map((nm, i) => (
                  <Field key={i} label={nm}>
                    <Num value={node.priceShares![i] ?? "0"} decimals={s.unitPriceDecimals} disabled={roPrice} onChange={(v) => set((p) => {
                      p.priceShares![i] = v ?? "0";
                      p.unitPrice = sumShares(p.priceShares).toString();
                    })} />
                  </Field>
                ))}
                <div className={`sum-row ${sharesOk ? "" : "bad"}`}><span>{t("f.sharesSum")}</span><span>{formatNumber(sumShares(node.priceShares), s.unitPriceDecimals, locale)}</span></div>
              </div>
            )}
            <DiscountFields value={node.discount} decimals={s.currency.decimals} disabled={roPrice} onChange={(d) => set((p) => void (p.discount = d))} />
            <div className="sums">
              <div className="sum-row"><span>{t("col.total")}</span><span>{node.kind === "contingent" ? t("cell.onlyUnitPrice") : formatMoney(tt?.amount, s.currency, locale)}</span></div>
              {tt && !tt.discount.isZero() && <div className="sum-row"><span>{t("sum.discount")}</span><span>- {formatMoney(tt.discount, s.currency, locale)}</span></div>}
              <div className="sum-row strong"><span>{t("sum.net")}</span><span>{formatMoney(tt?.net, s.currency, locale)}</span></div>
            </div>
          </>
        </Section>
        <Section scope="pos" id="calc" label={t("props.calc")}>
          <PositionCalc lv={lv} node={node} prices={prices} disabled={readOnly || !canEditPrices} update={update} />
        </Section>
        <Section scope="pos" id="qty" label={t("props.quantity")} disabled>{null}</Section>
        <Section scope="pos" id="note" label={t("props.note")}>
          <Field label={t("f.note")} wide>
            <Text value={node.note} disabled={readOnly} multiline onChange={(v) => set((p) => void (p.note = v))} />
          </Field>
        </Section>
      </div>
    </div>
  );
}

function basisKey(lv: Lv): string {
  const b = lv.wonga?.priceBasis;
  if (b?.type === "bidder") return `bidder:${b.bidderId}`;
  if (b?.type === "offer") return `offer:${b.offerId ?? ""}`;
  return "cost";
}

function PositionCalc({ lv, node, prices, disabled, update }: { lv: Lv; node: PositionNode; prices: ClientPrices; disabled: boolean; update: Props["update"] }) {
  const { t, locale } = useI18n();
  const s = lv.settings;
  const cp = prices.positions.get(node.id);
  const origin = lv.wonga?.origins[node.id];
  const money = (v: { toString(): string } | null | undefined, dec: number) => (v === null || v === undefined ? "?" : `${formatNumber(v.toString(), dec, locale)} ${s.currency.symbol}`);
  return (
    <>
      <Field label={t("calc.nodeMarkup")} title={t("calc.inheritHint")}>
        <Num value={lv.wonga?.nodeMarkups[node.id]} decimals={2} disabled={disabled || node.kind === "surcharge"} onChange={(v) => update((d) => setNodeMarkup(d, node.id, v))} />
      </Field>
      {cp && (
        <div className="sums">
          <div className="sum-row"><span>{t("calc.effective")}</span><span>{formatNumber(cp.markupPercent.toString(), 2, locale)} % ({t(`calc.source.${cp.markupSource}`)})</span></div>
          <div className="sum-row"><span>{t("calc.purchaseUnitPrice")}</span><span>{money(cp.purchaseUnitPrice, s.unitPriceDecimals)}</span></div>
          <div className="sum-row strong"><span>{t("col.clientUnitPrice")}</span><span>{money(cp.clientUnitPrice, s.unitPriceDecimals)}</span></div>
          <div className="sum-row"><span>{t("col.clientTotal")}</span><span>{cp.optional ? t("cell.onlyUnitPrice") : money(cp.clientTotal, s.currency.decimals)}</span></div>
        </div>
      )}
      {origin && (
        <p className="hint">
          {t("calc.origin", { src: origin.source, who: [origin.supplier, origin.offerNo, origin.date].filter(Boolean).join(", ") || "-" })}
          {origin.confidence !== undefined && ` (${Math.round(origin.confidence * 100)} %)`}
        </p>
      )}
    </>
  );
}
