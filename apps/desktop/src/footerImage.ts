import { log } from "@ava/core";

export interface FooterImage {
  bytes: Uint8Array;
  type: "png";
  /** Printed size in points. */
  widthPt: number;
  heightPt: number;
}

export interface FooterImageOptions {
  /** Font size in points. Default 6. */
  sizePt?: number;
  /** Render resolution. Default 300. */
  dpi?: number;
  /** Maximum printed width in cm; the font shrinks if the text is wider. Default 15. */
  maxWidthCm?: number;
  color?: string;
  lineHeight?: number;
}

const FONT = '"Arial Narrow", Arial, Helvetica, sans-serif';

/**
 * Renders the company text as a transparent PNG for the page footer (Excel
 * allows only 255 characters of footer text). Returns null if the text is
 * empty or no canvas is available; the export then uses the text footer.
 */
export async function renderFooterImage(text: string, opts: FooterImageOptions = {}): Promise<FooterImage | null> {
  const lines = (text ?? "").replace(/\r\n?/g, "\n").trim().split("\n").map((l) => l.trimEnd());
  if (!lines.some((l) => l.trim())) return null;
  try {
    const dpi = opts.dpi ?? 300;
    const k = dpi / 72;
    const lh = opts.lineHeight ?? 1.2;
    const maxPt = ((opts.maxWidthCm ?? 15) / 2.54) * 72;
    const canvas: HTMLCanvasElement | OffscreenCanvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
    const probe = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!probe) return null;
    let size = opts.sizePt ?? 6;
    const widthAt = (s: number) => {
      probe.font = `${s * k}px ${FONT}`;
      return Math.max(...lines.map((l) => probe.measureText(l).width)) / k;
    };
    let w = widthAt(size);
    if (w > maxPt) {
      size = size * (maxPt / w);
      w = widthAt(size);
    }
    const wPt = Math.ceil(w * 10) / 10 + 1;
    const hPt = lines.length * size * lh;
    canvas.width = Math.ceil(wPt * k);
    canvas.height = Math.ceil(hPt * k);
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) return null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = `${size * k}px ${FONT}`;
    ctx.fillStyle = opts.color ?? "#404040";
    ctx.textBaseline = "middle";
    lines.forEach((l, i) => ctx.fillText(l, 0, (i + 0.5) * size * lh * k));
    const blob: Blob | null = "convertToBlob" in canvas
      ? await canvas.convertToBlob({ type: "image/png" })
      : await new Promise<Blob | null>((res) => (canvas as HTMLCanvasElement).toBlob(res, "image/png"));
    if (!blob) return null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), type: "png", widthPt: canvas.width / k, heightPt: canvas.height / k };
  } catch (err) {
    log.warn("budget", "Firmentext-Bild konnte nicht gerendert werden, Textfußzeile wird verwendet", { error: String(err) });
    return null;
  }
}
