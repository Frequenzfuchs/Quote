import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  applyClientPricesToCostEstimate, applyProjectSidecar, applySidecar, computeClientPrices, createGroup, createLv, createPosition, createProject,
  exportBudgetXlsx, extractProjectSidecar, extractSidecar, lvSidecarText, positions, readAslv, readAsproj, readSidecar, renumber, sidecarName,
  writeAslvXml, writeSidecar, aslvToXmlText, type Lv,
} from "../src";

function demoLv(): Lv {
  const lv = createLv({ meta: { lvName: "Stand Halle 5", projectName: "Messe", lvNumber: "", awardType: "", client: "Samsung", author: "", remark: "", vobc: "" } });
  lv.settings.ozMask.levels = [{ name: "A", digits: 2, step: 1 }, { name: "B", digits: 2, step: 1 }];
  const g1 = createGroup("Bau");
  const g11 = createGroup("Wände");
  g11.children.push(createPosition({ shortText: "Wand", quantity: "3", unit: "Stk", unitPrice: "100" }));
  g11.children.push(createPosition({ shortText: "Rabatt", quantity: "-1", unit: "psch", unitPrice: "50" }));
  g11.children.push(createPosition({ shortText: "Bedarf Wand extra", quantity: "2", unit: "Stk", unitPrice: "80", kind: "contingent" }));
  const g12 = createGroup("Boden");
  g12.children.push(createPosition({ shortText: "Teppich", quantity: "10.5", unit: "m²", unitPrice: "12.34" }));
  g1.children.push(g11, g12);
  const g2 = createGroup("Logistik");
  const g21 = createGroup("Transport");
  g21.children.push(createPosition({ shortText: "LKW", quantity: "1", unit: "ls", unitPrice: "999.99" }));
  g2.children.push(g21);
  lv.nodes = [g1, g2];
  renumber(lv);
  return lv;
}

describe("sidecar", () => {
  it("names the file after the full file name", () => {
    expect(sidecarName("C:\\p\\T_L.aslv")).toBe("C:\\p\\T_L.aslv_wonga");
    expect(sidecarName("/x/BEC.asproj")).toBe("/x/BEC.asproj_wonga");
  });

  it("gives defaults without or with broken sidecar", () => {
    const lv = applySidecar(demoLv(), readSidecar(null));
    expect(lv.wonga).toMatchObject({ nodeMarkups: {}, origins: {}, offers: [] });
    expect(readSidecar("{kaputt")).toBeNull();
    expect(readSidecar('{"format":"other"}')).toBeNull();
    expect(lvSidecarText(lv)).toBeNull();
  });

  it("round-trips markups, origins, remarks, orphans and unknown keys by OZ", () => {
    const lv = applySidecar(demoLv(), null);
    const [wand] = positions(lv);
    const g = lv.nodes[0];
    lv.wonga!.markup = "15";
    lv.wonga!.nodeMarkups[g.id] = "20";
    lv.wonga!.origins[wand.id] = { source: "pdf", supplier: "Holz GmbH", offerNo: "A-1", unitPrice: "100" };
    lv.wonga!.budget.remarks = { [wand.id]: "inkl. Montage" };
    lv.wonga!.budget.notIncluded = ["VAT"];
    lv.wonga!.extra.future = { a: 1 };
    lv.wonga!.orphans.push({ oz: "99.99.9999", markup: "5" });
    const text = writeSidecar(extractSidecar(lv));
    const sc = JSON.parse(text);
    expect(sc.format).toBe("wonga-sidecar");
    expect(sc.version).toBe(1);
    expect(text).toContain('\n  "kind": "lv"');

    const lv2 = applySidecar(lv, readSidecar(text));
    expect(lv2.wonga!.markup).toBe("15");
    expect(lv2.wonga!.nodeMarkups[g.id]).toBe("20");
    expect(lv2.wonga!.origins[wand.id].supplier).toBe("Holz GmbH");
    expect(lv2.wonga!.budget.remarks![wand.id]).toBe("inkl. Montage");
    expect(lv2.wonga!.budget.notIncluded).toEqual(["VAT"]);
    expect(lv2.wonga!.extra.future).toEqual({ a: 1 });
    expect(lv2.wonga!.orphans).toHaveLength(1);
    expect(JSON.parse(writeSidecar(extractSidecar(lv2)))).toEqual(sc);
  });

  it("project sidecar keeps defaults and unknown keys", () => {
    const p = applyProjectSidecar(createProject("X"), readSidecar('{"format":"wonga-sidecar","version":1,"kind":"project","markup":"12","budget":{"foreignCurrency":{"code":"USD","rate":"1.3"}},"lvs":{"a.aslv":{"include":false}},"x":2}'));
    expect(p.wonga!.markup).toBe("12");
    expect(p.wonga!.budget.foreignCurrency!.rate).toBe("1.3");
    const out = extractProjectSidecar(p);
    expect(out).toMatchObject({ kind: "project", markup: "12", x: 2, lvs: { "a.aslv": { include: false } } });
  });
});

describe("client prices", () => {
  it("cascades markups and skips Bedarfspositionen", () => {
    const lv = applySidecar(demoLv(), null);
    const [wand, rabatt, bedarf, teppich, lkw] = positions(lv);
    lv.wonga!.markup = "10";
    lv.wonga!.nodeMarkups[lv.nodes[0].id] = "20"; // group "Bau"
    lv.wonga!.nodeMarkups[teppich.id] = "33.333";
    const r = computeClientPrices(lv, { defaultMarkup: "5" });
    expect(r.positions.get(wand.id)!.clientUnitPrice!.toString()).toBe("120");
    expect(r.positions.get(wand.id)!.markupSource).toBe("group");
    expect(r.positions.get(rabatt.id)!.clientTotal!.toString()).toBe("-60");
    expect(r.positions.get(bedarf.id)!.summed).toBe(false);
    expect(r.positions.get(bedarf.id)!.optional).toBe(true);
    // 12.34 * 1.33333 = 16.4532... -> 16.45; 10.5 * 16.45 = 172.725 -> 172.73
    expect(r.positions.get(teppich.id)!.clientUnitPrice!.toString()).toBe("16.45");
    expect(r.positions.get(teppich.id)!.clientTotal!.toString()).toBe("172.73");
    expect(r.positions.get(lkw.id)!.markupSource).toBe("lv");
    expect(r.positions.get(lkw.id)!.clientUnitPrice!.toString()).toBe("1099.99");
    expect(r.clientNet.toString()).toBe("1572.72");
    expect(r.purchaseNet.toString()).toBe("1379.56"); // 300 - 50 + 129.57 + 999.99
    // Project default applies without LV markup.
    lv.wonga!.markup = undefined;
    expect(computeClientPrices(lv, { defaultMarkup: "5" }).positions.get(lkw.id)!.markupSource).toBe("project");
  });

  it("uses bidder or offer prices as basis", () => {
    const lv = applySidecar(demoLv(), null);
    const [wand, , , teppich] = positions(lv);
    lv.bidders.push({ id: "b1", legacyId: "1", name: "Bieter", prices: { [wand.id]: { unitPrice: "90" } }, discounts: {} });
    let r = computeClientPrices(lv, { basis: { type: "bidder", bidderId: "b1" } });
    expect(r.positions.get(wand.id)!.purchaseUnitPrice!.toString()).toBe("90");
    expect(r.positions.get(teppich.id)!.missing).toBe(true);
    expect(r.missingCount).toBe(3);
    lv.wonga!.origins[teppich.id] = { source: "pdf", unitPrice: "11" };
    r = computeClientPrices(lv, { basis: { type: "offer" } });
    expect(r.positions.get(teppich.id)!.purchaseUnitPrice!.toString()).toBe("11");
    expect(r.positions.get(wand.id)!.purchaseUnitPrice!.toString()).toBe("100");
  });

  it("writes client prices into the cost estimate only on request", () => {
    const lv = applySidecar(demoLv(), null);
    lv.wonga!.markup = "10";
    const before = writeAslvXml(lv);
    expect(positions(lv)[0].unitPrice).toBe("100");
    const out = applyClientPricesToCostEstimate(lv);
    expect(positions(out)[0].unitPrice).toBe("110");
    expect(out.wonga!.markup).toBeUndefined();
    expect(writeAslvXml(lv)).toBe(before);
  });
});

function cachedValues(bytes: Uint8Array) {
  const wb = XLSX.read(bytes, { type: "array", cellFormula: true });
  return wb;
}

describe("budget export", () => {
  it("local layout: formulas and totals", async () => {
    const lv = applySidecar(demoLv(), null);
    lv.wonga!.markup = "10";
    const p = createProject("Messe");
    p.client = "Samsung UK";
    const bytes = await exportBudgetXlsx(p, [lv], "local", { date: new Date(2026, 11, 2) });
    const wb = cachedValues(bytes);
    expect(wb.SheetNames).toEqual(["Overview", "Stand Halle 5", "Gate"]);
    const ov = wb.Sheets["Overview"];
    const cp = computeClientPrices(lv);
    const net = Number(cp.clientNet.toString());
    const cells = Object.entries(ov).filter(([k, v]) => !k.startsWith("!") && (v as XLSX.CellObject).v === "TTL Net");
    const row = Number(cells[0][0].replace(/\D/g, ""));
    expect(ov[`K${row}`].v).toBeCloseTo(net, 2);
    expect(ov[`K${row + 2}`].v).toBeCloseTo(Math.round(net * 119) / 100, 2);
    expect(ov["K13"].f).toBe("'Stand Halle 5'!" + ov["K13"].f.split("!")[1]);
    const sheet = wb.Sheets["Stand Halle 5"];
    const optional = Object.values(sheet).some((c) => (c as XLSX.CellObject)?.v === "optional");
    expect(optional).toBe(true);
    expect(wb.Sheets["Gate"]["E2"].v).toBeCloseTo(net, 2);
  });

  it("international layout: currency formulas and German labels", async () => {
    const lv = applySidecar(demoLv(), null);
    lv.wonga!.budget.notIncluded = ["Strom", "MwSt."];
    const bytes = await exportBudgetXlsx(createProject("Paris"), [lv], "international", { language: "de", foreignCurrency: { code: "USD", symbol: "$", rate: "1.3" } });
    const wb = cachedValues(bytes);
    const ov = wb.Sheets[wb.SheetNames[0]];
    expect(wb.SheetNames.slice(1)).toEqual(["1. Bau", "2. Logistik"]);
    expect(ov["J5"].v).toBe(1.3);
    const total = Object.keys(ov).find((k) => ov[k].v === "Gesamt")!;
    const r = Number(total.replace(/\D/g, ""));
    const net = Number(computeClientPrices(lv).clientNet.toString());
    expect(ov[`I${r}`].v).toBeCloseTo(net, 2);
    expect(ov[`J${r}`].f).toBe(`I${r}*$J$5`);
    expect(ov[`J${r}`].v).toBeCloseTo(net * 1.3, 2);
    expect(Object.values(ov).some((c) => (c as XLSX.CellObject)?.v === "Nicht enthalten:")).toBe(true);
    const d = wb.Sheets["1. Bau"];
    expect(Object.values(d).some((c) => typeof (c as XLSX.CellObject)?.f === "string" && (c as XLSX.CellObject).f!.includes("$J$5"))).toBe(true);
  });
});

const dir = join(__dirname, "fixtures", "bec");
const has = existsSync(dir);
describe.skipIf(!has)("budget export from BEC fixtures", () => {
  it("writes sample exports whose totals match AVAPLAN", async () => {
    const project = readAsproj(readFileSync(join(dir, "BEC SOW 4.0 Transport_and_Lead.asproj"), "utf8"));
    applyProjectSidecar(project, null);
    project.client = project.client || "Samsung UK";
    const lvs = project.lvs.map((r) => applySidecar(readAslv(new Uint8Array(readFileSync(join(dir, r.fileName)))), null));
    const out = join(__dirname, "..", "..", "..", "..", "_work", "export");
    const date = new Date(2026, 11, 2);
    const local = await exportBudgetXlsx(project, lvs, "local", { date, creator: "CW" });
    const wb = XLSX.read(local, { type: "array" });
    const ov = wb.Sheets["Overview"];
    const net = Object.keys(ov).find((k) => ov[k].v === "TTL Net")!;
    expect(ov[`K${net.replace(/\D/g, "")}`].v).toBeCloseTo(76162 + 65000 + 63173.21, 2);
    // Markup 10 % on the whole project.
    project.wonga!.markup = "10";
    project.wonga!.budget.notIncluded = ["VAT", "Electricity and connections", "Venue rental"];
    const intl = await exportBudgetXlsx(project, lvs, "international", { date, foreignCurrency: { code: "GBP", symbol: "£", rate: "0.85" } });
    const wb2 = XLSX.read(intl, { type: "array" });
    const ov2 = wb2.Sheets[wb2.SheetNames[0]];
    const tot = Object.keys(ov2).find((k) => ov2[k].v === "Total")!;
    const expected = lvs.reduce((s, lv) => s + Number(computeClientPrices(lv, { defaultMarkup: "10" }).clientNet.toString()), 0);
    expect(ov2[`I${tot.replace(/\D/g, "")}`].v).toBeCloseTo(expected, 2);
    // The .aslv files stay untouched by the export.
    for (const r of project.lvs) {
      const bytes = new Uint8Array(readFileSync(join(dir, r.fileName)));
      expect(writeAslvXml(readAslv(bytes))).toBe(aslvToXmlText(bytes));
    }
    if (existsSync(join(out, ".."))) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "BEC_budget_local.xlsx"), local);
      writeFileSync(join(out, "BEC_budget_international.xlsx"), intl);
      writeFileSync(join(out, "BEC_budget_local_de.xlsx"), await exportBudgetXlsx(project, lvs, "local", { date, creator: "CW", language: "de" }));
    }
  });
});

describe("budget logo and company footer", () => {
  it("escapes and splits the footer within Excel's 255 character limit", async () => {
    const { buildExcelFooter, DEFAULT_COMPANY_FOOTER } = await import("../src");
    const f = buildExcelFooter(DEFAULT_COMPANY_FOOTER, "Seite &P / &N", { font: "Arial Narrow", size: 6 });
    expect(f.startsWith('&L&"Arial Narrow"&6Cheil Germany GmbH, Frankfurter Straße 4, 65760 Eschborn\nGeschäftsführung')).toBe(true);
    expect(f).toContain("&R");
    for (const sec of f.split(/&[LCR](?=&)/)) expect(sec.length).toBeLessThanOrEqual(255);
    const long = buildExcelFooter(Array.from({ length: 6 }, (_, i) => `Zeile ${i} A & B ${"x".repeat(50)}`).join("\n"), "&P");
    expect(long).toContain("&C");
    expect(long).toContain("A && B");
    for (const sec of long.split(/&[LCR](?=&)/)) expect(sec.length).toBeLessThanOrEqual(255);
  });

  it("puts the logo and the footer into the local layout, and can switch both off", async () => {
    const { unzipSync, strFromU8 } = await import("fflate");
    const project = createProject("Test");
    const lv = demoLv();
    const files = unzipSync(await exportBudgetXlsx(project, [lv], "local", { date: new Date(2026, 11, 2) }));
    expect(Object.keys(files).filter((k) => k.endsWith(".png"))).toHaveLength(1);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain("Cheil Germany GmbH");
    expect(sheet).toContain("HRB 6360 | USt-IdNr.: DE237911006");
    const off = unzipSync(await exportBudgetXlsx(project, [lv], "local", { logo: null, footer: null }));
    expect(Object.keys(off).some((k) => k.endsWith(".png"))).toBe(false);
    expect(strFromU8(off["xl/worksheets/sheet1.xml"])).not.toContain("Cheil Germany");
  });
});
