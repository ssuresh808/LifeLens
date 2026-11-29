/** Phone cameras produce 8 to 12 MB images; the API caps around 5 MB.
 * Downscale to max 1400px and re-encode as JPEG before sending. Also makes a
 * small thumbnail, which is all a saved chat keeps of a photo.
 *
 * The size arithmetic and the sequence of steps are plain code and are tested
 * in Node. The pieces that need a browser (decoding, canvases, FileReader)
 * sit in `browserEnv` and are swapped for fakes in tests. */

export const MAX_SIDE = 1400; // project rule: full-size phone photos exceed the API limit
export const THUMB_SIDE = 320;
export const JPEG_QUALITY = 0.85;
export const THUMB_QUALITY = 0.7;
export const READ_ERROR = "This browser can't read that image. Try a JPEG or PNG.";

/** The size that fits width x height inside a max x max box, same proportions,
 * never larger than the original and never zero. */
export function fitWithin(width, height, max) {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** "data:image/jpeg;base64,AAAA" into its media type and base64, or null. */
export function splitDataUrl(dataUrl) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl || "");
  return m ? { mediaType: m[1], base64: m[2] } : null;
}

/** Something an <img> can show for a picture in any of its shapes: the full
 * photo when this session has it, otherwise the thumbnail, otherwise "". */
export function dataUrlOf(image) {
  if (!image) return "";
  if (image.dataUrl) return image.dataUrl;
  if (image.base64) return `data:${image.mediaType || "image/jpeg"};base64,${image.base64}`;
  return image.thumb || "";
}

/** The real browser's half of the work. Built on first use, so importing this
 * file in Node (tests) touches nothing. */
function browserEnv() {
  return {
    async decode(blob) {
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(blob);
        return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() };
      }
      // Older browsers: an <img> element, decoded off the main thread where it can be.
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return { source: img, width: img.naturalWidth, height: img.naturalHeight, close() {} };
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    makeCanvas(width, height) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    blobOf: blobFromDataUrl,
    readDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    },
  };
}

/** The image functions, over a given browser (the real one by default). */
/** A data URL's bytes as a Blob, decoded by hand. Not fetch(dataUrl): the
 * content policy lets the app fetch only its own origin, and a data: URL is not
 * that, so in production the fetch is refused. */
export async function blobFromDataUrl(dataUrl) {
  const parts = splitDataUrl(dataUrl);
  if (!parts) throw new Error(READ_ERROR);
  const binary = atob(parts.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: parts.mediaType });
}

export function createImageTools(env = browserEnv()) {
  const unreadable = () => new Error(READ_ERROR);

  /** Draw the decoded picture, scaled to fit `side`, over white (JPEG has no
   * transparency, and the canvas starts transparent black). Returns a JPEG blob. */
  async function render(decoded, side, quality) {
    const { width, height } = fitWithin(decoded.width, decoded.height, side);
    const canvas = env.makeCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(decoded.source, 0, 0, width, height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw unreadable();
    return blob;
  }

  async function decode(blob) {
    let decoded;
    try {
      decoded = await env.decode(blob);
    } catch {
      throw unreadable();
    }
    if (!(decoded.width > 0 && decoded.height > 0)) {
      decoded.close();
      throw unreadable();
    }
    return decoded;
  }

  async function prepareImage(fileOrBlob) {
    const decoded = await decode(fileOrBlob);
    try {
      const full = await render(decoded, MAX_SIDE, JPEG_QUALITY);
      const small = await render(decoded, THUMB_SIDE, THUMB_QUALITY);
      const [fullUrl, thumb] = await Promise.all([env.readDataUrl(full), env.readDataUrl(small)]);
      return { base64: splitDataUrl(fullUrl).base64, mediaType: "image/jpeg", thumb };
    } catch (err) {
      throw err.message === READ_ERROR ? err : unreadable();
    } finally {
      decoded.close();
    }
  }

  /** prepareImage plus the data URL the older components expect. */
  async function downscale(file) {
    const image = await prepareImage(file);
    return { ...image, dataUrl: `data:${image.mediaType};base64,${image.base64}` };
  }

  /** A thumbnail data URL for a picture that is only known as a data URL. */
  async function makeThumb(dataUrl) {
    let blob;
    try {
      blob = await env.blobOf(dataUrl);
    } catch {
      throw unreadable();
    }
    const decoded = await decode(blob);
    try {
      return await env.readDataUrl(await render(decoded, THUMB_SIDE, THUMB_QUALITY));
    } catch {
      throw unreadable();
    } finally {
      decoded.close();
    }
  }

  return { prepareImage, downscale, makeThumb };
}

let tools;
const real = () => (tools ??= createImageTools());

export const prepareImage = (fileOrBlob) => real().prepareImage(fileOrBlob);
export const downscale = (file) => real().downscale(file);
export const makeThumb = (dataUrl) => real().makeThumb(dataUrl);
