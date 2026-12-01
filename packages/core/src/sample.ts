import { createGroup, createLv, createPosition, createText } from "./factory";
import type { Lv } from "./model";
import { renumber } from "./oz";

/** Small demo LV for first start, tests and previews. */
export function sampleLv(): Lv {
  const lv = createLv({
    meta: {
      projectName: "Neubau Bürogebäude Musterstraße 1",
      lvName: "Rohbauarbeiten",
      lvNumber: "LV-001",
      awardType: "Freihändige Vergabe",
      client: "Muster GmbH",
      author: "",
      remark: "",
      vobc: "DIN 18299, DIN 18300, DIN 18331",
    },
  });
  const pre = createText("preamble", "Allgemeine Vorbemerkungen");
  pre.longText = "<p>Die Leistungen sind nach VOB/B und VOB/C auszuführen.</p>";
  lv.nodes.push(pre);

  const a1 = createGroup("Erdarbeiten");
  const t11 = createGroup("Baugrube");
  t11.children.push(
    createPosition({ shortText: "Oberboden abtragen", longText: "<p>Oberboden abtragen, d = 30 cm, seitlich lagern.</p>", quantity: "450", unit: "m2", unitPrice: "4.80", costGroup: "311" }),
    createPosition({ shortText: "Baugrube ausheben BK 3-5", longText: "<p>Boden der Bodenklasse 3 bis 5 ausheben, laden und abfahren.</p>", quantity: "1250", unit: "m3", unitPrice: "18.50", costGroup: "311", surcharged: true }),
    createPosition({ shortText: "Wasserhaltung", longText: "<p>Offene Wasserhaltung vorhalten und betreiben.</p>", quantity: "20", unit: "d", unitPrice: "145.00", kind: "contingent", costGroup: "313" }),
  );
  a1.children.push(t11);

  const a2 = createGroup("Beton- und Stahlbetonarbeiten");
  const t21 = createGroup("Gründung");
  const base = createPosition({ shortText: "Bodenplatte C30/37, d = 30 cm", longText: "<p>Bodenplatte aus Stahlbeton C30/37, Dicke 30 cm. Fabrikat: <span class=\"bt\" data-bt=\"bt1\">.........</span></p>", quantity: "380", unit: "m2", unitPrice: "92.00", kind: "base", costGroup: "324" });
  const alt = createPosition({ shortText: "Bodenplatte WU-Beton, d = 30 cm", longText: "<p>Wie vorher, jedoch als WU-Beton.</p>", quantity: "380", unit: "m2", unitPrice: "104.00", kind: "alternative", costGroup: "324" });
  alt.alternativeTo = base.id;
  t21.children.push(
    base,
    alt,
    createPosition({ shortText: "Betonstahl BSt 500 S", longText: "<p>Betonstahl liefern, schneiden, biegen und verlegen.</p>", quantity: "24.5", unit: "t", unitPrice: "1650.00", costGroup: "324", surcharged: true }),
    createPosition({ shortText: "Zuschlag Winterbau", longText: "<p>Zuschlag für Arbeiten bei Frost auf die bezuschlagten Positionen.</p>", quantity: "1", unit: "psch", unitPrice: "0", kind: "surcharge", surchargePercent: "3" }),
  );
  a2.children.push(t21);
  lv.nodes.push(a1, a2);
  renumber(lv);
  return lv;
}
