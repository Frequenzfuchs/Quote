import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  exportBudgetXlsx, readAslv, readAsproj, DEFAULT_COMPANY_FOOTER, createProject, createLvForProject, createGroup, createPosition,
  insertNode, type Lv, type Project,
} from "../src";

/** Child order of CT_Worksheet (ECMA-376 18.3.1.99). */
const SHEET_ORDER = ["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst"];

/** Minimal well-formedness check: tags nest and close, attributes are quoted, no stray "<" or "&". */
function wellFormed(xml: string): string | null {
  const stack: string[] = [];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;
  let last = 0;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const text = xml.slice(last, m.index);
    if (text.includes("<")) return `stray "<" at ${last}`;
    if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(text)) return `bad entity near "${text.slice(0, 40)}"`;
    last = m.index + m[0].length;
    if (!m[2]) continue;
    if (m[1]) {
      if (stack.pop() !== m[2]) return `mismatched </${m[2]}>`;
    } else if (!m[4]) stack.push(m[2]);
  }
  if (xml.slice(last).replace(/\s+/g, "").includes("<")) return "stray < at end";
  return stack.length ? `unclosed <${stack[stack.length - 1]}>` : null;
}

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Checks an .xlsx package for the things Excel repairs. Returns a list of problems. */
export function checkXlsx(bytes: Uint8Array): string[] {
  const issues: string[] = [];
  const files = unzipSync(bytes);
  const text = (p: string) => strFromU8(files[p]);
  for (const [path, data] of Object.entries(files)) {
    if (/\.(xml|rels|vml)$/.test(path)) {
      const err = wellFormed(strFromU8(data));
      if (err) issues.push(`${path}: not well-formed: ${err}`);
    }
  }
  const ct = text("[Content_Types].xml");
  for (const path of Object.keys(files)) {
    const ext = path.split(".").pop()!;
    if (!/Extension="rels"|Extension="xml"/.test(ct)) issues.push("content types miss rels/xml");
    if (["vml", "png", "jpeg"].includes(ext) && !new RegExp(`Extension="${ext}"`, "i").test(ct)) issues.push(`content type for .${ext} missing`);
  }
  for (const path of Object.keys(files).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p))) {
    const xml = text(path);
    const body = xml.slice(xml.indexOf(">", xml.indexOf("<worksheet")) + 1, xml.lastIndexOf("</worksheet>"));
    // top-level children
    const names: string[] = [];
    let depth = 0;
    for (const m of body.matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*?(\/?)>/g)) {
      if (m[1]) depth--;
      else {
        if (depth === 0) names.push(m[2]);
        if (!m[3]) depth++;
      }
    }
    let prev = -1;
    for (const n of names) {
      const idx = SHEET_ORDER.indexOf(n);
      if (idx < 0) issues.push(`${path}: unknown element ${n}`);
      else if (idx < prev) issues.push(`${path}: element ${n} out of order`);
      else prev = idx;
    }
    const relPath = path.replace("worksheets/", "worksheets/_rels/") + ".rels";
    const rels = files[relPath] ? text(relPath) : "";
    for (const m of xml.matchAll(/\br:id="([^"]+)"/g)) if (!new RegExp(`Id="${m[1]}"`).test(rels)) issues.push(`${path}: r:id ${m[1]} has no relationship`);
    for (const hf of xml.matchAll(/<(oddHeader|oddFooter|evenHeader|evenFooter|firstHeader|firstFooter)>([\s\S]*?)<\/\1>/g)) {
      const s = decode(hf[2]);
      if (s.length > 255) issues.push(`${path}: ${hf[1]} has ${s.length} characters (max 255)`);
    }
    if (/<printOptions[^>]*gridLines="(1|true)"/.test(xml)) issues.push(`${path}: print gridlines on`);
  }
  for (const path of Object.keys(files).filter((p) => p.endsWith(".rels"))) {
    const base = path.replace(/_rels\/[^/]*\.rels$/, "");
    for (const m of text(path).matchAll(/<Relationship\b[^>]*>/g)) {
      const target = /Target="([^"]+)"/.exec(m[0])?.[1];
      if (!target || /TargetMode="External"/.test(m[0])) continue;
      const parts = (target.startsWith("/") ? target.slice(1) : base + target).split("/");
      const out: string[] = [];
      for (const p of parts) p === ".." ? out.pop() : p !== "." && out.push(p);
      if (!files[out.join("/")]) issues.push(`${path}: target ${target} does not exist`);
    }
  }
  const spids = new Set<string>();
  for (const path of Object.keys(files).filter((p) => p.endsWith(".vml"))) {
    for (const m of text(path).matchAll(/o:spid="([^"]+)"/g)) {
      if (spids.has(m[1])) issues.push(`${path}: duplicate spid ${m[1]}`);
      spids.add(m[1]);
    }
    const rels = text(path.replace("drawings/", "drawings/_rels/") + ".rels");
    for (const m of text(path).matchAll(/o:relid="([^"]+)"/g)) if (!new RegExp(`Id="${m[1]}"`).test(rels)) issues.push(`${path}: relid ${m[1]} missing`);
  }
  return issues;
}

const dir = join(__dirname, "fixtures/bec");
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

describe("local budget xlsx package validity", () => {
  // Real AVAPLAN fixtures are not in git (client data); CI uses a generated project.
  const fixture = join(dir, "BEC SOW 4.0 Transport_and_Lead.asproj");
  let project: Project;
  let lvs: Lv[];
  if (existsSync(fixture)) {
    project = readAsproj(readFileSync(fixture));
    lvs = project.lvs.map((r) => readAslv(readFileSync(join(dir, r.fileName))));
  } else {
    project = createProject({ client: "Samsung UK", project: "BEC Test", vatRate: "19", currency: "€" });
    lvs = ["SOW 4.0", "SOW 4.1"].map((name) => {
      const lv = createLvForProject(project, name);
      for (let g = 0; g < 6; g++) {
        const grp = createGroup(`Gruppe ${g + 1}`);
        insertNode(lv, grp, null);
        for (let i = 0; i < 12; i++) {
          const pos = createPosition();
          pos.shortText = `Position ${g + 1}.${i + 1} mit etwas längerem Kurztext`;
          pos.quantity = String(i + 1);
          pos.unit = "pcs";
          pos.unitPrice = String(100 + i);
          insertNode(lv, pos, grp.id, "inside");
        }
      }
      return lv;
    });
  }

  it("default export (text footer fallback) has valid package, order and header/footer length", async () => {
    const bytes = await exportBudgetXlsx(project, lvs, "local", {});
    expect(checkXlsx(bytes)).toEqual([]);
    const sheet = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain("<oddFooter>");
    expect(sheet).toContain("USt-IdNr.: DE237911006");
  });

  it("export with footer picture has two images per sheet, short footer, valid package", async () => {
    const bytes = await exportBudgetXlsx(project, lvs, "local", { footer: DEFAULT_COMPANY_FOOTER, footerImage: { bytes: PNG, type: "png", widthPt: 300, heightPt: 30 } });
    expect(checkXlsx(bytes)).toEqual([]);
    const files = unzipSync(bytes);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain('<oddFooter>&amp;L&amp;G&amp;R&amp;&quot;Arial Narrow&quot;&amp;8Page &amp;P / &amp;N</oddFooter>');
    expect(sheet).not.toContain("Cheil Germany GmbH");
    const vml = strFromU8(files["xl/drawings/vmlDrawingQuoteHF1.vml"]);
    expect(vml).toContain('id="RH"');
    expect(vml).toContain('id="LF"');
    expect(Object.keys(files).filter((k) => k.startsWith("xl/media/"))).toHaveLength(2);
  });

  it("keeps legacyDrawingHF after rowBreaks and does not use frames in the Gate sheet", async () => {
    const bytes = await exportBudgetXlsx(project, lvs, "local", {});
    const files = unzipSync(bytes);
    for (const p of Object.keys(files).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))) {
      const x = strFromU8(files[p]);
      if (x.includes("<rowBreaks")) expect(x.indexOf("<rowBreaks")).toBeLessThan(x.indexOf("<legacyDrawingHF"));
      expect(x).toContain('showGridLines="0"');
    }
    const styles = strFromU8(files["xl/styles.xml"]);
    // A frame needs left or right border sides; the local layout has none.
    expect(styles).not.toMatch(/<border>\s*<left style=/);
    expect(styles).not.toMatch(/<right style=/);
    expect(styles).not.toMatch(/<left style=/);
  });
});
