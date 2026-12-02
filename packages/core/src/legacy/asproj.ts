/**
 * AVAPLAN project file (.asproj): plain XML without BOM, root <AVAPLANProject>.
 * It lists the LV files of the project (same folder) and caches their totals.
 */
import { errorInfo, log, snippet } from "../log";
import { compute } from "../calc";
import type { Lv } from "../model";
import type { ProjectExtras } from "../sidecar";
import { avaNow, avaNum } from "./aslv";
import { attr, child, children, cloneX, el, params, parseXml, serializeXml, setAttr, setParam, type XDoc, type XNode } from "./xml";

export interface ProjectLvRef {
  fileName: string;
  /** LV-Bezeichnung as cached in the project file. */
  title: string;
  vatRate: string;
  net: string;
  gross: string;
}

export interface Project {
  format: "wonga-project";
  name: string;
  description: string;
  client: string;
  author: string;
  vatRate: string;
  currencySymbol: string;
  lvs: ProjectLvRef[];
  createdAt: string;
  modifiedAt: string;
  legacy?: { doc: XDoc };
  /** wonga-only data, saved in "P.asproj_wonga" (see sidecar.ts). */
  wonga?: ProjectExtras;
}

export function isAsproj(data: string | Uint8Array): boolean {
  const s = typeof data === "string" ? data.slice(0, 200) : new TextDecoder().decode(data.slice(0, 200));
  return s.includes("<AVAPLANProject");
}

function readAsprojInner(data: string | Uint8Array): Project {
  const text = typeof data === "string" ? data : new TextDecoder("utf-8", { ignoreBOM: true }).decode(data);
  const doc = parseXml(text);
  if (doc.root.t !== "AVAPLANProject") throw new Error("error.unknownFormat");
  const pr = child(doc.root, "Project");
  const p = params(pr);
  const lvs: ProjectLvRef[] = children(child(pr, "ProjLVList"), "ProjLVItem").map((it) => {
    const plv = child(it, "ProjLV");
    const lp = params(plv);
    const b0 = children(child(plv, "BieterList"), "Bieter").find((b) => attr(b, "BieterID") === "0");
    const bp = params(b0);
    return { fileName: attr(it, "FileName") ?? "", title: lp.get("Text1") ?? "", vatRate: lp.get("LVMwSt") ?? "", net: bp.get("GB") ?? "0", gross: bp.get("GBBrutto") ?? "0" };
  });
  return {
    format: "wonga-project",
    name: p.get("ProjName") ?? "",
    description: p.get("ProjBez") ?? "",
    client: p.get("ProjAGAdr") ?? "",
    author: p.get("ProjLVErsteller") ?? "",
    vatRate: p.get("ProjMwSt") ?? "19",
    currencySymbol: p.get("ProjWaehrung") ?? "€",
    lvs,
    createdAt: attr(pr, "CreateDate") ?? "",
    modifiedAt: attr(pr, "ChangeDate") ?? "",
    legacy: { doc },
  };
}

function newProjLvItem(fileName: string, now: string): XNode {
  const order = (id: string) => el("Order", [["CreateDate", now], ["ChangeDate", now], ["OrderID", id], ["Mirrored", "true"]], [el("ParameterList")]);
  return el("ProjLVItem", [["CreateDate", now], ["ChangeDate", now], ["FileName", fileName]], [
    el("ProjLV", [["CreateDate", now], ["ChangeDate", now], ["ID", "0"]], [
      el("BieterList", [], [el("Bieter", [["CreateDate", now], ["ChangeDate", now], ["BieterID", "0"], ["Mirrored", "false"]], [el("ParameterList")])]),
      el("ParameterList"),
      el("Ordering", [["CreateDate", now], ["ChangeDate", now]], [el("OrderList", [], [order("0"), order("2147483647")])]),
      el("Summary", [["CreateDate", now], ["ChangeDate", now]], [el("ParameterList")]),
      el("Contract", [["CreateDate", now], ["ChangeDate", now]], [el("ParameterList", [], [el("Parameter", [["Name", "SkontoUSE"], ["Value", "0"]]), el("Parameter", [["Name", "HoldsUSE"], ["Value", "0"]])])]),
    ]),
    el("ParameterList"),
  ]);
}

export function createProject(name: string): Project {
  const now = avaNow();
  return { format: "wonga-project", name, description: "", client: "", author: "", vatRate: "19", currencySymbol: "€", lvs: [], createdAt: now, modifiedAt: now };
}

/** Updates the cached totals and title of one LV in the project (after saving that LV). */
export function updateProjectLv(project: Project, fileName: string, lv: Lv): Project {
  const t = compute(lv);
  const ref: ProjectLvRef = { fileName, title: lv.meta.lvName, vatRate: avaNum(lv.settings.vatRate), net: avaNum(t.net.toString()), gross: avaNum(t.gross.toString()) };
  const lvs = project.lvs.some((l) => l.fileName === fileName) ? project.lvs.map((l) => (l.fileName === fileName ? ref : l)) : [...project.lvs, ref];
  return { ...project, lvs };
}

export function writeAsproj(project: Project): string {
  const now = avaNow();
  const doc: XDoc = project.legacy
    ? { ...project.legacy.doc, root: cloneX(project.legacy.doc.root) }
    : { prolog: "", epilog: "\r\n", root: el("AVAPLANProject", [["V", "V1.0"]], [el("Project", [["CreateDate", now], ["ChangeDate", now]], [el("ParameterList"), el("ProjLVList")])]) };
  const pr = child(doc.root, "Project")!;
  let changed = false;
  const sp = (n: XNode, k: string, v: string | undefined, keepIfMissing = true) => {
    if (keepIfMissing && v === "" && !params(n).has(k)) return;
    changed = setParam(n, k, v) || changed;
  };
  sp(pr, "ProjName", project.name);
  sp(pr, "ProjBez", project.description);
  sp(pr, "ProjAGAdr", project.client);
  sp(pr, "ProjLVErsteller", project.author);
  sp(pr, "ProjMwSt", project.vatRate);
  sp(pr, "ProjWaehrung", project.currencySymbol);

  let list = child(pr, "ProjLVList");
  if (!list) {
    list = el("ProjLVList");
    pr.c.push(list);
  }
  const existing = new Map(children(list, "ProjLVItem").map((it) => [attr(it, "FileName") ?? "", it]));
  const items: XNode[] = [];
  for (const ref of project.lvs) {
    let it = existing.get(ref.fileName);
    let itemChanged = false;
    if (!it) {
      it = newProjLvItem(ref.fileName, now);
      itemChanged = true;
    }
    const plv = child(it, "ProjLV")!;
    const bl = child(plv, "BieterList")!;
    let b0 = bl.c.find((b) => attr(b, "BieterID") === "0");
    if (!b0) {
      b0 = el("Bieter", [["CreateDate", now], ["ChangeDate", now], ["BieterID", "0"], ["Mirrored", "false"]], [el("ParameterList")]);
      bl.c.push(b0);
    }
    itemChanged = setParam(b0, "GB", ref.net) || itemChanged;
    itemChanged = setParam(b0, "GBBrutto", ref.gross) || itemChanged;
    itemChanged = setParam(plv, "Text1", ref.title) || itemChanged;
    itemChanged = setParam(plv, "LVMwSt", ref.vatRate) || itemChanged;
    if (itemChanged) {
      setAttr(it, "ChangeDate", now);
      setAttr(plv, "ChangeDate", now);
      setAttr(b0, "ChangeDate", now);
      changed = true;
    }
    items.push(it);
  }
  if (items.length !== children(list, "ProjLVItem").length) changed = true;
  list.c = items;
  if (changed) setAttr(pr, "ChangeDate", now);
  return serializeXml(doc);
}

/** AVAPLAN-Projekt lesen; errors are logged with file name and an excerpt. */
export function readAsproj(data: string | Uint8Array, file?: string): Project {
  try {
    return readAsprojInner(data);
  } catch (err) {
    log.error("asproj", "AVAPLAN-Projekt lesen fehlgeschlagen", { file, bytes: data.length, excerpt: typeof data === "string" ? snippet(data) : undefined, ...errorInfo(err) });
    throw err;
  }
}
