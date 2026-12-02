/**
 * Platform bridge. In the Tauri app it uses the native commands from src-tauri
 * (file locks, backups, atomic save). In a plain browser (preview, tests) it
 * falls back to file input and downloads.
 */
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog, ask } from "@tauri-apps/plugin-dialog";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface OpenedDoc {
  path: string;
  name: string;
  content: string;
  readOnly: boolean;
  lockedBy: string | null;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

function pickBrowserFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

function download(name: string, data: string | Uint8Array, mime: string) {
  const blob = new Blob([data as BlobPart], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function pickAndOpenDoc(filters: FileFilter[]): Promise<OpenedDoc | null> {
  if (isTauri) {
    const path = await openDialog({ multiple: false, filters });
    if (!path || Array.isArray(path)) return null;
    const r = await invoke<{ content: string; readOnly: boolean; lockedBy: string | null }>("doc_open", { path });
    return { path, name: baseName(path), ...r };
  }
  const f = await pickBrowserFile(filters.flatMap((x) => x.extensions.map((e) => "." + e)).join(","));
  if (!f) return null;
  return { path: f.name, name: f.name, content: await f.text(), readOnly: false, lockedBy: null };
}

/** Returns the chosen path (Tauri) or file name (browser), or null if cancelled. */
export async function saveDoc(path: string | null, suggested: string, content: string, filters: FileFilter[]): Promise<string | null> {
  if (isTauri) {
    let target = path;
    if (!target) {
      target = await saveDialog({ defaultPath: suggested, filters });
      if (!target) return null;
    }
    await invoke("doc_save", { path: target, content });
    return target;
  }
  const name = path ?? suggested;
  download(name, content, "application/json");
  return name;
}

export interface OpenedBytes {
  path: string;
  name: string;
  bytes: Uint8Array;
  readOnly: boolean;
  lockedBy: string | null;
}

export const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
export const joinPath = (dir: string, name: string) => (dir ? dir + name : name);

/** Pick a document and open it with a lock (Tauri) or read it (browser). */
export async function pickAndOpenBytes(filters: FileFilter[]): Promise<OpenedBytes | null> {
  if (isTauri) {
    const path = await openDialog({ multiple: false, filters });
    if (!path || Array.isArray(path)) return null;
    return openBytesAt(path);
  }
  const f = await pickBrowserFile(filters.flatMap((x) => x.extensions.map((e) => "." + e)).join(","));
  if (!f) return null;
  return { path: f.name, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), readOnly: false, lockedBy: null };
}

/** Open a known path with lock (Tauri only), e.g. an LV of an opened project. */
export async function openBytesAt(path: string): Promise<OpenedBytes> {
  const r = await invoke<{ bytes: number[]; readOnly: boolean; lockedBy: string | null }>("doc_open_bytes", { path });
  return { path, name: baseName(path), bytes: new Uint8Array(r.bytes), readOnly: r.readOnly, lockedBy: r.lockedBy };
}

/** Save bytes to the document path (with backup) or ask for a path. Returns the path or null. */
export async function saveDocBytes(path: string | null, suggested: string, bytes: Uint8Array, filters: FileFilter[]): Promise<string | null> {
  if (isTauri) {
    let target = path;
    if (!target) {
      target = await saveDialog({ defaultPath: suggested, filters });
      if (!target) return null;
    }
    await invoke("doc_save_bytes", { path: target, bytes: Array.from(bytes) });
    return target;
  }
  const name = path ?? suggested;
  download(baseName(name), bytes, "application/octet-stream");
  return name;
}

/** Save text to a known path with backup (Tauri only). */
export async function saveTextAt(path: string, content: string): Promise<void> {
  if (isTauri) await invoke("doc_save", { path, content });
}

export async function closeDoc(path: string | null): Promise<void> {
  if (isTauri && path) await invoke("doc_close", { path }).catch(() => undefined);
}

export async function pickAndReadBytes(filters: FileFilter[]): Promise<{ name: string; bytes: Uint8Array } | null> {
  if (isTauri) {
    const path = await openDialog({ multiple: false, filters });
    if (!path || Array.isArray(path)) return null;
    const bytes = await invoke<number[]>("file_read_bytes", { path });
    return { name: baseName(path), bytes: new Uint8Array(bytes) };
  }
  const f = await pickBrowserFile(filters.flatMap((x) => x.extensions.map((e) => "." + e)).join(","));
  if (!f) return null;
  return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
}

export async function writeBytesAs(suggested: string, bytes: Uint8Array, filters: FileFilter[], mime = "application/octet-stream"): Promise<boolean> {
  if (isTauri) {
    const path = await saveDialog({ defaultPath: suggested, filters });
    if (!path) return false;
    await invoke("file_write_bytes", { path, bytes: Array.from(bytes) });
    return true;
  }
  download(suggested, bytes, mime);
  return true;
}

export async function confirmDialog(message: string): Promise<boolean> {
  if (isTauri) return ask(message, { kind: "warning" });
  return window.confirm(message);
}

export async function appInfo(): Promise<{ version: string; os: string; user: string; host: string }> {
  if (isTauri) return invoke("app_info");
  return { version: "0.1.0", os: "browser", user: "", host: "" };
}

/** Read a file if it exists (Tauri only). Missing or unreadable files return null. */
export async function readBytesAt(path: string): Promise<Uint8Array | null> {
  if (!isTauri) return null;
  try {
    return new Uint8Array(await invoke<number[]>("file_read_bytes", { path }));
  } catch {
    return null;
  }
}

/** Write a file without backup or lock, e.g. a "_quote" sidecar (Tauri only). */
export async function writeBytesAt(path: string, bytes: Uint8Array | string): Promise<void> {
  if (!isTauri) return;
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  await invoke("file_write_bytes", { path, bytes: Array.from(b) });
}

/** Browser download of a generated file (no-op in Tauri). */
export function downloadFile(name: string, data: string | Uint8Array, mime = "application/octet-stream"): void {
  if (!isTauri) download(name, data, mime);
}

/** Pick any file and return name, bytes (Tauri and browser). Alias with a clearer name. */
export const pickFile = pickAndReadBytes;

/* ---------- logging (see docs/LOGGING.md) ---------- */

/** Routes core log entries to the Rust log file (desktop) and the console. Installs global error handlers. */
export function installLogging(setLogSink: (fn: (e: { level: string; area: string; message: string; context?: Record<string, unknown> }) => void) => unknown, log: { error: (area: string, message: string, context?: Record<string, unknown>) => void }): void {
  setLogSink((e) => {
    const out = e.level === "error" ? console.error : e.level === "warn" ? console.warn : console.log;
    out(`[${e.area}] ${e.message}`, e.context ?? "");
    if (isTauri) invoke("log_write", { level: e.level, area: e.area, message: e.message, context: e.context ?? null }).catch(() => undefined);
  });
  window.addEventListener("error", (ev) => {
    log.error("ui", "Unbehandelter Fehler", { message: String(ev.message), file: ev.filename, line: ev.lineno, col: ev.colno, stack: ev.error instanceof Error ? ev.error.stack : undefined });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev.reason;
    log.error("ui", "Unbehandelte Promise-Ablehnung", { message: r instanceof Error ? r.message : String(r), stack: r instanceof Error ? r.stack : undefined });
  });
}

export async function logOpenDir(): Promise<void> {
  if (isTauri) await invoke("log_open_dir");
}

/** Asks for a target .zip and writes the log bundle. Returns the number of files, or null if cancelled. */
export async function logExportBundle(suggested: string): Promise<number | null> {
  if (!isTauri) return null;
  const path = await saveDialog({ defaultPath: suggested, filters: [{ name: "Zip", extensions: ["zip"] }] });
  if (!path) return null;
  return await invoke<number>("log_export_bundle", { targetPath: path });
}

/* ---------- project wizard ---------- */

/** Pick a folder (Tauri only). Returns null in the browser or when cancelled. */
export async function pickDirectory(defaultPath?: string): Promise<string | null> {
  if (!isTauri) return null;
  const p = await openDialog({ directory: true, multiple: false, defaultPath });
  return !p || Array.isArray(p) ? null : p;
}

/** Create a folder with all parents (Tauri only). */
export async function dirCreate(path: string): Promise<void> {
  if (isTauri) await invoke("dir_create", { path });
}

/** True if the path exists (Tauri only; always false in the browser). */
export async function fileExists(path: string): Promise<boolean> {
  if (!isTauri) return false;
  try { return await invoke<boolean>("file_exists", { path }); } catch { return false; }
}

/** Path separator of a folder path ("\\" on Windows paths, else "/"). */
export const sepOf = (dir: string) => (dir.includes("\\") && !dir.includes("/") ? "\\" : "/");
/** Joins a folder and a name and makes sure exactly one separator is between them. */
export const joinDir = (dir: string, name: string) => (!dir ? name : /[\\/]$/.test(dir) ? dir + name : dir + sepOf(dir) + name);
