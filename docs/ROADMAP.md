# Fahrplan

## Modul 1: LV-Editor mit Excel-Austausch (Stand: Prototyp fertig)

Erledigt:
- Baumtabelle mit Gliederung bis 4 Ebenen, Auf- und Zuklappen, Mehrfachauswahl, Drag-and-Drop, Kopieren und Einfügen auch zwischen LVs.
- Positionsarten: Normal, Bedarf mit und ohne GB, Grund und Alternative, Zuschlag und bezuschlagt, freie Menge, entfällt.
- Hinweistext, Ausführungsbeschreibung (nummeriert), Vorbemerkung.
- Langtext-Editor: Fett, Kursiv, Unterstrichen, Bilder (komprimiert), Bietertextergänzung, Kurztext aus erster Zeile, GAEB-90-Vorschau, Rechtschreibprüfung.
- Eigenschaftsfenster für LV, Ebene, Position, Text. OZ-Maske, Preisanteile, Nachlass auf allen Ebenen, Skonto.
- Steuersatz und Währung frei je LV, Anzeige in Fremdwährung mit Kurs, dauerhafte Umrechnung.
- Excel: Import, Teilimport über OZ, Export als xlsx/xls/csv mit und ohne Formeln.
- LV-Prüfung, erweiterte Funktionen, Rückgängig/Wiederherstellen, Lesezeichen, Notizen.
- Oberfläche in DE, EN, KO. Planer- und Bieter-Modus.
- Native Hülle: Sperren, atomares Speichern, Sicherungsstände. Build für Windows und macOS.
- AVAPLAN-Format `.aslv` und `.asproj` lesen und schreiben, byte-treu. Begleitdatei `_quote` für alles, was das Format nicht kann.
- Kalkulation: Aufschlag je Projekt, LV, Gruppe und Position, Preisbasis (Kostenansatz, Bieter, importiertes Angebot), Spalten Aufschlag, Kunden-EP und Kunden-GB, Einkauf, Kunde und Marge in der Statusleiste, Übernahme der Kundenpreise in den Kostenansatz.
- Kundenbudget als Excel: Layout International (Paris Studio) und Lokal (A4, SEUK SOW 4), LVs wählbar, Sprache, Fremdwährung mit Kurs, "Not included", Gate-Blatt.
- Angebots-Import per KI-CSV ("quote-offer-csv v1", siehe [OFFER-CSV.md](OFFER-CSV.md)): Quote liefert den Prompt, eine fremde KI wandelt das Zulieferer-PDF um, Quote rechnet Zeilen, Untersummen und Summen nach und zeigt jede Abweichung einzeln. Der alte Text-/PDF-Parser bleibt im Kern, die Oberfläche nutzt ihn nicht mehr.
- Budget-Export Lokal mit Logo oben rechts im Seitenkopf und Firmendaten im Seitenfuß jeder Druckseite, eigene Seitenumbrüche, siehe [EXPORT-LAYOUTS.md](EXPORT-LAYOUTS.md).
- Budget-Export International: Übersicht mit einer Zeile je LV, dahinter ein Blatt je LV.
- Programmname Quote (frühe Alpha), vorher wonga. Begleitdatei `_quote`, alte `_wonga`-Dateien werden weiter gelesen.
- Neues Projekt und neues LV im AVAPLAN-Aufbau, Dateinamen nach Schema `YYMMDD_Kunde_Projekt`.
- Logging in Tagesdateien mit 30 Tagen Aufbewahrung und Export als Zip, siehe [LOGGING.md](LOGGING.md).
- DIN 276 und Kostengruppen sind aus dem Modell entfernt. Die Daten bleiben in der `.aslv` unverändert erhalten.

Offen in Modul 1:
- Remix-Skill für schwer lesbare Angebots-PDFs (Scans, verschobene Spalten).
- Druck und PDF (LV, Deckblatt mit Platzhaltern, Kopfzeile).
- Stamm-LVs, Einheitenliste, Shortcut-Einstellungen.
- Projekt-Vorgaben für Steuersatz und Währung (kommt mit `.asproj`).

## Modul 2: Preisprüfung und Preisspiegel (Kern fertig, Oberfläche offen)
Erledigt im Kern (`packages/core/src/pricecheck.ts`):
- Bieter anlegen, umbenennen, kopieren, löschen, Preise je Position setzen, Preise aus Excel (OZ, EP) oder aus einer Angebots-CSV übernehmen.
- Preisspiegel: Kostenansatz, EP und GB je Bieter, Minimum, Maximum, Mittel, Median, günstigster Bieter, Abweichung zum Kostenansatz und zum Mittel, Markierung über einer Schwelle (Standard 20 %), fehlende Preise, Summen je Gruppe und LV, Rang, Idealbieter (Bestpreis-Kombination), mittlerer Bieter. Bedarfspositionen zählen nicht.
- Preisprüfung eines Angebots: Rechenprüfung, fehlende und 0-Preise, Ausreißer, Mengenabweichungen, angegebene Summen. Ergebnisliste mit Schweregrad.
- Übernahme der Preise eines Bieters, des Idealbieters oder des mittleren Bieters in den Kostenansatz.
- Excel-Export des Preisspiegels mit Bietern als Spaltengruppen, Minimum grün, Maximum rot, Summen und Rang.
- Neue Bieter werden in die `.aslv` geschrieben (BieterList im LV mit Name und Summen, je Position ME, EP, GBoA, GB). Die Struktur ist aus Bieter 0 abgeleitet, weil die vorhandenen Dateien nur den Kostenansatz enthalten. Gegen ein echtes AVAPLAN 2017 ist das noch nicht getestet.

Offen: Oberfläche, Druck, Nachlässe und Skonto je Bieter in der `.aslv` (ausgegraut).

## Modul 3: GAEB
GAEB XML 3.3 (X81 bis X86) Import und Export, danach GAEB 90 (D81 bis D86), GAEB 2000 nur Import. Angebotsabgabe D84/X84 im Bieter-Modus.

## Modul 4: Auftrag, Nachträge, Abrechnung (ausgeblendet)
Vorerst nicht geplant. Die Daten dazu bleiben in der `.aslv` unverändert erhalten.

## Modul 5: Mengenermittlung
Formelzeilen, REB-Formeln (Neugrad), Rundungsfunktionen, Hilfswerte, Variablen, LV-Variablen mit `#`.

## Modul 6: Projekte und DIN 276 (gestrichen)
`.asproj` lesen und schreiben ist in Modul 1 erledigt. Projektexplorer, Projektübersicht und DIN 276 mit Kostengruppen sind gestrichen. KGR und KGRTyp bleiben in der `.aslv` unverändert erhalten.
