/**
 * Minimal XML reader/writer that reproduces AVAPLAN files byte for byte.
 * AVAPLAN (Delphi) writes: 2-space indent, CRLF, raw CRLF inside attribute
 * values, &apos; for apostrophes, <Tag></Tag> for empty text elements and
 * <Tag/> for empty elements. A generic DOM would lose these details.
 */

export interface XNode {
  /** Tag name. */
  t: string;
  /** Attributes in original order. */
  a: [string, string][];
  /** Child elements. */
  c: XNode[];
  /** Text content (only for leaf elements). undefined = written as <Tag/>. */
  x?: string;
}

export interface XDoc {
  /** Everything before the root element (BOM, declaration, line break). */
  prolog: string;
  root: XNode;
  /** Text after the root element, usually "\r\n". */
  epilog: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}

export function encode(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function parseXml(src: string): XDoc {
  let i = src.indexOf("<");
  // Skip declaration and comments in the prolog.
  while (src.startsWith("<?", i) || src.startsWith("<!--", i)) {
    const end = src.startsWith("<?", i) ? src.indexOf("?>", i) + 2 : src.indexOf("-->", i) + 3;
    i = src.indexOf("<", end);
  }
  const prolog = src.slice(0, i);

  const parseElement = (): XNode => {
    // at "<"
    let j = i + 1;
    while (j < src.length && !/[\s/>]/.test(src[j])) j++;
    const node: XNode = { t: src.slice(i + 1, j), a: [], c: [] };
    // attributes
    for (;;) {
      while (/\s/.test(src[j])) j++;
      if (src[j] === "/" && src[j + 1] === ">") {
        i = j + 2;
        return node;
      }
      if (src[j] === ">") {
        j++;
        break;
      }
      const eq = src.indexOf("=", j);
      const name = src.slice(j, eq).trim();
      const q = src[eq + 1];
      const close = src.indexOf(q, eq + 2);
      node.a.push([name, decode(src.slice(eq + 2, close))]);
      j = close + 1;
    }
    // content
    const textStart = j;
    let sawChild = false;
    for (;;) {
      const lt = src.indexOf("<", j);
      if (lt === -1) throw new Error(`xml: unclosed <${node.t}>`);
      if (src.startsWith("</", lt)) {
        if (!sawChild) node.x = decode(src.slice(textStart, lt));
        i = src.indexOf(">", lt) + 1;
        return node;
      }
      if (src.startsWith("<!--", lt)) {
        j = src.indexOf("-->", lt) + 3;
        continue;
      }
      sawChild = true;
      i = lt;
      node.c.push(parseElement());
      j = i;
    }
  };

  const root = parseElement();
  return { prolog, root, epilog: src.slice(i) };
}

export function serializeXml(doc: XDoc, nl = "\r\n", indent = "  "): string {
  const out: string[] = [doc.prolog];
  const write = (n: XNode, depth: number) => {
    const pad = indent.repeat(depth);
    const attrs = n.a.map(([k, v]) => ` ${k}="${encode(v)}"`).join("");
    if (n.c.length) {
      out.push(`${pad}<${n.t}${attrs}>${nl}`);
      for (const c of n.c) write(c, depth + 1);
      out.push(`${pad}</${n.t}>${nl}`);
    } else if (n.x !== undefined) {
      out.push(`${pad}<${n.t}${attrs}>${encode(n.x)}</${n.t}>${nl}`);
    } else {
      out.push(`${pad}<${n.t}${attrs}/>${nl}`);
    }
  };
  write(doc.root, 0);
  // write() always appends nl after the root; epilog holds what really followed it.
  const s = out.join("");
  return s.slice(0, s.length - nl.length) + doc.epilog;
}

/* ---------- small helpers ---------- */

export const el = (t: string, a: [string, string][] = [], c: XNode[] = [], x?: string): XNode => ({ t, a, c, x });
export const child = (n: XNode | undefined, t: string): XNode | undefined => n?.c.find((c) => c.t === t);
export const children = (n: XNode | undefined, t: string): XNode[] => n?.c.filter((c) => c.t === t) ?? [];
export const attr = (n: XNode | undefined, k: string): string | undefined => n?.a.find(([x]) => x === k)?.[1];

export function setAttr(n: XNode, k: string, v: string): void {
  const e = n.a.find(([x]) => x === k);
  if (e) e[1] = v;
  else n.a.push([k, v]);
}

/** Reads <ParameterList><Parameter Name=".." Value=".."/></ParameterList> into a map. */
export function params(n: XNode | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of children(child(n, "ParameterList"), "Parameter")) m.set(attr(p, "Name") ?? "", attr(p, "Value") ?? "");
  return m;
}

/** Sets a parameter, keeping position if present, appending otherwise. Returns true if the value changed. */
export function setParam(n: XNode, name: string, value: string | undefined): boolean {
  let list = child(n, "ParameterList");
  if (!list) {
    list = el("ParameterList");
    n.c.unshift(list);
  }
  const idx = list.c.findIndex((p) => attr(p, "Name") === name);
  if (value === undefined) {
    if (idx === -1) return false;
    list.c.splice(idx, 1);
    return true;
  }
  if (idx === -1) {
    list.c.push(el("Parameter", [["Name", name], ["Value", value]]));
    return true;
  }
  const old = attr(list.c[idx], "Value");
  if (old === value) return false;
  setAttr(list.c[idx], "Value", value);
  return true;
}

export function cloneX(n: XNode): XNode {
  return { t: n.t, a: n.a.map(([k, v]) => [k, v] as [string, string]), c: n.c.map(cloneX), x: n.x };
}
