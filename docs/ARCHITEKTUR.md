# Architektur

## Grundsätze

- Alles läuft lokal. Kein Server, kein Konto, keine Telemetrie.
- Ein Codebestand für Windows und macOS (Tauri 2). Die Oberfläche läuft in der System-WebView (WebView2 bzw. WKWebView).
- Fachlogik liegt in `packages/core` und hat keine Abhängigkeit zur Oberfläche. Sie läuft in der App, im Browser und in Tests gleich.
- Rust übernimmt nur das, was nativ sein muss: Dateizugriff, Sperren, atomares Speichern, Sicherungsstände. Später kommen das Lesen der AVAPLAN-Altformate und schwere Parser dazu, falls nötig.
- Alle Beträge und Mengen sind Dezimal-Strings und werden mit decimal.js gerechnet. Kein Gleitkomma.
- Es wird immer netto gerechnet. Brutto entsteht nur in Summen und Ausgaben.

## Module

| Paket / Ordner | Inhalt | Status |
|---|---|---|
| core/model | Datenmodell LV, Ebenen, Positionen, Texte, Bieter | fertig (Modul 1) |
| core/calc | Summen, Nachlässe, Skonto, MwSt, Zuschlags-, Bedarfs- und Alternativpositionen, Bieter-Preisquelle | fertig |
| core/oz | OZ-Maske, Neunummerierung, OZ-Vorschlag | fertig |
| core/currency | Währung je LV, Anzeige in Fremdwährung, dauerhafte Umrechnung mit freiem Kurs | fertig |
| core/excel | Excel-Import komplett und Teilimport, Export mit und ohne Formeln, Bieterpreise aus Excel | fertig |
| core/check | Formale LV-Prüfung, erweiterte Funktionen (Massenbearbeitung) | fertig |
| core/codec | Dateiformate hinter einer Schnittstelle | Zwischenformat `.avalv` (JSON) |
| core/gaeb | GAEB XML 3.3 DA 81 bis 86, GAEB 90, GAEB 2000 Import | Modul 3 |
| core/award, billing | Auftrag, Nachträge, Rechnungen, Zahlungen | Modul 4 |
| core/qto | Mengenermittlung mit REB-Formeln und Variablen | Modul 5 |
| core/legacy/asproj | `.asproj` lesen und schreiben, neues Projekt und neues LV im AVAPLAN-Aufbau (`createProject`, `createLvForProject`, `addLvToProject`, `syncProjectMasterToLv`) | Modul 1 |
| core/naming | Dateinamen nach Schema `YYMMDD_Kunde_Projekt` | Modul 1 |
| core/budget, core/logo, core/xlsxHeaderImage | Budget-Export International und Lokal, feste Logogröße, Logo im Excel-Seitenkopf | Modul 1 |
| core/pricecheck | Preisspiegel, Preisprüfung, Bieterverwaltung | Modul 2 |
| core/import/offerCsv | KI-Angebotsimport "quote-offer-csv v1" | Modul 1 |
| core/log | austauschbarer Logger, Rust schreibt die Dateien | alle |
| core/print | Druck und PDF in Drucksprache des LV | nach Modul 2 |

## Bieter-Modul

Ein Codebestand, zwei Arbeitsmodi (`src/prefs.ts`, Funktion `can`):

- Planer: voller Umfang.
- Bieter: LV öffnen, Preise, Preisanteile und Bietertextergänzungen eintragen, Angebot exportieren (GAEB DA 84 ab Modul 3, Excel schon jetzt).

Für Zulieferer kann ein eigener Installer gebaut werden, der fest im Bieter-Modus startet (`VITE_PROFILE=bidder`).

## Dateien und Sperren

- Öffnen setzt eine Sperrdatei `<datei>.lock.json` mit Benutzer, Rechner, Prozess und Zeit. Ein zweiter Benutzer öffnet schreibgeschützt.
- Speichern schreibt erst in eine temporäre Datei und benennt dann um. Der vorige Stand wandert nach `.quote-backup/` neben der Datei (20 Stände).
- Scheitert das Speichern, liegt der Inhalt in `<datei>~`.
- Die Dateiendung `.aslv`/`.asproj` wird erst mit dem Altformat-Codec registriert, damit eine parallel installierte AVAPLAN-Version ihre Dateien behält.

## Mehrsprachigkeit

- Oberfläche: `apps/desktop/src/i18n/<sprache>.ts`, Deutsch ist die Referenz. Eine neue Sprache ist eine neue Datei plus ein Eintrag in `LANGUAGES`.
- Druck: eigene Drucksprache je LV (`settings.printLanguage`), unabhängig von der Oberfläche.
- Die koreanischen Texte sind ein Entwurf und brauchen eine fachliche Durchsicht.
