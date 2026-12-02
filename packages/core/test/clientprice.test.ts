import { describe, expect, it } from "vitest";
import {
  applySidecar, computeClientPrices, createGroup, createLv, createPosition, extractSidecar, markupFromClientPrice, readSidecar, renumber, resetClientPrice,
  setClientTotal, setClientUnitPrice, writeSidecar, D, type Lv,
} from "../src";

function lv(): { lv: Lv; a: string; b: string; z: string; e: string } {
  const l = createLv();
  const g = createGroup("G");
  const a = createPosition({ shortText: "A", quantity: "3", unit: "St", unitPrice: "123.45" });
  const b = createPosition({ shortText: "B", quantity: "7", unit: "St", unitPrice: "0.37" });
  const z = createPosition({ shortText: "Z", quantity: "2", unit: "St", unitPrice: "0" });
  const e = createPosition({ shortText: "E", quantity: "2", unit: "St", unitPrice: "" });
  g.children.push(a, b, z, e);
  l.nodes = [g];
  renumber(l);
  l.quote = { nodeMarkups: { [g.id]: "10" }, fixedClientPrices: {}, origins: {}, offers: [], budget: {}, orphans: [], extra: {} };
  return { lv: l, a: a.id, b: b.id, z: z.id, e: e.id };
}

describe("markupFromClientPrice", () => {
  it("computes positive and negative markups", () => {
    expect(markupFromClientPrice("100", "112.5")!.toString()).toBe("12.5");
    expect(markupFromClientPrice("100", "96.75")!.toString()).toBe("-3.25");
  });
  it("returns null without purchase price", () => {
    expect(markupFromClientPrice("0", "10")).toBeNull();
    expect(markupFromClientPrice("", "10")).toBeNull();
    expect(markupFromClientPrice(null, "10")).toBeNull();
  });
  it("gives back the typed client price exactly after rounding (many cases)", () => {
    const purchases = ["0.37", "1", "3.33", "123.45", "999.99", "12345.67", "987654.32", "0.01"];
    for (const p of purchases) {
      for (let i = 0; i < 300; i++) {
        const c = D(p).mul(0.5 + i / 200).toDecimalPlaces(2);
        if (c.isZero()) continue;
        const m = markupFromClientPrice(p, c)!;
        expect(D(p).mul(m.plus(100)).div(100).toDecimalPlaces(2, 4).eq(c), `${p} -> ${c} via ${m}`).toBe(true);
      }
    }
  });
});

describe("setClientUnitPrice", () => {
  it("stores the position markup and computeClientPrices returns the typed price", () => {
    const t = lv();
    const r = setClientUnitPrice(t.lv, t.a, "119.44");
    expect(r.mode).toBe("markup");
    const cp = computeClientPrices(t.lv).positions.get(t.a)!;
    expect(cp.clientUnitPrice!.toString()).toBe("119.44");
    expect(cp.markupSource).toBe("position");
    expect(cp.markupPercent.toNumber()).toBeLessThan(0);
  });
  it("stores a fixed price when the purchase price is 0 or empty", () => {
    const t = lv();
    expect(setClientUnitPrice(t.lv, t.z, "50").mode).toBe("fixed");
    expect(setClientUnitPrice(t.lv, t.e, "12,5").mode).toBe("fixed");
    const prices = computeClientPrices(t.lv);
    const z = prices.positions.get(t.z)!;
    expect(z.fixed).toBe(true);
    expect(z.clientTotal!.toString()).toBe("100");
    const e = prices.positions.get(t.e)!;
    expect(e.missing).toBe(false);
    expect(e.summed).toBe(true);
    expect(e.clientUnitPrice!.toString()).toBe("12.5");
  });
  it("same price for several positions gives each its own markup", () => {
    const t = lv();
    for (const id of [t.a, t.b]) setClientUnitPrice(t.lv, id, "10");
    const p = computeClientPrices(t.lv);
    expect(p.positions.get(t.a)!.clientUnitPrice!.toString()).toBe("10");
    expect(p.positions.get(t.b)!.clientUnitPrice!.toString()).toBe("10");
    expect(t.lv.quote!.nodeMarkups[t.a]).not.toBe(t.lv.quote!.nodeMarkups[t.b]);
  });
  it("sets the client total via the quantity", () => {
    const t = lv();
    setClientTotal(t.lv, t.a, "300");
    expect(computeClientPrices(t.lv).positions.get(t.a)!.clientUnitPrice!.toString()).toBe("100");
  });
  it("reset inherits the group markup again", () => {
    const t = lv();
    setClientUnitPrice(t.lv, t.a, "1");
    setClientUnitPrice(t.lv, t.z, "5");
    resetClientPrice(t.lv, t.a);
    resetClientPrice(t.lv, t.z);
    const p = computeClientPrices(t.lv);
    expect(p.positions.get(t.a)!.markupSource).toBe("group");
    expect(p.positions.get(t.z)!.fixed).toBe(false);
  });
  it("rejects bad input and non-positions", () => {
    const t = lv();
    expect(() => setClientUnitPrice(t.lv, t.a, "abc")).toThrow("error.invalidNumber");
    expect(() => setClientUnitPrice(t.lv, t.lv.nodes[0].id, "1")).toThrow("error.notPosition");
  });
  it("keeps fixed prices and markups through the sidecar", () => {
    const t = lv();
    setClientUnitPrice(t.lv, t.a, "130");
    setClientUnitPrice(t.lv, t.z, "50");
    const text = writeSidecar(extractSidecar(t.lv));
    expect(text).toContain("\"clientUnitPrice\": \"50\"");
    const copy = structuredClone(t.lv);
    applySidecar(copy, readSidecar(text));
    const p = computeClientPrices(copy);
    expect(p.positions.get(t.a)!.clientUnitPrice!.toString()).toBe("130");
    expect(p.positions.get(t.z)!.clientUnitPrice!.toString()).toBe("50");
  });
});
