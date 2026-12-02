# Logging

Quote schreibt Protokolle, damit wir Fehler bei Nutzern nachvollziehen können.

## Ablageort

Eine Datei je Tag: `quote-JJJJ-MM-TT.log`. Dateien älter als 30 Tage löscht Quote beim Start.

| System | Ordner |
|---|---|
| Windows | `%LOCALAPPDATA%\de.cheil.quote\logs` |
| macOS | `~/Library/Logs/de.cheil.quote` |
| Linux | `~/.local/share/de.cheil.quote/logs` |

Der Ordner kommt aus Tauri (`app_log_dir`) und hängt an der App-Kennung `de.cheil.quote`.

## Format

Eine Zeile je Eintrag, jede Zeile ist ein JSON-Objekt:

```json
{"time":"2026-12-02T15:04:05.123+01:00","level":"error","area":"file","message":"doc_save fehlgeschlagen","context":{"op":"doc_save","path":"C:\\Projekte\\T_L.aslv","error":"Datei ist gesperrt von cw@PC12"}}
```

- `level`: debug, info, warn, error
- `area`: Bereich, z.B. `app`, `file`, `panic`, `aslv`, `asproj`, `sidecar`, `excel`, `offer-csv`, `budget`, `pricecheck`, `ui`
- `context`: frei, z.B. Dateiname, Zeile, Ausschnitt, Stacktrace

Langtexte und Angebotsinhalte landen nie vollständig im Log, nur gekürzte Ausschnitte mit höchstens 200 Zeichen (`snippet()` im Kern).

## Was geloggt wird

- Rust: Start der App, Fehler der Datei-Commands (öffnen, speichern, Sperren, Lesen, Schreiben), Panics mit Ort und Backtrace.
- Kern (`packages/core/src/log.ts`): Fehler beim Lesen von `.aslv`, `.asproj`, Excel, Angebots-CSV, unlesbare Begleitdateien, Fehler beim Budget- und Preisspiegel-Export, Abweichungen in Angebots-CSVs.

## Schnittstellen

Kern: `setLogSink(fn)` ersetzt das Ziel (Standard: Konsole), `log.info/warn/error(area, message, context)`.
Die Desktop-App setzt einen Sink, der `log_write` aufruft.

Rust-Commands:
- `log_write(level, area, message, context?)`
- `log_dir() -> String`
- `log_open_dir()` öffnet den Ordner im Explorer bzw. Finder
- `log_export_bundle(targetPath) -> Anzahl Dateien`: Zip mit den Logs der letzten 7 Tage und `info.json` (Version, System). Diese Datei schicken Nutzer uns bei Fehlern.
