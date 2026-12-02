# KI-Angebotsimport: quote-offer-csv v1

Quote liest Zulieferer-Angebote nicht mehr selbst aus PDFs. Eine fremde KI (ChatGPT, Copilot o.ä.) wandelt das PDF in eine CSV um. Quote liefert dafür den Prompt, liest die CSV und rechnet alles selbst nach.

Ablauf:
1. In Quote den Prompt kopieren (`buildOfferPrompt("de")` oder `"en"`).
2. Prompt und PDF in die KI geben, den CSV-Codeblock zurück nach Quote kopieren.
3. Quote liest die CSV (`parseOfferCsv`) und zeigt jede Abweichung einzeln (`issues`). Jede Abweichung lässt sich ignorieren oder die Zeile ausschließen (`excludedLines`).
4. Übernahme in das LV (`addOfferCsvToLv`) oder als Bieterpreise (`bidderPricesFromOfferCsv`).

## Format

Format "quote-offer-csv v1"

Zeichensatz UTF-8, Trennzeichen Semikolon (;), Dezimalpunkt (1234.50), keine Tausendertrennzeichen, keine Währungszeichen in Zahlenfeldern.
Felder mit Semikolon, Anführungszeichen oder Zeilenumbruch stehen in doppelten Anführungszeichen; ein Anführungszeichen im Text wird verdoppelt ("").

Erste Zeile ist immer genau diese Kopfzeile:
type;oz;short_text;long_text;qty;unit;unit_price;total;note

Spalten:
- type: Zeilentyp (siehe unten)
- oz: Positionsnummer oder Kategorienummer wie im Angebot, sonst leer. Bei META der Schlüssel.
- short_text: Kurztext der Position bzw. Name der Kategorie. Bei META der Wert.
- long_text: Langtext bzw. Beschreibung wörtlich, sonst leer
- qty: Menge
- unit: Einheit wie im Angebot (Stk, m, m2, psch, h ...)
- unit_price: Einzelpreis netto
- total: Gesamtpreis netto der Zeile
- note: Bemerkung, bei CHECK die Beschreibung der Abweichung

Zeilentypen:
- META: Angaben zum Angebot, je Zeile ein Schlüssel in oz und der Wert in short_text. Schlüssel: format (immer quote-offer-csv v1), supplier (Lieferant), offer_no (Angebotsnummer), date (Datum JJJJ-MM-TT), currency (ISO-Code, z.B. EUR), net (Nettosumme), vat_rate (MwSt-Satz in Prozent), vat (MwSt-Betrag), gross (Bruttosumme).
- GROUP: Beginn einer Kategorie bzw. eines Titels. Alle folgenden Positionen gehören dazu bis zur nächsten GROUP.
- ITEM: Position mit Preis.
- OPTIONAL: Optionale Position, Alternative oder Bedarfsposition. Preise dürfen leer sein. Zählt nie zur Summe.
- SUBTOTAL: Untersumme einer Kategorie genau wie im Angebot angegeben, oz = Nummer der Kategorie, Betrag in total.
- TOTAL: Nettosumme des Angebots wie im Angebot angegeben, Betrag in total.
- CHECK: Von der KI gefundene Abweichung beim Nachrechnen. oz = betroffene Position oder Kategorie, total = nachgerechneter Wert, note = Beschreibung.

Unbekannte oder nicht lesbare Werte bleiben leer.

## Was Quote toleriert

- Markdown-Codeblock (```csv) und Text vor der Kopfzeile
- BOM, Windows-Zeilenenden
- Komma oder Tabulator statt Semikolon (Erkennung an der Kopfzeile)
- Dezimalkomma, Tausenderpunkte, Währungszeichen in Zahlen
- Felder in Anführungszeichen mit Zeilenumbrüchen

Zeilennummern in `issues` beziehen sich auf den bereinigten Text `result.text` (Kopfzeile = Zeile 1). Zeile 0 meint das ganze Angebot.

## Prüfungen

| kind | Prüfung |
|---|---|
| lineTotal | qty x unit_price gegen total |
| missingPrice | ITEM ohne Preis |
| subtotal | Summe der ITEMs einer GROUP gegen SUBTOTAL |
| total | Summe aller ITEMs gegen TOTAL |
| net | Summe aller ITEMs gegen META net |
| vat | net x vat_rate gegen META vat |
| gross | net + vat gegen META gross |
| aiCheck | CHECK-Zeile der KI |
| parse, header | Format- und Zahlenfehler |

OPTIONAL-Zeilen zählen nie zur Summe. Toleranz für Rundung: 0,01.

## Prompt (deutsch)

````text
Bitte überführe das beigefügte Zulieferer Angebot in unser Textformat.

Format "quote-offer-csv v1"

Zeichensatz UTF-8, Trennzeichen Semikolon (;), Dezimalpunkt (1234.50), keine Tausendertrennzeichen, keine Währungszeichen in Zahlenfeldern.
Felder mit Semikolon, Anführungszeichen oder Zeilenumbruch stehen in doppelten Anführungszeichen; ein Anführungszeichen im Text wird verdoppelt ("").

Erste Zeile ist immer genau diese Kopfzeile:
type;oz;short_text;long_text;qty;unit;unit_price;total;note

Spalten:
- type: Zeilentyp (siehe unten)
- oz: Positionsnummer oder Kategorienummer wie im Angebot, sonst leer. Bei META der Schlüssel.
- short_text: Kurztext der Position bzw. Name der Kategorie. Bei META der Wert.
- long_text: Langtext bzw. Beschreibung wörtlich, sonst leer
- qty: Menge
- unit: Einheit wie im Angebot (Stk, m, m2, psch, h ...)
- unit_price: Einzelpreis netto
- total: Gesamtpreis netto der Zeile
- note: Bemerkung, bei CHECK die Beschreibung der Abweichung

Zeilentypen:
- META: Angaben zum Angebot, je Zeile ein Schlüssel in oz und der Wert in short_text. Schlüssel: format (immer quote-offer-csv v1), supplier (Lieferant), offer_no (Angebotsnummer), date (Datum JJJJ-MM-TT), currency (ISO-Code, z.B. EUR), net (Nettosumme), vat_rate (MwSt-Satz in Prozent), vat (MwSt-Betrag), gross (Bruttosumme).
- GROUP: Beginn einer Kategorie bzw. eines Titels. Alle folgenden Positionen gehören dazu bis zur nächsten GROUP.
- ITEM: Position mit Preis.
- OPTIONAL: Optionale Position, Alternative oder Bedarfsposition. Preise dürfen leer sein. Zählt nie zur Summe.
- SUBTOTAL: Untersumme einer Kategorie genau wie im Angebot angegeben, oz = Nummer der Kategorie, Betrag in total.
- TOTAL: Nettosumme des Angebots wie im Angebot angegeben, Betrag in total.
- CHECK: Von der KI gefundene Abweichung beim Nachrechnen. oz = betroffene Position oder Kategorie, total = nachgerechneter Wert, note = Beschreibung.

Unbekannte oder nicht lesbare Werte bleiben leer.

Regeln:
1. Erfinde keine Werte. Was im Angebot nicht steht oder nicht lesbar ist, bleibt leer. Lieber ein leeres Feld als geraten.
2. Übernimm Texte wörtlich, ohne zu kürzen, zu übersetzen oder umzuformulieren.
3. Zahlen mit Dezimalpunkt und ohne Tausendertrennzeichen, z.B. 12500.00.
4. Optionale Positionen, Alternativen und Bedarfspositionen bekommen type OPTIONAL. Steht kein Preis dabei, bleiben unit_price und total leer.
5. Gib Untersummen je Kategorie als SUBTOTAL und die Nettosumme als TOTAL so aus, wie sie im Angebot stehen, auch wenn sie falsch sind.
6. Gegenprüfung: Rechne jede Position nach (qty mal unit_price gleich total), addiere die Einzelpreise jeder Kategorie und vergleiche sie mit der Untersumme, addiere die Untersummen und vergleiche sie mit der Nettosumme, prüfe Netto plus MwSt gleich Brutto. Gib jede Abweichung als eigene CHECK-Zeile aus, mit dem nachgerechneten Wert in total und einer kurzen Beschreibung in note. Ändere die Werte aus dem Angebot dabei nicht.
7. Ausgabe nur als ein einziger Codeblock mit der Sprache csv, ohne Text davor oder danach.

Beispiel:
```csv
type;oz;short_text;long_text;qty;unit;unit_price;total;note
META;format;quote-offer-csv v1;;;;;;
META;supplier;Muster Messebau GmbH;;;;;;
META;offer_no;A-2026-118;;;;;;
META;date;2026-12-02;;;;;;
META;currency;EUR;;;;;;
META;net;3150.00;;;;;;
META;vat_rate;19;;;;;;
META;vat;598.50;;;;;;
META;gross;3748.50;;;;;;
GROUP;1;Bühne;;;;;;
ITEM;1.1;Bühnenpodest;"Podest 4 x 2 m, Höhe 40 cm";1;Stk;1800.00;1800.00;
OPTIONAL;1.2;Teppich nach Wahl;;8;m2;;;
SUBTOTAL;1;Summe Bühne;;;;;1800.00;
GROUP;2;Licht;;;;;;
ITEM;2.1;LED Spot;;6;Stk;225.00;1350.00;
SUBTOTAL;2;Summe Licht;;;;;1350.00;
TOTAL;;Summe netto;;;;;3150.00;
```
````

## Prompt (englisch)

````text
Bitte überführe das beigefügte Zulieferer Angebot in unser Textformat.
(Please convert the attached supplier offer into our text format.)

Format "quote-offer-csv v1"

UTF-8, semicolon (;) as separator, decimal point (1234.50), no thousands separators, no currency signs in number fields.
Fields containing a semicolon, quote or line break are wrapped in double quotes; a quote inside text is doubled ("").

The first line is always exactly this header:
type;oz;short_text;long_text;qty;unit;unit_price;total;note

Columns: type (row type), oz (item or category number as in the offer; for META the key), short_text (short description or category name; for META the value), long_text (full description verbatim), qty, unit (as in the offer), unit_price (net), total (net line total), note (remark; for CHECK the description of the deviation).

Row types:
- META: offer data, key in oz, value in short_text. Keys: format (always quote-offer-csv v1), supplier, offer_no, date (YYYY-MM-DD), currency (ISO code), net, vat_rate (percent), vat, gross.
- GROUP: start of a category. All following items belong to it until the next GROUP.
- ITEM: priced item.
- OPTIONAL: optional, alternative or contingency item. Prices may be empty. Never part of any sum.
- SUBTOTAL: category subtotal exactly as stated in the offer, oz = category number, amount in total.
- TOTAL: net total exactly as stated in the offer, amount in total.
- CHECK: deviation you found when recalculating. oz = affected item or category, total = your recalculated value, note = description.

Rules:
1. Never invent values. Anything missing or unreadable stays empty. An empty field is better than a guess.
2. Copy texts verbatim; do not shorten, translate or rephrase.
3. Numbers with decimal point and without thousands separators, e.g. 12500.00.
4. Optional, alternative and contingency items get type OPTIONAL. Without a price, unit_price and total stay empty.
5. Output subtotals per category as SUBTOTAL and the net total as TOTAL as stated in the offer, even if they are wrong.
6. Cross-check: recalculate every item (qty times unit_price equals total), add the items of each category and compare with its subtotal, add the subtotals and compare with the net total, check net plus VAT equals gross. Output every deviation as its own CHECK row with the recalculated value in total and a short description in note. Do not change the values taken from the offer.
7. Output only one single code block with language csv, no text before or after.

Example:
```csv
type;oz;short_text;long_text;qty;unit;unit_price;total;note
META;format;quote-offer-csv v1;;;;;;
META;supplier;Sample Exhibits Ltd;;;;;;
META;currency;EUR;;;;;;
META;net;1350.00;;;;;;
GROUP;1;Lighting;;;;;;
ITEM;1.1;LED spot;;6;pcs;225.00;1350.00;
OPTIONAL;1.2;Dimmer;;1;pcs;;;
SUBTOTAL;1;Total lighting;;;;;1350.00;
TOTAL;;Net total;;;;;1350.00;
```
````
