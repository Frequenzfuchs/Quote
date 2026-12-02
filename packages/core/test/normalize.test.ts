import { describe, expect, it } from "vitest";
import { aslvCompatIssues, createGroup, createLv, createPosition, createText, formatSupports, insertNode, normalizeForAslv, positions } from "../src";

describe("normalizeForAslv", () => {
  it("removes everything the format cannot store", () => {
    const lv = createLv();
    const g = createGroup("G");
    insertNode(lv, g, null);
    insertNode(lv, createPosition({ kind: "alternative", surcharged: true, omitted: true, discount: { percent: "5" }, priceShares: ["1", "2"] }), g.id, "inside");
    insertNode(lv, createPosition({ kind: "surcharge", surchargePercent: "3" }), g.id, "inside");
    insertNode(lv, createText("hint", "neu"), g.id, "inside");
    lv.discount = { percent: "2" };
    lv.skontoPercent = "3";
    expect(aslvCompatIssues(lv).length).toBeGreaterThan(0);
    const hit = normalizeForAslv(lv);
    expect(hit.length).toBe(6);
    expect(aslvCompatIssues(lv)).toEqual([]);
    expect(positions(lv).every((p) => p.kind === "normal")).toBe(true);
    expect(normalizeForAslv(lv)).toEqual([]);
  });
  it("keeps legacy texts and reports no feature as supported", () => {
    const lv = createLv();
    const t = createText("hint", "alt");
    t.legacy = { name: "X", attrs: [], children: [] } as never;
    insertNode(lv, t, null);
    expect(normalizeForAslv(lv)).toEqual([]);
    expect(lv.nodes.length).toBe(1);
    expect(formatSupports("discount")).toBe(false);
  });
});
