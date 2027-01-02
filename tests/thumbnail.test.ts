// Unit tests for the list thumbnail cache (server/src/thumbnail.ts,
// 2026-12-26 user「增加縮圖快取，伺服器備份納入備份，但不用放入
// 匯出資料中」): 192px long-edge box-average downscale, JPEG
// generation from display bytes, PNG/invalid refusal (list falls
// back to the display photo), restored-thumbnail validation.
import { describe, expect, test } from "bun:test";
import {
  THUMB_MAX_EDGE,
  makeThumbnailJpeg,
  resizeRgbaToThumb,
  restoredThumbnail,
} from "../server/src/thumbnail";
import { decodeJpegPhoto, encodeJpegPhoto } from "../server/src/enhanceExisting";
import type { RgbaImage } from "../server/src/cardPhoto";

function makeImage(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 240;
    data[i * 4 + 1] = 235;
    data[i * 4 + 2] = 220;
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

describe("resizeRgbaToThumb", () => {
  test("landscape display shrinks to 192px long edge, aspect kept", () => {
    const thumb = resizeRgbaToThumb(makeImage(1600, 1000));
    expect(thumb.width).toBe(THUMB_MAX_EDGE);
    expect(thumb.height).toBe(120);
  });

  test("portrait display shrinks by height", () => {
    const thumb = resizeRgbaToThumb(makeImage(900, 1600));
    expect(thumb.height).toBe(THUMB_MAX_EDGE);
    expect(thumb.width).toBe(108);
  });

  test("already-small image is copied, never upscaled", () => {
    const src = makeImage(120, 80);
    const thumb = resizeRgbaToThumb(src);
    expect(thumb.width).toBe(120);
    expect(thumb.height).toBe(80);
    expect(thumb.data).not.toBe(src.data);
  });
});

describe("makeThumbnailJpeg", () => {
  test("JPEG display produces a ≤192px JPEG thumbnail", () => {
    const display = encodeJpegPhoto(makeImage(1600, 1000));
    const thumb = makeThumbnailJpeg(display);
    expect(thumb).not.toBeNull();
    const decoded = decodeJpegPhoto(thumb as Uint8Array);
    expect(Math.max(decoded.width, decoded.height)).toBeLessThanOrEqual(192);
    expect((thumb as Uint8Array).length).toBeLessThan(display.length);
  });

  test("PNG and garbage return null (list falls back to display)", () => {
    expect(
      makeThumbnailJpeg(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBeNull();
    expect(makeThumbnailJpeg(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("restoredThumbnail", () => {
  test("accepts a real thumbnail JPEG, rejects disguised/full-size", () => {
    const thumb = encodeJpegPhoto(makeImage(192, 120));
    expect(restoredThumbnail(thumb)?.ext).toBe("jpg");
    // Magic bytes only / truncated: structural validation rejects.
    expect(
      restoredThumbnail(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
    ).toBeNull();
    expect(
      restoredThumbnail(thumb.subarray(0, thumb.length - 20)),
    ).toBeNull();
    // A full-size photo posing as the thumbnail cache.
    expect(restoredThumbnail(encodeJpegPhoto(makeImage(1600, 1000)))).toBeNull();
    expect(restoredThumbnail(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(restoredThumbnail(new Uint8Array(0))).toBeNull();
    const oversized = new Uint8Array(1_000_001);
    oversized.set([0xff, 0xd8, 0xff]);
    expect(restoredThumbnail(oversized)).toBeNull();
  });
});
