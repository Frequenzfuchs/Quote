# AVAPLAN-Dateiformat (.aslv, .asproj)

Stand: abgeleitet aus Dateien von AVAPLAN 6.6.4.2443 (Projekt „BEC 4.0 4.1“).

## .aslv (Leistungsverzeichnis)

- zlib-komprimiert. Inhalt ist UTF-8-XML mit BOM, CRLF und 2 Leerzeichen Einrückung.
- Root `<AVAPLANStudio V="V1.0" T="LV">`, darin `<LV ... APS-Version="...">`.
- Blöcke im LV: GRGen, ABEGen, TEGen, Preisanteile (PA1 bis PA6), OZMask, BieterList, ItemList, Ordering, Contract, Paying, Summary.
- `OZMask`: OZL, OZ1 bis OZ4 und OZP, je mit Name, Count, Step und Enabled.
- `BieterList`: BieterID 0 ist der „Kostenansatz LV“.
- `ItemList` enthält `Folder` (Gruppe) und `Point` (Position). Beide tragen eine `ParameterList`:
  - OZ, Text1 (Kurztext), Text2 (Langtext als RTF von WPTools), Bookmark, Notiz.
  - Position: EH (Einheit), EV (1 = Bedarfsposition), FM (freie Menge), PRTLV_DKT.
  - Je Bieter: ME, EP, GBoA, GB. Summen stehen zusätzlich als GB, GBBrutto, GBMwSt.
- Escapes im XML: nur `&amp;` und `&apos;`.
- Summenregel: Bedarfspositionen (EV=1) zählen nicht zur LV-Summe.

## .asproj (Projekt)

- Unkomprimiertes XML ohne BOM. Root `<AVAPLANProject>`, darin `Project`.
- `ParameterList`: ProjName, ProjBez, ProjAGAdr, ProjLVErsteller, ProjMwSt, ProjWaehrung.
- `ProjLVList/ProjLVItem(FileName)`: Verweis auf eine .aslv im selben Ordner. Jedes Item enthält ein `ProjLV` mit zwischengespeicherter BieterList, Ordering, Summary und Contract.

## Umsetzung in AVA Desk

- Code: `packages/core/src/legacy/` (xml.ts, rtf.ts, aslv.ts, asproj.ts).
- Der Parser bewahrt den ganzen XML-Baum (`legacy`-Felder im Modell). Unbekannte Daten bleiben erhalten.
- Lesen und unverändertes Schreiben ergibt eine byte-identische Datei. Zahlen behalten ihre Originalschreibweise, ChangeDate wird nur bei echter Änderung gesetzt.
- Nicht in AVAPLAN 2017 speicherbar (Warnung vor dem Speichern): neue Hinweistexte, Grund- und Alternativpositionen, Zuschlagspositionen, Preisanteile, Nachlässe und Skonto, entfallene Positionen.
- Beim Speichern eines LV im Projektordner aktualisiert AVA Desk die Summen im .asproj.

## Kompatibilitätsregel

Jede wonga-Datei muss in AVAPLAN 2017 voll aufgehen. Standardformat ist `.aslv`. Funktionen, die `.aslv` nicht speichern kann, zeigt wonga grau mit dem Tooltip "In AVAPLAN-2017-Format nicht verfügbar". Die Liste steht in `ASLV_FEATURES` (`packages/core/src/legacy/aslv.ts`). Setzt man dort ein Feature auf `true`, schaltet die Oberfläche es wieder frei. Importierte oder eingefügte Inhalte, die das Format nicht kennt, entfernt `normalizeForAslv` und meldet es einmal per Meldung.
