// Batch enhancement of existing cards' display photos (2026-12-26
// user「可以套用在現有名片嗎？」): the enhanceExistingCardPhotos
// action rebuilds each unenhanced display photo from the stored
// original + saved cropQuad and enhances it with the exact client
// pixel math (cardPhoto.ts), server-side via jpeg-js (pure JS JPEG
// codec; the server has no canvas). This module holds the codec
// wrappers and the source-choice logic; DB/blob work stays in
// actions.ts. Unit tests: tests/cardPhoto.test.ts.

import jpeg from "jpeg-js";
import {
  enhanceCardRgba,
  isFullFrameQuad,
  sameFramingRgba,
  warpQuadRgba,
  type CardPoint,
  type RgbaImage,
} from "./cardPhoto";

// Same quality the client canvas encodes display photos at
// (canvasToJpeg 0.85), so a batch-enhanced photo matches what a
// re-crop would have produced.
const JPEG_QUALITY = 85;

// Stored photos are ≤1600px from the client; imported ones can be
// larger. Cap decoding well above that so a pathological import
// fails per-card instead of exhausting action memory.
const MAX_DECODE_MP = 25;
const MAX_DECODE_MB = 256;

import { jpegOrientation } from "./photoValidate";

/** EXIF orientation (1 = normal) from JPEG APP1, or 1 when absent /
 * unparsable. jpeg-js ignores EXIF, so a photo the browser displays
 * rotated via EXIF would come back un-rotated after re-encode —
 * the caller refuses those instead of silently changing framing.
 * Canvas-produced photos (everything this Space stores itself)
 * carry no EXIF. */
export function jpegExifOrientation(bytes: Uint8Array): number {
  try {
    return jpegOrientation(bytes);
  } catch {
    return 1;
  }
}

/** Decode a stored card photo to RGBA. Throws a user-readable
 * reason (reported per card by the batch action) for anything that
 * is not a plain JPEG this codec can faithfully re-encode. */
export function decodeJpegPhoto(bytes: Uint8Array): RgbaImage {
  const isPng =
    bytes[0] === 0x89 && bytes[1] === 0x50 &&
    bytes[2] === 0x4e && bytes[3] === 0x47;
  if (isPng) {
    throw new Error("PNG 照片不支援批次強化，請重新裁切或重新辨識這張名片");
  }
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isJpeg) {
    throw new Error("照片格式不是 JPEG，無法批次強化");
  }
  if (jpegExifOrientation(bytes) !== 1) {
    throw new Error("照片含 EXIF 方向資訊，批次強化會改變方向，請重新裁切或重新辨識這張名片");
  }
  let decoded: { width: number; height: number; data: Uint8Array };
  try {
    decoded = jpeg.decode(bytes, {
      useTArray: true,
      maxResolutionInMP: MAX_DECODE_MP,
      maxMemoryUsageInMB: MAX_DECODE_MB,
    });
  } catch {
    throw new Error("照片解碼失敗，無法批次強化");
  }
  if (
    decoded.width < 8 ||
    decoded.height < 8 ||
    decoded.data.length < decoded.width * decoded.height * 4
  ) {
    throw new Error("照片尺寸異常，無法批次強化");
  }
  return {
    data: new Uint8ClampedArray(
      decoded.data.buffer,
      decoded.data.byteOffset,
      decoded.data.byteLength,
    ),
    width: decoded.width,
    height: decoded.height,
  };
}

export function encodeJpegPhoto(image: RgbaImage): Uint8Array {
  const encoded = jpeg.encode(
    {
      data: new Uint8Array(
        image.data.buffer,
        image.data.byteOffset,
        image.data.byteLength,
      ),
      width: image.width,
      height: image.height,
    },
    JPEG_QUALITY,
  );
  return new Uint8Array(
    encoded.data.buffer,
    encoded.data.byteOffset,
    encoded.data.byteLength,
  );
}

export type EnhanceSource =
  | "rebuilt-from-original"
  | "display";

/** Choose the pixels to enhance for one card. Preferred: rebuild
 * from the stored original + saved cropQuad (manual quads included,
 * never modified), exactly as a re-crop would — but only when the
 * plain warp reproduces the current display framing. A display
 * that was quarter-turned, deskewed or manually rotated after the
 * warp does not reproduce, and rebuilding would silently undo that
 * correction, so those enhance the current display pixels instead
 * (framing preserved; backup export then keeps both photos, since
 * warp+enhance no longer reproduces the display). Full-frame quads
 * （某名片 id 72, 另一張名片: display IS the original)
 * and display-is-original cards enhance the display directly —
 * warping the whole frame would only resample it. */
export function planEnhanceSource(args: {
  display: RgbaImage;
  original: RgbaImage | null;
  cropQuad: CardPoint[] | null;
  displayIsOriginal: boolean;
}): { image: RgbaImage; source: EnhanceSource } {
  const { display, original, cropQuad, displayIsOriginal } = args;
  if (
    original &&
    cropQuad &&
    !displayIsOriginal &&
    !isFullFrameQuad(cropQuad)
  ) {
    const quadPx = cropQuad.map((p) => ({
      x: p.x * original.width,
      y: p.y * original.height,
    }));
    const warped = warpQuadRgba(
      original.data,
      original.width,
      original.height,
      quadPx,
    );
    if (warped && sameFramingRgba(warped, display)) {
      return { image: warped, source: "rebuilt-from-original" };
    }
  }
  return { image: display, source: "display" };
}

/** Enhance one card's chosen source pixels and encode the result. */
export function enhancePhotoToJpeg(image: RgbaImage): Uint8Array {
  return encodeJpegPhoto({
    data: enhanceCardRgba(image.data, image.width, image.height),
    width: image.width,
    height: image.height,
  });
}
