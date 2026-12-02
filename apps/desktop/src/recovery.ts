/**
 * Automatic recovery (see docs/ARCHITEKTUR.md, "Wiederherstellung").
 *
 * Every 2 minutes and before risky actions the app writes the current state
 * (LV as .aslv bytes, its "_quote" sidecar, the .asproj and its sidecar) as one
 * JSON snapshot per session. Desktop: app_data_dir/recovery/<session>.json via
 * Rust commands. Browser: localStorage key "quote.recovery.<session>".
 * A clean end deletes the snapshot of the session, so snapshots found at start
 * belong to sessions that did not end cleanly.
 */
import { invoke } from "@tauri-apps/api/core";
import { log, errorInfo } from "@ava/core";
import { isTauri } from "./platform";

export const RECOVERY_INTERVAL_MS = 2 * 60 * 1000;
/** Browser: larger snapshots are not stored (localStorage holds about 5 MB per site). */
export const BROWSER_MAX_CHARS = 3_500_000;
const LS_PREFIX = "quote.recovery.";

export interface RecoverySnapshot {
  version: 1;
  session: string;
  savedAt: string;
  reason: string;
  doc: { name: string; path: string | null; dirty: boolean; aslv: string; sidecar: string | null } | null;
  project: { fileName: string | null; path: string | null; asproj: string; sidecar: string | null } | null;
}

export interface RecoveryEntry {
  session: string;
  savedAt: string;
  docName: string;
  projectName: string | null;
  dirty: boolean;
}

/** Session id of this app start (file name safe). */
export const SESSION = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;

export function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function entryOf(s: RecoverySnapshot): RecoveryEntry {
  return { session: s.session, savedAt: s.savedAt, docName: s.doc?.name ?? "", projectName: s.project?.fileName ?? null, dirty: !!s.doc?.dirty };
}

let lastWritten = "";

/** Writes the snapshot of this session. Unchanged content is not written again. Never throws. */
export async function writeSnapshot(s: RecoverySnapshot): Promise<boolean> {
  try {
    const key = JSON.stringify({ ...s, savedAt: "", reason: "" });
    if (key === lastWritten) return false;
    const text = JSON.stringify(s);
    if (isTauri) {
      await invoke("recovery_write", { session: s.session, content: text });
    } else {
      if (text.length > BROWSER_MAX_CHARS) {
        log.warn("recovery", "Wiederherstellungsstand zu groß für den Browser-Speicher, übersprungen", { chars: text.length });
        return false;
      }
      localStorage.setItem(LS_PREFIX + s.session, text);
    }
    lastWritten = key;
    return true;
  } catch (e) {
    log.warn("recovery", "Wiederherstellungsstand nicht geschrieben", { reason: s.reason, ...errorInfo(e) });
    return false;
  }
}

/** Snapshots of earlier sessions that did not end cleanly, newest first. includeOwn adds this session (after a caught crash). */
export async function listSnapshots(includeOwn = false): Promise<RecoverySnapshot[]> {
  const out: RecoverySnapshot[] = [];
  try {
    if (isTauri) {
      const texts = await invoke<string[]>("recovery_list", { exclude: includeOwn ? "" : SESSION });
      for (const t of texts) {
        try { out.push(JSON.parse(t) as RecoverySnapshot); } catch { /* broken file, skipped */ }
      }
    } else {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k?.startsWith(LS_PREFIX) || (!includeOwn && k === LS_PREFIX + SESSION)) continue;
        try { out.push(JSON.parse(localStorage.getItem(k) ?? "") as RecoverySnapshot); } catch { /* skipped */ }
      }
    }
  } catch (e) {
    log.warn("recovery", "Wiederherstellungsstände nicht lesbar", errorInfo(e));
  }
  return out.filter((s) => s && s.version === 1 && s.session).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export const entriesOf = (list: RecoverySnapshot[]) => list.map(entryOf);

/** Deletes the snapshot of one session (default: this one). */
export async function deleteSnapshot(session = SESSION): Promise<void> {
  try {
    if (isTauri) await invoke("recovery_delete", { session });
    else localStorage.removeItem(LS_PREFIX + session);
    if (session === SESSION) lastWritten = "";
  } catch (e) {
    log.warn("recovery", "Wiederherstellungsstand nicht gelöscht", { session, ...errorInfo(e) });
  }
}

/**
 * Desktop: the Rust side deletes the snapshot of this session at a clean exit
 * only while the window reports itself alive (heartbeat) and keep is false.
 * keep = true after a caught crash, so the state survives closing the window.
 */
export async function heartbeat(keep = false): Promise<void> {
  if (!isTauri) return;
  try { await invoke("recovery_heartbeat", { session: SESSION, keep }); } catch { /* old shell without the command */ }
}

let keepInBrowser = false;
/** Marks the session as "keep the snapshot" (after a caught error). */
export function keepSnapshot(): void {
  keepInBrowser = true;
  void heartbeat(true);
}

/** Browser: closing the tab normally ends the session cleanly. */
export function installBrowserCleanExit(): void {
  if (isTauri) return;
  window.addEventListener("pagehide", () => {
    if (!keepInBrowser) {
      try { localStorage.removeItem(LS_PREFIX + SESSION); } catch { /* ignore */ }
    }
  });
}

/** Last snapshot builder registered by App; used by the outermost error boundary. */
let builder: ((reason: string) => RecoverySnapshot | null) | null = null;
export function registerSnapshotBuilder(fn: typeof builder): void {
  builder = fn;
}

/** Builds and writes a snapshot now (e.g. before an export). */
export async function snapshotNow(reason: string): Promise<void> {
  try {
    const s = builder?.(reason);
    if (s) await writeSnapshot(s);
  } catch (e) {
    log.warn("recovery", "Wiederherstellungsstand nicht erstellt", { reason, ...errorInfo(e) });
  }
}
