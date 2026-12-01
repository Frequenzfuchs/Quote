/**
 * RTF <-> restricted HTML for AVAPLAN texts. AVAPLAN stores formatted texts as
 * RTF written by the WPTools editor. Only the parts that occur in LV texts are
 * handled: paragraphs, line breaks, bold, italic, underline, code page 1252 and
 * \u unicode escapes. Everything else (fonts, colours, page setup) is skipped on
 * read; on write a WPTools-compatible header is used (or the original header).
 */
import { escapeHtml } from "../text";

const CP1252_80_9F = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

function cp1252ToChar(b: number): string {
  if (b >= 0x80 && b <= 0x9f) return String.fromCodePoint(CP1252_80_9F[b - 0x80]);
  return String.fromCharCode(b);
}

function charToCp1252(cp: number): number | null {
  if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) return cp;
  const i = CP1252_80_9F.indexOf(cp);
  return i >= 0 ? 0x80 + i : null;
}

export const isRtf = (s: string | undefined): boolean => !!s && s.startsWith("{\\rtf");

const SKIP_DEST = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "header", "footer", "headerl", "headerr", "footerl", "footerr", "listtable", "listoverridetable", "rsidtbl", "generator", "xmlnstbl"]);

interface State {
  b: boolean;
  i: boolean;
  u: boolean;
  skip: boolean;
  uc: number;
}

export function rtfToHtml(rtf: string): string {
  if (!isRtf(rtf)) return rtf ? `<p>${escapeHtml(rtf)}</p>` : "";
  const paras: string[] = [];
  let cur = "";
  let open = { b: false, i: false, u: false };
  const stack: State[] = [];
  let st: State = { b: false, i: false, u: false, skip: false, uc: 1 };
  let pendingSkip = 0;
  let firstInGroup = false;

  const syncFormat = () => {
    // Close tags in reverse order, then reopen in fixed order.
    if (open.b === st.b && open.i === st.i && open.u === st.u) return;
    if (open.u) cur += "</u>";
    if (open.i) cur += "</i>";
    if (open.b) cur += "</b>";
    open = { b: st.b, i: st.i, u: st.u };
    if (open.b) cur += "<b>";
    if (open.i) cur += "<i>";
    if (open.u) cur += "<u>";
  };
  const closeAll = () => {
    if (open.u) cur += "</u>";
    if (open.i) cur += "</i>";
    if (open.b) cur += "</b>";
    open = { b: false, i: false, u: false };
  };
  const emit = (text: string) => {
    if (st.skip) return;
    if (pendingSkip > 0) {
      const n = Math.min(pendingSkip, text.length);
      pendingSkip -= n;
      text = text.slice(n);
      if (!text) return;
    }
    syncFormat();
    cur += escapeHtml(text);
  };
  const endPara = () => {
    closeAll();
    paras.push(cur);
    cur = "";
  };

  let k = 0;
  while (k < rtf.length) {
    const ch = rtf[k];
    if (ch === "{") {
      stack.push({ ...st });
      firstInGroup = true;
      k++;
      continue;
    }
    if (ch === "}") {
      st = stack.pop() ?? st;
      firstInGroup = false;
      k++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      k++;
      continue;
    }
    if (ch !== "\\") {
      let j = k;
      while (j < rtf.length && !"\\{}\r\n".includes(rtf[j])) j++;
      emit(rtf.slice(k, j));
      firstInGroup = false;
      k = j;
      continue;
    }
    // control symbol or word
    const nx = rtf[k + 1];
    if (nx === "\\" || nx === "{" || nx === "}") {
      emit(nx);
      k += 2;
      continue;
    }
    if (nx === "'") {
      emit(cp1252ToChar(parseInt(rtf.slice(k + 2, k + 4), 16)));
      k += 4;
      continue;
    }
    if (nx === "*") {
      if (firstInGroup) st.skip = true;
      k += 2;
      continue;
    }
    if (nx === "~") {
      emit("\u00a0");
      k += 2;
      continue;
    }
    if (nx === "-" || nx === "_") {
      k += 2;
      continue;
    }
    const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(k, k + 40));
    if (!m) {
      k++;
      continue;
    }
    k += m[0].length;
    const word = m[1];
    const num = m[2] === undefined ? undefined : Number(m[2]);
    const wasFirst = firstInGroup;
    firstInGroup = false;
    if (SKIP_DEST.has(word) && wasFirst) {
      st.skip = true;
      continue;
    }
    if (st.skip) continue;
    switch (word) {
      case "par":
        endPara();
        break;
      case "line":
        syncFormat();
        cur += "<br>";
        break;
      case "tab":
        emit("\t");
        break;
      case "plain":
        st.b = st.i = st.u = false;
        break;
      case "b":
        st.b = num !== 0;
        break;
      case "i":
        st.i = num !== 0;
        break;
      case "ul":
        st.u = num !== 0;
        break;
      case "ulnone":
        st.u = false;
        break;
      case "uc":
        st.uc = num ?? 1;
        break;
      case "u":
        if (num !== undefined) {
          emit(String.fromCodePoint(num < 0 ? num + 65536 : num));
          pendingSkip = st.uc;
        }
        break;
      case "emdash":
        emit("\u2014");
        break;
      case "endash":
        emit("\u2013");
        break;
      case "bullet":
        emit("\u2022");
        break;
      case "lquote":
        emit("\u2018");
        break;
      case "rquote":
        emit("\u2019");
        break;
      case "ldblquote":
        emit("\u201c");
        break;
      case "rdblquote":
        emit("\u201d");
        break;
      default:
        break;
    }
  }
  if (cur.replace(/<[^>]+>/g, "") !== "" || cur.includes("<br>")) endPara();
  return paras.map((p) => `<p>${p || "<br>"}</p>`).join("");
}

/** Default header as written by AVAPLAN 2017 (WPTools 7). */
export const WPTOOLS_HEADER =
  "{\\rtf1\\ansi\\deff0\\uc1\\ansicpg1252\\deftab720{\\fonttbl{\\f0\\fnil\\fcharset1 Arial;}{\\f1\\fnil\\fcharset2 Wingdings;}{\\f2\\fnil\\fcharset2 Symbol;}}" +
  "{\\colortbl\\red0\\green0\\blue0;\\red255\\green0\\blue0;\\red0\\green128\\blue0;\\red0\\green0\\blue255;\\red255\\green255\\blue0;\\red255\\green0\\blue255;\\red128\\green0\\blue128;\\red128\\green0\\blue0;\\red0\\green255\\blue0;\\red0\\green255\\blue255;\\red0\\green128\\blue128;\\red0\\green0\\blue128;\\red255\\green255\\blue255;\\red192\\green192\\blue192;\\red128\\green128\\blue128;\\red0\\green0\\blue0;}" +
  "\\wpprheadfoot1\\paperw12240\\paperh15840\\margl1880\\margr1880\\margt1440\\margb1440\\headery720\\footery720\\endnhere\\sectdefaultcl{\\*\\generator WPTools_7.270;}";

function rtfEscape(text: string): string {
  let out = "";
  for (const chr of text) {
    const cp = chr.codePointAt(0)!;
    if (chr === "\\" || chr === "{" || chr === "}") out += "\\" + chr;
    else if (chr === "\t") out += "\\tab ";
    else if (cp < 0x80) out += chr;
    else {
      const b = charToCp1252(cp);
      if (b !== null) out += `\\'${b.toString(16).padStart(2, "0")}`;
      else if (cp <= 0xffff) out += `\\u${cp > 32767 ? cp - 65536 : cp}?`;
      else {
        // surrogate pair
        const s = String.fromCodePoint(cp);
        for (let q = 0; q < s.length; q++) {
          const u = s.charCodeAt(q);
          out += `\\u${u > 32767 ? u - 65536 : u}?`;
        }
      }
    }
  }
  return out;
}

/** Header (everything before the text group) of an existing AVAPLAN RTF, for reuse. */
export function rtfHeader(rtf: string): string | null {
  const g = rtf.indexOf("WPTools");
  if (g === -1) return null;
  const end = rtf.indexOf("}", g);
  return end === -1 ? null : rtf.slice(0, end + 1);
}

/** Font size of the first text run (\fs20 = 10 pt), used to keep the original size. */
export function rtfFontSize(rtf: string): number | null {
  const m = /\\plain\\fs(\d+)/.exec(rtf);
  return m ? Number(m[1]) : null;
}

export function htmlToRtf(html: string, opts: { header?: string; fs?: number } = {}): string {
  const header = opts.header ?? WPTOOLS_HEADER;
  const fs = opts.fs ?? 20;
  // Split into paragraphs.
  const paras = (html || "")
    .replace(/<img[^>]*>/gi, "")
    .split(/<\/p>/i)
    .map((p) => p.replace(/<p[^>]*>/gi, ""))
    .filter((p, i, arr) => !(i === arr.length - 1 && p.trim() === ""));
  if (paras.length === 0) paras.push("");
  const base = `\\plain\\fs${fs}`;
  const body = paras
    .map((p) => {
      let out = base + " ";
      let b = false, it = false, u = false;
      const re = /<(\/?)(b|strong|i|em|u|br)\b[^>]*>|<[^>]+>|([^<]+)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(p))) {
        if (m[3] !== undefined) {
          const txt = m[3].replace(/&nbsp;/g, "\u00a0").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
          out += rtfEscape(txt);
          continue;
        }
        const tag = (m[2] ?? "").toLowerCase();
        const closing = m[1] === "/";
        if (tag === "br") out += "\\line ";
        else if ((tag === "b" || tag === "strong") && b === closing) { b = !closing; out += closing ? "\\b0 " : "\\b "; }
        else if ((tag === "i" || tag === "em") && it === closing) { it = !closing; out += closing ? "\\i0 " : "\\i "; }
        else if (tag === "u" && u === closing) { u = !closing; out += closing ? "\\ulnone " : "\\ul "; }
      }
      if (b) out += "\\b0 ";
      if (it) out += "\\i0 ";
      if (u) out += "\\ulnone ";
      return out.replace(/ $/, "").replace(/<br>$/, "") + "\\par";
    })
    .join(" ");
  return `${header}{${body}\r\n}}`;
}

export function rtfToPlain(rtf: string): string {
  if (!isRtf(rtf)) return rtf;
  return rtfToHtml(rtf)
    .replace(/<br>/g, "\n")
    .replace(/<\/p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n+$/, "");
}
