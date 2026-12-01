import { describe, expect, it } from "vitest";
import {
  bidderSource, bulkEdit, checkLv, compute, convertLv, createGroup, createLv, createPosition, exportLvToExcel,
  importLvFromExcel, insertNode, jsonCodec, maskToString, moveNodes, parseDecimalInput, partialImportFromExcel,
  positions, readLv, renumber, sampleLv, splitShares, StructureError,
} from "../src";

describe("OZ", () => {
  it("formats mask and renumbers", () => {
    const lv = sampleLv();
    expect(maskToString(lv.settings.ozMask)).toBe("1122PPPP");
    expect(positions(lv).map((p) => p.oz)).toEqual([
      "01.01.0010", "01.01.0020", "01.01.0030", "02.01.0010", "02.01.0020", "02.01.0030", "02.01.0040",
    ]);
    renumber(lv, { continuous: true });
    expect(positions(lv).map((p) => p.oz).slice(3, 5)).toEqual(["02.01.0040", "02.01.0050"]);
  });
});

describe("calc", () => {
  it("computes sample totals with contingent, alternative and surcharge rules", () => {
    const lv = sampleLv();
    const t = compute(lv);
    expect(t.net.toFixed(2)).toBe("102576.50");
    expect(t.vat.toFixed(2)).toBe("19489.54");
    expect(t.gross.toFixed(2)).toBe("122066.04");
    const [, , contingent, , alt, , sur] = positions(lv);
    expect(t.nodes.get(contingent.id)!.amount).toBeNull();
    expect(t.nodes.get(alt.id)!.summed).toBe(false);
    expect(t.nodes.get(sur.id)!.amount!.toFixed(2)).toBe("1906.50");
  });
  it("applies discounts on position, group and LV and per-LV vat", () => {
    const lv = sampleLv();
    lv.settings.vatRate = "7";
    lv.discount = { percent: "10" };
    const t = compute(lv);
    expect(t.discount.toFixed(2)).toBe("10257.65");
    expect(t.net.toFixed(2)).toBe("92318.85");
    expect(t.vat.toFixed(2)).toBe("6462.32");
  });
  it("computes bidder totals and counts missing prices", () => {
    const lv = sampleLv();
    const ps = positions(lv);
    lv.bidders.push({ id: "b1", name: "Bieter A", prices: { [ps[0].id]: { unitPrice: "5" } }, discounts: {} });
    const t = compute(lv, bidderSource(lv, lv.bidders[0]));
    expect(t.net.toFixed(2)).toBe("2250.00");
    expect(t.missingCount).toBe(4);
  });
});

describe("structure", () => {
  it("forbids groups next to positions and too deep groups", () => {
    const lv = sampleLv();
    const pos = positions(lv)[0];
    expect(() => insertNode(lv, createGroup("x"), pos.id, "after")).toThrow(StructureError);
    const lv2 = createLv();
    const g = createGroup("A");
    insertNode(lv2, g, null);
    expect(() => insertNode(lv2, createPosition(), null)).toThrow(StructureError);
    // AVAPLAN allows positions in a group without sub groups, also above the deepest level.
    expect(() => insertNode(lv2, createPosition(), g.id, "inside")).not.toThrow();
    expect(() => insertNode(lv2, createGroup("x"), g.id, "inside")).toThrow(StructureError);
  });
  it("moves positions between groups", () => {
    const lv = sampleLv();
    const ps = positions(lv);
    moveNodes(lv, [ps[0].id], ps[3].id, "after");
    expect(positions(lv)[3].id).toBe(ps[0].id);
  });
});

describe("currency", () => {
  it("converts an LV with a free rate", () => {
    const lv = sampleLv();
    const krw = convertLv(lv, { code: "KRW", symbol: "₩", decimals: 0 }, "1450.5");
    expect(positions(krw)[0].unitPrice).toBe("6962");
    expect(krw.settings.currency.code).toBe("KRW");
    expect(positions(lv)[0].unitPrice).toBe("4.80");
  });
});

describe("io", () => {
  it("round-trips JSON codec", () => {
    const lv = sampleLv();
    const back = readLv(jsonCodec.write(lv) as string);
    expect(compute(back).net.toFixed(2)).toBe("102576.50");
  });
  it("round-trips Excel with outline", () => {
    const lv = sampleLv();
    const bytes = exportLvToExcel(lv, { format: "xlsx", includeLongText: true, includeFormulas: false });
    const back = importLvFromExcel(bytes);
    expect(positions(back).length).toBe(7);
    expect(positions(back)[1].unitPrice).toBe("18.5");
    expect(positions(back).map((p) => p.oz)).toEqual(positions(lv).map((p) => p.oz));
  });
  it("partial import by OZ", () => {
    const lv = sampleLv();
    const src = structuredClone(lv);
    positions(src)[0].quantity = "999";
    const bytes = exportLvToExcel(src, { format: "xlsx", includeLongText: false, includeFormulas: true });
    const r = partialImportFromExcel(lv, bytes, ["quantity"]);
    expect(r.updated).toBe(7);
    expect(positions(lv)[0].quantity).toBe("999");
  });
});

describe("misc", () => {
  it("parses German and English numbers", () => {
    expect(parseDecimalInput("1.234,56")).toBe("1234.56");
    expect(parseDecimalInput("1,234.56")).toBe("1234.56");
    expect(parseDecimalInput("12,5")).toBe("12.5");
    expect(parseDecimalInput("abc")).toBeNull();
  });
  it("checks the LV and finds problems", () => {
    const lv = sampleLv();
    expect(checkLv(lv).issues.filter((i) => i.severity === "error")).toEqual([]);
    positions(lv)[0].shortText = "";
    expect(checkLv(lv).issues.some((i) => i.code === "check.emptyShortText")).toBe(true);
  });
  it("bulk edits and splits shares", () => {
    const lv = sampleLv();
    bulkEdit(lv, "all", { unitPriceSurchargePercent: "10" });
    expect(positions(lv)[0].unitPrice).toBe("5.28");
    expect(splitShares("10", ["1", "1", "1"], 2)).toEqual(["3.33", "3.33", "3.34"]);
  });
});
