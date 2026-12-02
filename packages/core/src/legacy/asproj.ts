/**
 * AVAPLAN project file (.asproj): plain XML without BOM, root <AVAPLANProject>.
 * It lists the LV files of the project (same folder) and caches their totals.
 */
import { errorInfo, log, snippet } from "../log";
import { compute } from "../calc";
import type { Lv } from "../model";
import { createLv } from "../factory";
import type { ProjectExtras } from "../sidecar";
import { avaNow, avaNum } from "./aslv";
import { currencyFromText } from "../currency";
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
  format: "quote-project";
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
  /** quote-only data, saved in "P.asproj_quote" (see sidecar.ts). */
  quote?: ProjectExtras;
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
    format: "quote-project",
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

/** Master data of a project as entered in the "Neues Projekt" dialog. */
export interface ProjectMaster {
  /** Customer name (Kunde), first line of ProjAGAdr. */
  client: string;
  /** Customer address, multi-line; follows the name in ProjAGAdr. */
  clientAddress?: string;
  /** Project name (ProjName). */
  project: string;
  /** Project description (ProjBez). */
  description?: string;
  /** Creator initials or name (ProjLVErsteller). */
  creator?: string;
  /** VAT in percent, default "19". */
  vatRate?: string;
  /** ISO code or symbol, default "€". */
  currency?: string;
  /** Project date, default now. */
  date?: Date;
}

/** ProjAGAdr as AVAPLAN stores it: name and address lines separated by CR LF. */
export function clientAddressText(client: string, address?: string): string {
  return [client, ...(address ?? "").split(/\r?\n/)].map((l) => l.trim()).filter(Boolean).join("\r\n");
}

/** Master data read back from a project (client = first line of ProjAGAdr). */
export function projectMasterOf(project: Project): ProjectMaster {
  const lines = (project.client ?? "").split(/\r?\n/);
  const d = project.createdAt ? new Date(project.createdAt) : undefined;
  return {
    client: (lines[0] ?? "").trim(),
    clientAddress: lines.slice(1).join("\n").trim(),
    project: project.name,
    description: project.description,
    creator: project.author,
    vatRate: project.vatRate,
    currency: project.currencySymbol,
    date: d && !Number.isNaN(d.getTime()) ? d : undefined,
  };
}

/** Required master data for client exports (budget): customer and project name. */
export type RequiredMasterField = "client" | "project";

/** Required master data that are empty in the project; [] when the project is complete. */
export function missingProjectMaster(project: Project | null | undefined): RequiredMasterField[] {
  if (!project) return ["client", "project"];
  const m = projectMasterOf(project);
  const out: RequiredMasterField[] = [];
  if (!m.client.trim()) out.push("client");
  if (!(m.project ?? "").trim()) out.push("project");
  return out;
}

/**
 * New project in the structure AVAPLAN 2017 writes: no XML declaration, root
 * AVAPLANProject V1.0, Project with the six parameters in AVAPLAN order and an
 * empty ProjLVList. A plain string is taken as the project name (old signature).
 */
export function createProject(master: ProjectMaster | string): Project {
  const m: ProjectMaster = typeof master === "string" ? { client: "", project: master } : master;
  const now = avaNow(m.date ?? new Date());
  const P = (n: string, v: string) => el("Parameter", [["Name", n], ["Value", v]]);
  const p: Project = {
    format: "quote-project",
    name: m.project,
    description: m.description ?? "",
    client: clientAddressText(m.client, m.clientAddress),
    author: m.creator ?? "",
    vatRate: avaNum(m.vatRate || "19"),
    currencySymbol: currencyFromText(m.currency ?? "€").symbol,
    lvs: [],
    createdAt: now,
    modifiedAt: now,
  };
  const pr = el("Project", [["CreateDate", now], ["ChangeDate", now]], [
    el("ParameterList", [], [
      P("ProjName", p.name),
      P("ProjBez", p.description),
      P("ProjAGAdr", p.client),
      P("ProjLVErsteller", p.author),
      P("ProjMwSt", p.vatRate),
      P("ProjWaehrung", p.currencySymbol),
    ]),
    el("ProjLVList"),
  ]);
  p.legacy = { doc: { prolog: "", epilog: "\r\n", root: el("AVAPLANProject", [["V", "V1.0"]], [pr]) } };
  return p;
}

/** Changes the master data of a project; the LVs follow with syncProjectMasterToLv. */
export function setProjectMaster(project: Project, master: ProjectMaster): Project {
  return {
    ...project,
    name: master.project,
    description: master.description ?? "",
    client: clientAddressText(master.client, master.clientAddress),
    author: master.creator ?? "",
    vatRate: avaNum(master.vatRate || "19"),
    currencySymbol: currencyFromText(master.currency ?? "€").symbol,
  };
}

/**
 * Copies the project master data into the LV parameters AVAPLAN uses for it:
 * LVPrName (project name), LVPrBez (description), LVAGAdr (client and address),
 * LVErsteller, LVMwSt, LVWaehrung. Mutates and returns the LV.
 */
export function syncProjectMasterToLv(project: Project, lv: Lv): Lv {
  lv.meta.projectName = project.name;
  lv.meta.projectDescription = project.description;
  lv.meta.client = project.client;
  lv.meta.author = project.author;
  lv.settings.vatRate = project.vatRate || "19";
  const c = currencyFromText(project.currencySymbol ?? "€", lv.settings.currency.decimals);
  if (lv.settings.currency.symbol !== c.symbol) lv.settings.currency = c;
  return lv;
}

/** New LV for the project in the AVAPLAN 2017 structure (see templateDoc in aslv.ts). */
export function createLvForProject(project: Project, lvName: string): Lv {
  const lv = createLv();
  lv.meta.lvName = lvName;
  lv.meta.lvNumber = "0000";
  return syncProjectMasterToLv(project, lv);
}

/** Adds the LV as ProjLVItem with the AVAPLAN cache (BieterList, Ordering, Summary, Contract), or updates it. */
export function addLvToProject(project: Project, fileName: string, lv: Lv): Project {
  return updateProjectLv(project, fileName, lv);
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

const sameFile = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Removes an LV from the project list; writeAsproj drops its ProjLVItem. The file stays on disk. */
export function removeLvFromProject(project: Project, fileName: string): Project {
  return { ...project, lvs: project.lvs.filter((r) => !sameFile(r.fileName, fileName)) };
}

/** Renames the cached LV title (ProjLV Text1); the file name stays. */
export function renameProjectLv(project: Project, fileName: string, title: string): Project {
  return { ...project, lvs: project.lvs.map((r) => (sameFile(r.fileName, fileName) ? { ...r, title } : r)) };
}

/**
 * Moves one LV inside the project. ProjLVItem has no index attribute in
 * AVAPLAN 2017, the order is the element order, which writeAsproj follows.
 */
export function moveLvInProject(project: Project, fromIndex: number, toIndex: number): Project {
  const n = project.lvs.length;
  if (fromIndex < 0 || fromIndex >= n || toIndex < 0 || toIndex >= n || fromIndex === toIndex) return project;
  const lvs = [...project.lvs];
  const [m] = lvs.splice(fromIndex, 1);
  lvs.splice(toIndex, 0, m);
  return { ...project, lvs };
}

/** Sets the LV order by file names; unknown names are ignored, missing ones keep their place at the end. */
export function reorderProjectLvs(project: Project, fileNames: string[]): Project {
  const picked = fileNames.map((f) => project.lvs.find((r) => sameFile(r.fileName, f))).filter((r): r is ProjectLvRef => !!r);
  const uniq = [...new Set(picked)];
  return { ...project, lvs: [...uniq, ...project.lvs.filter((r) => !uniq.includes(r))] };
}

/** File name not yet used in the project: "X.aslv", else "X_2.aslv", "X_3.aslv", ... */
export function uniqueLvFileName(project: Project, fileName: string, taken: string[] = []): string {
  const used = [...project.lvs.map((r) => r.fileName), ...taken];
  const base = fileName.replace(/\.aslv$/i, "");
  let name = `${base}.aslv`;
  for (let i = 2; used.some((u) => sameFile(u, name)); i++) name = `${base}_${i}.aslv`;
  return name;
}

/**
 * Takes an existing LV into the project: project master data overwrite the LV
 * master data (syncProjectMasterToLv), the LV name is set and the LV is listed
 * under fileName. The rest of the LV, incl. its legacy XML, stays as it is.
 */
export function importLvIntoProject(project: Project, lv: Lv, lvName: string, fileName: string): { project: Project; lv: Lv } {
  syncProjectMasterToLv(project, lv);
  if (lvName.trim()) lv.meta.lvName = lvName.trim();
  return { project: addLvToProject(project, fileName, lv), lv };
}
