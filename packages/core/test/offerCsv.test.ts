import { describe, expect, it } from "vitest";
import { addOfferCsvToLv, buildOfferPrompt, createLv, OFFER_CSV_HEADER, OFFER_CSV_SPEC, parseCsvNumber, parseOfferCsv, positions, setLogSink, type LogEntry } from "../src";

const GOOD = `\`\`\`csv
${OFFER_CSV_HEADER}
META;format;quote-offer-csv v1;;;;;;
META;supplier;Muster Messebau GmbH;;;;;;
META;offer_no;A-118;;;;;;
META;date;2026-12-02;;;;;;
META;currency;EUR;;;;;;
META;net;3150.00;;;;;;
META;vat_rate;19;;;;;;
META;vat;598.50;;;;;;
META;gross;3748.50;;;;;;
GROUP;1;Bühne;;;;;;
ITEM;1.1;Bühnenpodest;"Podest 4 x 2 m;
Höhe 40 cm, ""Eiche""";1;Stk;1800.00;1800.00;
OPTIONAL;1.2;Teppich nach Wahl;;8;m2;;;
SUBTOTAL;1;Summe Bühne;;;;;1800.00;
GROUP;2;Licht;;;;;;
ITEM;2.1;LED Spot;;6;Stk;225.00;1350.00;
SUBTOTAL;2;Summe Licht;;;;;1350.00;
TOTAL;;Summe netto;;;;;3150.00;
\`\`\``;

const BAD = `Hier ist die CSV:
type,oz,short_text,long_text,qty,unit,unit_price,total,note
META,net,"3.200,00",,,,,,
META,vat_rate,19,,,,,,
META,vat,600.00,,,,,,
META,gross,3800.00,,,,,,
GROUP,A,Bau,,,,,,
ITEM,A1,Wand,,3,Stk,"100,50",300.00,
ITEM,A2,Tür,,1,Stk,,,
OPTIONAL,A3,Fenster,,2,Stk,50,100,
SUBTOTAL,A,Summe Bau,,,,,350.00,
TOTAL,,Netto,,,,,350.00,
CHECK,A1,,,,,,301.50,3 x 100.50 = 301.50
FOO,x,y,,,,,,
`;

describe("quote-offer-csv v1", () => {
  it("builds a prompt that starts with the fixed sentence and contains format, rules and cross-check", () => {
    for (const lang of ["de", "en"] as const) {
      const p = buildOfferPrompt(lang);
      expect(p.startsWith("Bitte überführe das beigefügte Zulieferer Angebot in unser Textformat.")).toBe(true);
      expect(p).toContain(OFFER_CSV_HEADER);
      expect(p).toContain("CHECK");
      expect(p).toContain("OPTIONAL");
      expect(p).not.toMatch(/[\u2013\u2014]/);
    }
    expect(OFFER_CSV_SPEC).not.toMatch(/[\u2013\u2014]/);
    expect(buildOfferPrompt("de")).toMatch(/Erfinde keine Werte/);
  });

  it("parses a correct offer with fences, quotes, line breaks and optional items", () => {
    const r = parseOfferCsv(GOOD);
    expect(r.issues).toEqual([]);
    expect(r.version).toBe(1);
    expect(r.meta).toMatchObject({ supplier: "Muster Messebau GmbH", offerNo: "A-118", currency: "EUR", net: "3150", vat: "598.5", gross: "3748.5" });
    expect(r.items).toHaveLength(3);
    expect(r.items[0].longText).toBe('Podest 4 x 2 m;\nHöhe 40 cm, "Eiche"');
    expect(r.items[1]).toMatchObject({ optional: true, unitPrice: undefined, line: 14 });
    expect(r.groups.map((g) => [g.title, g.computed, g.subtotal])).toEqual([["Bühne", "1800", "1800"], ["Licht", "1350", "1350"]]);
    expect(r.computedNet).toBe("3150");
  });

  it("reports every deviation as its own issue, with comma separator and decimal commas", () => {
    const r = parseOfferCsv(BAD);
    expect(r.delimiter).toBe(",");
    const ids = r.issues.map((i) => i.id);
    expect(ids).not.toContain("gross:0");
    expect(ids).toEqual(expect.arrayContaining(["lineTotal:7", "missingPrice:8", "subtotal:10", "total:11", "net:0", "vat:0", "aiCheck:12", "parse:13"]));
    expect(r.issues.find((i) => i.id === "lineTotal:7")).toMatchObject({ expected: "301.5", actual: "300" });
    // Optional item is never summed.
    expect(r.computedNet).toBe("300");
    expect(r.checks[0]).toMatchObject({ oz: "A1", value: "301.5" });
  });

  it("drops excluded lines from sums", () => {
    const r = parseOfferCsv(BAD, { excludedLines: [7] });
    expect(r.issues.some((i) => i.id === "lineTotal:7")).toBe(false);
    expect(r.computedNet).toBe("0");
  });

  it("parses tolerant numbers", () => {
    expect(parseCsvNumber("1.234,50")?.toString()).toBe("1234.5");
    expect(parseCsvNumber("1,234.50")?.toString()).toBe("1234.5");
    expect(parseCsvNumber("€ 12,5")?.toString()).toBe("12.5");
    expect(parseCsvNumber("12 EUR")?.toString()).toBe("12");
    expect(parseCsvNumber("abc")).toBeNull();
  });

  it("logs unreadable numbers through the log sink", () => {
    const seen: LogEntry[] = [];
    const prev = setLogSink((e) => seen.push(e));
    try {
      parseOfferCsv(`${OFFER_CSV_HEADER}\nITEM;1;X;;zwei;Stk;5;10;`, { file: "a.csv" });
    } finally {
      setLogSink(prev);
    }
    expect(seen.find((e) => e.area === "offer-csv" && e.context?.line === 2)).toBeTruthy();
  });

  it("adds the offer to an LV with groups, optional items as Bedarfspositionen and origins", () => {
    const lv = createLv();
    lv.settings.ozMask.levels = [{ name: "A", digits: 2, step: 1 }, { name: "B", digits: 2, step: 1 }];
    const r = parseOfferCsv(GOOD);
    const g = addOfferCsvToLv(lv, r, { excludedLines: [] });
    expect(g.children.map((c) => (c.type === "group" ? c.title : ""))).toEqual(["Bühne", "Licht"]);
    const ps = positions(lv);
    expect(ps.map((p) => [p.shortText, p.unitPrice, p.kind])).toEqual([["Bühnenpodest", "1800", "normal"], ["Teppich nach Wahl", "0", "contingent"], ["LED Spot", "225", "normal"]]);
    expect(lv.quote!.origins[ps[0].id]).toMatchObject({ source: "ai-csv", supplier: "Muster Messebau GmbH" });
    expect(lv.quote!.offers[0].net).toBe("3150");
  });
});
