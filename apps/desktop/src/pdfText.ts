/**
 * Text extraction from PDF offers with pdfjs-dist, loaded on demand.
 *
 * The worker source is bundled as a string and started from a blob URL. That
 * works the same in the Vite dev server, the single-file browser preview and
 * the Tauri webview, without a separate worker file next to index.html.
 *
 * Lines are rebuilt from the y coordinates of the text items. A wide gap
 * between two items on one line becomes a tab, so columns stay apart for
 * parseOfferText.
 */
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?raw";

type PdfJs = typeof import("pdfjs-dist");
let lib: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  lib ??= import("pdfjs-dist").then((m) => {
    if (!m.GlobalWorkerOptions.workerPort) {
      const url = URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" }));
      m.GlobalWorkerOptions.workerPort = new Worker(url, { type: "module" });
    }
    return m;
  });
  return lib;
}

interface Item { str: string; x: number; y: number; w: number; h: number }

export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const items: Item[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      const [, , , d, e, f] = it.transform as number[];
      items.push({ str: it.str, x: e, y: f, w: it.width, h: Math.abs(d) || it.height || 10 });
    }
    pages.push(itemsToLines(items).join("\n"));
    page.cleanup();
  }
  await task.destroy();
  return pages.join("\n\n");
}

/** Groups items into lines by y (top to bottom) and joins them by x. */
export function itemsToLines(items: Item[]): string[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Item[][] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    const tol = Math.max(2, it.h * 0.45);
    if (last && Math.abs(last[0].y - it.y) <= tol) last.push(it);
    else lines.push([it]);
  }
  return lines.map((ln) => {
    ln.sort((a, b) => a.x - b.x);
    let out = "";
    let end = -Infinity;
    for (const it of ln) {
      const gap = it.x - end;
      const charW = it.str.length ? it.w / it.str.length : it.h * 0.5;
      if (out) out += gap > Math.max(charW * 2.5, it.h * 0.9) ? "\t" : gap > charW * 0.25 ? " " : "";
      out += it.str;
      end = it.x + it.w;
    }
    return out.trimEnd();
  });
}
