/**
 * Bridge to project functions that the core package is getting (createProject
 * from master data, naming, sidecar rename, logo box). Until they exist in
 * @ava/core, simple fallbacks below are used. Every fallback is marked
 * "TODO core:" and is used only when the core export is missing.
 */
import * as core from "@ava/core";
import { CURRENCY_PRESETS, createLv, updateProjectLv, type Lv, type Project } from "@ava/core";

const C = core as unknown as Record<string, unknown>;
/** True once the core ships the new project API (checked by one marker export). */
const hasNewProjectApi = typeof C.createLvForProject === "function";

export interface ProjectMaster {
  client: string;
  clientAddress: string;
  project: string;
  description: string;
  creator: string;
  vatRate: string;
  currency: string;
  date: Date;
}

/* ------------------------------------------------------------------ naming */

const pad = (n: number) => String(n).padStart(2, "0");
const yymmdd = (d: Date) => `${pad(d.getFullYear() % 100)}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const hhmmss = (d: Date) => `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
/** File-safe part: no reserved characters, spaces become "-". */
export const filePart = (s: string) => s.replace(/[\\/:*?"<>|_]/g, " ").trim().replace(/\s+/g, "-");

/** "YYMMDD_Kunde_Projekt" */
export function projectFileBase(master: Pick<ProjectMaster, "client" | "project">, date: Date): string {
  if (typeof C.projectFileBase === "function") return (C.projectFileBase as typeof projectFileBase)(master, date);
  // TODO core: fallback until packages/core/src/naming.ts exists
  return [yymmdd(date), filePart(master.client), filePart(master.project)].filter(Boolean).join("_");
}

export function projectFileName(master: Pick<ProjectMaster, "client" | "project">, date: Date): string {
  if (typeof C.projectFileName === "function") return (C.projectFileName as typeof projectFileName)(master, date);
  // TODO core: fallback
  return `${projectFileBase(master, date)}.asproj`;
}

/** "YYMMDD_Kunde_Projekt_<LV-Name>.aslv"; accepts the base string or the master data plus date. */
export function lvFileName(base: string, lvName: string): string {
  if (typeof C.lvFileName === "function") return (C.lvFileName as typeof lvFileName)(base, lvName);
  // TODO core: fallback
  return `${[base, filePart(lvName)].filter(Boolean).join("_")}.aslv`;
}

/** "YYMMDD_Kunde_Projekt_Budget_HHMMSS.xlsx"; kind "Preisspiegel" for the price comparison. */
export function budgetFileName(master: Pick<ProjectMaster, "client" | "project">, date: Date, kind = "Budget"): string {
  if (kind === "Budget" && typeof C.budgetFileName === "function") return (C.budgetFileName as (m: typeof master, d: Date) => string)(master, date);
  // TODO core: fallback (and the "_Preisspiegel_" variant)
  return `${projectFileBase(master, date)}_${kind}_${hhmmss(date)}.xlsx`;
}

/** Base name of an existing project file, e.g. "261126_BEC_4-0" from "C:\\x\\261126_BEC_4-0.asproj". */
export const baseOfProjectPath = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.asproj$/i, "");

/* --------------------------------------------------------------- projects */

/** Master data of an opened project, for dialogs. */
export function projectMaster(p: Project): ProjectMaster {
  if (typeof C.projectMasterOf === "function") {
    const m = (C.projectMasterOf as (p: Project) => Partial<ProjectMaster>)(p);
    const code = CURRENCY_PRESETS.find((c) => c.symbol === m.currency || c.code === m.currency)?.code ?? "EUR";
    return { client: m.client ?? "", clientAddress: m.clientAddress ?? "", project: m.project ?? "", description: m.description ?? "", creator: m.creator ?? "", vatRate: m.vatRate || "19", currency: code, date: new Date() };
  }
  // TODO core: fallback
  const [client = "", ...addr] = (p.client ?? "").split(/\r?\n/);
  return {
    client, clientAddress: addr.join("\n"), project: p.name, description: p.description, creator: p.author,
    vatRate: p.vatRate || "19", currency: CURRENCY_PRESETS.find((c) => c.symbol === p.currencySymbol)?.code ?? "EUR", date: new Date(),
  };
}

export function createProjectFromMaster(master: ProjectMaster): Project {
  if (hasNewProjectApi) return (C.createProject as (m: ProjectMaster) => Project)(master);
  // TODO core: fallback, stores client and address in ProjAGAdr (first line = company)
  const p = core.createProject(master.project);
  return applyMaster(p, master);
}

function applyMaster(p: Project, m: ProjectMaster): Project {
  const cur = CURRENCY_PRESETS.find((c) => c.code === m.currency) ?? CURRENCY_PRESETS[0];
  return {
    ...p,
    name: m.project,
    description: m.description,
    client: [m.client, m.clientAddress].filter((x) => x.trim()).join("\n"),
    author: m.creator,
    vatRate: m.vatRate || "19",
    currencySymbol: cur.symbol,
  };
}

/** Changes the master data of a project (fallback for the master data dialog). */
export function updateProjectMaster(p: Project, m: ProjectMaster): Project {
  if (typeof C.setProjectMaster === "function") return (C.setProjectMaster as typeof updateProjectMaster)(p, m);
  // TODO core: fallback
  return applyMaster(p, m);
}

/** New LV with the master data of the project. */
export function createLvForProject(project: Project, lvName: string): Lv {
  if (hasNewProjectApi) return (C.createLvForProject as typeof createLvForProject)(project, lvName);
  // TODO core: fallback
  const lv = createLv({ meta: { ...createLv().meta, lvName } });
  syncProjectMasterToLv(project, lv);
  return lv;
}

/** Adds the LV to the project list (cached title and totals). */
export function addLvToProject(project: Project, fileName: string, lv: Lv): Project {
  if (typeof C.addLvToProject === "function") return (C.addLvToProject as typeof addLvToProject)(project, fileName, lv);
  // TODO core: fallback
  return updateProjectLv(project, fileName, lv);
}

/** Copies project name, client, creator, VAT and currency into the LV (in place). */
export function syncProjectMasterToLv(project: Project, lv: Lv): void {
  if (typeof C.syncProjectMasterToLv === "function") return void (C.syncProjectMasterToLv as typeof syncProjectMasterToLv)(project, lv);
  // TODO core: fallback
  const cur = CURRENCY_PRESETS.find((c) => c.symbol === project.currencySymbol);
  lv.meta.projectName = project.name;
  lv.meta.projectDescription = project.description;
  lv.meta.client = project.client;
  lv.meta.author = project.author;
  if (project.vatRate) lv.settings.vatRate = project.vatRate;
  if (cur && lv.settings.currency.code !== cur.code) lv.settings.currency = { ...cur };
}

/** Removes an LV from the project list. The file stays on disk. */
export function removeLvFromProject(project: Project, fileName: string): Project {
  if (typeof C.removeLvFromProject === "function") return (C.removeLvFromProject as typeof removeLvFromProject)(project, fileName);
  // TODO core: fallback (writeAsproj must drop the ProjLVItem as well, see open points)
  return { ...project, lvs: project.lvs.filter((r) => r.fileName.toLowerCase() !== fileName.toLowerCase()) };
}

/** Renames the LV title in the project list; the file name stays. */
export function renameProjectLv(project: Project, fileName: string, title: string): Project {
  if (typeof C.renameProjectLv === "function") return (C.renameProjectLv as typeof renameProjectLv)(project, fileName, title);
  // TODO core: fallback
  return { ...project, lvs: project.lvs.map((r) => (r.fileName === fileName ? { ...r, title } : r)) };
}

/* ---------------------------------------------------------------- sidecar */

/** "<file>_quote", written on save. */
export function sidecarPath(path: string): string {
  if (typeof C.legacySidecarNames === "function") return core.sidecarName(path);
  // TODO core: fallback until sidecar.ts uses "_quote"
  return path + "_quote";
}

/** Old sidecar names, read when no "_quote" file exists. */
export function legacySidecarPaths(path: string): string[] {
  if (typeof C.legacySidecarNames === "function") return (C.legacySidecarNames as (p: string) => string[])(path);
  // TODO core: fallback
  return [path + "_wonga"];
}

/* ------------------------------------------------------------------- logo */

export interface LogoBox { heightPx: number; maxWidthPx: number; exportHeightCm: number; exportMaxWidthCm: number }

/** Export size from the core (LOGO_BOX in cm); the pixel box for stored logos is fixed here. */
const coreBox = C.LOGO_BOX as { heightCm?: number; maxWidthCm?: number } | undefined;
export const LOGO_BOX: LogoBox = { heightPx: 120, maxWidthPx: 500, exportHeightCm: coreBox?.heightCm ?? 1.2, exportMaxWidthCm: coreBox?.maxWidthCm ?? 5 };

/** Pixel size inside the stored logo box (height 120 px, max. width 500 px), aspect ratio kept. */
export function fitLogoPx(w: number, h: number): { width: number; height: number } {
  if (!w || !h) return { width: 0, height: 0 };
  let height = LOGO_BOX.heightPx;
  let width = (w / h) * height;
  if (width > LOGO_BOX.maxWidthPx) { width = LOGO_BOX.maxWidthPx; height = (h / w) * width; }
  return { width: Math.round(width), height: Math.round(height) };
}
