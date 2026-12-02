import { useEffect, useRef, useState } from "react";
import {
  CURRENCY_PRESETS, D, formatMoney, formatNumber, maskToString, parseDecimalInput, positions, splitShares, sumShares,
  emptyLvExtras, resetClientPrice, setClientTotal, setClientUnitPrice, type ClientPrices, type Discount, type GroupNode, type Lv, type LvNode, type LvTotals, type PositionKind, type PositionNode, type TextNode,
} from "@ava/core";
import { LANGUAGES, useI18n } from "../i18n";
import { useLayout } from "../layout";
import { formatSupports } from "../prefs";
import { LongTextEditor } from "./LongTextEditor";

interface Props {
  lv: Lv;
  totals: LvTotals;
  node: PositionNode | GroupNode | TextNode | null;
  /** All selected nodes of the primary node's type, primary first. Changes apply to all of them. */
  nodes: LvNode[];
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
  d.quote ??= emptyLvExtras();
  if (v === undefined || v === "") delete d.quote.nodeMarkups[id];
  else d.quote.nodeMarkups[id] = v;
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

function Text({ value, onChange, disabled, maxLength, multiline, placeholder, title }: { value: string; onChange: (v: string) => void; disabled?: boolean; maxLength?: number; multiline?: boolean; placeholder?: string; title?: string }) {
  const [v, setV] = useState(value);
  const [orig, setOrig] = useState(value);
  if (value !== orig) {
    setOrig(value);
    setV(value);
  }
  const commit = () => v !== value && onChange(v);
  return multiline ? (
    <textarea value={v} disabled={disabled} placeholder={placeholder} title={title} onChange={(e) => setV(e.target.value)} onBlur={commit} rows={3} />
  ) : (
    <input value={v} disabled={disabled} maxLength={maxLength} placeholder={placeholder} title={title} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
  );
}

function Num({ value, onChange, disabled, decimals, placeholder, title }: { value: string | undefined; onChange: (v: string | undefined) => void; disabled?: boolean; decimals: number; placeholder?: string; title?: string }) {
  const { locale } = useI18n();
  const shown = value === undefined || value === "" ? "" : formatNumber(value, decimals, locale);
  const [v, setV] = useState(shown);
  const [orig, setOrig] = useState(shown);
  if (shown !== orig) {
    setOrig(shown);
    setV(shown);
  }
  const commit = () => {
    // Unchanged text never overwrites a more precise stored value (e.g. a markup with 6 decimals).
    if (v === shown) return;
    if (v.trim() === "") return value !== undefined && value !== "" && onChange(undefined);
    const p = parseDecimalInput(v);
    if (p === null) return setV(shown);
    if (p !== value) onChange(p);
  };
  return <input className="num" value={v} disabled={disabled} placeholder={placeholder} title={title} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />;
}

function Check({ label, checked, onChange, disabled, title, mixed }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string; mixed?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!mixed; }, [mixed]);
  return (
    <label className="check" title={title}>
      <input ref={ref} type="checkbox" checked={checked && !mixed} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

/** Common value of a field over all selected nodes; mixed when the values differ. */
function common<T>(nodes: T[], get: (n: T) => string | undefined): { value: string | undefined; mixed: boolean } {
  const vals = nodes.map((n) => get(n) ?? "");
  const mixed = vals.some((x) => x !== vals[0]);
  return { value: mixed ? undefined : nodes.length ? get(nodes[0]) : undefined, mixed };
}
const commonBool = <T,>(nodes: T[], get: (n: T) => boolean) => {
  const c = common(nodes, (n) => (get(n) ? "1" : ""));
  return { value: c.value === "1", mixed: c.mixed };
};

interface TabDef {
  id: string;
  label: string;
  /** Tooltip: what the tab contains. */
  tip?: string;
  disabled?: boolean;
  /** Why the tab is grey. */
  disabledTitle?: string;
  /** Content uses the full panel height (long text editor). */
  fill?: boolean;
  content: React.ReactNode;
}

/** Tabs pinned at the top of the panel. Order per scope via drag and drop; last chosen tab per scope is remembered. */
function Tabs({ scope, tabs }: { scope: string; tabs: TabDef[] }) {
  const L = useLayout();
  const { t } = useI18n();
  const order = L.sectionOrder(scope);
  const pos = (id: string) => { const i = order.indexOf(id); return i < 0 ? 99 : i; };
  const sorted = [...tabs].sort((a, b) => pos(a.id) - pos(b.id));
  const stored = L.activeTab(scope);
  const active = sorted.find((x) => x.id === stored && !x.disabled) ?? sorted.find((x) => !x.disabled);
  const [over, setOver] = useState<string | null>(null);
  return (
    <div className="ptabs">
      <div className="ptab-bar" role="tablist">
        {sorted.map((tab) => (
          <button key={tab.id} role="tab" aria-selected={tab === active} aria-disabled={tab.disabled}
            className={`ptab ${tab === active ? "on" : ""} ${tab.disabled ? "off" : ""} ${over === tab.id ? "drag-over" : ""}`}
            title={[tab.disabled ? tab.disabledTitle ?? L.unsupportedTitle : tab.tip, t("tip.tabDrag")].filter(Boolean).join(". ")}
            draggable
            onClick={() => !tab.disabled && L.setActiveTab(scope, tab.id)}
            onDragStart={(e) => { e.dataTransfer.setData("application/x-quote-tab", tab.id); e.dataTransfer.effectAllowed = "move"; }}
            onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-quote-tab")) { e.preventDefault(); setOver(tab.id); } }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const from = e.dataTransfer.getData("application/x-quote-tab");
              if (!from || from === tab.id) return;
              e.preventDefault();
              const ids = sorted.map((x) => x.id);
              const next = ids.filter((x) => x !== from);
              next.splice(ids.indexOf(from) < ids.indexOf(tab.id) ? next.indexOf(tab.id) + 1 : next.indexOf(tab.id), 0, from);
              L.setSectionOrder(scope, [...next, ...order.filter((x) => !next.includes(x))]);
            }}>
            {tab.label}
          </button>
        ))}
      </div>
      <div className={`ptab-body ${active?.fill ? "fill" : ""}`} role="tabpanel">{active?.content}</div>
    </div>
  );
}

function DiscountFields({ value, onChange, disabled, decimals, mixed }: { value?: Discount; onChange: (d?: Discount) => void; disabled?: boolean; decimals: number; mixed?: boolean }) {
  const { t } = useI18n();
  const na = !formatSupports("discount");
  disabled = disabled || na;
  const ph = mixed ? t("multi.various") : undefined;
  return (
    <div className="contents" title={na ? t("fmt.unsupported") : t("tip.discount")}>
      <Field label={t("f.discountPercent")}>
        <Num value={value?.percent} decimals={2} disabled={disabled} placeholder={ph} onChange={(v) => onChange(v ? { percent: v } : undefined)} />
      </Field>
      <Field label={t("f.discountAbsolute")}>
        <Num value={value?.absolute} decimals={decimals} disabled={disabled || !!value?.percent} placeholder={ph} onChange={(v) => onChange(v ? { absolute: v } : undefined)} />
      </Field>
    </div>
  );
}

/* ---------- panels ---------- */

export function PropertiesPanel(p: Props) {
  if (!p.node) return <LvProps {...p} />;
  if (p.node.type === "group") return <GroupProps {...p} node={p.node} />;
  if (p.node.type === "text") return <TextProps {...p} node={p.node} />;
  return <PositionProps {...p} node={p.node} />;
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
  const tabs: TabDef[] = [
    { id: "general", label: t("props.general"), tip: t("tip.tab.lvGeneral"), content: (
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
    ) },
    { id: "more", label: t("props.more"), tip: t("tip.tab.lvMore"), content: (
      <>
        {metaField("client")}
        {metaField("author")}
        {metaField("vobc")}
        <Field label={t("f.remark")} wide>
          <Text value={m.remark} onChange={setMeta("remark")} disabled={ro} multiline />
        </Field>
      </>
    ) },
    { id: "settings", label: t("props.settings"), tip: t("tip.tab.lvSettings"), content: (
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
          <Field label={t("f.printLanguage")}>
            <select value={s.printLanguage} disabled={ro} onChange={(e) => update((d) => void (d.settings.printLanguage = e.target.value))}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </Field>
        </div>
        <fieldset>
          <legend>{t("f.ozMask")}: {maskToString(s.ozMask)}</legend>
          <Field label={t("f.levelCount")} title={positions(lv).length > 0 ? t("tip.levelCountLocked") : undefined}>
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
              <button title={t("tip.removeShare")} disabled={ro || s.priceShareNames.length <= 1} onClick={() => update((d) => {
                d.settings.priceShareNames.splice(i, 1);
                positions(d).forEach((p) => p.priceShares?.splice(i, 1));
              })}>✕</button>
            </div>
          ))}
          <button title={t("tip.addShare")} disabled={ro || s.priceShareNames.length >= 6} onClick={() => update((d) => {
            d.settings.priceShareNames.push(`Anteil ${d.settings.priceShareNames.length + 1}`);
            positions(d).forEach((p) => p.priceShares?.push("0"));
          })}>+ {t("f.addShare")}</button>
        </fieldset>
      </>
    ) },
    { id: "prices", label: t("props.prices"), tip: t("tip.tab.lvPrices"), content: (
      <>
        <DiscountFields value={lv.discount} decimals={s.currency.decimals} disabled={readOnly || !canEditSettings} onChange={(d) => update((x) => void (x.discount = d))} />
        <Field label={t("f.skonto")} title={formatSupports("discount") ? undefined : t("fmt.unsupported")}>
          <Num value={lv.skontoPercent} decimals={2} disabled={readOnly || !canEditSettings || !formatSupports("discount")} onChange={(v) => update((x) => void (x.skontoPercent = v))} />
        </Field>
        <Totals lv={lv} totals={totals} />
      </>
    ) },
    { id: "calc", label: t("props.calc"), tip: t("tip.tab.calc"), content: (
      <>
        <p className="hint">{t("calc.hint")}</p>
        <div className="row3">
          {projectMarkup && (
            <Field label={t("calc.projectMarkup")} title={t("tip.projectMarkup")}>
              <Num value={projectMarkup.value} decimals={2} disabled={readOnly || !canEditPrices} onChange={projectMarkup.onChange} />
            </Field>
          )}
          <Field label={t("calc.lvMarkup")} title={t("calc.inheritHint")}>
            <Num value={lv.quote?.markup} decimals={2} disabled={readOnly || !canEditPrices} onChange={(v) => update((d) => { d.quote ??= emptyLvExtras(); d.quote.markup = v; })} />
          </Field>
        </div>
        <Field label={t("calc.basis")} wide title={t("tip.basis")}>
          <select value={basisKey(lv)} disabled={readOnly || !canEditPrices} onChange={(e) => update((d) => {
            d.quote ??= emptyLvExtras();
            const [type, id] = e.target.value.split(":");
            d.quote.priceBasis = type === "bidder" ? { type: "bidder", bidderId: id } : type === "offer" ? { type: "offer", offerId: id || undefined } : { type: "cost" };
          })}>
            <option value="cost">{t("calc.basis.cost")}</option>
            {lv.bidders.map((b) => <option key={b.id} value={`bidder:${b.id}`}>{t("calc.basis.bidder", { name: b.name || b.legacyId || b.id })}</option>)}
            {(lv.quote?.offers.length ?? 0) > 0 && <option value="offer:">{t("calc.basis.offerAll")}</option>}
            {lv.quote?.offers.map((o) => <option key={o.id} value={`offer:${o.id}`}>{t("calc.basis.offer", { name: [o.supplier, o.offerNo].filter(Boolean).join(" ") || o.id })}</option>)}
          </select>
        </Field>
        <CalcSummary lv={lv} prices={prices} />
      </>
    ) },
  ];
  return (
    <div className="props">
      <div className="props-head">{t("node.lv")}</div>
      <Tabs scope="lv" tabs={tabs} />
    </div>
  );
}

function setAllOf<T extends { id: string }>(update: Props["update"], ids: string[]) {
  return (fn: (n: T, d: Lv) => void) => update((d) => { for (const id of ids) findAndSet<T>(d, id, (n) => fn(n, d)); });
}

function GroupProps({ lv, totals, node, nodes, readOnly, update, canEditStructure, canEditPrices, prices }: Props & { node: GroupNode }) {
  const { t, locale } = useI18n();
  const groups = nodes.filter((n): n is GroupNode => n.type === "group");
  const multi = groups.length > 1;
  const ids = groups.map((g) => g.id);
  const setAll = setAllOf<GroupNode>(update, ids);
  const ph = t("multi.various");
  const title = common(groups, (g) => g.title);
  const disc = common(groups, (g) => (g.discount ? JSON.stringify(g.discount) : undefined));
  const mk = common(groups, (g) => lv.quote?.nodeMarkups[g.id]);
  const sum = (get: (id: string) => { toString(): string } | null | undefined) => groups.reduce((a, g) => a.plus(D(get(g.id)?.toString() ?? "0")), D(0));
  const c = lv.settings.currency;
  const tabs: TabDef[] = [
    { id: "general", label: t("props.general"), tip: t("tip.tab.groupGeneral"), content: (
      <>
        <Field label={t("f.title")} wide>
          <Text value={title.value ?? ""} placeholder={title.mixed ? ph : undefined} disabled={readOnly || !canEditStructure} onChange={(v) => setAll((g) => void (g.title = v))} />
        </Field>
        <DiscountFields value={disc.mixed ? undefined : node.discount} mixed={disc.mixed} decimals={c.decimals} disabled={readOnly || !canEditStructure} onChange={(d) => setAll((g) => void (g.discount = d))} />
        <div className="sums">
          <div className="sum-row"><span>{t("sum.subtotal")}</span><span>{formatMoney(sum((id) => totals.nodes.get(id)?.amount), c, locale)}</span></div>
          <div className="sum-row strong"><span>{t("sum.net")}</span><span>{formatMoney(sum((id) => totals.nodes.get(id)?.net), c, locale)}</span></div>
        </div>
      </>
    ) },
    { id: "calc", label: t("props.calc"), tip: t("tip.tab.calc"), content: (
      <>
        <Field label={t("calc.nodeMarkup")} title={t("calc.inheritHint")}>
          <Num value={mk.value} placeholder={mk.mixed ? ph : undefined} decimals={2} disabled={readOnly || !canEditPrices} onChange={(v) => update((d) => ids.forEach((id) => setNodeMarkup(d, id, v)))} />
        </Field>
        <div className="sums">
          <div className="sum-row"><span>{t("calc.purchaseNet")}</span><span>{formatMoney(sum((id) => prices.groups.get(id)?.purchase), c, locale)}</span></div>
          <div className="sum-row strong"><span>{t("calc.clientNet")}</span><span>{formatMoney(sum((id) => prices.groups.get(id)?.client), c, locale)}</span></div>
        </div>
      </>
    ) },
  ];
  return (
    <div className="props">
      <div className="props-head">{multi ? t("multi.groups", { n: groups.length }) : `${t("node.group")} ${node.oz}`}</div>
      <Tabs scope="group" tabs={tabs} />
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

function TextProps({ node, nodes, readOnly, update, canEditStructure, stripPaste }: Props & { node: TextNode }) {
  const { t } = useI18n();
  const ro = readOnly || !canEditStructure;
  const texts = nodes.filter((n): n is TextNode => n.type === "text");
  const multi = texts.length > 1;
  const setAll = setAllOf<TextNode>(update, texts.map((x) => x.id));
  const title = common(texts, (x) => x.title);
  const tabs: TabDef[] = [
    { id: "texts", label: t("props.texts"), tip: t("tip.tab.texts"), fill: true, content: (
      <>
        <Field label={t("f.title")} wide>
          <Text value={title.value ?? ""} placeholder={title.mixed ? t("multi.various") : undefined} disabled={ro} onChange={(v) => setAll((n) => void (n.title = v))} />
        </Field>
        {multi
          ? <p className="hint">{t("multi.longTextSingle")}</p>
          : <LongTextEditor key={node.id} html={node.longText} readOnly={ro} stripPaste={stripPaste} onChange={(h) => update((d) => findAndSet<TextNode>(d, node.id, (n) => void (n.longText = h)))} />}
      </>
    ) },
  ];
  return (
    <div className="props">
      <div className="props-head">{multi ? t("multi.texts", { n: texts.length }) : `${t(`text.${node.textKind}`)}${node.number ? ` ${node.number}` : ""}`}</div>
      <Tabs scope="text" tabs={tabs} />
    </div>
  );
}

const KINDS: PositionKind[] = ["normal", "contingent", "contingentWithTotal", "base", "alternative", "surcharge"];

function PositionProps({ lv, totals, node, nodes, readOnly, update, canEditStructure, canEditPrices, stripPaste, prices }: Props & { node: PositionNode }) {
  const { t, locale } = useI18n();
  const s = lv.settings;
  const ro = readOnly || !canEditStructure;
  const roPrice = readOnly || !canEditPrices || !!s.displayCurrency;
  const all = nodes.filter((n): n is PositionNode => n.type === "position");
  const multi = all.length > 1;
  const ids = all.map((x) => x.id);
  const set = setAllOf<PositionNode>(update, ids);
  const setOne = (fn: (p: PositionNode) => void) => update((d) => findAndSet<PositionNode>(d, node.id, fn));
  const ph = t("multi.various");
  const pl = (c: { mixed: boolean }) => (c.mixed ? ph : undefined);
  const tt = totals.nodes.get(node.id);
  const bases = positions(lv).filter((x) => x.kind === "base");
  const sharesOk = !node.priceShares || sumShares(node.priceShares).eq(D(node.unitPrice));

  const kind = common(all, (x) => x.kind);
  const oz = node.oz;
  const shortText = common(all, (x) => x.shortText);
  const qty = common(all, (x) => x.quantity);
  const unit = common(all, (x) => x.unit);
  const ep = common(all, (x) => x.unitPrice);
  const surchargePct = common(all, (x) => x.surchargePercent);
  const note = common(all, (x) => x.note);
  const disc = common(all, (x) => (x.discount ? JSON.stringify(x.discount) : undefined));
  const b = (get: (p: PositionNode) => boolean) => commonBool(all, get);
  const surcharged = b((x) => x.surcharged), freeQ = b((x) => x.freeQuantity), omitted = b((x) => x.omitted), keep = b((x) => !!x.keepWithPrevious);
  const anyShares = all.some((x) => x.priceShares);
  const allSurcharge = all.every((x) => x.kind === "surcharge");
  const sumNet = all.reduce((a, x) => a.plus(D(totals.nodes.get(x.id)?.net?.toString() ?? "0")), D(0));

  const tabs: TabDef[] = [
    { id: "texts", label: t("props.texts"), tip: t("tip.tab.texts"), fill: !multi, content: (
      <>
        <Field label={t("f.shortText")} wide>
          <Text value={shortText.value ?? ""} placeholder={pl(shortText)} disabled={ro} onChange={(v) => set((p) => void (p.shortText = v))} />
        </Field>
        {multi ? <p className="hint">{t("multi.longTextSingle")}</p> : (
          <LongTextEditor
            key={node.id}
            html={node.longText}
            readOnly={ro}
            stripPaste={stripPaste}
            onChange={(h) => setOne((p) => void (p.longText = h))}
            onFirstLine={(txt) => setOne((p) => void (p.shortText = txt.slice(0, 70)))}
          />
        )}
      </>
    ) },
    { id: "prices", label: t("props.prices"), tip: t("tip.tab.prices"), content: (
      <>
        <div className="row3">
          <Field label={t("col.quantity")}>
            <Num value={qty.value} placeholder={pl(qty)} decimals={s.quantityDecimals} disabled={ro} onChange={(v) => set((p) => void (p.quantity = v ?? "0"))} />
          </Field>
          <Field label={t("col.unit")}>
            <Text value={unit.value ?? ""} placeholder={pl(unit)} maxLength={4} disabled={ro} onChange={(v) => set((p) => void (p.unit = v))} />
          </Field>
          <Field label={`${t("col.unitPrice")} [${s.currency.symbol}]`} title={s.displayCurrency ? t("error.displayCurrency") : t("tip.unitPrice")}>
            <Num value={ep.value} placeholder={pl(ep)} decimals={s.unitPriceDecimals} disabled={roPrice || (!multi && !!node.priceShares) || allSurcharge} onChange={(v) => set((p, d) => {
              if (p.kind === "surcharge") return;
              const val = v ?? "0";
              if (p.priceShares) p.priceShares = splitShares(val, p.priceShares, d.settings.unitPriceDecimals);
              p.unitPrice = val;
            })} />
          </Field>
        </div>
        {!multi && <Check label={t("f.useShares")} checked={!!node.priceShares} title={formatSupports("priceShares") ? undefined : t("fmt.unsupported")} disabled={roPrice || !formatSupports("priceShares")} onChange={(v) => setOne((p) => void (p.priceShares = v ? splitShares(p.unitPrice, s.priceShareNames.map(() => "1"), s.unitPriceDecimals) : null))} />}
        {multi && anyShares && <p className="hint">{t("multi.sharesHint")}</p>}
        {!multi && node.priceShares && (
          <div className="shares">
            {s.priceShareNames.map((nm, i) => (
              <Field key={i} label={nm}>
                <Num value={node.priceShares![i] ?? "0"} decimals={s.unitPriceDecimals} disabled={roPrice} onChange={(v) => setOne((p) => {
                  p.priceShares![i] = v ?? "0";
                  p.unitPrice = sumShares(p.priceShares).toString();
                })} />
              </Field>
            ))}
            <div className={`sum-row ${sharesOk ? "" : "bad"}`}><span>{t("f.sharesSum")}</span><span>{formatNumber(sumShares(node.priceShares), s.unitPriceDecimals, locale)}</span></div>
          </div>
        )}
        <DiscountFields value={disc.mixed ? undefined : node.discount} mixed={disc.mixed} decimals={s.currency.decimals} disabled={roPrice} onChange={(d) => set((p) => void (p.discount = d))} />
        <div className="sums">
          {multi ? (
            <div className="sum-row strong"><span>{t("multi.sumNet", { n: all.length })}</span><span>{formatMoney(sumNet, s.currency, locale)}</span></div>
          ) : (
            <>
              <div className="sum-row"><span>{t("col.total")}</span><span>{node.kind === "contingent" ? t("cell.onlyUnitPrice") : formatMoney(tt?.amount, s.currency, locale)}</span></div>
              {tt && !tt.discount.isZero() && <div className="sum-row"><span>{t("sum.discount")}</span><span>- {formatMoney(tt.discount, s.currency, locale)}</span></div>}
              <div className="sum-row strong"><span>{t("sum.net")}</span><span>{formatMoney(tt?.net, s.currency, locale)}</span></div>
            </>
          )}
        </div>
      </>
    ) },
    { id: "calc", label: t("props.calc"), tip: t("tip.tab.calc"), content: (
      <PositionCalc lv={lv} node={node} all={all} prices={prices} disabled={readOnly || !canEditPrices} update={update} />
    ) },
    { id: "general", label: t("props.general"), tip: t("tip.tab.posGeneral"), content: (
      <>
        <Field label="OZ" title={multi ? t("multi.ozLocked") : undefined}>
          <Text value={multi ? "" : oz} placeholder={multi ? ph : undefined} disabled={ro || multi} onChange={(v) => setOne((p) => void (p.oz = v))} />
        </Field>
        <Field label={t("f.kind")} wide>
          <select value={kind.mixed ? "" : node.kind} disabled={ro} onChange={(e) => {
            if (!e.target.value) return;
            set((p) => {
              p.kind = e.target.value as PositionKind;
              if (p.kind !== "alternative") p.alternativeTo = undefined;
              if (p.kind === "surcharge") p.surchargePercent ??= "0";
            });
          }}>
            {kind.mixed && <option value="">{ph}</option>}
            {KINDS.map((k) => {
              const off = ((k === "base" || k === "alternative") && !formatSupports("alternatives")) || (k === "surcharge" && !formatSupports("surcharge"));
              return <option key={k} value={k} disabled={off && !all.some((x) => x.kind === k)} title={off ? t("fmt.unsupported") : undefined}>{t(`kind.${k}`)}</option>;
            })}
          </select>
        </Field>
        {!multi && node.kind === "alternative" && (
          <Field label={t("f.alternativeTo")} wide>
            <select value={node.alternativeTo ?? ""} disabled={ro} onChange={(e) => setOne((p) => void (p.alternativeTo = e.target.value || undefined))}>
              <option value="">{t("f.none")}</option>
              {bases.map((x) => <option key={x.id} value={x.id}>{x.oz} {x.shortText}</option>)}
            </select>
          </Field>
        )}
        {allSurcharge && (
          <Field label={t("f.surchargePercent")}>
            <Num value={surchargePct.value} placeholder={pl(surchargePct)} decimals={2} disabled={ro} onChange={(v) => set((p) => void (p.surchargePercent = v ?? "0"))} />
          </Field>
        )}
        <Check label={t("f.surcharged")} checked={surcharged.value} mixed={surcharged.mixed} title={formatSupports("surcharge") ? undefined : t("fmt.unsupported")} disabled={ro || all.some((x) => x.kind === "surcharge") || !formatSupports("surcharge")} onChange={(v) => set((p) => void (p.surcharged = v))} />
        <Check label={t("f.freeQuantity")} checked={freeQ.value} mixed={freeQ.mixed} disabled={ro} onChange={(v) => set((p) => void (p.freeQuantity = v))} />
        <Check label={t("f.omitted")} checked={omitted.value} mixed={omitted.mixed} title={formatSupports("omitted") ? undefined : t("fmt.unsupported")} disabled={ro || !formatSupports("omitted")} onChange={(v) => set((p) => void (p.omitted = v))} />
        <Check label={t("f.keepWithPrevious")} checked={keep.value} mixed={keep.mixed} disabled={ro} onChange={(v) => set((p) => void (p.keepWithPrevious = v))} />
      </>
    ) },
    { id: "qty", label: t("props.quantity"), disabled: true, disabledTitle: t("tip.tab.qtyLater"), content: null },
    { id: "note", label: t("props.note"), tip: t("tip.tab.note"), content: (
      <Field label={t("f.note")} wide>
        <Text value={note.value ?? ""} placeholder={pl(note)} disabled={readOnly} multiline onChange={(v) => set((p) => void (p.note = v))} />
      </Field>
    ) },
  ];

  return (
    <div className="props">
      <div className="props-head">{multi ? t("multi.positions", { n: all.length }) : `${t("node.position")} ${node.oz}`}</div>
      <Tabs scope="pos" tabs={tabs} />
    </div>
  );
}

function basisKey(lv: Lv): string {
  const b = lv.quote?.priceBasis;
  if (b?.type === "bidder") return `bidder:${b.bidderId}`;
  if (b?.type === "offer") return `offer:${b.offerId ?? ""}`;
  return "cost";
}

function PositionCalc({ lv, node, all, prices, disabled, update }: { lv: Lv; node: PositionNode; all: PositionNode[]; prices: ClientPrices; disabled: boolean; update: Props["update"] }) {
  const { t, locale } = useI18n();
  const s = lv.settings;
  const multi = all.length > 1;
  const cp = prices.positions.get(node.id);
  const origin = lv.quote?.origins[node.id];
  const money = (v: { toString(): string } | null | undefined, dec: number) => (v === null || v === undefined ? "?" : `${formatNumber(v.toString(), dec, locale)} ${s.currency.symbol}`);
  const targets = all.filter((x) => x.kind !== "surcharge");
  const mk = common(targets, (x) => lv.quote?.nodeMarkups[x.id]);
  const sum = (get: (c: NonNullable<ReturnType<typeof prices.positions.get>>) => { toString(): string } | null | undefined) =>
    all.reduce((a, x) => { const c = prices.positions.get(x.id); const v = c && !c.optional ? get(c) : null; return v ? a.plus(D(v.toString())) : a; }, D(0));
  const priceOpts = { unitPriceDecimals: s.unitPriceDecimals };
  const cep = common(targets, (x) => prices.positions.get(x.id)?.clientUnitPrice?.toString());
  const hasOwn = targets.some((x) => (lv.quote?.nodeMarkups[x.id] ?? "") !== "" || (lv.quote?.fixedClientPrices?.[x.id] ?? "") !== "");
  const qtyZero = D(node.quantity || "0").isZero();
  const anyFixed = targets.some((x) => prices.positions.get(x.id)?.fixed);
  return (
    <>
      <Field label={t("calc.nodeMarkup")} title={t("calc.inheritHint")}>
        <Num value={mk.value} placeholder={mk.mixed ? t("multi.various") : undefined} decimals={2} disabled={disabled || targets.length === 0} onChange={(v) => update((d) => targets.forEach((x) => setNodeMarkup(d, x.id, v)))} />
      </Field>
      <Field label={t("col.clientUnitPrice")} title={t("tip.calc.clientPrice")}>
        <Num value={cep.value} placeholder={cep.mixed ? t("multi.various") : undefined} decimals={s.unitPriceDecimals} disabled={disabled || targets.length === 0}
          title={disabled ? `${t("tip.calc.clientPrice")} ${t("why.noEdit")}` : t("tip.calc.clientPrice")}
          onChange={(v) => update((d) => targets.forEach((x) => (v === undefined ? resetClientPrice(d, x.id) : setClientUnitPrice(d, x.id, v, priceOpts))))} />
      </Field>
      {!multi && (
        <Field label={t("col.clientTotal")} title={t("tip.calc.clientTotal")}>
          <Num value={cp?.clientTotal?.toString()} decimals={s.currency.decimals} disabled={disabled || qtyZero || targets.length === 0}
            title={qtyZero ? `${t("tip.calc.clientTotal")} ${t("why.qtyZero")}` : disabled ? `${t("tip.calc.clientTotal")} ${t("why.noEdit")}` : t("tip.calc.clientTotal")}
            onChange={(v) => update((d) => (v === undefined ? resetClientPrice(d, node.id) : void setClientTotal(d, node.id, v, priceOpts)))} />
        </Field>
      )}
      <div className="field-actions">
        <button disabled={disabled || !hasOwn} title={!hasOwn ? `${t("tip.calc.resetMarkup")} ${t("why.noOwnMarkup")}` : disabled ? `${t("tip.calc.resetMarkup")} ${t("why.noEdit")}` : t("tip.calc.resetMarkup")}
          onClick={() => update((d) => targets.forEach((x) => resetClientPrice(d, x.id)))}>{t("calc.resetMarkup")}</button>
      </div>
      {anyFixed && <p className="hint">{t("calc.fixedHint")}</p>}
      {multi && (
        <div className="sums">
          <div className="sum-row"><span>{t("calc.purchaseNet")}</span><span>{money(sum((c) => c.purchaseTotal), s.currency.decimals)}</span></div>
          <div className="sum-row strong"><span>{t("calc.clientNet")}</span><span>{money(sum((c) => c.clientTotal), s.currency.decimals)}</span></div>
        </div>
      )}
      {!multi && cp && (
        <div className="sums">
          <div className="sum-row"><span>{t("calc.effective")}</span><span>{formatNumber(cp.markupPercent.toString(), 2, locale)} % ({t(`calc.source.${cp.markupSource}`)})</span></div>
          <div className="sum-row"><span>{t("calc.purchaseUnitPrice")}</span><span>{money(cp.purchaseUnitPrice, s.unitPriceDecimals)}</span></div>
          <div className="sum-row strong"><span>{t("col.clientUnitPrice")}</span><span>{money(cp.clientUnitPrice, s.unitPriceDecimals)}</span></div>
          <div className="sum-row"><span>{t("col.clientTotal")}</span><span>{cp.optional ? t("cell.onlyUnitPrice") : money(cp.clientTotal, s.currency.decimals)}</span></div>
        </div>
      )}
      {!multi && origin && (
        <p className="hint">
          {t("calc.origin", { src: origin.source, who: [origin.supplier, origin.offerNo, origin.date].filter(Boolean).join(", ") || "-" })}
          {origin.confidence !== undefined && ` (${Math.round(origin.confidence * 100)} %)`}
        </p>
      )}
    </>
  );
}
