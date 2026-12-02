//! Quote: native Hülle. Dateizugriff mit Sperrdatei und Sicherungsständen.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

pub mod logging;
pub mod recovery;

const MAX_BACKUPS: usize = 20;
const LOCK_MAX_AGE_HOURS: i64 = 24;
const BACKUP_DIR: &str = ".quote-backup";

// ---------- Datentypen ----------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LockInfo {
    pub user: String,
    pub host: String,
    pub pid: u32,
    pub since: chrono::DateTime<chrono::Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    pub content: String,
    pub read_only: bool,
    pub locked_by: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenBytesResult {
    pub bytes: Vec<u8>,
    pub read_only: bool,
    pub locked_by: Option<String>,
}

#[derive(Serialize)]
pub struct AppInfo {
    pub version: String,
    pub os: String,
    pub user: String,
    pub host: String,
}

/// Pfade, für die diese Instanz eine Sperre hält.
#[derive(Default)]
pub struct LockRegistry(pub Mutex<HashSet<PathBuf>>);

// ---------- Hilfsfunktionen ----------

pub fn current_user() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "unbekannt".into())
}

pub fn current_host() -> String {
    hostname::get()
        .ok()
        .and_then(|h| h.into_string().ok())
        .unwrap_or_else(|| "unbekannt".into())
}

fn own_lock() -> LockInfo {
    LockInfo {
        user: current_user(),
        host: current_host(),
        pid: std::process::id(),
        since: chrono::Utc::now(),
    }
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

pub fn lock_path(path: &Path) -> PathBuf {
    append_suffix(path, ".lock.json")
}

fn pid_alive(pid: u32) -> bool {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new();
    let p = Pid::from_u32(pid);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[p]), true, ProcessRefreshKind::nothing());
    sys.process(p).is_some()
}

fn is_own(lock: &LockInfo) -> bool {
    lock.host == current_host() && lock.pid == std::process::id()
}

fn is_stale(lock: &LockInfo) -> bool {
    let age = chrono::Utc::now() - lock.since;
    if age > chrono::Duration::hours(LOCK_MAX_AGE_HOURS) {
        return true;
    }
    lock.host == current_host() && !pid_alive(lock.pid)
}

fn read_lock(path: &Path) -> Option<LockInfo> {
    let txt = fs::read_to_string(lock_path(path)).ok()?;
    serde_json::from_str(&txt).ok()
}

/// Liefert die fremde, gültige Sperre, falls vorhanden.
pub fn foreign_lock(path: &Path) -> Option<LockInfo> {
    read_lock(path).filter(|l| !is_own(l) && !is_stale(l))
}

/// Versucht die Sperre zu setzen. Gibt `Some("user@host")` zurück, wenn ein anderer sperrt.
pub fn acquire_lock(path: &Path) -> Result<Option<String>, String> {
    if let Some(l) = foreign_lock(path) {
        return Ok(Some(format!("{}@{}", l.user, l.host)));
    }
    let json = serde_json::to_string_pretty(&own_lock()).map_err(|e| e.to_string())?;
    fs::write(lock_path(path), json).map_err(|e| format!("Sperre konnte nicht geschrieben werden: {e}"))?;
    Ok(None)
}

pub fn release_lock(path: &Path) {
    if let Some(l) = read_lock(path) {
        if is_own(&l) {
            let _ = fs::remove_file(lock_path(path));
        }
    }
}

fn backup_stamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

/// Kopiert die bestehende Datei nach `<dir>/.quote-backup/<name>.<stamp>` und behält die neuesten `keep`.
pub fn make_backup(path: &Path, stamp: &str, keep: usize) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .ok_or("Ungültiger Dateiname")?
        .to_string_lossy()
        .to_string();
    let bdir = dir.join(BACKUP_DIR);
    fs::create_dir_all(&bdir).map_err(|e| format!("Sicherungsordner: {e}"))?;
    fs::copy(path, bdir.join(format!("{name}.{stamp}"))).map_err(|e| format!("Sicherung: {e}"))?;

    let prefix = format!("{name}.");
    let mut list: Vec<String> = fs::read_dir(&bdir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| {
            n.strip_prefix(&prefix)
                .map(|s| s.len() == 15 && s.as_bytes()[8] == b'-' && s.chars().filter(|c| c.is_ascii_digit()).count() == 14)
                .unwrap_or(false)
        })
        .collect();
    list.sort(); // Zeitstempel sortieren lexikografisch = chronologisch
    while list.len() > keep {
        let oldest = list.remove(0);
        let _ = fs::remove_file(bdir.join(oldest));
    }
    Ok(())
}

fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = append_suffix(path, ".tmp");
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(data).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    make_backup(path, &backup_stamp(), MAX_BACKUPS)?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        // fsync des Ordners (nur Unix sinnvoll)
        #[cfg(unix)]
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
        #[cfg(not(unix))]
        let _ = dir;
    }
    Ok(())
}

pub fn save_impl(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(l) = foreign_lock(path) {
        return Err(format!("Datei ist gesperrt von {}@{}", l.user, l.host));
    }
    match write_atomic(path, data) {
        Ok(()) => Ok(()),
        Err(e) => {
            let rescue = append_suffix(path, "~");
            let _ = fs::write(&rescue, data);
            let _ = fs::remove_file(append_suffix(path, ".tmp"));
            Err(format!(
                "Speichern fehlgeschlagen ({e}). Inhalt gesichert in {}",
                rescue.display()
            ))
        }
    }
}

fn register(state: &LockRegistry, path: &Path) {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf());
}

fn open_common(state: &LockRegistry, path: &Path) -> Result<(bool, Option<String>), String> {
    if !path.exists() {
        return Err(format!("Datei nicht gefunden: {}", path.display()));
    }
    let locked_by = acquire_lock(path)?;
    if locked_by.is_none() {
        register(state, path);
    }
    Ok((locked_by.is_some(), locked_by))
}

// ---------- Commands ----------

/// Runs a command body and turns a panic into an error result, so a bug in one
/// command never ends the app (sync commands run on the main thread, where a
/// panic would abort the process). The panic hook has already logged it.
pub fn guarded<T>(op: &str, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(r) => r,
        Err(p) => {
            let msg = p
                .downcast_ref::<&str>()
                .map(|s| s.to_string())
                .or_else(|| p.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "panic".into());
            logging::write("error", "panic", &format!("{op}: Panic abgefangen"), Some(serde_json::json!({ "op": op, "error": msg })));
            Err(format!("Interner Fehler in {op}: {msg}"))
        }
    }
}

/// Logs a failed file command with path and error, passes the result through.
fn logged<T>(op: &str, path: &str, r: Result<T, String>) -> Result<T, String> {
    if let Err(e) = &r {
        logging::write("error", "file", &format!("{op} fehlgeschlagen"), Some(serde_json::json!({ "op": op, "path": path, "error": e })));
    }
    r
}

#[tauri::command]
fn doc_open(state: tauri::State<LockRegistry>, path: String) -> Result<OpenResult, String> {
    let p2 = path.clone();
    let r = guarded("doc_open", || -> Result<OpenResult, String> {
        let p = PathBuf::from(&path);
        let content = fs::read_to_string(&p).map_err(|e| format!("Lesen fehlgeschlagen: {e}"))?;
        let (read_only, locked_by) = open_common(&state, &p)?;
        Ok(OpenResult { content, read_only, locked_by })
    });
    logged("doc_open", &p2, r)
}

#[tauri::command]
fn doc_open_bytes(state: tauri::State<LockRegistry>, path: String) -> Result<OpenBytesResult, String> {
    let p2 = path.clone();
    let r = guarded("doc_open_bytes", || -> Result<OpenBytesResult, String> {
        let p = PathBuf::from(&path);
        let bytes = fs::read(&p).map_err(|e| format!("Lesen fehlgeschlagen: {e}"))?;
        let (read_only, locked_by) = open_common(&state, &p)?;
        Ok(OpenBytesResult { bytes, read_only, locked_by })
    });
    logged("doc_open_bytes", &p2, r)
}

#[tauri::command]
fn doc_save(state: tauri::State<LockRegistry>, path: String, content: String) -> Result<(), String> {
    let p2 = path.clone();
    let r = guarded("doc_save", || -> Result<(), String> {
        let p = PathBuf::from(&path);
        save_impl(&p, content.as_bytes())?;
        if acquire_lock(&p)?.is_none() {
            register(&state, &p);
        }
        Ok(())
    });
    logged("doc_save", &p2, r)
}

#[tauri::command]
fn doc_save_bytes(state: tauri::State<LockRegistry>, path: String, bytes: Vec<u8>) -> Result<(), String> {
    let p2 = path.clone();
    let r = guarded("doc_save_bytes", || -> Result<(), String> {
        let p = PathBuf::from(&path);
        save_impl(&p, &bytes)?;
        if acquire_lock(&p)?.is_none() {
            register(&state, &p);
        }
        Ok(())
    });
    logged("doc_save_bytes", &p2, r)
}

#[tauri::command]
fn doc_close(state: tauri::State<LockRegistry>, path: String) -> Result<(), String> {
    guarded("doc_close", || {
        let p = PathBuf::from(&path);
        release_lock(&p);
        state.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&p);
        Ok(())
    })
}

#[tauri::command]
fn file_read_bytes(path: String) -> Result<Vec<u8>, String> {
    let p2 = path.clone();
    let r = guarded("file_read_bytes", || -> Result<Vec<u8>, String> {
        fs::read(&path).map_err(|e| format!("Lesen fehlgeschlagen: {e}"))
    });
    logged("file_read_bytes", &p2, r)
}

#[tauri::command]
fn file_write_bytes(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let p2 = path.clone();
    let r = guarded("file_write_bytes", || -> Result<(), String> {
        fs::write(&path, bytes).map_err(|e| format!("Schreiben fehlgeschlagen: {e}"))
    });
    logged("file_write_bytes", &p2, r)
}

#[tauri::command]
fn dir_create(path: String) -> Result<(), String> {
    let p2 = path.clone();
    let r = guarded("dir_create", || fs::create_dir_all(&path).map_err(|e| format!("Ordner anlegen fehlgeschlagen: {e}")));
    logged("dir_create", &p2, r)
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    guarded("file_exists", || Ok(Path::new(&path).exists())).unwrap_or(false)
}

#[tauri::command]
fn log_write(level: String, area: String, message: String, context: Option<serde_json::Value>) {
    let _ = guarded("log_write", || {
        logging::write(&level, &area, &message, context);
        Ok(())
    });
}

#[tauri::command]
fn log_dir() -> String {
    logging::dir().map(|d| d.display().to_string()).unwrap_or_default()
}

#[tauri::command]
fn log_open_dir() -> Result<(), String> {
    guarded("log_open_dir", || {
        let d = logging::dir().ok_or("Kein Log-Verzeichnis")?;
        logging::open_dir(d)
    })
}

#[tauri::command]
fn log_export_bundle(app: tauri::AppHandle, target_path: String) -> Result<usize, String> {
    let d = logging::dir().ok_or("Kein Log-Verzeichnis")?;
    let info = serde_json::json!({
        "version": app.package_info().version.to_string(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "created": chrono::Local::now().to_rfc3339(),
    });
    logged("log_export_bundle", &target_path, guarded("log_export_bundle", || logging::export_bundle(d, Path::new(&target_path), info)))
}

fn recovery_dir(state: &recovery::RecoveryState) -> Result<PathBuf, String> {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).dir.clone().ok_or_else(|| "Kein Wiederherstellungsordner".to_string())
}

#[tauri::command]
fn recovery_write(state: tauri::State<recovery::RecoveryState>, session: String, content: String) -> Result<(), String> {
    let r = guarded("recovery_write", || {
        let dir = recovery_dir(&state)?;
        recovery::write(&dir, &session, &content)?;
        let mut i = state.0.lock().unwrap_or_else(|e| e.into_inner());
        i.session = Some(session.clone());
        i.last_beat = Some(std::time::Instant::now());
        Ok(())
    });
    logged("recovery_write", &session, r)
}

#[tauri::command]
fn recovery_list(state: tauri::State<recovery::RecoveryState>, exclude: String) -> Result<Vec<String>, String> {
    guarded("recovery_list", || Ok(recovery::list(&recovery_dir(&state)?, &exclude)))
}

#[tauri::command]
fn recovery_delete(state: tauri::State<recovery::RecoveryState>, session: String) -> Result<(), String> {
    let r = guarded("recovery_delete", || recovery::delete(&recovery_dir(&state)?, &session));
    logged("recovery_delete", &session, r)
}

#[tauri::command]
fn recovery_heartbeat(state: tauri::State<recovery::RecoveryState>, session: String, keep: bool) -> Result<(), String> {
    guarded("recovery_heartbeat", || {
        let mut i = state.0.lock().unwrap_or_else(|e| e.into_inner());
        i.session = Some(recovery::safe_session(&session)?);
        i.last_beat = Some(std::time::Instant::now());
        i.keep = i.keep || keep;
        Ok(())
    })
}

#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS.to_string(),
        user: current_user(),
        host: current_host(),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(LockRegistry::default())
        .manage(recovery::RecoveryState::default())
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                logging::init(dir);
            }
            if let Ok(dir) = app.path().app_data_dir() {
                let rdir = dir.join("recovery");
                let removed = recovery::cleanup(&rdir, recovery::MAX_AGE_DAYS);
                if removed > 0 {
                    logging::write("info", "recovery", "Alte Wiederherstellungsstände gelöscht", Some(serde_json::json!({ "count": removed })));
                }
                app.state::<recovery::RecoveryState>().0.lock().unwrap_or_else(|e| e.into_inner()).dir = Some(rdir);
            }
            logging::write(
                "info",
                "app",
                "Start",
                Some(serde_json::json!({ "version": app.package_info().version.to_string(), "os": std::env::consts::OS })),
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            doc_open,
            doc_open_bytes,
            doc_save,
            doc_save_bytes,
            doc_close,
            file_read_bytes,
            file_write_bytes,
            dir_create,
            file_exists,
            app_info,
            log_write,
            log_dir,
            log_open_dir,
            log_export_bundle,
            recovery_write,
            recovery_list,
            recovery_delete,
            recovery_heartbeat
        ])
        .build(tauri::generate_context!())
        .expect("Fehler beim Start von Quote");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let reg = handle.state::<LockRegistry>();
            for p in reg.0.lock().unwrap_or_else(|e| e.into_inner()).drain() {
                release_lock(&p);
            }
            // Clean exit: delete this session's snapshot, unless the window was dead or asked to keep it.
            let rs = handle.state::<recovery::RecoveryState>();
            let i = rs.0.lock().unwrap_or_else(|e| e.into_inner());
            if let (Some(dir), Some(session)) = (&i.dir, &i.session) {
                if recovery::clean_exit_allowed(&i, std::time::Instant::now()) {
                    let _ = recovery::delete(dir, session);
                    logging::write("info", "app", "Sauber beendet", None);
                } else {
                    logging::write("warn", "recovery", "Beendet ohne Lebenszeichen des Fensters, Wiederherstellungsstand bleibt", Some(serde_json::json!({ "session": session, "keep": i.keep })));
                }
            }
        }
    });
}

// ---------- Tests ----------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn write_lock(path: &Path, l: &LockInfo) {
        fs::write(lock_path(path), serde_json::to_string(l).unwrap()).unwrap();
    }

    #[test]
    fn acquire_and_release_own_lock() {
        let d = tempdir().unwrap();
        let f = d.path().join("a.aslv");
        fs::write(&f, "x").unwrap();
        assert_eq!(acquire_lock(&f).unwrap(), None);
        assert!(lock_path(&f).exists());
        // Erneut öffnen durch dieselbe Instanz: keine Sperre durch andere
        assert_eq!(acquire_lock(&f).unwrap(), None);
        release_lock(&f);
        assert!(!lock_path(&f).exists());
    }

    #[test]
    fn foreign_host_lock_blocks() {
        let d = tempdir().unwrap();
        let f = d.path().join("b.aslv");
        fs::write(&f, "x").unwrap();
        let l = LockInfo { user: "max".into(), host: "anderer-pc".into(), pid: 1, since: chrono::Utc::now() };
        write_lock(&f, &l);
        assert_eq!(acquire_lock(&f).unwrap(), Some("max@anderer-pc".into()));
        assert!(save_impl(&f, b"neu").is_err());
        assert_eq!(fs::read_to_string(&f).unwrap(), "x");
        // fremde Sperre darf nicht entfernt werden
        release_lock(&f);
        assert!(lock_path(&f).exists());
    }

    #[test]
    fn old_lock_is_stale() {
        let d = tempdir().unwrap();
        let f = d.path().join("c.aslv");
        fs::write(&f, "x").unwrap();
        let l = LockInfo {
            user: "max".into(),
            host: "anderer-pc".into(),
            pid: 1,
            since: chrono::Utc::now() - chrono::Duration::hours(25),
        };
        write_lock(&f, &l);
        assert_eq!(acquire_lock(&f).unwrap(), None);
        assert!(is_own(&read_lock(&f).unwrap()));
    }

    #[test]
    fn same_host_dead_pid_is_stale() {
        let d = tempdir().unwrap();
        let f = d.path().join("d.aslv");
        fs::write(&f, "x").unwrap();
        let l = LockInfo { user: "max".into(), host: current_host(), pid: 4_000_000, since: chrono::Utc::now() };
        write_lock(&f, &l);
        assert_eq!(acquire_lock(&f).unwrap(), None);
    }

    #[test]
    fn save_is_atomic_and_creates_backup() {
        let d = tempdir().unwrap();
        let f = d.path().join("e.aslv");
        save_impl(&f, b"v1").unwrap();
        assert!(!d.path().join(BACKUP_DIR).exists());
        save_impl(&f, b"v2").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "v2");
        assert!(!append_suffix(&f, ".tmp").exists());
        let backups: Vec<_> = fs::read_dir(d.path().join(BACKUP_DIR)).unwrap().collect();
        assert_eq!(backups.len(), 1);
    }

    #[test]
    fn backup_rotation_keeps_newest() {
        let d = tempdir().unwrap();
        let f = d.path().join("f.aslv");
        fs::write(&f, "x").unwrap();
        for i in 0..25 {
            let stamp = format!("20250101-1200{:02}", i);
            make_backup(&f, &stamp, MAX_BACKUPS).unwrap();
        }
        let mut names: Vec<String> = fs::read_dir(d.path().join(BACKUP_DIR))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        assert_eq!(names.len(), 20);
        assert_eq!(names[0], "f.aslv.20250101-120005");
        assert_eq!(names[19], "f.aslv.20250101-120024");
    }

    #[test]
    fn panic_in_command_becomes_error() {
        let r: Result<(), String> = guarded("test", || panic!("kaputt"));
        assert!(r.unwrap_err().contains("kaputt"));
        assert_eq!(guarded("test", || Ok(5)).unwrap(), 5);
    }

    #[test]
    fn failed_save_writes_rescue_file() {
        let d = tempdir().unwrap();
        // Ziel ist ein Ordner: rename schlägt fehl
        let f = d.path().join("g.aslv");
        fs::create_dir(&f).unwrap();
        fs::write(f.join("inhalt"), "x").unwrap();
        assert!(save_impl(&f, b"rettung").is_err());
        assert_eq!(fs::read_to_string(append_suffix(&f, "~")).unwrap(), "rettung");
    }
}
