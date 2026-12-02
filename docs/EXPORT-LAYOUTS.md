# Budget-Export: Layouts

Code: `packages/core/src/budget.ts`, Einstieg `exportBudgetXlsx(project, lvs, layout, opts)`. Preise sind Kundenpreise (Einkauf plus Aufschlag). Alle Summen sind Excel-Formeln. Bedarfspositionen stehen mit Einheitspreis da und zählen nicht in die Summen.

## Lokal (A4 hoch, zum Drucken)

- Blätter: Overview (eine Zeile je LV, Summe netto, MwSt, Gesamt), ein Blatt je LV, optional Gate.
- Druck mit 100 % ohne "an Seite anpassen". Die Spaltenbreiten passen in die Druckbreite (Ränder links und rechts 0,5 Zoll). Damit stimmen die Zeilenhöhen auf dem Papier.
- Ränder oben und unten 1 Zoll. Oben steht das Logo im Seitenkopf, unten die Firmendaten (4 Zeilen) links und die Seitenzahl rechts.
- Seitenumbrüche setzt Quote selbst (`paginate`, manuelle Umbrüche in der Datei). Nutzbare Höhe: (A4-Höhe minus Ränder) mal 0,97 als Reserve. Jede Zeile hat eine feste Höhe, mehrzeilige Kurztexte werden mit 50 Zeichen je Zeile geschätzt.
- Regeln: Eine Kategorie (Gruppe oder Untergruppe mit Kopfzeile) beginnt nur dann unten auf einer Seite, wenn Kopf und mindestens 3 Positionen passen, bei kleineren Gruppen die ganze Gruppe. Sonst beginnt sie auf der nächsten Seite. Die Summenzeile "<Name> TTL:" bleibt bei der letzten Position, die Gesamtsumme bei der letzten Kategoriesumme.
- Die Tabellenkopfzeile (Zeile 11) wiederholt sich auf jeder Seite.
- Linien unter den Positionen sind dünn und grau (#808080). Linien an Summen bleiben schwarz.
- Logo: PNG oder JPEG, feste Größe 1,2 cm hoch, Breite nach Seitenverhältnis, höchstens 5 cm breit (`LOGO_BOX`, `logoSize`, `logoBoxCm` in `packages/core/src/logo.ts`). Es steht als Kopfzeilenbild (`&G`) rechts im Seitenkopf und druckt so auf jeder Seite. exceljs kann das nicht, deshalb ergänzt `addHeaderImage` (`packages/core/src/xlsxHeaderImage.ts`) die fertige Datei um eine VML-Zeichnung je Blatt. LibreOffice zeigt solche Kopfzeilenbilder nicht an, Excel schon.
- Firmendaten: Standard `DEFAULT_COMPANY_FOOTER`, Option `footer`, `null` schaltet ab.

## International (Excel, quer)

- Blatt 1 "Estimate Detail (Overview)": Projekt, Datum, Kunde, Wechselkurs in E5. Je LV eine Zeile mit Nr., LV-Name, Beschreibung (Gruppen des LV), Summe in LV-Währung, Summe in Fremdwährung und Bemerkung (Anzahl Bedarfspositionen). Darunter Total, Hinweis zu Bedarfspositionen und "Not included".
- Die Summen der Übersicht verweisen per Formel auf die Summenzeile des LV-Blatts. Die Fremdwährung rechnet mit dem Kurs aus E5.
- Dahinter je LV ein Blatt "1. <LV-Name>" mit den Gruppen als Abschnitte und allen Positionen mit Details und Bemerkungen.
- Blattnamen sind eindeutig, höchstens 31 Zeichen, ohne `[ ] : * ? / \`.
- Option `sections`: `"lv"` (Standard) oder `"group"` (eine Zeile und ein Blatt je Hauptgruppe).
