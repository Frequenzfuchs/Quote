import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aslvToXmlText, attr, children, child, createProject, importLvIntoProject, moveLvInProject, parseXml, readAslv, readAsproj, removeLvFromProject, renameProjectLv, reorderProjectLvs, uniqueLvFileName, writeAslv, writeAsproj } from "../src";

const dir = join(__dirname, "fixtures", "bec");
const has = existsSync(dir);
const P = () => readAsproj(readFileSync(join(dir, "BEC SOW 4.0 Transport_and_Lead.asproj")));
const items = (xml: string) => children(child(child(parseXml(xml).root, "Project"), "ProjLVList"), "ProjLVItem");
const names = (xml: string) => items(xml).map((i) => attr(i, "FileName"));

describe.skipIf(!has)("project LV list", () => {
  it("reorders ProjLVItem elements and keeps their content", () => {
    const p = P();
    const before = writeAsproj(p);
    const n = names(before);
    expect(n.length).toBeGreaterThan(1);
    const moved = writeAsproj(moveLvInProject(p, 0, n.length - 1));
    expect(names(moved)).toEqual([...n.slice(1), n[0]]);
    expect(items(moved).every((i) => i.a.every(([k]) => ["CreateDate", "ChangeDate", "FileName"].includes(k)))).toBe(true);
    const back = writeAsproj(reorderProjectLvs(p, n as string[]));
    expect(back).toBe(before);
    expect(moveLvInProject(p, 0, 99)).toBe(p);
  });
  it("removes and renames", () => {
    const p = P();
    const f = p.lvs[0].fileName;
    expect(names(writeAsproj(removeLvFromProject(p, f.toUpperCase())))).not.toContain(f);
    const r = renameProjectLv(p, f, "Neu");
    expect(r.lvs[0].title).toBe("Neu");
    expect(writeAsproj(r)).toContain('Value="Neu"');
  });
  it("imports an existing LV: master data overwritten, rest unchanged", () => {
    const p = createProject({ client: "Kunde X", project: "Projekt Y", creator: "AB", vatRate: "19", currency: "EUR" });
    const src = readFileSync(join(dir, "T_L.aslv"));
    const lv = readAslv(src);
    const orig = writeAslv(readAslv(src));
    const fn = uniqueLvFileName(p, "260101_Kunde_X_Projekt_Y_Transport.aslv");
    const { project, lv: out } = importLvIntoProject(p, lv, "Transport", fn);
    expect(out.meta).toMatchObject({ projectName: "Projekt Y", client: "Kunde X", author: "AB", lvName: "Transport" });
    expect(project.lvs.map((l) => l.fileName)).toEqual([fn]);
    expect(project.lvs[0].title).toBe("Transport");
    expect(Number(project.lvs[0].net.replace(",", "."))).toBeGreaterThan(0);
    const xml = writeAsproj(project);
    expect(names(xml)).toEqual([fn]);
    const dec = (b: string | Uint8Array) => aslvToXmlText(b);
    const a = dec(orig).split(/\r?\n/), b = dec(writeAslv(out)).split(/\r?\n/);
    const diff = b.filter((l) => !a.includes(l));
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.every((l) => /Name="(Text1|LVPrBez|LVAGAdr|LVErsteller|LVPrName|LVMwSt|LVWaehrung)"|<LV /.test(l))).toBe(true);
    expect(uniqueLvFileName(project, fn)).toBe(fn.replace(".aslv", "_2.aslv"));
  });
});
