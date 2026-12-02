/**
 * File naming scheme: "YYMMDD_Kunde_Projekt" plus suffixes.
 *   Projekt: 260608_Samsung_UK_BEC_SOW_5.0.asproj
 *   LV:      260608_Samsung_UK_BEC_SOW_5.0_Transport.aslv
 *   Budget:  260608_Samsung_UK_BEC_SOW_5.0_Budget_141503.xlsx
 * Date and time are the local system time.
 */
import type { Project, ProjectMaster } from "./legacy/asproj";
import { projectMasterOf } from "./legacy/asproj";

/** Max length of one name part (customer, project, LV name). */
export const NAME_PART_MAX = 40;

const pad = (n: number) => String(n).padStart(2, "0");

/** "260608" */
export function yymmdd(d: Date = new Date()): string {
  return `${pad(d.getFullYear() % 100)}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** "141503" */
export function hhmmss(d: Date = new Date()): string {
  return `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** Removes \ / : * ? " < > | and control characters, spaces become _, repeated _ collapse, max length. */
export function safeNamePart(s: string, max = NAME_PART_MAX): string {
  const out = (s ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, max)
    .replace(/^[_.]+|[_. ]+$/g, "");
  return out;
}

type MasterLike = Pick<ProjectMaster, "client" | "project"> | Project | null | undefined;

/** Name parts with placeholders "Kunde" and "Projekt" for missing master data (also without project). */
function parts(m: MasterLike): { client: string; project: string } {
  const pm = !m ? { client: "", project: "" } : "format" in m ? projectMasterOf(m) : m;
  return { client: safeNamePart(pm.client ?? "") || "Kunde", project: safeNamePart(pm.project ?? "") || "Projekt" };
}

/** "YYMMDD_Kunde_Projekt". Accepts master data or a read project (client = first line of ProjAGAdr). */
export function projectFileBase(master: MasterLike, date: Date = new Date()): string {
  const { client, project } = parts(master);
  return `${yymmdd(date)}_${client}_${project}`;
}

/** "YYMMDD_Kunde_Projekt.asproj" */
export function projectFileName(master: MasterLike, date: Date = new Date()): string {
  return `${projectFileBase(master, date)}.asproj`;
}

/** "YYMMDD_Kunde_Projekt_<LV-Name>.aslv". base is either master data or a ready file base. */
export function lvFileName(base: MasterLike | string, lvName: string, date: Date = new Date()): string {
  const b = typeof base === "string" ? base.replace(/\.(asproj|aslv)$/i, "") : projectFileBase(base, date);
  return `${b}_${safeNamePart(lvName ?? "") || "LV"}.aslv`;
}

/** "YYMMDD_Kunde_Projekt_Budget_HHMMSS.xlsx" */
export function budgetFileName(master: MasterLike, date: Date = new Date()): string {
  return `${projectFileBase(master, date)}_Budget_${hhmmss(date)}.xlsx`;
}
