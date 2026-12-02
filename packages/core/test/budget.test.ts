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
    expect(sidecarName("C:\\p\\T_L.aslv")).toBe("C:\\p\\T_L.aslv_quote");
    expect(sidecarName("/x/BEC.asproj")).toBe("/x/BEC.asproj_quote");
  });

  it("gives defaults without or with broken sidecar", () => {
    const lv = applySidecar(demoLv(), readSidecar(null));
    expect(lv.quote).toMatchObject({ nodeMarkups: {}, origins: {}, offers: [] });
    expect(readSidecar("{kaputt")).toBeNull();
    expect(readSidecar('{"format":"other"}')).toBeNull();
    expect(lvSidecarText(lv)).toBeNull();
  });

  it("round-trips markups, origins, remarks, orphans and unknown keys by OZ", () => {
    const lv = applySidecar(demoLv(), null);
    const [wand] = positions(lv);
    const g = lv.nodes[0];
    lv.quote!.markup = "15";
    lv.quote!.nodeMarkups[g.id] = "20";
    lv.quote!.origins[wand.id] = { source: "pdf", supplier: "Holz GmbH", offerNo: "A-1", unitPrice: "100" };
    lv.quote!.budget.remarks = { [wand.id]: "inkl. Montage" };
    lv.quote!.budget.notIncluded = ["VAT"];
    lv.quote!.extra.future = { a: 1 };
    lv.quote!.orphans.push({ oz: "99.99.9999", markup: "5" });
    const text = writeSidecar(extractSidecar(lv));
    const sc = JSON.parse(text);
    expect(sc.format).toBe("quote-sidecar");
    expect(sc.version).toBe(1);
    expect(text).toContain('\n  "kind": "lv"');

    const lv2 = applySidecar(lv, readSidecar(text));
    expect(lv2.quote!.markup).toBe("15");
    expect(lv2.quote!.nodeMarkups[g.id]).toBe("20");
    expect(lv2.quote!.origins[wand.id].supplier).toBe("Holz GmbH");
    expect(lv2.quote!.budget.remarks![wand.id]).toBe("inkl. Montage");
    expect(lv2.quote!.budget.notIncluded).toEqual(["VAT"]);
    expect(lv2.quote!.extra.future).toEqual({ a: 1 });
    expect(lv2.quote!.orphans).toHaveLength(1);
    expect(JSON.parse(writeSidecar(extractSidecar(lv2)))).toEqual(sc);
  });

  it("project sidecar keeps defaults and unknown keys", () => {
    const p = applyProjectSidecar(createProject("X"), readSidecar('{"format":"quote-sidecar","version":1,"kind":"project","markup":"12","budget":{"foreignCurrency":{"code":"USD","rate":"1.3"}},"lvs":{"a.aslv":{"include":false}},"x":2}'));
    expect(p.quote!.markup).toBe("12");
    expect(p.quote!.budget.foreignCurrency!.rate).toBe("1.3");
    const out = extractProjectSidecar(p);
    expect(out).toMatchObject({ kind: "project", markup: "12", x: 2, lvs: { "a.aslv": { include: false } } });
  });
});

describe("client prices", () => {
  it("cascades markups and skips Bedarfspositionen", () => {
    const lv = applySidecar(demoLv(), null);
    const [wand, rabatt, bedarf, teppich, lkw] = positions(lv);
    lv.quote!.markup = "10";
    lv.quote!.nodeMarkups[lv.nodes[0].id] = "20"; // group "Bau"
    lv.quote!.nodeMarkups[teppich.id] = "33.333";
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
    lv.quote!.markup = undefined;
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
    lv.quote!.origins[teppich.id] = { source: "pdf", unitPrice: "11" };
    r = computeClientPrices(lv, { basis: { type: "offer" } });
    expect(r.positions.get(teppich.id)!.purchaseUnitPrice!.toString()).toBe("11");
    expect(r.positions.get(wand.id)!.purchaseUnitPrice!.toString()).toBe("100");
  });

  it("writes client prices into the cost estimate only on request", () => {
    const lv = applySidecar(demoLv(), null);
    lv.quote!.markup = "10";
    const before = writeAslvXml(lv);
    expect(positions(lv)[0].unitPrice).toBe("100");
    const out = applyClientPricesToCostEstimate(lv);
    expect(positions(out)[0].unitPrice).toBe("110");
    expect(out.quote!.markup).toBeUndefined();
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
    lv.quote!.markup = "10";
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

  it("international layout: overview per LV, currency formulas and German labels", async () => {
    const lv = applySidecar(demoLv(), null);
    lv.quote!.budget.notIncluded = ["Strom", "MwSt."];
    const bytes = await exportBudgetXlsx(createProject("Paris"), [lv], "international", { language: "de", foreignCurrency: { code: "USD", symbol: "$", rate: "1.3" } });
    const wb = cachedValues(bytes);
    const ov = wb.Sheets[wb.SheetNames[0]];
    expect(wb.SheetNames.slice(1)).toEqual(["1. Stand Halle 5"]);
    expect(ov["E5"].v).toBe(1.3);
    expect(ov["B8"].v).toBe("Stand Halle 5");
    expect(ov["C8"].v).toBe("Bau, Logistik");
    expect(ov["D8"].f).toMatch(/^'1\. Stand Halle 5'!G\d+$/);
    const total = Object.keys(ov).find((k) => ov[k].v === "Gesamt")!;
    const r = Number(total.replace(/\D/g, ""));
    const net = Number(computeClientPrices(lv).clientNet.toString());
    expect(ov[`D${r}`].v).toBeCloseTo(net, 2);
    expect(ov[`E${r}`].f).toBe(`D${r}*$E$5`);
    expect(ov[`E${r}`].v).toBeCloseTo(net * 1.3, 2);
    expect(Object.values(ov).some((c) => (c as XLSX.CellObject)?.v === "Nicht enthalten:")).toBe(true);
    const d = wb.Sheets["1. Stand Halle 5"];
    expect(Object.values(d).some((c) => typeof (c as XLSX.CellObject)?.f === "string" && (c as XLSX.CellObject).f!.includes("$E$5"))).toBe(true);
    const ref = ov["D8"].f.split("!")[1];
    expect(d[ref].v).toBeCloseTo(net, 2);
  });

  it("international layout: sections per group on request, unique short sheet names", async () => {
    const lv = applySidecar(demoLv(), null);
    const bytes = await exportBudgetXlsx(createProject("Paris"), [lv], "international", { sections: "group" });
    expect(cachedValues(bytes).SheetNames.slice(1)).toEqual(["1. Bau", "2. Logistik"]);
    const a = applySidecar(demoLv(), null);
    const b = applySidecar(demoLv(), null);
    a.meta.lvName = b.meta.lvName = "Sehr langer Name: mit / unzulässigen * Zeichen und mehr";
    const names = cachedValues(await exportBudgetXlsx(createProject("P"), [a, b], "international")).SheetNames;
    expect(names.length).toBe(3);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(3);
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(31);
      expect(n).not.toMatch(/[\[\]:*?/\\]/);
    }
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
    project.quote!.markup = "10";
    project.quote!.budget.notIncluded = ["VAT", "Electricity and connections", "Venue rental"];
    const intl = await exportBudgetXlsx(project, lvs, "international", { date, foreignCurrency: { code: "GBP", symbol: "£", rate: "0.85" } });
    const wb2 = XLSX.read(intl, { type: "array" });
    const ov2 = wb2.Sheets[wb2.SheetNames[0]];
    const tot = Object.keys(ov2).find((k) => ov2[k].v === "Total")!;
    const expected = lvs.reduce((s, lv) => s + Number(computeClientPrices(lv, { defaultMarkup: "10" }).clientNet.toString()), 0);
    expect(ov2[`D${tot.replace(/\D/g, "")}`].v).toBeCloseTo(expected, 2);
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
  it("keeps every text footer within Excel's 255 character limit in total", async () => {
    const { buildExcelFooter, DEFAULT_COMPANY_FOOTER } = await import("../src");
    const f = buildExcelFooter(DEFAULT_COMPANY_FOOTER, "Page &P / &N", { font: "Arial Narrow", size: 6 });
    expect(f.length).toBeLessThanOrEqual(255);
    expect(f.startsWith("&L&6Cheil Germany GmbH")).toBe(true);
    expect(f).toContain("&R&8Page &P / &N");
    const short = buildExcelFooter("Firma\nOrt", "Seite &P", { font: "Arial Narrow", size: 6 });
    expect(short).toBe('&L&"Arial Narrow"&6Firma\nOrt&R&"Arial Narrow"&8Seite &P');
    const long = buildExcelFooter(Array.from({ length: 6 }, (_, i) => `Zeile ${i} A & B ${"x".repeat(50)}`).join("\n"), "&P");
    expect(long).toContain("A && B");
    expect(long.length).toBeLessThanOrEqual(255);
    for (const company of ["&".repeat(400), "x".repeat(1000), "a\n".repeat(300), ""]) expect(buildExcelFooter(company, "Page &P / &N", { font: "Arial Narrow" }).length).toBeLessThanOrEqual(255);
  });

  it("puts the logo and the footer into the local layout, and can switch both off", async () => {
    const { unzipSync, strFromU8 } = await import("fflate");
    const project = createProject("Test");
    const lv = demoLv();
    const files = unzipSync(await exportBudgetXlsx(project, [lv], "local", { date: new Date(2026, 11, 2) }));
    expect(Object.keys(files).filter((k) => k.endsWith(".png"))).toHaveLength(1);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    // Logo in the page header of overview and LV sheet (every printed page), not on the Gate sheet.
    expect(sheet).toContain("<oddHeader>&amp;R&amp;G</oddHeader>");
    expect(sheet).toContain('<legacyDrawingHF r:id="rIdQuoteHF"/>');
    expect(strFromU8(files["xl/worksheets/sheet2.xml"])).toContain("legacyDrawingHF");
    expect(strFromU8(files["xl/worksheets/sheet3.xml"])).not.toContain("legacyDrawingHF");
    expect(strFromU8(files["xl/drawings/vmlDrawingQuoteHF1.vml"])).toMatch(/v:shape id="RH"[\s\S]*height:34\.0pt/);
    expect(strFromU8(files["[Content_Types].xml"])).toContain('Extension="vml"');
    expect(sheet).toContain('scale="100"');
    expect(sheet).not.toContain("fitToPage");
    expect(sheet).toContain("Cheil Germany GmbH");
    expect(sheet).toContain("HRB 6360 | USt-IdNr.: DE237911006");
    const off = unzipSync(await exportBudgetXlsx(project, [lv], "local", { logo: null, footer: null }));
    expect(Object.keys(off).some((k) => k.endsWith(".png"))).toBe(false);
    expect(strFromU8(off["xl/worksheets/sheet1.xml"])).not.toContain("Cheil Germany");
  });
});

describe("local layout page breaks", () => {
  it("moves a category to the next page when header and 3 positions do not fit, keeps totals with the last row", async () => {
    const { paginate } = await import("../src");
    // 10 rows of 10 pt per page (usable 100), title row 1 of 10 pt.
    const h = () => 10;
    const hints = { blocks: new Map([[8, 11]]), keepWithPrev: new Set([15]), forced: new Set<number>() };
    const br = paginate(h, 20, 1, hints, 100);
    expect(br[0]).toBe(7);
    // Row 15 must not start a page.
    expect(br).not.toContain(14);
  });

  it("writes manual row breaks for a long LV", async () => {
    const { unzipSync, strFromU8 } = await import("fflate");
    const lv = createLv({ meta: { lvName: "Lang", projectName: "P", lvNumber: "", awardType: "", client: "", author: "", remark: "", vobc: "" } });
    for (let g = 0; g < 8; g++) {
      const grp = createGroup(`Gruppe ${g + 1}`);
      lv.nodes.push(grp);
      for (let i = 0; i < 12; i++) grp.children.push(createPosition({ shortText: `Position ${i}`, quantity: "1", unit: "St", unitPrice: "10" }));
    }
    lv.settings.ozMask.levels = [{ name: "A", digits: 2, step: 1 }];
    renumber(lv);
    const files = unzipSync(await exportBudgetXlsx(createProject("P"), [lv], "local", { logo: null }));
    const sheet = strFromU8(files["xl/worksheets/sheet2.xml"]);
    expect(sheet).toMatch(/<rowBreaks count="\d+" manualBreakCount="\d+">/);
  });
});

describe("logo size and legacy sidecar", () => {
  it("reads PNG and JPEG sizes and fits the fixed box", async () => {
    const { logoSize, logoBoxCm } = await import("../src");
    const { CHEIL_LOGO_PNG } = await import("../src/assets/cheilLogo");
    expect(logoSize(CHEIL_LOGO_PNG)).toEqual({ width: 1600, height: 499, type: "png" });
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 50, 1, 0x2c, 3, 0, 0, 0, 0, 0, 0]);
    expect(logoSize(jpg)).toEqual({ width: 300, height: 50, type: "jpeg" });
    expect(logoBoxCm({ width: 300, height: 50 })).toEqual({ widthCm: 5, heightCm: 5 / 6 });
    expect(logoBoxCm({ width: 100, height: 100 })).toEqual({ widthCm: 1.2, heightCm: 1.2 });
  });

  it("reads old _wonga sidecars", async () => {
    const { legacySidecarNames, isSidecarName } = await import("../src");
    expect(legacySidecarNames("/x/T_L.aslv")).toEqual(["/x/T_L.aslv_wonga"]);
    expect(isSidecarName("/x/T_L.aslv_wonga")).toBe(true);
    const sc = readSidecar('{"format":"wonga-sidecar","version":1,"kind":"lv","markup":"7"}');
    expect(sc?.format).toBe("quote-sidecar");
    expect(applySidecar(demoLv(), sc).quote!.markup).toBe("7");
  });
});
