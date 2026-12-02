import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  aslvToXmlText, avaCurrency, convertLv, createGroup, createLv, createPosition, createProject, createLvForProject, currencyFromText, excelLiteral, exportBudgetXlsx,
  exportLvToExcel, formatMoney, moneyNumFmt, normalizeCurrencyText, projectMasterOf, readAslv, readAsproj, renumber, writeAslv, writeAslvXml, writeAsproj,
  CURRENCY_MAX, type Lv,
} from "../src";

function lvIn(symbol: string): Lv {
  const lv = createLv();
  lv.meta.lvName = "Test";
  lv.settings.currency = currencyFromText(symbol);
  const g = createGroup("G");
  g.children.push(createPosition({ shortText: "A", quantity: "2", unit: "St", unitPrice: "12.5" }));
  lv.nodes = [g];
  renumber(lv);
  return lv;
}

describe("free currency text", () => {
  it("keeps any text and knows decimals of known currencies", () => {
    expect(currencyFromText("Eimer")).toEqual({ code: "Eimer", symbol: "Eimer", decimals: 2 });
    expect(currencyFromText("£")).toEqual({ code: "GBP", symbol: "£", decimals: 2 });
    expect(currencyFromText("GBP")).toEqual({ code: "GBP", symbol: "GBP", decimals: 2 });
    expect(currencyFromText("₩").decimals).toBe(0);
    expect(currencyFromText("")).toEqual({ code: "", symbol: "", decimals: 2 });
  });
  it("cuts very long texts to CURRENCY_MAX characters and reports it", () => {
    const r = normalizeCurrencyText("Eimer voller Goldstücke");
    expect(r.truncated).toBe(true);
    expect(Array.from(r.text).length).toBeLessThanOrEqual(CURRENCY_MAX);
    expect(normalizeCurrencyText("  £ \n").text).toBe("£");
  });
  it("avaCurrency never throws", () => {
    expect(avaCurrency("Eimer")).toEqual({ code: "Eimer", symbol: "Eimer", decimals: 2 });
    expect(avaCurrency("")).toEqual({ code: "", symbol: "", decimals: 2 });
    expect(avaCurrency(undefined).symbol).toBe("€");
    expect(() => avaCurrency(42 as unknown as string)).not.toThrow();
  });
  it("formats amounts with the text behind the number", () => {
    expect(formatMoney("1234.5", currencyFromText("Eimer"), "de-DE")).toBe("1.234,50 Eimer");
    expect(formatMoney("1234.5", currencyFromText(""), "de-DE")).toBe("1.234,50");
  });
  it("escapes the text in Excel number formats", () => {
    expect(excelLiteral("Eimer")).toBe('"Eimer"');
    expect(excelLiteral('a"b')).toBe('"a"\\""b"');
    expect(moneyNumFmt("£", 2)).toBe('#,##0.00 "£"');
    expect(moneyNumFmt("", 0)).toBe("#,##0");
  });
  for (const sym of ["Eimer", "£", "", 'Zoll"x']) {
    it(`writes and reads .aslv, Excel and budget with "${sym}"`, async () => {
      const lv = lvIn(sym);
      const back = readAslv(writeAslv(lv));
      expect(back.settings.currency.symbol).toBe(sym);
      expect(writeAslvXml(lv)).toContain(`Name="LVWaehrung" Value="${sym.replace(/"/g, "&quot;")}"`);
      expect(exportLvToExcel(lv, {} as never).length).toBeGreaterThan(100);
      for (const layout of ["local", "international"] as const) {
        const p = createProject({ client: "K", project: "P", currency: sym });
        const bytes = await exportBudgetXlsx(p, [lv], layout, { currency: lv.settings.currency, foreignCurrency: { code: "Eimer", symbol: "Eimer", rate: "2" } });
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(bytes as unknown as ArrayBuffer);
        expect(wb.worksheets.length).toBeGreaterThan(1);
      }
      const conv = convertLv(lv, currencyFromText("Eimer"), "2");
      expect(conv.settings.currency.symbol).toBe("Eimer");
    });
  }
  it("project currency is free text and reaches the LV", () => {
    const p = createProject({ client: "K", project: "P", currency: "Eimer" });
    const back = readAsproj(writeAsproj(p));
    expect(projectMasterOf(back).currency).toBe("Eimer");
    expect(createLvForProject(back, "X").settings.currency.symbol).toBe("Eimer");
  });
  const fx = join(__dirname, "fixtures", "bec");
  it.skipIf(!existsSync(join(fx, "T_L.aslv")))("unchanged AVAPLAN file is written back byte for byte", () => {
    const raw = readFileSync(join(fx, "T_L.aslv"));
    const lv = readAslv(raw);
    expect(writeAslvXml(lv)).toBe(aslvToXmlText(new Uint8Array(raw)));
  });
});
