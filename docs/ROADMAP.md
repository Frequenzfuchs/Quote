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
- AVAPLAN-Format `.aslv` und `.asproj` lesen und schreiben, byte-treu. Begleitdatei `_wonga` für alles, was das Format nicht kann.
- Kalkulation: Aufschlag je Projekt, LV, Gruppe und Position, Preisbasis (Kostenansatz, Bieter, importiertes Angebot), Spalten Aufschlag, Kunden-EP und Kunden-GB, Einkauf, Kunde und Marge in der Statusleiste, Übernahme der Kundenpreise in den Kostenansatz.
- Kundenbudget als Excel: Layout International (Paris Studio) und Lokal (A4, SEUK SOW 4), LVs wählbar, Sprache, Fremdwährung mit Kurs, "Not included", Gate-Blatt.
- Angebots-Import aus PDF und Text mit Prüfdialog, in das aktuelle LV oder als neues LV im Projekt.

Offen in Modul 1:
- Logo im Budget-Export.
- Remix-Skill für schwer lesbare Angebots-PDFs (Scans, verschobene Spalten).
- Druck und PDF (LV, Deckblatt mit Platzhaltern, Kopfzeile).
- Stamm-LVs, Einheitenliste, Shortcut-Einstellungen.
- Projekt-Vorgaben für Steuersatz und Währung (kommt mit `.asproj`).

## Modul 2: Preisprüfung und Preisspiegel
Bieterliste, Preiseingabe, Excel-Angebotsimport, Preisspiegel mit günstigstem/teuerstem Bieter, Idealbieter, Mittelwert, Übernahme in den Kostenansatz, Druck.

## Modul 3: GAEB
GAEB XML 3.3 (X81 bis X86) Import und Export, danach GAEB 90 (D81 bis D86), GAEB 2000 nur Import. Angebotsabgabe D84/X84 im Bieter-Modus.

## Modul 4: Auftrag, Nachträge, Abrechnung
Vergabe, Sicherheiten und Abzüge, Nachträge N1 bis Nn, Rechnungsarten, kumulierte Mengen, Soll-Ist-Vergleich, Zahlungen, Freigaben.

## Modul 5: Mengenermittlung
Formelzeilen, REB-Formeln (Neugrad), Rundungsfunktionen, Hilfswerte, Variablen, LV-Variablen mit `#`.

## Modul 6: Projekte und DIN 276:2018
`.asproj` und Projektverzeichnisse bis zurück zu AVAPLAN 2017, Projektexplorer, Projektübersicht, Kostengruppen projektweit.
