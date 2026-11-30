// Image compression for note screenshots before Firestore sync.
//
// Why this exists:
//   Each Firestore document is capped at 1 MB. A YouTube-page screenshot at
//   1080p can be ~500 KB as base64 JPEG — one is fine, three in a batch is
//   fine, but a long study session with dozens of notes eventually trips
//   the limit and the whole batch commit fails silently.
//
//   We solve this at the source: before each note gets pushed, we re-encode
//   its `image` data URL to a smaller resolution and lower JPEG quality.
//   The visual difference is imperceptible for the "contextual thumbnail"
//   use case (user looks at it once in a note list) but shrinks the payload
//   by 5–10x, so even a 200-note session fits comfortably under the cap.
//
// This runs in the popup (which has a real DOM), using <img> + <canvas>.
// Service workers can't do this without OffscreenCanvas boilerplate.

/** Target max dimension for compressed screenshots (long edge, pixels). */
const DEFAULT_MAX_DIM = 960;
/**
 * WebP quality factor when re-encoding. 0.75 looks visually identical to
 * the source for photo/screenshot content and produces 30–40% smaller
 * payloads than JPEG at the same perceived quality.
 */
const DEFAULT_QUALITY = 0.75;
/**
 * Output MIME. WebP (VP8 lossy) is a drop-in replacement for JPEG — all
 * modern browsers render `data:image/webp;base64,...` natively and
 * react-pdf supports WebP since v3. No decompression wrapper needed.
 */
const DEFAULT_MIME = "image/webp" as const;

/**
 * Re-encode a data-URL (or http) image at a smaller resolution and lower
 * JPEG quality. Returns a brand-new `data:image/jpeg;base64,...` URL.
 *
 * Idempotent: passing an already-small image just returns a slightly
 * smaller version.
 *
 * Silent fallback: if anything goes wrong (CORS for http URLs, OOM, etc.)
 * we return the original input rather than losing the user's note.
 */
export async function compressImageDataUrl(
  src: string,
  maxDim = DEFAULT_MAX_DIM,
  quality = DEFAULT_QUALITY
): Promise<string> {
  if (!src || typeof src !== "string") return src;
  // If this isn't actually an image (e.g. already a placeholder string),
  // don't try to re-encode.
  if (!src.startsWith("data:image/") && !src.startsWith("http")) return src;

  try {
    const img = await loadImage(src);
    const { width, height } = fitInside(
      img.naturalWidth,
      img.naturalHeight,
      maxDim
    );
    // If the source is already smaller than our target, skip the resize
    // but still re-encode to drop any oversize JPEG quality.
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return src;
    ctx.drawImage(img, 0, 0, width, height);
    // Try WebP first; <canvas>.toDataURL falls back to PNG (NOT what we
    // want) if the requested MIME isn't supported, so we verify the output
    // starts with the right prefix and retry with JPEG if WebP somehow
    // didn't take. This essentially never fires on Chrome, but keeps us
    // safe on other Chromium-based browsers.
    const webp = canvas.toDataURL(DEFAULT_MIME, quality);
    if (webp.startsWith(`data:${DEFAULT_MIME}`)) return webp;
    return canvas.toDataURL("image/jpeg", quality);
  } catch (err) {
    console.warn("[compressImageDataUrl] failed, keeping original:", err);
    return src;
  }
}

/** Decode a data URL (or http URL) into a fully-loaded HTMLImageElement. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Only relevant for http sources; data URLs are same-origin anyway.
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (e) =>
      reject(
        new Error(
          "image load failed: " +
            (e instanceof Event ? "event" : String(e))
        )
      );
    img.src = src;
  });
}

/** Compute a new {width, height} that fits inside `maxDim` while preserving aspect. */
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

/** Rough byte size of a data URL — useful for logging / validation. */
export function dataUrlSize(dataUrl: string): number {
  if (!dataUrl || !dataUrl.startsWith("data:")) return 0;
  const i = dataUrl.indexOf(",");
  if (i < 0) return 0;
  const b64 = dataUrl.slice(i + 1);
  // base64 encodes 3 bytes into 4 chars; last chars may be padding.
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}
