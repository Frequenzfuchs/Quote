import type { GroupNode, Lv, LvSettings, PositionNode, TextKind, TextNode } from "./model";

let counter = 0;
export function newId(): string {
  counter = (counter + 1) % 1_000_000;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${Date.now().toString(36)}${counter.toString(36)}${rnd}`;
}

export function defaultSettings(): LvSettings {
  return {
    currency: { code: "EUR", symbol: "€", decimals: 2 },
    vatRate: "19",
    ozMask: {
      levels: [
        { name: "Abschnitt", digits: 2, step: 1 },
        { name: "Titel", digits: 2, step: 1 },
      ],
      positionDigits: 4,
      positionStep: 10,
    },
    priceShareNames: ["Material", "Lohn"],
    din276Edition: "2018",
    printLanguage: "de",
    unitPriceDecimals: 2,
    quantityDecimals: 3,
  };
}

export function createLv(partial?: Partial<Pick<Lv, "meta" | "settings">>): Lv {
  const now = new Date().toISOString();
  return {
    format: "ava-desk-lv",
    formatVersion: 1,
    id: newId(),
    meta: {
      projectName: "",
      lvName: "",
      lvNumber: "",
      awardType: "",
      client: "",
      author: "",
      remark: "",
      vobc: "",
      ...partial?.meta,
    },
    settings: { ...defaultSettings(), ...partial?.settings },
    nodes: [],
    bidders: [],
    variables: {},
    createdAt: now,
    modifiedAt: now,
  };
}

export function createGroup(title = ""): GroupNode {
  return { type: "group", id: newId(), oz: "", title, children: [], bookmark: false };
}

export function createPosition(init?: Partial<PositionNode>): PositionNode {
  return {
    type: "position",
    id: newId(),
    oz: "",
    kind: "normal",
    shortText: "",
    longText: "",
    quantity: "0",
    unit: "",
    unitPrice: "0",
    priceShares: null,
    costGroup: "",
    note: "",
    bookmark: false,
    surcharged: false,
    freeQuantity: false,
    omitted: false,
    ...init,
  };
}

export function createText(textKind: TextKind, title = ""): TextNode {
  return { type: "text", id: newId(), textKind, title, longText: "", bookmark: false };
}
