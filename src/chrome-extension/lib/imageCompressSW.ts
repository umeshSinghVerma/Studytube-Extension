// Service-worker–compatible version of imageCompress.ts.
//
// The popup-side version uses <img> + <canvas>, which don't exist in a
// Chrome MV3 service worker. We use `fetch(dataUrl) → Blob →
// createImageBitmap → OffscreenCanvas` instead, which is available in
// service worker contexts (Chrome 69+).
//
// Behaviour matches `imageCompress.ts` so autosync (background) and
// manual sync (popup) produce identical output on identical input.
//
// Output format: image/webp at quality 0.75. WebP (VP8 lossy) gives
// ~30–40% smaller files than image/jpeg at visually indistinguishable
// quality for photo/screenshot content. No decompression needed —
// browsers render `data:image/webp;base64,...` natively, and react-pdf
// supports WebP since v3.

const DEFAULT_MAX_DIM = 960;
const DEFAULT_QUALITY = 0.75;
const DEFAULT_MIME = "image/webp" as const;

export async function compressImageInWorker(
  src: string,
  maxDim = DEFAULT_MAX_DIM,
  quality = DEFAULT_QUALITY
): Promise<string> {
  if (!src || typeof src !== "string") return src;
  if (!src.startsWith("data:image/") && !src.startsWith("http")) return src;

  try {
    // We previously used `await fetch(src).blob()` here, which works fine
    // on an unrestricted page but is forbidden by the extension's
    // `connect-src` CSP (data: isn't a listed scheme). Decode the base64
    // manually into a Blob instead — zero network, zero CSP surface.
    const blob = dataUrlToBlob(src);
    const bitmap = await createImageBitmap(blob);
    const { width, height } = fitInside(bitmap.width, bitmap.height, maxDim);

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return src;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    // Try WebP first; fall back to JPEG if the browser can't encode it
    // (effectively never on Chrome, but we keep the safety net).
    let outBlob: Blob;
    try {
      outBlob = await canvas.convertToBlob({ type: DEFAULT_MIME, quality });
      if (!outBlob.type.includes("webp")) {
        throw new Error("browser silently fell back off webp");
      }
    } catch {
      outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    }
    return await blobToDataUrl(outBlob);
  } catch (err) {
    console.warn("[compressImageInWorker] failed, keeping original:", err);
    return src;
  }
}

function fitInside(
  srcW: number,
  srcH: number,
  maxDim: number
): { width: number; height: number } {
  if (srcW <= maxDim && srcH <= maxDim) {
    return { width: srcW, height: srcH };
  }
  if (srcW >= srcH) {
    return { width: maxDim, height: Math.round((srcH / srcW) * maxDim) };
  }
  return { width: Math.round((srcW / srcH) * maxDim), height: maxDim };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Decode a `data:<mime>;base64,<payload>` URL into a Blob without any
 * network request. This is what `fetch(dataUrl).blob()` does behind the
 * scenes, except `fetch` is gated by `connect-src` CSP whereas
 * `atob` + `Uint8Array` are pure JS and always allowed.
 */
function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) throw new Error("Not a data: URL");
  const header = dataUrl.slice(5, commaIdx); // strip leading "data:"
  const isBase64 = header.endsWith(";base64");
  const mime = (isBase64 ? header.slice(0, -7) : header) || "application/octet-stream";
  const payload = dataUrl.slice(commaIdx + 1);
  if (!isBase64) {
    // Rare branch — URL-encoded data. Decode and wrap as text bytes.
    const bytes = new TextEncoder().encode(decodeURIComponent(payload));
    return new Blob([bytes], { type: mime });
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** Rough byte size of a data URL, for logging. */
export function dataUrlSize(dataUrl: string): number {
  if (!dataUrl || !dataUrl.startsWith("data:")) return 0;
  const i = dataUrl.indexOf(",");
  if (i < 0) return 0;
  const b64 = dataUrl.slice(i + 1);
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}
