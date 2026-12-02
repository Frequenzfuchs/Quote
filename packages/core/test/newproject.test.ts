import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addLvToProject, aslvToXmlText, attr, createLvForProject, createProject, parseXml, projectMasterOf, readAslv, readAsproj,
  syncProjectMasterToLv, setProjectMaster, projectFileBase, projectFileName, lvFileName, budgetFileName, safeNamePart, writeAslv, writeAslvXml, writeAsproj, type XNode,
} from "../src";

const dir = join(__dirname, "fixtures", "bec");
const has = existsSync(dir);

/** Structure without values: element path, attribute names and parameter names in document order. */
function shape(n: XNode, path = ""): string[] {
  const p = `${path}/${n.t}`;
  const names = n.a.map(([k]) => k).join(",");
  const extra = n.t === "Parameter" ? `:${attr(n, "Name")}` : "";
  return [`${p}[${names}]${extra}`, ...n.c.flatMap((c) => shape(c, p))];
}

/** Fixture LV without items and without bidders other than 0, the state of a new LV. */
function emptyFixtureLv(xml: string): XNode {
  const root = parseXml(xml).root;
  const lv = root.c.find((c) => c.t === "LV")!;
  lv.c.find((c) => c.t === "ItemList")!.c = [];
  const bl = lv.c.find((c) => c.t === "BieterList")!;
  bl.c = bl.c.filter((b) => attr(b, "BieterID") === "0");
  return root;
}

const master = {
  client: "Samsung UK",
  clientAddress: "1000 Hillswood Drive\nChertsey KT16 0PS",
  project: "BEC SOW 5.0",
  description: "Transport and lead",
  creator: "CW",
  vatRate: "19",
  currency: "EUR",
  date: new Date(2026, 5, 8, 9, 55, 4),
};

describe("new project in AVAPLAN structure", () => {
  it("creates project and LVs with master data", () => {
    let p = createProject(master);
    expect(p.client).toBe("Samsung UK\r\n1000 Hillswood Drive\r\nChertsey KT16 0PS");
    expect(p.createdAt).toBe("2026-06-08T09:55:04");
    const lv1 = createLvForProject(p, "SOW 5.1 Transport");
    const lv2 = createLvForProject(p, "SOW 5.2 Lead");
    p = addLvToProject(p, "a.aslv", lv1);
    p = addLvToProject(p, "b.aslv", lv2);
    const back = readAsproj(writeAsproj(p));
    expect(back.lvs.map((l) => [l.fileName, l.title])).toEqual([["a.aslv", "SOW 5.1 Transport"], ["b.aslv", "SOW 5.2 Lead"]]);
    expect(projectMasterOf(back)).toMatchObject({ client: "Samsung UK", project: "BEC SOW 5.0", creator: "CW", currency: "€" });
    const r = readAslv(writeAslv(lv1));
    expect(r.meta).toMatchObject({ lvName: "SOW 5.1 Transport", projectName: "BEC SOW 5.0", author: "CW", projectDescription: "Transport and lead" });
    expect(r.settings.currency.symbol).toBe("€");
  });

  it("sync pushes master changes into the LV", () => {
    let p = createProject(master);
    const lv = createLvForProject(p, "X");
    p = setProjectMaster(p, { ...master, project: "Neu", currency: "GBP" });
    syncProjectMasterToLv(p, lv);
    const xml = writeAslvXml(lv);
    expect(xml).toContain('Name="LVPrName" Value="Neu"');
    expect(xml).toContain('Name="LVWaehrung" Value="£"');
  });

  it.skipIf(!has)("project structure equals the AVAPLAN fixture", () => {
    let p = createProject(master);
    p = addLvToProject(p, "a.aslv", createLvForProject(p, "A"));
    p = addLvToProject(p, "b.aslv", createLvForProject(p, "B"));
    const ours = writeAsproj(p);
    const fx = readFileSync(join(dir, "BEC SOW 4.0 Transport_and_Lead.asproj"), "utf8");
    const fxRoot = parseXml(fx).root;
    const list = fxRoot.c[0].c.find((c) => c.t === "ProjLVList")!;
    list.c = list.c.slice(0, 2);
    expect(shape(parseXml(ours).root)).toEqual(shape(fxRoot));
    expect(ours.startsWith("<AVAPLANProject")).toBe(true);
    expect(ours.endsWith("</AVAPLANProject>\r\n")).toBe(true);
  });

  it.skipIf(!has)("LV structure equals the AVAPLAN fixture", () => {
    const p = createProject(master);
    const ours = aslvToXmlText(writeAslv(createLvForProject(p, "A")));
    for (const f of ["T_L.aslv", "T_L_4_2.aslv"]) {
      const fx = aslvToXmlText(new Uint8Array(readFileSync(join(dir, f))));
      const a = shape(parseXml(ours).root);
      const b = shape(emptyFixtureLv(fx));
      // Bidder 0 sums: AVAPLAN orders them differently between files.
      const sums = (s: string[]) => s.filter((x) => x.includes("/LV/BieterList/Bieter/ParameterList/Parameter")).sort();
      const rest = (s: string[]) => s.filter((x) => !x.includes("/LV/BieterList/Bieter/ParameterList/Parameter"));
      expect(rest(a)).toEqual(rest(b));
      // An empty LV has no sums yet (zero values are not written), so only check the subset.
      for (const x of sums(a)) expect(sums(b)).toContain(x);
      expect(ours.slice(0, 40)).toBe(fx.slice(0, 40));
    }
  });
});

describe("file naming", () => {
  const d = new Date(2026, 5, 8, 14, 15, 3);
  it("builds the scheme from master data", () => {
    const m = { client: "Samsung UK", project: "BEC SOW 5.0" };
    expect(projectFileBase(m, d)).toBe("260608_Samsung_UK_BEC_SOW_5.0");
    expect(projectFileName(m, d)).toBe("260608_Samsung_UK_BEC_SOW_5.0.asproj");
    expect(lvFileName(m, "Transport & Lead", d)).toBe("260608_Samsung_UK_BEC_SOW_5.0_Transport_&_Lead.aslv");
    expect(lvFileName("260101_A_B.asproj", "X")).toBe("260101_A_B_X.aslv");
    expect(budgetFileName(m, d)).toBe("260608_Samsung_UK_BEC_SOW_5.0_Budget_141503.xlsx");
  });
  it("removes invalid characters and limits length", () => {
    expect(safeNamePart(' a/b\\c:d*e?"f<g>h|i  j__k ')).toBe("abcdefghi_j_k");
    expect(safeNamePart("x".repeat(100)).length).toBe(40);
    expect(projectFileBase({ client: "", project: "" }, d)).toBe("260608_Kunde_Projekt");
  });
  it("derives customer and project from a read project", () => {
    const p = createProject({ client: "Samsung UK", clientAddress: "Chertsey", project: "BEC" });
    expect(projectFileBase(p, d)).toBe("260608_Samsung_UK_BEC");
  });
});
