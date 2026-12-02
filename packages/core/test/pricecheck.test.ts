import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  addBidder, aslvToXmlText, bidderPricesFromOfferCsv, bidderPricesToCost, copyBidder, createGroup, createLv, createPosition, exportPriceComparisonXlsx,
  parseOfferCsv, positions, priceCheck, priceComparison, readAslv, removeBidder, renameBidder, renumber, setBidderPrice, writeAslv, writeAslvXml, type Lv,
} from "../src";

function lv3(): Lv {
  const lv = createLv();
  lv.settings.ozMask.levels = [{ name: "Titel", digits: 2, step: 1 }];
  const g = createGroup("Bau");
  g.children.push(createPosition({ shortText: "Wand", quantity: "10", unit: "m2", unitPrice: "100" }));
  g.children.push(createPosition({ shortText: "Boden", quantity: "5", unit: "m2", unitPrice: "50" }));
  g.children.push(createPosition({ shortText: "Bedarf", quantity: "2", unit: "Stk", unitPrice: "30", kind: "contingent" }));
  const g2 = createGroup("Licht");
  g2.children.push(createPosition({ shortText: "Spot", quantity: "4", unit: "Stk", unitPrice: "200" }));
  lv.nodes = [g, g2];
  renumber(lv);
  const [wand, boden, bedarf, spot] = positions(lv);
  const a = addBidder(lv, "Alpha");
  const b = addBidder(lv, "Beta");
  setBidderPrice(lv, a.id, wand.id, { unitPrice: "90" });
  setBidderPrice(lv, a.id, boden.id, { unitPrice: "70" });
  setBidderPrice(lv, a.id, bedarf.id, { unitPrice: "25" });
  setBidderPrice(lv, a.id, spot.id, { unitPrice: "210" });
  setBidderPrice(lv, b.id, wand.id, { unitPrice: "110" });
  setBidderPrice(lv, b.id, boden.id, { unitPrice: "40" });
  // Beta did not price the spot.
  return lv;
}

describe("priceComparison", () => {
  it("computes statistics, flags, sums, rank and the ideal bidder", () => {
    const lv = lv3();
    const [wand, boden, bedarf, spot] = positions(lv);
    const pc = priceComparison(lv);
    const pw = pc.positions.find((p) => p.id === wand.id)!;
    expect(pw).toMatchObject({ min: "90", max: "110", mean: "100", median: "100" });
    expect(pw.cheapestBidderId).toBe(lv.bidders[0].id);
    expect(pw.bidders[0]).toMatchObject({ isMin: true, devCostPct: -10, devMeanPct: -10, flagged: false, total: "900" });
    const pb = pc.positions.find((p) => p.id === boden.id)!;
    expect(pb.bidders[0]).toMatchObject({ devCostPct: 40, flagged: true, isMax: true });
    expect(pb.bidders[1]).toMatchObject({ devCostPct: -20, flagged: true });
    expect(pc.positions.find((p) => p.id === bedarf.id)!.summed).toBe(false);
    expect(pc.positions.find((p) => p.id === spot.id)!.missingBidderIds).toEqual([lv.bidders[1].id]);
    // Alpha: 900 + 350 + 840 = 2090 (Bedarf not summed). Beta: 1100 + 200 = 1300.
    expect(pc.totals.map((t) => [t.name, t.net, t.rank])).toEqual([["Alpha", "2090", 2], ["Beta", "1300", 1]]);
    expect(pc.totals[1].missingCount).toBe(1);
    // Ideal: 900 + 200 + 840 = 1940.
    expect(pc.bestCombination).toBe("1940");
    expect(pc.groups[0]).toMatchObject({ cost: "1250", best: "1100" });
    expect(pc.cost.net).toBe("2050");
  });

  it("uses an adjustable threshold", () => {
    const lv = lv3();
    const pb = priceComparison(lv, { threshold: 50 }).positions[1];
    expect(pb.flagged).toBe(false);
  });
});

describe("priceCheck", () => {
  it("finds missing prices, outliers, quantity and arithmetic errors", () => {
    const lv = lv3();
    const [wand, , , spot] = positions(lv);
    const beta = lv.bidders[1];
    setBidderPrice(lv, beta.id, wand.id, { quantity: "12", total: "1300" });
    const r = priceCheck(lv, beta.id, { declared: { net: "1500" } });
    const kinds = r.issues.map((i) => `${i.kind}:${i.oz ?? ""}`);
    expect(kinds).toContain(`missingPrice:${spot.oz}`);
    expect(kinds).toContain(`quantity:${wand.oz}`);
    expect(kinds).toContain(`calc:${wand.oz}`);
    expect(kinds).toContain("sum:");
    expect(r.issues.find((i) => i.kind === "calc")).toMatchObject({ expected: "1320", actual: "1300", severity: "error" });
    expect(r.counts.error).toBeGreaterThan(0);
  });
});

describe("bidder management", () => {
  it("adds, renames, copies, removes and takes prices to the cost estimate", () => {
    const lv = lv3();
    renameBidder(lv, lv.bidders[0].id, "Alpha GmbH");
    const c = copyBidder(lv, lv.bidders[0].id);
    expect(c.name).toBe("Alpha GmbH (Kopie)");
    expect(Object.keys(c.prices)).toHaveLength(4);
    expect(removeBidder(lv, c.id)).toBe(true);
    expect(bidderPricesToCost(lv, "ideal")).toBe(4);
    expect(positions(lv)[1].unitPrice).toBe("40");
  });

  it("takes bidder prices from an offer CSV by OZ and by text", () => {
    const lv = lv3();
    const [wand, boden] = positions(lv);
    const csv = parseOfferCsv(`type;oz;short_text;long_text;qty;unit;unit_price;total;note\nITEM;${wand.oz};x;;10;m2;95;950;\nITEM;;Boden;;5;m2;45;225;\nITEM;9.9;Unbekannt;;1;Stk;1;1;`);
    const m = bidderPricesFromOfferCsv(lv, csv);
    expect(m.prices[wand.id]).toMatchObject({ unitPrice: "95", total: "950" });
    expect(m.matchedBy[boden.id]).toBe("text");
    expect(m.unmatchedLines).toEqual([4]);
  });
});

describe("aslv bidders", () => {
  it("writes new bidders into BieterList and the positions and reads them back", () => {
    const lv = lv3();
    const xml = writeAslvXml(lv);
    expect(xml).toMatch(/<Bieter [^>]*BieterID="1"[^>]*>\s*<ParameterList>\s*<Parameter Name="Name" Value="Alpha"\/>/);
    expect(xml).toContain('<Parameter Name="Name1" Value="Beta"/>');
    const back = readAslv(writeAslv(lv));
    expect(back.bidders.map((b) => b.name)).toEqual(["Alpha", "Beta"]);
    const pc = priceComparison(back);
    expect(pc.totals.map((t) => t.net)).toEqual(["2090", "1300"]);
    // Point level: ME, EP, GBoA, GB for bidder 1.
    expect(xml).toMatch(/BieterID="1"[^>]*>\s*<ParameterList>\s*<Parameter Name="ME" Value="10"\/>\s*<Parameter Name="EP" Value="90"\/>\s*<Parameter Name="GBoA" Value="900"\/>\s*<Parameter Name="GB" Value="900"\/>/);
    // Removing a bidder removes it everywhere.
    removeBidder(back, back.bidders[1].id);
    expect(writeAslvXml(back)).not.toContain('BieterID="2"');
  });

  const fx = join(__dirname, "fixtures", "bec", "T_L.aslv");
  it.skipIf(!existsSync(fx))("adds a bidder to a real AVAPLAN file without touching other data", () => {
    const bytes = new Uint8Array(readFileSync(fx));
    const lv = readAslv(bytes);
    const before = aslvToXmlText(bytes);
    const b = addBidder(lv, "Testbieter");
    for (const p of positions(lv)) setBidderPrice(lv, b.id, p.id, { unitPrice: p.unitPrice });
    const xml = writeAslvXml(lv);
    expect(xml).toContain('KGRTyp" Value="din276-08"');
    const back = readAslv(xml);
    const pc = priceComparison(back);
    expect(pc.totals[0].net).toBe(pc.cost.net);
    expect(xml.length).toBeGreaterThan(before.length);
  });
});

describe("exportPriceComparisonXlsx", () => {
  it("writes bidder column groups, sums and rank", async () => {
    const lv = lv3();
    const bytes = await exportPriceComparisonXlsx(lv);
    const wb = XLSX.read(bytes);
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" });
    expect(rows[2]).toEqual(expect.arrayContaining(["Kostenansatz", "Beta", "Alpha", "Idealbieter", "Mittlerer Bieter"]));
    // Cheapest bidder (Beta, rank 1) left of Alpha.
    expect(rows[2].indexOf("Beta")).toBeLessThan(rows[2].indexOf("Alpha"));
    const rank = rows.find((r) => r[1] === "Rang")!;
    expect(rank.filter((x) => x !== "" && x !== "Rang")).toEqual([1, 2]);
  });
});
