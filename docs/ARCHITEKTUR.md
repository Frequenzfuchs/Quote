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

## Leitplanken

- Kundenbudget nur für LVs in einem geöffneten Projekt. Ohne Projekt sind Menüpunkt und Werkzeugknopf grau, der Tooltip nennt den Grund. Das Kürzel Strg+Umschalt+B öffnet dann einen Dialog mit "Neues Projekt mit diesem LV anlegen": Der Projekt-Assistent startet mit den Stammdaten des LV, das erste LV übernimmt per `importLvIntoProject` den Inhalt des geöffneten LV (Kopie mit Standardnamen, Begleitdatei inklusive).
- Fehlen im Projekt Kunde oder Projektname (`missingProjectMaster` im Kern), erscheint statt des Budget-Dialogs ein Hinweis mit "Stammdaten bearbeiten".
- Error Boundaries, Wartehinweis mit Zeitlimit und Panic-Schutz in Rust: siehe LOGGING.md.

## Wiederherstellung

- Alle 2 Minuten und vor riskanten Aktionen (Export, Import, Projekt anlegen, LV hinzufügen, verschieben, umbenennen, entfernen, Stammdaten) schreibt Quote den aktuellen Stand als JSON: LV als `.aslv`-Bytes (Base64), Begleitdatei `_quote`, `.asproj` und Projekt-Begleitdatei. Unveränderte Stände werden nicht erneut geschrieben (`apps/desktop/src/recovery.ts`).
- Desktop: `app_data_dir/recovery/<sitzung>.json` über die Commands `recovery_write`, `recovery_list`, `recovery_delete`, `recovery_heartbeat` (`src-tauri/src/recovery.rs`). Stände älter als 14 Tage löscht Quote beim Start.
- Browser: `localStorage` unter `quote.recovery.<sitzung>`, höchstens 3,5 Mio. Zeichen je Stand (größere werden mit Log-Warnung übersprungen).
- Sauberes Beenden löscht den Stand der Sitzung. Desktop: beim Beenden nur, wenn das Fenster in den letzten 90 s ein Lebenszeichen geschickt hat und kein Fehler das Behalten verlangt hat. Ein weißes Fenster (WebView abgestürzt) oder ein Panic hinterlässt den Stand also. Browser: `pagehide`.
- Beim nächsten Start: "Quote wurde nicht sauber beendet. Wiederherstellen?" mit Liste (Datei, Projekt, Zeit, ungespeichert). Ein wiederhergestelltes LV ist ungespeichert, bis man speichert. "Später" behält die Stände, "Alle verwerfen" löscht sie.
- Grenze: Im Browser stellt Quote bei Projekten nur das offene LV und die `.asproj` wieder her, die übrigen LV-Bytes des Zips nicht.

## Verkaufspreis von Hand

- EP Verkauf und GB Verkauf sind in der Tabelle und im Reiter Kalkulation editierbar. Der Kern (`setClientUnitPrice`, `setClientTotal` in `pricing.ts`) rechnet den Positions-Aufschlag zurück: `(EP Verkauf / EP Einkauf - 1) * 100`, gespeichert mit mindestens 6 Nachkommastellen (bis 12, bis der Verkaufs-EP nach Rundung exakt herauskommt) in `nodeMarkups` der Begleitdatei.
- Ohne EP Einkauf (0 oder leer) gibt es keinen Aufschlag. Dann speichert Quote einen festen Verkaufspreis (`fixedClientPrices`, in der Begleitdatei `clientUnitPrice` je Knoten). `computeClientPrices` nutzt ihn vorrangig, die Zelle ist kursiv mit Tooltip.
- Bei Mehrfachauswahl gilt der Preis für alle markierten Positionen, jede bekommt ihren eigenen Aufschlag. Ein leeres Feld oder "Aufschlag zurücksetzen" entfernt Aufschlag und festen Preis (`resetClientPrice`).

## Währung als freier Text

- Die Währung von LV, Projekt und Budget ist freier Text bis 10 Zeichen ("€", "£", "GBP", "Eimer", auch leer). Vorschläge: EUR €, GBP £, USD $, CHF, KRW ₩ (`CURRENCY_SUGGESTIONS`).
- `currencyFromText` behält den Text als Symbol; bekannte Symbole und Codes liefern ISO-Code und Nachkommastellen, sonst 2. `avaCurrency` wirft nie.
- Anzeige: Zahl über `Intl.NumberFormat` ohne Währungscode, der Text steht dahinter. Excel: Zahlformat mit dem Text als Literal (`moneyNumFmt`, Anführungszeichen werden maskiert).
- `.aslv`: Quote schreibt den Text in `LVWaehrung`, `.asproj` in `ProjWaehrung`. Beim Lesen bleibt der Wert unverändert (auch leer), unveränderte Dateien werden byte-gleich geschrieben.
