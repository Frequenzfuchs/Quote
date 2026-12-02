import type { Lv } from "./model";
import { isAslv, readAslv, writeAslv } from "./legacy/aslv";

/**
 * Interim file codec (JSON). The final native formats .aslv and .asproj follow
 * once real AVAPLAN files are analysed; this codec is then replaced or kept as
 * an internal format behind the same interface.
 */
export interface LvCodec {
  id: string;
  extensions: string[];
  canRead(data: string | Uint8Array): boolean;
  read(data: string | Uint8Array): Lv;
  write(lv: Lv): string | Uint8Array;
}

export const jsonCodec: LvCodec = {
  id: "quote-json",
  extensions: ["avalv"],
  canRead(data) {
    const s = typeof data === "string" ? data : new TextDecoder().decode(data.slice(0, 200));
    return s.trimStart().startsWith("{") && (s.includes('"quote-lv"') || s.includes('"wonga-lv"'));
  },
  read(data) {
    const s = typeof data === "string" ? data : new TextDecoder().decode(data);
    const lv = JSON.parse(s) as Lv;
    if ((lv.format as string) === "wonga-lv") lv.format = "quote-lv";
    if (lv.format !== "quote-lv") throw new Error("error.unknownFormat");
    if (lv.formatVersion > 1) throw new Error("error.newerFormat");
    lv.bidders ??= [];
    lv.variables ??= {};
    return lv;
  },
  write(lv) {
    return JSON.stringify({ ...lv, modifiedAt: new Date().toISOString() }, null, 1);
  },
};

/** AVAPLAN 2017 format. Default for saving. */
export const aslvCodec: LvCodec = {
  id: "avaplan-aslv",
  extensions: ["aslv"],
  canRead: isAslv,
  read: readAslv,
  write: writeAslv,
};

const codecs: LvCodec[] = [aslvCodec, jsonCodec];

export function registerCodec(c: LvCodec): void {
  codecs.unshift(c);
}

export function readLv(data: string | Uint8Array): Lv {
  const c = codecs.find((x) => x.canRead(data));
  if (!c) throw new Error("error.unknownFormat");
  return c.read(data);
}

export function codecForExtension(ext: string): LvCodec | undefined {
  const e = ext.replace(/^\./, "").toLowerCase();
  return codecs.find((c) => c.extensions.includes(e));
}
