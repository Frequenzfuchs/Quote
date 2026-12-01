/** Helpers for the restricted long-text HTML. Works without DOM (Node tests, Rust-free core). */

const ENT: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function plainToHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => `<p>${escapeHtml(l) || "<br>"}</p>`)
    .join("");
}

export function htmlToPlain(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<span[^>]*class="bt"[^>]*>(.*?)<\/span>/gi, "[$1]")
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z#0-9]+;/gi, (m) => ENT[m] ?? m)
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n+$/, "");
}

/** First non-empty line of the long text, used for "Kurztext aus Langtext". */
export function firstLine(html: string): string {
  return htmlToPlain(html).split("\n").find((l) => l.trim())?.trim() ?? "";
}

/**
 * Remove everything except the allowed tags. Used on paste and on import.
 * Allowed: p, br, b, strong, i, em, u, img[src], span.bt[data-bt].
 */
export function sanitizeHtml(html: string, keepFormatting = true): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (m, tagRaw: string, attrs: string) => {
    const tag = tagRaw.toLowerCase();
    const closing = m.startsWith("</");
    if (tag === "p" || tag === "div") return closing ? "</p>" : "<p>";
    if (tag === "br") return "<br>";
    if (keepFormatting && ["b", "strong", "i", "em", "u"].includes(tag)) {
      const t = tag === "strong" ? "b" : tag === "em" ? "i" : tag;
      return closing ? `</${t}>` : `<${t}>`;
    }
    if (tag === "img" && !closing) {
      const src = /src="([^"]+)"/i.exec(attrs)?.[1];
      const w = /width="(\d+)"/i.exec(attrs)?.[1];
      return src && /^data:image\//.test(src) ? `<img src="${src}"${w ? ` width="${w}"` : ""}>` : "";
    }
    if (tag === "span") {
      if (closing) return /class="bt"/.test(attrs) ? "</span>" : "</span>";
      const bt = /data-bt="([^"]+)"/i.exec(attrs)?.[1];
      return /class="bt"/i.test(attrs) && bt ? `<span class="bt" data-bt="${bt}">` : "<span>";
    }
    return "";
  });
  // drop plain spans
  s = s.replace(/<span>([\s\S]*?)<\/span>/g, "$1");
  return s;
}

/** Ids of Bietertextergänzungen contained in a long text. */
export function bidderTextIds(html: string): string[] {
  return [...html.matchAll(/data-bt="([^"]+)"/g)].map((m) => m[1]);
}
