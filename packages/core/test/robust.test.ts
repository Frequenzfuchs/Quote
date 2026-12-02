import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  budgetFileName, createGroup, createLv, createPosition, createProject, exportBudgetXlsx, missingProjectMaster, paginate, renumber, EXCEL_MAX_ROW_PT, type Lv,
} from "../src";

const hints = () => ({ blocks: new Map<number, number>(), keepWithPrev: new Set<number>(), forced: new Set<number>() });

function lvWith(nodes: Lv["nodes"]): Lv {
  const lv = createLv();
  lv.meta.lvName = "Test";
  lv.nodes = nodes;
  renumber(lv);
  return lv;
}

const cases: Record<string, () => Lv> = {
  empty: () => createLv(),
  noGroups: () => { const l = createLv(); l.nodes = [createPosition({ shortText: "A", quantity: "2", unit: "St", unitPrice: "5" })]; return l; },
  onlyOptional: () => { const g = createGroup("G"); g.children.push(createPosition({ shortText: "B", quantity: "1", unit: "St", unitPrice: "5", kind: "contingent" })); return lvWith([g]); },
  longTexts: () => {
    const g = createGroup("Gruppe ".repeat(200));
    for (let i = 0; i < 4; i++) g.children.push(createPosition({ shortText: "Wort ".repeat(3000), longText: `<p>${"lang ".repeat(5000)}</p>`, quantity: "1", unit: "St", unitPrice: "5" }));
    return lvWith([g]);
  },
};

async function rowHeights(bytes: Uint8Array): Promise<number[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  const out: number[] = [];
  wb.eachSheet((ws) => ws.eachRow((r) => { if (r.height) out.push(r.height); }));
  return out;
}

describe("budget export without project and with odd LVs", () => {
  for (const [name, make] of Object.entries(cases)) {
    for (const layout of ["local", "international"] as const) {
      it(`${name}, ${layout}, project null and undefined`, async () => {
        for (const project of [null, undefined]) {
          const bytes = await exportBudgetXlsx(project, [make()], layout, { language: "de" });
          expect(bytes.length).toBeGreaterThan(1000);
          for (const h of await rowHeights(bytes)) expect(h).toBeLessThanOrEqual(EXCEL_MAX_ROW_PT);
        }
      }, 20000);
    }
  }

  it("fills missing master data with placeholders", async () => {
    const bytes = await exportBudgetXlsx(null, [createLv()], "international", { language: "de" });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const ov = wb.worksheets[0];
    expect(ov.getCell("C3").value).toBe("(kein Projekt)");
    expect(ov.getCell("C5").value).toBe("(kein Kunde)");
  });

  it("works with a project without master data and broken VAT", async () => {
    const p = createProject("");
    p.vatRate = "";
    await expect(exportBudgetXlsx(p, [cases.noGroups()], "local", { vatRate: "abc" })).resolves.toBeInstanceOf(Uint8Array);
  });

  it("rejects an empty LV list with a clear error", async () => {
    await expect(exportBudgetXlsx(null, [], "local")).rejects.toThrow("budget.noLv");
  });
});

describe("paginate guards", () => {
  it("returns no breaks for zero rows", () => {
    expect(paginate(() => 12, 0, undefined, hints(), 100)).toEqual([]);
  });
  it("treats missing or broken heights as default rows and terminates", () => {
    const br = paginate(() => NaN, 200, 1, hints(), 100);
    expect(br.length).toBeGreaterThan(10);
    expect(br.every((b, i) => i === 0 || b > br[i - 1])).toBe(true);
  });
  it("handles rows taller than a page without looping", () => {
    const br = paginate(() => 5000, 50, 1, hints(), 100);
    expect(br.length).toBeLessThanOrEqual(50);
  });
  it("handles blocks that point backwards", () => {
    const h = hints();
    h.blocks.set(5, 2);
    h.keepWithPrev = new Set(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(() => paginate(() => 20, 30, undefined, h, 100)).not.toThrow();
  });
  it("throws for a page without height", () => {
    expect(() => paginate(() => 12, 10, undefined, hints(), 0)).toThrow("budget.pageHeight");
  });
});

describe("names and master data without project", () => {
  it("uses placeholders for empty client and project", () => {
    const d = new Date(2026, 5, 8, 14, 15, 3);
    expect(budgetFileName({ client: "", project: "" }, d)).toBe("260608_Kunde_Projekt_Budget_141503.xlsx");
    expect(budgetFileName(null, d)).toBe("260608_Kunde_Projekt_Budget_141503.xlsx");
  });
  it("lists missing required master data", () => {
    expect(missingProjectMaster(null)).toEqual(["client", "project"]);
    expect(missingProjectMaster(createProject({ client: "Samsung", project: "" }))).toEqual(["project"]);
    expect(missingProjectMaster(createProject({ client: "Samsung", project: "BEC" }))).toEqual([]);
  });
});
