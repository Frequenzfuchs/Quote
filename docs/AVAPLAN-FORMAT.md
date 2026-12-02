# AVAPLAN-Dateiformat (.aslv, .asproj)

Stand: abgeleitet aus Dateien von AVAPLAN 6.6.4.2443 (Projekt „BEC 4.0 4.1“).

## .aslv (Leistungsverzeichnis)

- zlib-komprimiert. Inhalt ist UTF-8-XML mit BOM, CRLF und 2 Leerzeichen Einrückung.
- Root `<AVAPLANStudio V="V1.0" T="LV">`, darin `<LV ... APS-Version="...">`.
- Blöcke im LV: GRGen, ABEGen, TEGen, Preisanteile (PA1 bis PA6), OZMask, BieterList, ItemList, Ordering, Contract, Paying, Summary.
- `OZMask`: OZL, OZ1 bis OZ4 und OZP, je mit Name, Count, Step und Enabled.
- `BieterList`: BieterID 0 ist der „Kostenansatz LV“.
- Weitere Bieter (von wonga geschrieben, ungetestet gegen echtes AVAPLAN 2017, weil die vorliegenden Dateien nur Bieter 0 enthalten): Im LV-Block eine Kopie von Bieter 0 mit neuer BieterID (fortlaufend ab dem höchsten vorhandenen Wert), `Name`, GBBrutto, GBMwSt, GBoA, GB und `CTR/Address/Name1` = Name. In jeder Gruppe (`Folder`) GBoA und GB, in jeder bepreisten Position (`Point`) ME, EP, GBoA, GB. Gelöschte Bieter verschwinden aus allen BieterLists.
- `KGR` (Kostengruppe) und `KGRTyp` (DIN-276-Ausgabe) liest wonga nicht mehr. Sie bleiben in vorhandenen Dateien unverändert, neue Dateien bekommen `KGRTyp=din276-08` wie die Vorlagen.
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

## Umsetzung in wonga

- Code: `packages/core/src/legacy/` (xml.ts, rtf.ts, aslv.ts, asproj.ts).
- Der Parser bewahrt den ganzen XML-Baum (`legacy`-Felder im Modell). Unbekannte Daten bleiben erhalten.
- Lesen und unverändertes Schreiben ergibt eine byte-identische Datei. Zahlen behalten ihre Originalschreibweise, ChangeDate wird nur bei echter Änderung gesetzt.
- Nicht in AVAPLAN 2017 speicherbar (in der Oberfläche grau): neue Hinweistexte, Grund- und Alternativpositionen, Zuschlagspositionen, Preisanteile, Nachlässe und Skonto, entfallene Positionen.
- Beim Speichern eines LV im Projektordner aktualisiert wonga die Summen im .asproj.

## Kompatibilitätsregel

Jede wonga-Datei muss in AVAPLAN 2017 voll aufgehen. Standardformat ist `.aslv`. Funktionen, die `.aslv` nicht speichern kann, zeigt wonga grau mit dem Tooltip "In AVAPLAN-2017-Format nicht verfügbar". Die Liste steht in `ASLV_FEATURES` (`packages/core/src/legacy/aslv.ts`). Setzt man dort ein Feature auf `true`, schaltet die Oberfläche es wieder frei. Importierte oder eingefügte Inhalte, die das Format nicht kennt, entfernt `normalizeForAslv` und meldet es einmal per Meldung.

## Begleitdatei `_wonga`

Was AVAPLAN 2017 nicht speichern kann, schreibt wonga in eine Begleitdatei. Die `.aslv` und die `.asproj` bleiben dadurch unverändert AVAPLAN-kompatibel.

- Name: voller Dateiname plus `_wonga`, im selben Ordner. Beispiele: `T_L_4_1.aslv_wonga`, `BEC.asproj_wonga`.
- Inhalt: UTF-8-JSON mit `"format": "wonga-sidecar"`, `"version": 1` und `"kind": "lv"` oder `"project"`. Code: `packages/core/src/sidecar.ts`.
- Fehlt die Datei oder ist sie defekt, gelten Standardwerte. AVAPLAN ignoriert die Datei.
- Unbekannte Schlüssel auf oberster Ebene liest wonga ein und schreibt sie unverändert zurück.

LV-Begleitdatei (`kind: "lv"`):

| Schlüssel | Inhalt |
|---|---|
| `markup` | Aufschlag des LV in Prozent |
| `priceBasis` | Einkaufsbasis: `{type: "cost"}`, `{type: "bidder", bieterId}` (AVAPLAN-BieterID) oder `{type: "offer", offerId?}` |
| `offers` | importierte Angebote (Lieferant, Nummer, Datum, Quelle, Datei, Netto) |
| `budget` | LV-Vorgaben für den Budget-Export, z. B. `notIncluded` |
| `nodes` | Einträge je Gruppe oder Position: `id`, `oz`, `type`, `markup`, `origin` (Herkunft aus Angebot), `remark` |

Verknüpfung der `nodes`: zuerst über die AVAPLAN-ID (Attribut `ID` von `Folder`/`Point`), die beim Speichern stabil bleibt. Neue Knoten haben vor dem ersten Speichern noch keine ID. Für sie gilt die OZ als Ersatz, aber nur wenn der Typ passt und der Zielknoten keine eigene ID hat. Jeder Eintrag speichert beide Werte. Einträge ohne Treffer bleiben als `orphans` erhalten und werden beim nächsten Speichern wieder geschrieben, damit nichts verloren geht.

Projekt-Begleitdatei (`kind: "project"`):

| Schlüssel | Inhalt |
|---|---|
| `markup` | Standardaufschlag des Projekts in Prozent |
| `budget` | Export-Einstellungen: Layout, Sprache, Kunde, Ersteller, Währung, Fremdwährung mit Kurs, MwSt, Gate-Blatt, "Not included", Fußtext |
| `lvs` | je LV-Dateiname, z. B. `{"include": false}` für den Budget-Export |

Aufschläge gelten von unten nach oben: Position, Gruppe, LV, Projekt. Der nächste gesetzte Wert gewinnt. Die `.aslv` behält die Einkaufspreise. Erst der Befehl "Kundenpreise in Kostenansatz übernehmen" schreibt Kundenpreise in die `.aslv` und setzt die Aufschläge zurück.

Speichern: wonga schreibt die `.aslv`, danach die Begleitdatei. Gibt es nichts zu speichern, legt wonga keine Begleitdatei an. Eine vorhandene wird dann auf den leeren Stand gebracht, damit keine alten Aufschläge wieder auftauchen. Die Projekt-Begleitdatei schreibt die Desktop-App sofort bei jeder Änderung der Projekteinstellungen. In der Browser-Vorschau lädt wonga beim Speichern die geänderten Dateien einzeln herunter.
