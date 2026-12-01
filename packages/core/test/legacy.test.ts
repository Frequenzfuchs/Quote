import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  aslvToXmlText, compute, createGroup, createPosition, htmlToRtf, insertNode, parseXml, positions, readAslv, readAsproj,
  readLv, rtfToHtml, serializeXml, updateProjectLv, writeAslv, writeAslvXml, writeAsproj,
} from "../src";

const dir = join(__dirname, "fixtures", "bec");
const has = existsSync(dir);
const files = has ? readdirSync(dir).filter((f) => f.endsWith(".aslv")) : [];
const expected: Record<string, string> = { "T_L.aslv": "76162.00", "T_L_4_1.aslv": "65000.00", "T_L_4_2.aslv": "63173.21" };

describe.skipIf(!has)("AVAPLAN files", () => {
  it.each(files)("%s: XML round trip is byte-identical", (f) => {
    const xml = aslvToXmlText(new Uint8Array(readFileSync(join(dir, f))));
    expect(serializeXml(parseXml(xml))).toBe(xml);
  });

  it.each(files)("%s: read + write without changes reproduces the file", (f) => {
    const bytes = new Uint8Array(readFileSync(join(dir, f)));
    const xml = aslvToXmlText(bytes);
    const lv = readAslv(bytes);
    expect(writeAslvXml(lv)).toBe(xml);
    // Compressed output decompresses with standard zlib (as AVAPLAN uses).
    expect(inflateSync(writeAslv(lv)).toString("utf8")).toBe(xml);
  });

  it.each(files)("%s: totals match AVAPLAN", (f) => {
    const lv = readLv(new Uint8Array(readFileSync(join(dir, f))));
    expect(compute(lv).net.toFixed(2)).toBe(expected[f]);
  });

  it("maps structure, texts and contingent items", () => {
    const lv = readAslv(new Uint8Array(readFileSync(join(dir, "T_L.aslv"))));
    expect(lv.settings.ozMask.levels.length).toBe(3);
    expect(lv.settings.vatRate).toBe("19");
    expect(lv.meta.client).toBe("Samsung UK");
    const ps = positions(lv);
    expect(ps.find((p) => p.shortText.startsWith("Waiting bench"))?.kind).toBe("contingent");
    expect(ps.some((p) => p.longText.includes("<p>"))).toBe(true);
    expect(ps.find((p) => p.note)?.note.length).toBeGreaterThan(0);
  });

  it("changes are written and re-read correctly", () => {
    const lv = readAslv(new Uint8Array(readFileSync(join(dir, "T_L_4_1.aslv"))));
    const p0 = positions(lv)[0];
    p0.quantity = "3";
    p0.shortText = "Geänderter Kurztext €";
    p0.longText = "<p>Zeile <b>fett</b> äöü ß</p><p>Zweite 한국어</p>";
    const g = createGroup("Neuer Abschnitt");
    insertNode(lv, g, null);
    const np = createPosition({ shortText: "Neue Position", quantity: "2", unit: "Stk", unitPrice: "100" });
    np.oz = g.oz + ".10";
    // new group at top level needs a sub group chain down to positions? AVAPLAN allows positions in any group without sub groups.
    insertNode(lv, np, g.id, "inside");
    const back = readAslv(writeAslv(lv));
    const q = positions(back)[0];
    expect(q.quantity).toBe("3");
    expect(q.shortText).toBe("Geänderter Kurztext €");
    expect(q.longText).toBe("<p>Zeile <b>fett</b> äöü ß</p><p>Zweite 한국어</p>");
    expect(positions(back).some((p) => p.shortText === "Neue Position" && p.unitPrice === "100")).toBe(true);
    expect(compute(back).net.toFixed(2)).toBe(compute(lv).net.toFixed(2));
  });

  it("project file round trip and update", () => {
    const f = readdirSync(dir).find((x) => x.endsWith(".asproj"))!;
    const text = readFileSync(join(dir, f), "utf8");
    const pr = readAsproj(text);
    expect(pr.lvs.map((l) => l.fileName).sort()).toEqual(["T_L.aslv", "T_L_4_1.aslv", "T_L_4_2.aslv"]);
    expect(writeAsproj(pr)).toBe(text);
    const lv = readAslv(new Uint8Array(readFileSync(join(dir, "T_L.aslv"))));
    positions(lv)[0].quantity = "99";
    const updated = readAsproj(writeAsproj(updateProjectLv(pr, "T_L.aslv", lv)));
    expect(updated.lvs.find((l) => l.fileName === "T_L.aslv")!.net).toBe(compute(lv).net.toFixed(2).replace(/\.?0+$/, ""));
  });
});

describe("RTF", () => {
  it("converts both ways", () => {
    const html = "<p>A <b>B</b> <i>C</i> <u>D</u> € ä</p><p><br></p><p>E<br>F</p>";
    expect(rtfToHtml(htmlToRtf(html))).toBe(html);
  });
});
