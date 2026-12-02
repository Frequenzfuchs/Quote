//! File logging for wonga.
//!
//! One file per day `wonga-YYYY-MM-DD.log` in the app log directory
//! (Windows `%LOCALAPPDATA%\de.cheil.wonga\logs`, macOS `~/Library/Logs/de.cheil.wonga`,
//! Linux `~/.local/share/de.cheil.wonga/logs`). Each line is one JSON object:
//! `{"time":"2026-12-02T15:04:05.123+01:00","level":"error","area":"file","message":"...","context":{...}}`.
//! Files older than 30 days are deleted at start.

use chrono::{Local, NaiveDate};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const RETENTION_DAYS: i64 = 30;
pub const BUNDLE_DAYS: i64 = 7;
const MAX_FIELD: usize = 4000;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
static WRITE: Mutex<()> = Mutex::new(());

pub fn file_name(date: NaiveDate) -> String {
    format!("wonga-{}.log", date.format("%Y-%m-%d"))
}

fn parse_date(name: &str) -> Option<NaiveDate> {
    let d = name.strip_prefix("wonga-")?.strip_suffix(".log")?;
    NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()
}

/// Sets the log directory, creates it, removes old files and installs the panic hook.
pub fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    cleanup(&dir, Local::now().date_naive(), RETENTION_DAYS);
    let _ = LOG_DIR.set(dir);
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info.location().map(|l| format!("{}:{}", l.file(), l.line()));
        let msg = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".into());
        let bt = std::backtrace::Backtrace::force_capture().to_string();
        write("error", "panic", &msg, Some(json!({ "location": location, "backtrace": cut(&bt) })));
        prev(info);
    }));
}

pub fn dir() -> Option<&'static PathBuf> {
    LOG_DIR.get()
}

fn cut(s: &str) -> String {
    if s.chars().count() <= MAX_FIELD {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(MAX_FIELD).collect::<String>())
    }
}

pub fn line(level: &str, area: &str, message: &str, context: Option<Value>) -> String {
    let mut v = json!({
        "time": Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
        "level": level,
        "area": area,
        "message": cut(message),
    });
    if let Some(c) = context {
        v["context"] = c;
    }
    v.to_string()
}

pub fn write_to(dir: &Path, level: &str, area: &str, message: &str, context: Option<Value>) -> Result<(), String> {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join(file_name(Local::now().date_naive()));
    let mut f = OpenOptions::new().create(true).append(true).open(path).map_err(|e| e.to_string())?;
    writeln!(f, "{}", line(level, area, message, context)).map_err(|e| e.to_string())
}

/// Writes one entry. Never fails; without a log dir it goes to stderr.
pub fn write(level: &str, area: &str, message: &str, context: Option<Value>) {
    let level = match level {
        "debug" | "info" | "warn" | "error" => level,
        _ => "info",
    };
    match dir() {
        Some(d) => {
            if let Err(e) = write_to(d, level, area, message, context.clone()) {
                eprintln!("log write failed: {e}: {}", line(level, area, message, context));
            }
        }
        None => eprintln!("{}", line(level, area, message, context)),
    }
}

/// Deletes log files older than `days` days relative to `today`. Returns the number deleted.
pub fn cleanup(dir: &Path, today: NaiveDate, days: i64) -> usize {
    let mut n = 0;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(d) = parse_date(&name) {
                if (today - d).num_days() > days && fs::remove_file(e.path()).is_ok() {
                    n += 1;
                }
            }
        }
    }
    n
}

/// Log files of the last `days` days (including today), oldest first.
pub fn recent_files(dir: &Path, today: NaiveDate, days: i64) -> Vec<PathBuf> {
    let mut v: Vec<(NaiveDate, PathBuf)> = fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let d = parse_date(&e.file_name().to_string_lossy())?;
                    let age = (today - d).num_days();
                    (0..days).contains(&age).then(|| (d, e.path()))
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v.into_iter().map(|(_, p)| p).collect()
}

/// Zips the log files of the last 7 days plus a small info file into `target`.
pub fn export_bundle(dir: &Path, target: &Path, info: Value) -> Result<usize, String> {
    let files = recent_files(dir, Local::now().date_naive(), BUNDLE_DAYS);
    let f = fs::File::create(target).map_err(|e| format!("Zip anlegen fehlgeschlagen: {e}"))?;
    let mut zip = zip::ZipWriter::new(f);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for p in &files {
        let name = p.file_name().unwrap().to_string_lossy().to_string();
        let data = fs::read(p).map_err(|e| format!("Lesen fehlgeschlagen ({name}): {e}"))?;
        zip.start_file(name, opts).map_err(|e| e.to_string())?;
        zip.write_all(&data).map_err(|e| e.to_string())?;
    }
    zip.start_file("info.json", opts).map_err(|e| e.to_string())?;
    zip.write_all(serde_json::to_string_pretty(&info).unwrap_or_default().as_bytes()).map_err(|e| e.to_string())?;
    zip.finish().map_err(|e| e.to_string())?;
    Ok(files.len())
}

/// Opens a folder in Explorer, Finder or the Linux file manager.
pub fn open_dir(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let cmd = "xdg-open";
    std::process::Command::new(cmd).arg(dir).spawn().map(|_| ()).map_err(|e| format!("Ordner öffnen fehlgeschlagen: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_json_lines_into_the_daily_file() {
        let t = tempfile::tempdir().unwrap();
        write_to(t.path(), "error", "file", "Speichern fehlgeschlagen", Some(json!({ "path": "C:\\x.aslv" }))).unwrap();
        write_to(t.path(), "info", "app", "Start", None).unwrap();
        let text = fs::read_to_string(t.path().join(file_name(Local::now().date_naive()))).unwrap();
        let lines: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["level"], "error");
        assert_eq!(lines[0]["area"], "file");
        assert_eq!(lines[0]["context"]["path"], "C:\\x.aslv");
        assert!(lines[1]["time"].as_str().unwrap().contains('T'));
    }

    #[test]
    fn cleanup_keeps_30_days_and_bundle_takes_7() {
        let t = tempfile::tempdir().unwrap();
        let today = Local::now().date_naive();
        for age in [0i64, 3, 6, 7, 30, 31, 45] {
            fs::write(t.path().join(file_name(today - chrono::Duration::days(age))), format!("{age}\n")).unwrap();
        }
        fs::write(t.path().join("other.txt"), "x").unwrap();
        assert_eq!(cleanup(t.path(), today, RETENTION_DAYS), 2);
        assert_eq!(recent_files(t.path(), today, BUNDLE_DAYS).len(), 3);
        let target = t.path().join("bundle.zip");
        assert_eq!(export_bundle(t.path(), &target, json!({ "version": "0.1.0" })).unwrap(), 3);
        let mut z = zip::ZipArchive::new(fs::File::open(&target).unwrap()).unwrap();
        assert_eq!(z.len(), 4);
        assert!(z.by_name("info.json").is_ok());
    }
}
