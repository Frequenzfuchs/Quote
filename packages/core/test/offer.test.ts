import { describe, expect, it } from "vitest";
import { addOfferToLv, computeClientPrices, createGroup, createLv, extractSidecar, offerToLvNodes, parseOfferNumber, parseOfferText, positions, renumber } from "../src";

/** German offer, PDF text with page header/footer repeated, wrapped descriptions, totals. */
const DE_STANDBAU = `Messebau Schmidt GmbH
Industriestr. 12 · 80331 München
Tel. 089 123456

An
Cheil Germany GmbH
Am Kronberger Hang 3
65824 Schwalbach

Angebot Nr. AN-2026-0815
Datum: 14.11.2026

Pos.  Bezeichnung                              Menge  Einheit   EP         GP
1     Standbau
1.1   Wandsystem Aluminium, weiß               24     m²       85,50    2.052,00
      beschichtet, inkl. Montage und
      Demontage
1.2   Teppichboden Nadelfilz grau              120    m2        12,40    1.488,00
1.3   Sockelleiste                             48     lfm        6,90      331,20
Messebau Schmidt GmbH · Seite 1 von 2
Bankverbindung: Sparkasse München IBAN DE12 7015 0000 0000 1234 56
Pos.  Bezeichnung                              Menge  Einheit   EP         GP
2     Elektro
2.1   Stromanschluss 3 kW                      1      psch     450,00      450,00
2.2   LED Spot 30 W schwarz,
      Abhängung an Traverse
                                               16     Stk       38,00      608,00
2.3   Optional: Bodentank zusätzlich           2      Stk      120,00      240,00
Messebau Schmidt GmbH · Seite 2 von 2
Bankverbindung: Sparkasse München IBAN DE12 7015 0000 0000 1234 56
                                          Nettosumme             4.929,20
                                          zzgl. 19 % MwSt.         936,55
                                          Gesamtbetrag           5.865,75
Zahlbar innerhalb 14 Tagen ohne Abzug.`;

/** English quotation, English numbers, currency symbols, columns in odd order. */
const EN_QUOTE = `BrightStage Ltd.
Unit 4, Riverside Park, London SE1 7PB

QUOTATION
Quotation No: Q-55312        Date: 02/12/2026
Client: Cheil UK

Item  Description                                   Qty   Unit    Unit Price     Amount
1     LED wall 3x2 m, pitch 2.6 mm, incl.           1     ls      £4,850.00      £4,850.00
      processor and rigging
2     Technician on site                            3     days    £450.00        £1,350.00
3     Transport London - Birmingham                 1     ls      £1,200.00      £1,200.00
4     Content playback laptop                       2     pcs     £95.00         £190.00

Page 1 of 1
                                                     Subtotal      £7,590.00
                                                     VAT 20%       £1,518.00
                                                     Total         £9,108.00`;

/** Broken extraction: numbers on their own line, no units, nested OZ, discount line, header noise. */
const DE_KAPUTT = `Tischlerei Holzwerk KG
Angebot 4711/26 vom 3. Dezember 2026
01        Möbel
01.01     Theke
01.01.10  Empfangstheke 2,40 m, MDF lackiert RAL 9016,
mit integrierter Beleuchtung und abschließbarem
Fach
1,00 Stk 3.250,00 3.250,00
01.01.20  Barhocker Leder schwarz
6 Stk 189,00 1.134,00
01.02     Regale
01.02.10  Produktregal 3 m hoch
4,00 Stk 640,00 2.560,00
01.02.20  Nachlass Regale
1 psch -250,00 -250,00
Zwischensumme 6.694,00
Holzwerk KG - Seite 2
Netto 6.694,00
MwSt 19% 1.271,86
Brutto 7.965,86`;

/** Messy English: missing qty column, total only, mismatched sum. */
const EN_MESSY = `ACME Displays Inc.
Offer #2026-77
Pos. 1 Printed fabric graphics 5x3 m                    1,200.00
Pos. 2 Lightbox frames 2 pcs 350.00 700.00
Pos. 3 Installation 8 h 65.00 520.00
Total net 2,500.00`;

describe("parseOfferNumber", () => {
  it("handles German, English and ambiguous notation", () => {
    expect(parseOfferNumber("1.234,56")!.toString()).toBe("1234.56");
    expect(parseOfferNumber("1,234.56")!.toString()).toBe("1234.56");
    expect(parseOfferNumber("1.234", "de")!.toString()).toBe("1234");
    expect(parseOfferNumber("1.234", "en")!.toString()).toBe("1.234");
    expect(parseOfferNumber("12,5")!.toString()).toBe("12.5");
    expect(parseOfferNumber("-250,00")!.toString()).toBe("-250");
    expect(parseOfferNumber("£4,850.00", "en")!.toString()).toBe("4850");
    expect(parseOfferNumber("abc")).toBeNull();
  });
});

describe("parseOfferText", () => {
  it("German offer with page breaks, wrapped text and totals", () => {
    const r = parseOfferText(DE_STANDBAU);
    expect(r.supplier).toBe("Messebau Schmidt GmbH");
    expect(r.offerNo).toBe("AN-2026-0815");
    expect(r.date).toBe("14.11.2026");
    expect(r.currency).toBeUndefined();
    expect(r.totals).toEqual({ net: "4929.2", vat: "936.55", gross: "5865.75" });
    const items = r.items.filter((x) => !x.isHeading);
    expect(r.items.filter((x) => x.isHeading).map((x) => x.shortText)).toEqual(["Standbau", "Elektro"]);
    expect(items.map((x) => x.oz)).toEqual(["1.1", "1.2", "1.3", "2.1", "2.2", "2.3"]);
    const wand = items[0];
    expect(wand).toMatchObject({ qty: "24", unit: "m²", unitPrice: "85.5", total: "2052" });
    expect(wand.longText).toContain("Demontage");
    expect(wand.longText).not.toContain("Seite");
    expect(items[1].unit).toBe("m²");
    expect(items[2].unit).toBe("lfm");
    const spot = items[4];
    expect(spot).toMatchObject({ qty: "16", unit: "Stk", unitPrice: "38", total: "608" });
    expect(spot.shortText).toBe("LED Spot 30 W schwarz,");
    expect(spot.confidence).toBeGreaterThan(0.8);
    expect(items[5].optional).toBe(true);
    // 4929.20 = all items without the optional one
    expect(r.warnings).not.toContain("offer.sumMismatch");
    expect(items.every((x) => !x.longText?.includes("IBAN"))).toBe(true);
  });

  it("English quotation with currency symbols", () => {
    const r = parseOfferText(EN_QUOTE);
    expect(r.supplier).toBe("BrightStage Ltd.");
    expect(r.offerNo).toBe("Q-55312");
    expect(r.date).toBe("02/12/2026");
    expect(r.currency).toBe("GBP");
    expect(r.items).toHaveLength(4);
    expect(r.items[1]).toMatchObject({ oz: "2", qty: "3", unit: "d", unitPrice: "450", total: "1350" });
    expect(r.items[0].longText).toBe("processor and rigging");
    expect(r.totals).toEqual({ net: "7590", vat: "1518", gross: "9108" });
    expect(r.warnings).toEqual([]);
  });

  it("broken extraction with numbers on separate lines and negative discount", () => {
    const r = parseOfferText(DE_KAPUTT);
    expect(r.supplier).toBe("Tischlerei Holzwerk KG");
    expect(r.offerNo).toBe("4711/26");
    expect(r.date).toBe("3. Dezember 2026");
    const items = r.items.filter((x) => !x.isHeading);
    expect(items.map((x) => x.oz)).toEqual(["01.01.10", "01.01.20", "01.02.10", "01.02.20"]);
    expect(items[0]).toMatchObject({ qty: "1", unit: "Stk", unitPrice: "3250", total: "3250" });
    expect(items[0].shortText).toBe("Empfangstheke 2,40 m, MDF lackiert RAL 9016,");
    expect(items[0].longText).toContain("abschließbarem\nFach");
    expect(items[3]).toMatchObject({ qty: "1", unit: "psch", unitPrice: "-250", total: "-250" });
    expect(r.items.filter((x) => x.isHeading).map((x) => x.oz)).toEqual(["01", "01.01", "01.02"]);
    expect(r.totals.net).toBe("6694");
    expect(r.totals.gross).toBe("7965.86");
    expect(r.warnings).toEqual([]);
  });

  it("messy offer: flags missing data and sum mismatch", () => {
    const r = parseOfferText(EN_MESSY);
    expect(r.supplier).toBe("ACME Displays Inc.");
    expect(r.offerNo).toBe("2026-77");
    expect(r.items).toHaveLength(3);
    expect(r.items[0]).toMatchObject({ shortText: "Printed fabric graphics 5x3 m", total: "1200" });
    expect(r.items[0].confidence).toBeLessThan(1);
    expect(r.items[0].warnings.length).toBeGreaterThan(0);
    expect(r.items[1]).toMatchObject({ qty: "2", unit: "pcs", unitPrice: "350", total: "700" });
    expect(r.items[2]).toMatchObject({ qty: "8", unit: "h", unitPrice: "65", total: "520" });
    expect(r.totals.net).toBe("2500");
    expect(r.warnings).toContain("offer.sumMismatch");
    expect(r.items.every((x) => x.sourceLines[0] <= x.sourceLines[1])).toBe(true);
  });
});

describe("offer to LV", () => {
  it("builds groups (no positions on top level) and origins", () => {
    const r = parseOfferText(DE_STANDBAU);
    const flat = offerToLvNodes(r);
    expect(flat.nodes).toHaveLength(1);
    expect(flat.nodes[0].title).toBe("Angebot Messebau Schmidt GmbH AN-2026-0815");
    expect(flat.nodes[0].children.every((c) => c.type === "position")).toBe(true);
    const deep = offerToLvNodes(r, { maxDepth: 2 });
    expect(deep.nodes[0].children.map((c) => c.type === "group" && c.title)).toEqual(["Standbau", "Elektro"]);
    expect(Object.keys(deep.origins)).toHaveLength(6);
  });

  it("adds an offer into an LV, records the sidecar data and prices it with markup", () => {
    const lv = createLv();
    lv.settings.ozMask.levels = [{ name: "A", digits: 2, step: 1 }, { name: "B", digits: 2, step: 1 }];
    const g = createGroup("Bestand");
    lv.nodes.push(g);
    renumber(lv);
    addOfferToLv(lv, parseOfferText(DE_KAPUTT), { source: "pdf", file: "holzwerk.pdf" });
    expect(lv.nodes).toHaveLength(2);
    const ps = positions(lv);
    expect(ps.map((p) => p.oz)).toEqual(["02.01.0010", "02.01.0020", "02.02.0010", "02.02.0020"]);
    expect(lv.wonga!.offers[0]).toMatchObject({ supplier: "Tischlerei Holzwerk KG", offerNo: "4711/26", file: "holzwerk.pdf" });
    lv.wonga!.markup = "15";
    const cp = computeClientPrices(lv, { basis: { type: "offer" } });
    expect(cp.purchaseNet.toString()).toBe("6694");
    expect(cp.clientNet.toNumber()).toBeCloseTo(6694 * 1.15, 1);
    const sc = extractSidecar(lv);
    expect(sc.nodes!.filter((n) => n.origin?.supplier === "Tischlerei Holzwerk KG")).toHaveLength(4);
  });

  it("keeps the OZ of existing groups when an offer is added", () => {
    const lv = createLv();
    lv.settings.ozMask.levels = [{ name: "A", digits: 2, step: 1 }, { name: "B", digits: 2, step: 1 }];
    const a = createGroup("A");
    const b = createGroup("B");
    a.oz = "01";
    b.oz = "05";
    lv.nodes.push(a, b);
    const g = addOfferToLv(lv, parseOfferText(DE_KAPUTT));
    expect(a.oz).toBe("01");
    expect(b.oz).toBe("05");
    expect(g.oz).toBe("06");
  });
});
