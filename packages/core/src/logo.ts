/**
 * Logo size for exports. The budget uses a fixed box: 1.2 cm high, width from
 * the aspect ratio, at most 5 cm wide (then the height shrinks). The image file
 * itself does not change the box.
 */
export const LOGO_BOX = { heightCm: 1.2, maxWidthCm: 5 } as const;

export interface ImageSize {
  width: number;
  height: number;
  type: "png" | "jpeg";
}

/** Pixel size and type from a PNG or JPEG header; null for other or broken data. */
export function logoSize(bytes: Uint8Array): ImageSize | null {
  if (!bytes || bytes.length < 24) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = dv.getUint32(16);
    const height = dv.getUint32(20);
    return width && height ? { width, height, type: "png" } : null;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const m = bytes[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = dv.getUint16(i + 2);
      // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC).
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const height = dv.getUint16(i + 5);
        const width = dv.getUint16(i + 7);
        return width && height ? { width, height, type: "jpeg" } : null;
      }
      if (m === 0xda) return null;
      i += 2 + len;
    }
  }
  return null;
}

/** Print size of a logo in the fixed box, in cm. Falls back to a 3.2 : 1 ratio if the size is unknown. */
export function logoBoxCm(size: { width: number; height: number } | null): { widthCm: number; heightCm: number } {
  const ratio = size && size.width > 0 && size.height > 0 ? size.width / size.height : 3.2;
  let heightCm: number = LOGO_BOX.heightCm;
  let widthCm = heightCm * ratio;
  if (widthCm > LOGO_BOX.maxWidthCm) {
    widthCm = LOGO_BOX.maxWidthCm;
    heightCm = widthCm / ratio;
  }
  return { widthCm, heightCm };
}
