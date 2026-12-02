# AVAPLAN-Dateiformat (.aslv, .asproj)

Stand: abgeleitet aus Dateien von AVAPLAN 6.6.4.2443 (Projekt „BEC 4.0 4.1“).

## .aslv (Leistungsverzeichnis)

- zlib-komprimiert. Inhalt ist UTF-8-XML mit BOM, CRLF und 2 Leerzeichen Einrückung.
- Root `<AVAPLANStudio V="V1.0" T="LV">`, darin `<LV ... APS-Version="...">`.
- Blöcke im LV: GRGen, ABEGen, TEGen, Preisanteile (PA1 bis PA6), OZMask, BieterList, ItemList, Ordering, Contract, Paying, Summary.
- `OZMask`: OZL, OZ1 bis OZ4 und OZP, je mit Name, Count, Step und Enabled.
- `BieterList`: BieterID 0 ist der „Kostenansatz LV“.
- Weitere Bieter (von Quote geschrieben, ungetestet gegen echtes AVAPLAN 2017, weil die vorliegenden Dateien nur Bieter 0 enthalten): Im LV-Block eine Kopie von Bieter 0 mit neuer BieterID (fortlaufend ab dem höchsten vorhandenen Wert), `Name`, GBBrutto, GBMwSt, GBoA, GB und `CTR/Address/Name1` = Name. In jeder Gruppe (`Folder`) GBoA und GB, in jeder bepreisten Position (`Point`) ME, EP, GBoA, GB. Gelöschte Bieter verschwinden aus allen BieterLists.
- `KGR` (Kostengruppe) und `KGRTyp` (DIN-276-Ausgabe) liest Quote nicht mehr. Sie bleiben in vorhandenen Dateien unverändert, neue Dateien bekommen `KGRTyp=din276-08` wie die Vorlagen.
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

## Umsetzung in Quote

- Code: `packages/core/src/legacy/` (xml.ts, rtf.ts, aslv.ts, asproj.ts).
- Der Parser bewahrt den ganzen XML-Baum (`legacy`-Felder im Modell). Unbekannte Daten bleiben erhalten.
- Lesen und unverändertes Schreiben ergibt eine byte-identische Datei. Zahlen behalten ihre Originalschreibweise, ChangeDate wird nur bei echter Änderung gesetzt.
- Nicht in AVAPLAN 2017 speicherbar (in der Oberfläche grau): neue Hinweistexte, Grund- und Alternativpositionen, Zuschlagspositionen, Preisanteile, Nachlässe und Skonto, entfallene Positionen.
- Beim Speichern eines LV im Projektordner aktualisiert Quote die Summen im .asproj.

## Kompatibilitätsregel

Jede Quote-Datei muss in AVAPLAN 2017 voll aufgehen. Standardformat ist `.aslv`. Funktionen, die `.aslv` nicht speichern kann, zeigt Quote grau mit dem Tooltip "In AVAPLAN-2017-Format nicht verfügbar". Die Liste steht in `ASLV_FEATURES` (`packages/core/src/legacy/aslv.ts`). Setzt man dort ein Feature auf `true`, schaltet die Oberfläche es wieder frei. Importierte oder eingefügte Inhalte, die das Format nicht kennt, entfernt `normalizeForAslv` und meldet es einmal per Meldung.

## Begleitdatei `_quote`

Was AVAPLAN 2017 nicht speichern kann, schreibt Quote in eine Begleitdatei. Die `.aslv` und die `.asproj` bleiben dadurch unverändert AVAPLAN-kompatibel.

- Name: voller Dateiname plus `_quote`, im selben Ordner. Beispiele: `T_L_4_1.aslv_quote`, `BEC.asproj_quote`.
- Inhalt: UTF-8-JSON mit `"format": "quote-sidecar"`, `"version": 1` und `"kind": "lv"` oder `"project"`. Code: `packages/core/src/sidecar.ts`.
- Fehlt die Datei oder ist sie defekt, gelten Standardwerte. AVAPLAN ignoriert die Datei.
- Vorgänger: Das Programm hieß früher wonga. Quote liest alte Begleitdateien `<Datei>_wonga` mit `"format": "wonga-sidecar"` weiter (`legacySidecarNames(path)`), schreibt aber nur noch `_quote` (`sidecarName(path)`).
- Unbekannte Schlüssel auf oberster Ebene liest Quote ein und schreibt sie unverändert zurück.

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

Speichern: Quote schreibt die `.aslv`, danach die Begleitdatei. Gibt es nichts zu speichern, legt Quote keine Begleitdatei an. Eine vorhandene wird dann auf den leeren Stand gebracht, damit keine alten Aufschläge wieder auftauchen. Die Projekt-Begleitdatei schreibt die Desktop-App sofort bei jeder Änderung der Projekteinstellungen. In der Browser-Vorschau lädt Quote beim Speichern die geänderten Dateien einzeln herunter.

## Neues Projekt und neues LV

Quote legt neue Dateien im Aufbau von AVAPLAN 2017 an. Vorlage sind die BEC-Dateien: gleiche Elemente, gleiche Reihenfolge, gleiche Attribute, nur andere Werte. Der Test `packages/core/test/newproject.test.ts` vergleicht die Struktur mit den Fixtures.

- `createProject(master)`: `.asproj` ohne XML-Deklaration und ohne BOM, Wurzel `AVAPLANProject V="V1.0"`, `Project` mit CreateDate und ChangeDate im AVAPLAN-Format `JJJJ-MM-TTThh:mm:ss` (lokale Zeit), Parameter in der Reihenfolge ProjName, ProjBez, ProjAGAdr, ProjLVErsteller, ProjMwSt, ProjWaehrung, dann `ProjLVList`.
- Stammdaten (`ProjectMaster`): client (Kunde), clientAddress (mehrzeilig), project, description, creator, vatRate, currency, date. ProjAGAdr enthält den Kunden in der ersten Zeile und die Adresse darunter, getrennt mit CR LF.
- `createLvForProject(project, lvName)`: `.aslv` mit BOM und XML-Deklaration, `LV` mit GRGen, ABEGen, TEGen, Preisanteile, OZMask (OZL, OZ1 bis OZ4, OZP), BieterList mit Bieter 0 "Kostenansatz LV" (CreateDate 2007-03-27T18:01:45 wie in AVAPLAN), Parameterliste, leere ItemList, Billing, Ordering, Contract mit CTR und den zwei Einbehalten, Paying, Summary. LVNr ist `0000`.
- Projektdaten im LV: LVPrName (Projektname), LVPrBez (Projektbeschreibung), LVAGAdr (Kunde und Adresse), LVErsteller, LVMwSt, LVWaehrung. `syncProjectMasterToLv(project, lv)` überträgt spätere Änderungen.
- `addLvToProject(project, fileName, lv)`: trägt das LV als `ProjLVItem` mit `ProjLV`-Cache ein (BieterList mit GB und GBBrutto, Text1, LVMwSt, Ordering, Summary, Contract mit SkontoUSE und HoldsUSE).

## Dateinamen

Schema (Code: `packages/core/src/naming.ts`), Datum und Uhrzeit vom System:

| Datei | Name |
|---|---|
| Projekt | `YYMMDD_Kunde_Projekt.asproj` |
| LV | `YYMMDD_Kunde_Projekt_<LV-Name>.aslv` |
| Budget | `YYMMDD_Kunde_Projekt_Budget_HHMMSS.xlsx` |

Die Zeichen `\ / : * ? " < > |` fallen weg, Leerzeichen werden zu `_`, mehrere `_` werden zu einem. Jeder Namensteil hat höchstens 40 Zeichen. Fehlen Kunde oder Projekt, nimmt Quote die erste Zeile von ProjAGAdr und ProjName, sonst die Platzhalter `Kunde` und `Projekt`.
