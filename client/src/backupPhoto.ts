// 備份照片計畫、匯入重建與匯出壓縮（原 App.tsx 拆分，行為不變）。
import { canvasToJpeg, cropCanvasToQuad, detectCardQuadInCanvas, enhanceCardCanvas, imageSourceToCanvas, photoHeaderDimensions, type CardPoint } from "./imageCorrection";
import { type ImportCardPayload, type NormalizedImport } from "./importParse";

// --- Backup v3/v4: original photo + cropQuad only ------------------
// Most cards saved before crop ranges were persisted have no stored
// cropQuad, but their display photo was produced by the same
// deterministic detection + warp, so export re-derives the range from
// the original and verifies the rebuilt crop against the current
// display photo before dropping the cropped copy. Cards that fail
// verification (manual crop/rotate, orientation-corrected display)
// keep both photos, so an imported backup always shows exactly what
// export saw. Verified 2026-12-25 against the 66 saved cards:
// 64 of 65 with an original re-derived and matched (near-zero colour diff), 1 fell back to storing both photos.

import {
  FRAMING_BLOCK_SIZE,
  FRAMING_THUMB_WIDTH,
  framingMetricsPass,
} from "../../server/src/framingThresholds";

function colorThumb(
  canvas: HTMLCanvasElement,
): { rgb: Uint8Array; w: number; h: number } | null {
  const longEdge = Math.max(canvas.width, canvas.height);
  if (longEdge < 1) return null;
  const scale = FRAMING_THUMB_WIDTH / longEdge;
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const probe = document.createElement("canvas");
  probe.width = w;
  probe.height = h;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    rgb[i * 3] = data[i * 4] ?? 0;
    rgb[i * 3 + 1] = data[i * 4 + 1] ?? 0;
    rgb[i * 3 + 2] = data[i * 4 + 2] ?? 0;
  }
  return { rgb, w, h };
}

/** Colour framing metrics shared in spirit with the server:
 * whole-image mean plus worst local block, so a small patch
 * cannot be averaged away before dropping the display photo. */
export function framingMetrics(
  a: HTMLCanvasElement,
  b: HTMLCanvasElement,
): { mean: number; blockMax: number } | null {
  if (Math.abs(a.width / a.height - b.width / b.height) > 0.03) return null;
  const ta = colorThumb(a);
  const tb = colorThumb(b);
  if (!ta || !tb || Math.abs(ta.w - tb.w) > 4 || Math.abs(ta.h - tb.h) > 4) {
    return null;
  }
  const cols = Math.min(ta.w, tb.w);
  const rows = Math.min(ta.h, tb.h);
  const blockCols = Math.ceil(cols / FRAMING_BLOCK_SIZE);
  const blockRows = Math.ceil(rows / FRAMING_BLOCK_SIZE);
  const blockSums = new Float64Array(blockCols * blockRows);
  const blockCounts = new Uint32Array(blockCols * blockRows);
  let sum = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const idxA = (y * ta.w + x) * 3;
      const idxB = (y * tb.w + x) * 3;
      const diff =
        (Math.abs((ta.rgb[idxA] ?? 0) - (tb.rgb[idxB] ?? 0)) +
          Math.abs((ta.rgb[idxA + 1] ?? 0) - (tb.rgb[idxB + 1] ?? 0)) +
          Math.abs((ta.rgb[idxA + 2] ?? 0) - (tb.rgb[idxB + 2] ?? 0))) /
        3;
      sum += diff;
      const block =
        Math.floor(y / FRAMING_BLOCK_SIZE) * blockCols +
        Math.floor(x / FRAMING_BLOCK_SIZE);
      blockSums[block] = (blockSums[block] ?? 0) + diff;
      blockCounts[block] = (blockCounts[block] ?? 0) + 1;
    }
  }
  let blockMax = 0;
  for (let i = 0; i < blockSums.length; i++) {
    const count = blockCounts[i] ?? 0;
    if (count > 0) blockMax = Math.max(blockMax, (blockSums[i] ?? 0) / count);
  }
  return { mean: sum / (rows * cols), blockMax };
}

export function sameFraming(a: HTMLCanvasElement, b: HTMLCanvasElement): boolean {
  // Same thresholds as the monthly backup (framingThresholds.ts):
  // client export previously allowed blockMax<=15 vs server 12.
  return framingMetricsPass(framingMetrics(a, b));
}

export function downscaleCanvas(source: HTMLCanvasElement, maxSide: number): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  if (scale >= 1) return source;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return source;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export type ExportPhotoPlan =
  | { kind: "original-only"; cropQuad: CardPoint[] | null; displayIsOriginal: boolean }
  | { kind: "both" };

// Decide whether the cropped display photo can be dropped from the
// backup: only when warping the original by the saved (or re-derived)
// crop range reproduces the current display, or the display already
// is the original. The rebuild variant must match how the display
// was produced: enhanced cards verify against warp+enhance, older
// unenhanced cards against the plain warp — verifying an old card
// against the enhanced rebuild could pass the loose framing
// threshold and silently change its tone on restore, and vice
// versa. Verification starts on an 800px copy for speed; the quad
// is normalized, so import rebuilds at full resolution.
export async function planExportPhoto(
  originalBase64: string,
  displayBase64: string,
  savedQuad: CardPoint[] | null,
  photoEnhanced = false,
): Promise<ExportPhotoPlan> {
  try {
    const originalFull = await imageSourceToCanvas(
      `data:image/jpeg;base64,${originalBase64}`,
    );
    const original = downscaleCanvas(originalFull, 800);
    const display = await imageSourceToCanvas(
      `data:image/jpeg;base64,${displayBase64}`,
    );
    const rebuild = (
      source: HTMLCanvasElement,
      quad: CardPoint[],
    ): HTMLCanvasElement => {
      const warped = cropCanvasToQuad(source, quad);
      if (warped === source || !photoEnhanced) return warped;
      return enhanceCardCanvas(warped) ?? warped;
    };
    const reproduces = (quad: CardPoint[] | null): boolean => {
      if (!quad) return false;
      const warped = rebuild(original, quad);
      if (warped !== original && sameFraming(warped, display)) return true;
      // The 800px check is lossy for text-heavy cards: shrinking the
      // original before warping aliases the text, so the thumbnail
      // difference exceeds the threshold even when the framing is
      // identical (數張名片
      // 2026-12-26 — full-resolution warp matched the display to
      // ~1/255 mean difference, the 800px warp read 9–12). Retry at
      // full resolution (1600px cap, the warp's own cap) before
      // deciding the display photo must be kept. Only cards that
      // fail the fast check pay for this.
      const originalLarge = downscaleCanvas(originalFull, 1600);
      const warpedLarge = rebuild(originalLarge, quad);
      return (
        warpedLarge !== originalLarge && sameFraming(warpedLarge, display)
      );
    };
    if (reproduces(savedQuad) && savedQuad) {
      return {
        kind: "original-only",
        cropQuad: savedQuad.map((pt) => ({ ...pt })),
        displayIsOriginal: false,
      };
    }
    // The saved range does not reproduce the display: re-detect the
    // crop range from the original before giving up — a stale saved
    // quad should not force both photos into every backup.
    const detectedQuad =
      detectCardQuadInCanvas(original)?.corners ?? null;
    if (detectedQuad && reproduces(detectedQuad)) {
      return {
        kind: "original-only",
        cropQuad: detectedQuad.map((pt) => ({ ...pt })),
        displayIsOriginal: false,
      };
    }
    if (sameFraming(original, display)) {
      return {
        kind: "original-only",
        cropQuad: savedQuad,
        displayIsOriginal: true,
      };
    }
    return { kind: "both" };
  } catch {
    return { kind: "both" };
  }
}

// Rebuild display photos for v3/v4 entries (original + cropQuad, no
// cropped copy) with the same warp used at scan time, plus the
// post-crop enhancement when the entry's photoEnhanced flag says
// the exported display had it — so the rebuilt display matches the
// exported one, and pre-enhancement backups rebuild plain, exactly
// as they were. Old backups that already carry a cropped photo
// pass through untouched, as do original-repo cardData entries.
// No cropQuad (or a restored original) means the original itself
// is the display photo; a fallback to the original clears the
// flag, since the original is never enhanced.
export async function prepareImportImages(
  cards: NormalizedImport[],
): Promise<ImportCardPayload[]> {
  const prepared: ImportCardPayload[] = [];
  for (const card of cards) {
    const { displayIsOriginal, truncatedFields: _truncated, ...payload } =
      card;
    void _truncated;
    if (!payload.imageBase64 && payload.originalImageBase64) {
      let rebuilt: string | null = null;
      if (payload.cropQuad && !displayIsOriginal) {
        try {
          const source = await imageSourceToCanvas(
            `data:image/jpeg;base64,${payload.originalImageBase64}`,
          );
          const warped = cropCanvasToQuad(source, payload.cropQuad);
          if (warped !== source) {
            if (payload.photoEnhanced) {
              const enhanced = enhanceCardCanvas(warped);
              if (enhanced) {
                rebuilt = canvasToJpeg(enhanced).dataBase64;
              } else {
                // Enhancement could not run: the rebuilt display
                // is a plain warp, and the flag must say so.
                payload.photoEnhanced = false;
                rebuilt = canvasToJpeg(warped).dataBase64;
              }
            } else {
              rebuilt = canvasToJpeg(warped).dataBase64;
            }
          }
        } catch {
          rebuilt = null;
        }
      }
      if (!rebuilt && !displayIsOriginal) {
        // Display falls back to the original itself (no quad, warp
        // failure): the original is never enhanced. A
        // displayIsOriginal entry keeps its flag — its stored
        // "original" file IS the (possibly enhanced) display.
        payload.photoEnhanced = false;
      }
      payload.imageBase64 = rebuilt || payload.originalImageBase64;
      payload.imageMimeType = "image/jpeg";
    }
    // Legacy 25–60 MP photos: the server refuses >25 MP /
    // >8000px, so downscale to a 4000px long edge here and
    // report it via photoIssues instead of losing the photo
    // outright (2027-01-02 review residual). Header dims
    // decide; undecodable photos keep the server's verdict.
    for (const kind of ["image", "original"] as const) {
      const base64 =
        kind === "image" ? payload.imageBase64 : payload.originalImageBase64;
      if (!base64) continue;
      try {
        const header = photoHeaderDimensions(
          base64ToUint8Array(base64.slice(0, 349_992)),
        );
        if (
          !header ||
          (header.width * header.height <= 25_000_000 &&
            header.width <= 8_000 &&
            header.height <= 8_000)
        ) {
          continue;
        }
        const mime =
          kind === "image"
            ? (payload.imageMimeType ?? "image/jpeg")
            : "image/jpeg";
        const source = await imageSourceToCanvas(
          `data:${mime};base64,${base64}`,
        );
        const scaled = downscaleCanvas(source, 4000);
        const encoded = canvasToJpeg(scaled).dataBase64;
        if (kind === "image") {
          payload.imageBase64 = encoded;
          payload.imageMimeType = "image/jpeg";
        } else {
          payload.originalImageBase64 = encoded;
        }
        payload.photoIssues = [
          ...(payload.photoIssues ?? []),
          {
            kind: kind === "image" ? "display" : "original",
            reason: "照片尺寸過大，已縮小後匯入",
          },
        ];
      } catch {
        // Keep the original bytes; the server reports refusal.
      }
    }
    prepared.push(payload);
    // Yield so the spinner keeps animating through a large backup.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return prepared;
}

// --- Backup v4: zip container + export-time photo compression -----
// User chose 「壓縮＋zip 一起做」 (2026-12-25): export is a zip holding
// data.json (fields + cropQuad, photos referenced by filename) and
// images/ with each original photo re-encoded at export time only
// (long edge ≤1600px, JPEG quality 0.85 — the stored originals in
// the Space are never touched). The v3 photo plan above still
// decides original-only vs both-photos per card; a both-photos card
// also gets a display image file. Import accepts the zip plus every
// older JSON backup (v3 original+cropQuad, older both-photos, and
// the original repo's cardData).

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Re-encode a photo for the backup: cap the long edge at 1600px,
// JPEG quality 0.85. If that somehow ends up larger than the stored
// bytes (already-small photo), keep the stored bytes as-is.
export async function compressPhotoForExport(
  base64: string,
  mimeType: string,
): Promise<{ bytes: Uint8Array; ext: string }> {
  const sourceBytes = base64ToUint8Array(base64);
  try {
    const canvas = await imageSourceToCanvas(
      `data:${mimeType};base64,${base64}`,
    );
    const scaled = downscaleCanvas(canvas, 1600);
    // White ground so a transparent PNG doesn't turn black in JPEG.
    const flat = document.createElement("canvas");
    flat.width = scaled.width;
    flat.height = scaled.height;
    const ctx = flat.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(scaled, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      flat.toBlob(resolve, "image/jpeg", 0.85),
    );
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.length < sourceBytes.length) return { bytes, ext: "jpg" };
    }
  } catch {
    // Fall through to the stored bytes.
  }
  return { bytes: sourceBytes, ext: mimeType === "image/png" ? "png" : "jpg" };
}

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

