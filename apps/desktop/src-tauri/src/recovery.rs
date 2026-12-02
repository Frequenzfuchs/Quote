//! Automatic recovery: one JSON snapshot per session in `app_data_dir/recovery`.
//!
//! The frontend writes `<session>.json` every 2 minutes and before risky actions.
//! At a clean exit the snapshot of this session is deleted, but only if the
//! window sent a heartbeat in the last `HEARTBEAT_MAX_AGE` seconds and did not
//! ask to keep it (white window after a WebView crash, caught render error).
//! Snapshots found at the next start belong to sessions that did not end cleanly.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const HEARTBEAT_MAX_AGE: Duration = Duration::from_secs(90);
/// Snapshots older than this are removed at start.
pub const MAX_AGE_DAYS: u64 = 14;

#[derive(Default)]
pub struct RecoveryState(pub Mutex<Inner>);

#[derive(Default)]
pub struct Inner {
    pub dir: Option<PathBuf>,
    pub session: Option<String>,
    pub last_beat: Option<Instant>,
    pub keep: bool,
}

/// Only letters, digits, "-" and "_" (the session id comes from the frontend).
pub fn safe_session(s: &str) -> Result<String, String> {
    if s.is_empty() || s.len() > 80 || !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Ungültige Sitzungskennung".into());
    }
    Ok(s.to_string())
}

pub fn file_of(dir: &Path, session: &str) -> PathBuf {
    dir.join(format!("{session}.json"))
}

pub fn write(dir: &Path, session: &str, content: &str) -> Result<(), String> {
    let session = safe_session(session)?;
    fs::create_dir_all(dir).map_err(|e| format!("Wiederherstellungsordner: {e}"))?;
    let target = file_of(dir, &session);
    let tmp = dir.join(format!("{session}.json.tmp"));
    fs::write(&tmp, content).map_err(|e| format!("Wiederherstellung schreiben: {e}"))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Wiederherstellung schreiben: {e}"))
}

/// Contents of all snapshots except `exclude`.
pub fn list(dir: &Path, exclude: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Some(stem) = name.strip_suffix(".json") else { continue };
            if stem == exclude {
                continue;
            }
            if let Ok(t) = fs::read_to_string(e.path()) {
                out.push(t);
            }
        }
    }
    out
}

pub fn delete(dir: &Path, session: &str) -> Result<(), String> {
    let session = safe_session(session)?;
    let f = file_of(dir, &session);
    if f.exists() {
        fs::remove_file(&f).map_err(|e| format!("Wiederherstellung löschen: {e}"))?;
    }
    Ok(())
}

/// Removes snapshots older than `days`. Returns the number deleted.
pub fn cleanup(dir: &Path, days: u64) -> usize {
    let mut n = 0;
    let max = Duration::from_secs(days * 24 * 3600);
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|a| a > max).unwrap_or(false);
            if old && fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    n
}

/// Decides at exit whether the snapshot of this session may be deleted.
pub fn clean_exit_allowed(inner: &Inner, now: Instant) -> bool {
    !inner.keep && inner.last_beat.map(|b| now.duration_since(b) <= HEARTBEAT_MAX_AGE).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_list_delete() {
        let t = tempfile::tempdir().unwrap();
        write(t.path(), "s1", "{\"a\":1}").unwrap();
        write(t.path(), "s2", "{\"a\":2}").unwrap();
        assert_eq!(list(t.path(), "s1"), vec!["{\"a\":2}".to_string()]);
        delete(t.path(), "s2").unwrap();
        assert!(list(t.path(), "s1").is_empty());
        assert!(write(t.path(), "../x", "{}").is_err());
    }

    #[test]
    fn exit_rules() {
        let now = Instant::now();
        let mut i = Inner::default();
        assert!(!clean_exit_allowed(&i, now), "no heartbeat: window may be dead");
        i.last_beat = Some(now);
        assert!(clean_exit_allowed(&i, now));
        i.keep = true;
        assert!(!clean_exit_allowed(&i, now));
    }
}
