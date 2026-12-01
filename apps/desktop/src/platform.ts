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

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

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
