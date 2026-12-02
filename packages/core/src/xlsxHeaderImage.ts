/**
 * Puts images into the page header and footer of worksheets (Excel "&G"), so
 * they print on every page. exceljs cannot write header images, so the finished
 * .xlsx is patched: one VML drawing per sheet with shape "RH" (right header
 * section, rId1) and optionally shape "LF" (left footer section, rId2), their
 * image relationships, a legacyDrawingHF element in the sheet and "&R&G" in the
 * odd header. The footer text itself ("&L&G...") is set by the caller.
 * Files that do not look as expected are left unchanged.
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { log } from "./log";

const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const VML_REL = `${R_NS}/vmlDrawing`;
const IMG_REL = `${R_NS}/image`;

export interface HeaderImage {
  bytes: Uint8Array;
  type: "png" | "jpeg";
  widthPt: number;
  heightPt: number;
}

function vml(index: number, header: HeaderImage | null, footer: HeaderImage | null): string {
  const shape = (id: string, n: number, relid: string, title: string, img: HeaderImage) => `<v:shape id="${id}" o:spid="_x0000_s${index * 1024 + n}" type="#_x0000_t75"
  style='position:absolute;margin-left:0;margin-top:0;width:${img.widthPt.toFixed(1)}pt;height:${img.heightPt.toFixed(1)}pt;z-index:${n}'>
  <v:imagedata o:relid="${relid}" o:title="${title}"/>
  <o:lock v:ext="edit" rotation="t"/>
 </v:shape>`;
  return `<xml xmlns:v="urn:schemas-microsoft-com:vml"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel">
 <o:shapelayout v:ext="edit">
  <o:idmap v:ext="edit" data="${index}"/>
 </o:shapelayout><v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75"
  o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f">
  <v:stroke joinstyle="miter"/>
  <v:formulas>
   <v:f eqn="if lineDrawn pixelLineWidth 0"/>
   <v:f eqn="sum @0 1 0"/>
   <v:f eqn="sum 0 0 @1"/>
   <v:f eqn="prod @2 1 2"/>
   <v:f eqn="prod @3 21600 pixelWidth"/>
   <v:f eqn="prod @3 21600 pixelHeight"/>
   <v:f eqn="sum @0 0 1"/>
   <v:f eqn="prod @6 1 2"/>
   <v:f eqn="prod @7 21600 pixelWidth"/>
   <v:f eqn="sum @8 21600 0"/>
   <v:f eqn="prod @7 21600 pixelHeight"/>
   <v:f eqn="sum @10 21600 0"/>
  </v:formulas>
  <v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/>
  <o:lock v:ext="edit" aspectratio="t"/>
 </v:shapetype>${header ? shape("RH", 1, "rId1", "logo", header) : ""}${footer ? shape("LF", 2, "rId2", "footer", footer) : ""}</xml>`;
}

const rels = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${R_NS.replace("officeDocument/2006/relationships", "package/2006/relationships")}">${body}</Relationships>`;

/** Sets "&R&G" in the odd header (keeps an existing left/centre part) and adds legacyDrawingHF. */
function patchSheet(xml: string, rid: string, withHeader: boolean): string | null {
  if (!xml.includes("</worksheet>")) return null;
  let s = xml;
  const oh = withHeader ? "<oddHeader>&amp;R&amp;G</oddHeader>" : "";
  const hf = s.match(/<headerFooter\b[^>]*?(\/>|>[\s\S]*?<\/headerFooter>)/);
  if (hf) {
    let block = hf[0];
    if (block.endsWith("/>")) block = block.replace(/\/>$/, "></headerFooter>");
    if (!withHeader) {
      // keep the header as it is
    } else if (/<oddHeader>/.test(block)) block = block.replace(/<oddHeader>([\s\S]*?)<\/oddHeader>/, (_m, h: string) => `<oddHeader>${h.replace(/&amp;R[\s\S]*$/, "")}&amp;R&amp;G</oddHeader>`);
    else block = block.replace(/^<headerFooter\b[^>]*>/, (m) => `${m}${oh}`);
    s = s.replace(hf[0], block);
  } else {
    // headerFooter follows pageSetup / printOptions / pageMargins.
    const after = s.match(/<pageSetup\b[^>]*\/>|<pageMargins\b[^>]*\/>/g);
    if (!after) return null;
    const last = after[after.length - 1];
    s = s.replace(last, `${last}<headerFooter>${oh}</headerFooter>`);
  }
  const el = `<legacyDrawingHF r:id="${rid}"/>`;
  const before = s.search(/<(drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/);
  s = before >= 0 ? s.slice(0, before) + el + s.slice(before) : s.replace("</worksheet>", `${el}</worksheet>`);
  if (!/xmlns:r=/.test(s.slice(0, s.indexOf(">", s.indexOf("<worksheet"))))) s = s.replace(/<worksheet\b/, `<worksheet xmlns:r="${R_NS}"`);
  return s;
}

/**
 * Adds the header image (right header) and optionally a footer image (left
 * footer) to the given sheets (1-based sheet file numbers,
 * xl/worksheets/sheetN.xml). Returns the patched file, or the input on failure.
 */
export function addHeaderFooterImages(xlsx: Uint8Array, sheetNumbers: number[], images: { header?: HeaderImage | null; footer?: HeaderImage | null }): Uint8Array {
  const header = images.header ?? null;
  const footer = images.footer ?? null;
  if (!header && !footer) return xlsx;
  try {
    const files = unzipSync(xlsx);
    let ct = strFromU8(files["[Content_Types].xml"]);
    const addDefault = (ext: string, type: string) => {
      if (!new RegExp(`Extension="${ext}"`, "i").test(ct)) ct = ct.replace(/<Types\b[^>]*>/, (m) => `${m}<Default Extension="${ext}" ContentType="${type}"/>`);
    };
    addDefault("vml", "application/vnd.openxmlformats-officedocument.vmlDrawing");
    const media = (img: HeaderImage, name: string) => {
      const ext = img.type === "jpeg" ? "jpeg" : "png";
      const path = `xl/media/${name}.${ext}`;
      files[path] = new Uint8Array(img.bytes);
      addDefault(ext, `image/${ext}`);
      return `../media/${name}.${ext}`;
    };
    const headerTarget = header ? media(header, "quote-header-logo") : null;
    const footerTarget = footer ? media(footer, "quote-footer-text") : null;
    files["[Content_Types].xml"] = strToU8(ct);
    for (const n of sheetNumbers) {
      const sheetPath = `xl/worksheets/sheet${n}.xml`;
      if (!files[sheetPath]) continue;
      const relPath = `xl/worksheets/_rels/sheet${n}.xml.rels`;
      const rid = "rIdQuoteHF";
      const patched = patchSheet(strFromU8(files[sheetPath]), rid, !!header);
      if (!patched) continue;
      const vmlName = `vmlDrawingQuoteHF${n}.vml`;
      files[`xl/drawings/${vmlName}`] = strToU8(vml(n, header, footer));
      const imgRels = (headerTarget ? `<Relationship Id="rId1" Type="${IMG_REL}" Target="${headerTarget}"/>` : "") + (footerTarget ? `<Relationship Id="rId2" Type="${IMG_REL}" Target="${footerTarget}"/>` : "");
      files[`xl/drawings/_rels/${vmlName}.rels`] = strToU8(rels(imgRels));
      const rel = `<Relationship Id="${rid}" Type="${VML_REL}" Target="../drawings/${vmlName}"/>`;
      files[relPath] = strToU8(files[relPath] ? strFromU8(files[relPath]).replace("</Relationships>", `${rel}</Relationships>`) : rels(rel));
      files[sheetPath] = strToU8(patched);
    }
    const out: Zippable = {};
    for (const [k, v] of Object.entries(files)) if (!k.endsWith("/")) out[k] = v;
    return zipSync(out, { level: 6 });
  } catch (err) {
    log.warn("budget", "Bilder in Kopf-/Fußzeile konnten nicht gesetzt werden", { error: String(err) });
    return xlsx;
  }
}

/** Header image only (kept for callers that need no footer image). */
export function addHeaderImage(xlsx: Uint8Array, sheetNumbers: number[], img: HeaderImage): Uint8Array {
  return addHeaderFooterImages(xlsx, sheetNumbers, { header: img });
}
