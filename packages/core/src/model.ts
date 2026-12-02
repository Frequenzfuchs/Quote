/**
 * Domain model for a Leistungsverzeichnis (LV, bill of quantities).
 * All money values and quantities are decimal strings ("1234.56") to avoid
 * floating point errors. Calculation happens in calc.ts with decimal.js.
 * All prices are NET. Gross values exist only in output (totals, print).
 */

import type { XDoc, XNode } from "./legacy/xml";

export type Id = string;
export type Dec = string;

export interface Discount {
  /** Nachlass in percent, e.g. "3" = 3 %. Takes precedence over absolute. */
  percent?: Dec;
  /** Nachlass as absolute net amount in LV currency. */
  absolute?: Dec;
}

export interface Currency {
  /** ISO code, e.g. "EUR", "KRW", "USD". Free text allowed. */
  code: string;
  /** Symbol for output, e.g. "€", "₩", "$". */
  symbol: string;
  /** Decimals for amounts (EUR 2, KRW 0). */
  decimals: number;
}

/** Display or print in another currency without changing stored prices. */
export interface DisplayCurrency extends Currency {
  /** 1 unit of LV currency = rate units of display currency. */
  rate: Dec;
}

export interface OzLevel {
  /** Name of the outline level, e.g. "Abschnitt", "Titel". */
  name: string;
  digits: number;
  step: number;
}

export interface OzMask {
  /** 0 to 4 outline levels. */
  levels: OzLevel[];
  positionDigits: number;
  positionStep: number;
}

export interface LvSettings {
  currency: Currency;
  displayCurrency?: DisplayCurrency;
  /** VAT rate in percent, freely chosen per LV, e.g. "19", "7", "10", "0". */
  vatRate: Dec;
  ozMask: OzMask;
  /** Names of unit price shares, e.g. ["Material", "Lohn"]. GAEB 90 allows max 4. */
  priceShareNames: string[];
  /** Language code for print and PDF output, e.g. "de", "en", "ko". */
  printLanguage: string;
  /** Decimals for unit prices (EP). */
  unitPriceDecimals: number;
  /** Decimals for quantities. */
  quantityDecimals: number;
}

export interface LvMeta {
  projectName: string;
  lvName: string;
  lvNumber: string;
  awardType: string;
  client: string;
  author: string;
  remark: string;
  vobc: string;
  openingDate?: string;
  openingTime?: string;
  openingPlace?: string;
  bindingPeriodEnd?: string;
  executionStart?: string;
  executionEnd?: string;
  /** Projektbezeichnung (longer project description, AVAPLAN LVPrBez). */
  projectDescription?: string;
  coverTitle?: string;
  coverSubtitle?: string;
}

export type PositionKind =
  | "normal"
  /** Bedarfsposition ohne Gesamtbetrag (nur EP). */
  | "contingent"
  /** Bedarfsposition mit Gesamtbetrag (summed). */
  | "contingentWithTotal"
  /** Grundposition, has one or more alternatives below. */
  | "base"
  /** Alternativ-/Wahlposition, refers to a base position. Not summed. */
  | "alternative"
  /** Zuschlagsposition: percent on surcharged positions above. */
  | "surcharge";

export interface PositionNode {
  type: "position";
  id: Id;
  oz: string;
  kind: PositionKind;
  shortText: string;
  /** Long text as restricted HTML (p, br, b, i, u, img, span.bt for Bietertextergänzung). */
  longText: string;
  quantity: Dec;
  unit: string;
  unitPrice: Dec;
  /** Price shares per priceShareNames, null = no breakdown. Sum must equal unitPrice. */
  priceShares: Dec[] | null;
  discount?: Discount;
  note: string;
  bookmark: boolean;
  /** Bezuschlagte Position: included in the base of following surcharge positions. */
  surcharged: boolean;
  /** Zuschlag in percent for kind "surcharge". */
  surchargePercent?: Dec;
  /** Freie Menge: bidder enters the quantity. */
  freeQuantity: boolean;
  /** Position entfällt: shown struck through, not summed. */
  omitted: boolean;
  /** For "alternative": id of the base position. */
  alternativeTo?: Id;
  /** Wiederholungsposition: id of the reference position. */
  repeatOf?: Id;
  /** Bezugsposition auf Ausführungsbeschreibung: id of the text node. */
  executionRef?: Id;
  /** Keep on same page as previous position in print. */
  keepWithPrevious?: boolean;
  /** Original AVAPLAN element (without children), kept for lossless saving. */
  legacy?: XNode;
}

export type TextKind = "hint" | "execution" | "preamble";

export interface TextNode {
  type: "text";
  id: Id;
  textKind: TextKind;
  title: string;
  longText: string;
  /** Running number for execution descriptions (Ausführungsbeschreibung 1, 2, ...). */
  number?: number;
  bookmark: boolean;
  legacy?: XNode;
}

export interface GroupNode {
  type: "group";
  id: Id;
  oz: string;
  title: string;
  discount?: Discount;
  children: LvNode[];
  bookmark: boolean;
  legacy?: XNode;
}

export type LvNode = GroupNode | PositionNode | TextNode;

/** Price entries of one bidder (Preisprüfung). Filled in module 2. */
export interface BidderPrice {
  unitPrice?: Dec;
  quantity?: Dec;
  priceShares?: Dec[];
  /**
   * Gesamtbetrag as stated in the offer, only for the Rechenprüfung (priceCheck).
   * Not written to the .aslv (AVAPLAN stores its own computed GB).
   */
  total?: Dec;
  /** Answers to Bietertextergänzungen, key = bt id inside long text. */
  bidderTexts?: Record<string, string>;
}

export interface Bidder {
  id: Id;
  name: string;
  prices: Record<Id, BidderPrice>;
  /** Discounts per group/position id; key "lv" for the whole LV. */
  discounts: Record<Id, Discount>;
  skontoPercent?: Dec;
  /** BieterID in the AVAPLAN file. */
  legacyId?: string;
}

export interface Lv {
  format: "quote-lv";
  formatVersion: 1;
  id: Id;
  meta: LvMeta;
  settings: LvSettings;
  discount?: Discount;
  skontoPercent?: Dec;
  /** Top level nodes: preamble texts first, then groups (or positions if no levels). */
  nodes: LvNode[];
  bidders: Bidder[];
  /** LV variables for quantity take-off (#name). Module 5. */
  variables: Record<string, Dec>;
  createdAt: string;
  modifiedAt: string;
  /** Original AVAPLAN document (item list emptied) for lossless saving as .aslv. */
  legacy?: { doc: XDoc };
  /**
   * Data the .aslv format cannot store (markups, offer origins, budget settings).
   * Never written into the .aslv; saved in the sidecar file "X.aslv_quote" (see sidecar.ts).
   */
  quote?: LvExtras;
}

/* ============================================================ Quote extras */

/** Purchase price basis for client prices. */
export type PriceBasis =
  | { type: "cost" }
  | { type: "bidder"; bidderId: Id }
  /** Unit prices of an imported offer (ImportOrigin.unitPrice). */
  | { type: "offer"; offerId?: Id };

/** Where an imported position came from. */
export interface ImportOrigin {
  /** "pdf", "text", "excel", "gaeb" or free text. */
  source: string;
  /** File name of the offer, if known. */
  file?: string;
  supplier?: string;
  offerNo?: string;
  date?: string;
  /** Id of the offer in LvExtras.offers. */
  offerId?: Id;
  /** Net unit price from the offer (purchase price). */
  unitPrice?: Dec;
  /** Parser confidence 0..1. */
  confidence?: number;
}

export interface OfferRef {
  id: Id;
  supplier?: string;
  offerNo?: string;
  date?: string;
  source?: string;
  file?: string;
  currency?: string;
  net?: Dec;
}

export interface BudgetSettings {
  /** "Not included:" list of the international layout. */
  notIncluded?: string[];
  /** Remark column per node id. */
  remarks?: Record<Id, string>;
  layout?: "international" | "local";
  language?: "en" | "de";
}

export interface LvExtras {
  /** Markup in percent for the whole LV; overrides the project default. */
  markup?: Dec;
  /** Markup overrides per group or position id. Nearest one wins. */
  nodeMarkups: Record<Id, Dec>;
  /**
   * Fixed client unit price per position, for positions without purchase price
   * (EP Einkauf 0 or empty), where no markup can be computed. Wins over markups.
   */
  fixedClientPrices?: Record<Id, Dec>;
  priceBasis?: PriceBasis;
  origins: Record<Id, ImportOrigin>;
  offers: OfferRef[];
  budget: BudgetSettings;
  /** Sidecar node entries that matched no node; kept so a later save does not lose them. */
  orphans: unknown[];
  /** Unknown top-level sidecar keys, kept verbatim. */
  extra: Record<string, unknown>;
}
