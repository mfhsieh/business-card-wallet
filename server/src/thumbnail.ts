// 列表縮圖快取（2026-12-26 使用者「增加縮圖快取，伺服器備份納入
// 備份，但不用放入匯出資料中」）：伺服器端由顯示圖產生長邊 ≤192px
// 的 JPEG 縮圖存 blob（cards.thumb_blob_key），列表只載縮圖、
// 缺縮圖時 fallback 顯示圖。存檔（含裁切／還原原圖）／匯入／
// 批次強化同步產生或更新，刪除照片／名片同步刪除，
// backfillCardThumbnails 回填既有名片。月備份 zip 納入縮圖檔
// （thumbnailImageFile，匯入還原），手動匯出不含縮圖。
// 縮圖是衍生快取：產生失敗（PNG 顯示圖、EXIF 方向、解碼失敗）
// 一律回 null 讓列表 fallback 顯示圖，絕不讓存檔／匯入失敗，
// 也絕不保留與新顯示圖不符的舊縮圖（呼叫端在顯示圖變更時
// 把 thumb_blob_key 設為新縮圖或 null）。

import jpeg from "jpeg-js";
import type { RgbaImage } from "./cardPhoto";
import { decodeJpegPhoto } from "./enhanceExisting";
import { validatePhotoBytes } from "./photoValidate";

export const THUMB_MAX_EDGE = 192;
const THUMB_JPEG_QUALITY = 80;

/** Box-average downscale to a long edge of at most maxEdge
 * (never upscale). Box averaging keeps text bars from aliasing
 * the way nearest-neighbour would at 1600→192. Pure RGBA. */
export function resizeRgbaToThumb(
  image: RgbaImage,
  maxEdge: number = THUMB_MAX_EDGE,
): RgbaImage {
  const longEdge = Math.max(image.width, image.height);
  if (longEdge <= maxEdge) {
    return {
      data: new Uint8ClampedArray(image.data),
      width: image.width,
      height: image.height,
    };
  }
  const scale = maxEdge / longEdge;
  const outWidth = Math.max(1, Math.round(image.width * scale));
  const outHeight = Math.max(1, Math.round(image.height * scale));
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let ty = 0; ty < outHeight; ty++) {
    const y0 = Math.floor((ty * image.height) / outHeight);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * image.height) / outHeight));
    for (let tx = 0; tx < outWidth; tx++) {
      const x0 = Math.floor((tx * image.width) / outWidth);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * image.width) / outWidth));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * image.width + x) * 4;
          r += image.data[idx] ?? 0;
          g += image.data[idx + 1] ?? 0;
          b += image.data[idx + 2] ?? 0;
          a += image.data[idx + 3] ?? 255;
          count++;
        }
      }
      const outIdx = (ty * outWidth + tx) * 4;
      out[outIdx] = Math.round(r / count);
      out[outIdx + 1] = Math.round(g / count);
      out[outIdx + 2] = Math.round(b / count);
      out[outIdx + 3] = Math.round(a / count);
    }
  }
  return { data: out, width: outWidth, height: outHeight };
}

/** Thumbnail JPEG bytes from display-photo bytes, or null when
 * the photo cannot be thumbnailed server-side (PNG, EXIF
 * orientation jpeg-js would drop, undecodable) — the list then
 * falls back to the display photo itself. */
export function makeThumbnailJpeg(displayBytes: Uint8Array): Uint8Array | null {
  try {
    const decoded = decodeJpegPhoto(displayBytes);
    const thumb = resizeRgbaToThumb(decoded);
    const encoded = jpeg.encode(
      {
        data: new Uint8Array(thumb.data),
        width: thumb.width,
        height: thumb.height,
      },
      THUMB_JPEG_QUALITY,
    );
    return new Uint8Array(encoded.data);
  } catch {
    return null;
  }
}

/** A restored thumbnail from a monthly backup: accept only a
 * plausible JPEG/PNG within a generous size cap for a 192px
 * image; anything else returns null and the caller regenerates
 * from the display photo instead. */
export function restoredThumbnail(
  bytes: Uint8Array,
): { bytes: Uint8Array; ext: "jpg" | "png"; contentType: string } | null {
  if (bytes.length === 0 || bytes.length > 1_000_000) return null;
  // Structural validation + thumbnail-sized dimensions: a
  // disguised/truncated file or a full-size photo posing as the
  // cache is rejected and regenerated from the display photo.
  const validated = validatePhotoBytes(bytes);
  if (!validated || validated.width > 512 || validated.height > 512) {
    return null;
  }
  return { bytes, ext: validated.ext, contentType: validated.contentType };
}
