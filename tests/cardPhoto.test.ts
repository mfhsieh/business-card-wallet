// Unit tests for the shared card-photo pixel math
// (server/src/cardPhoto.ts) and the batch-enhancement codec/source
// choice (server/src/enhanceExisting.ts): full-frame detection,
// same-framing verification, rebuild-vs-display source choice
// (rotated/deskewed displays must not be rebuilt over), JPEG
// round-trip, PNG/EXIF refusal.
import { describe, expect, test } from "bun:test";
import {
  framingMetricsRgba,
  isFullFrameQuad,
  rotateCropQuad,
  rotateRgbaQuarterTurns,
  sameFramingRgba,
  warpQuadRgba,
  type RgbaImage,
} from "../server/src/cardPhoto";
import {
  decodeJpegPhoto,
  encodeJpegPhoto,
  enhancePhotoToJpeg,
  jpegExifOrientation,
  planEnhanceSource,
} from "../server/src/enhanceExisting";

// Synthetic card-ish image: warm paper, dark text bars, colour band.
function makeCard(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      let r = 226;
      let g = 214;
      let b = 188;
      if (y < height * 0.18) {
        r = 40;
        g = 80;
        b = 140;
      } else if (y % 24 < 5 && x > width * 0.1 && x < width * 0.75) {
        r = 45;
        g = 45;
        b = 50;
      }
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { data, width, height };
}

// Card on a desk: original photo with the card inset.
function makeOriginal(): { original: RgbaImage; quad: { x: number; y: number }[] } {
  const width = 800;
  const height = 600;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 90;
    data[i * 4 + 1] = 85;
    data[i * 4 + 2] = 80;
    data[i * 4 + 3] = 255;
  }
  const card = makeCard(560, 320);
  for (let y = 0; y < card.height; y++) {
    for (let x = 0; x < card.width; x++) {
      const src = (y * card.width + x) * 4;
      const dst = ((y + 140) * width + (x + 120)) * 4;
      data[dst] = card.data[src] ?? 0;
      data[dst + 1] = card.data[src + 1] ?? 0;
      data[dst + 2] = card.data[src + 2] ?? 0;
      data[dst + 3] = 255;
    }
  }
  return {
    original: { data, width, height },
    quad: [
      { x: 120 / width, y: 140 / height },
      { x: 680 / width, y: 140 / height },
      { x: 680 / width, y: 460 / height },
      { x: 120 / width, y: 460 / height },
    ],
  };
}

describe("isFullFrameQuad", () => {
  test("recognises the full frame, rejects crops and null", () => {
    expect(
      isFullFrameQuad([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ]),
    ).toBe(true);
    expect(
      isFullFrameQuad([
        { x: 0.1, y: 0.2 },
        { x: 0.9, y: 0.2 },
        { x: 0.9, y: 0.8 },
        { x: 0.1, y: 0.8 },
      ]),
    ).toBe(false);
    expect(isFullFrameQuad(null)).toBe(false);
  });
});

describe("sameFramingRgba", () => {
  test("identical framing matches, different content does not", () => {
    const a = makeCard(560, 320);
    const b = makeCard(560, 320);
    expect(sameFramingRgba(a, b)).toBe(true);
    const desk = makeOriginal().original;
    expect(sameFramingRgba(a, desk)).toBe(false);
  });

  test("small colour patch fails the block check despite low mean", () => {
    const a = makeCard(560, 320);
    const b = makeCard(560, 320);
    // A logo-sized saturated patch: whole-image mean stays tiny,
    // but one thumbnail block differs strongly (H1).
    for (let y = 200; y < 240; y++) {
      for (let x = 420; x < 480; x++) {
        const idx = (y * b.width + x) * 4;
        b.data[idx] = 255;
        b.data[idx + 1] = 0;
        b.data[idx + 2] = 0;
      }
    }
    const metrics = framingMetricsRgba(a, b);
    expect(metrics?.mean).toBeLessThan(5);
    expect(metrics?.blockMax).toBeGreaterThan(12);
    expect(sameFramingRgba(a, b)).toBe(false);
    expect(framingMetricsRgba(a, a)).toEqual({ mean: 0, blockMax: 0 });
  });

  test("quarter-turned display does not match the plain warp", () => {
    const { original, quad } = makeOriginal();
    const warped = warpQuadRgba(
      original.data,
      original.width,
      original.height,
      quad.map((p) => ({ x: p.x * original.width, y: p.y * original.height })),
    );
    expect(warped).not.toBeNull();
    if (!warped) return;
    // Rotate 90°: width/height swap.
    const rotated: RgbaImage = {
      data: new Uint8ClampedArray(warped.width * warped.height * 4),
      width: warped.height,
      height: warped.width,
    };
    for (let y = 0; y < warped.height; y++) {
      for (let x = 0; x < warped.width; x++) {
        const src = (y * warped.width + x) * 4;
        const dst = (x * rotated.width + (warped.height - 1 - y)) * 4;
        rotated.data[dst] = warped.data[src] ?? 0;
        rotated.data[dst + 1] = warped.data[src + 1] ?? 0;
        rotated.data[dst + 2] = warped.data[src + 2] ?? 0;
        rotated.data[dst + 3] = 255;
      }
    }
    expect(sameFramingRgba(warped, rotated)).toBe(false);
  });
});

describe("planEnhanceSource", () => {
  test("rebuilds from original + quad when the warp reproduces the display", () => {
    const { original, quad } = makeOriginal();
    const warped = warpQuadRgba(
      original.data,
      original.width,
      original.height,
      quad.map((p) => ({ x: p.x * original.width, y: p.y * original.height })),
    );
    expect(warped).not.toBeNull();
    if (!warped) return;
    const plan = planEnhanceSource({
      display: warped,
      original,
      cropQuad: quad,
      displayIsOriginal: false,
    });
    expect(plan.source).toBe("rebuilt-from-original");
    expect(plan.image.width).toBe(warped.width);
  });

  test("falls back to display pixels when the display was corrected after the warp", () => {
    const { original, quad } = makeOriginal();
    // Display framing differs (e.g. deskewed/rotated): a plain warp
    // must not overwrite it.
    const display = makeCard(320, 560);
    const plan = planEnhanceSource({
      display,
      original,
      cropQuad: quad,
      displayIsOriginal: false,
    });
    expect(plan.source).toBe("display");
    expect(plan.image).toBe(display);
  });

  test("full-frame and display-is-original cards enhance the display directly", () => {
    const { original } = makeOriginal();
    const fullFrame = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(
      planEnhanceSource({
        display: original,
        original,
        cropQuad: fullFrame,
        displayIsOriginal: true,
      }).source,
    ).toBe("display");
    // No original at all (no-original shape): display is the only source.
    expect(
      planEnhanceSource({
        display: original,
        original: null,
        cropQuad: fullFrame,
        displayIsOriginal: false,
      }).source,
    ).toBe("display");
  });
});

describe("JPEG codec", () => {
  test("round-trips and enhances to a decodable JPEG", () => {
    const card = makeCard(560, 320);
    const bytes = encodeJpegPhoto(card);
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    const decoded = decodeJpegPhoto(bytes);
    expect(decoded.width).toBe(560);
    expect(decoded.height).toBe(320);
    const enhanced = decodeJpegPhoto(enhancePhotoToJpeg(decoded));
    expect(enhanced.width).toBe(560);
    // Warm cast reduced: paper R-B gap shrinks after enhancement.
    const paperIdx = (200 * 560 + 500) * 4;
    const gapBefore =
      (decoded.data[paperIdx] ?? 0) - (decoded.data[paperIdx + 2] ?? 0);
    const gapAfter =
      (enhanced.data[paperIdx] ?? 0) - (enhanced.data[paperIdx + 2] ?? 0);
    expect(gapAfter).toBeLessThan(gapBefore);
  });

  test("refuses PNG and non-JPEG bytes with a readable reason", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(() => decodeJpegPhoto(png)).toThrow("PNG");
    expect(() => decodeJpegPhoto(new Uint8Array([1, 2, 3, 4]))).toThrow(
      "JPEG",
    );
  });

  test("EXIF orientation is read and non-normal orientation refused", () => {
    const card = makeCard(120, 80);
    const plain = encodeJpegPhoto(card);
    expect(jpegExifOrientation(plain)).toBe(1);
    // Splice a minimal APP1 Exif segment (little-endian TIFF, one
    // IFD entry: Orientation=6) right after the SOI marker.
    const tiff = [
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, 42, IFD at 8
      0x01, 0x00, // one entry
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, // tag, SHORT, count 1
      0x06, 0x00, 0x00, 0x00, // value 6
      0x00, 0x00, 0x00, 0x00, // next IFD
    ];
    const exif = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
    const segmentLength = exif.length + 2;
    const app1 = [
      0xff, 0xe1,
      (segmentLength >> 8) & 0xff, segmentLength & 0xff,
      ...exif,
    ];
    const withExif = new Uint8Array([
      ...(plain.subarray(0, 2) as Uint8Array),
      ...app1,
      ...(plain.subarray(2) as Uint8Array),
    ]);
    expect(jpegExifOrientation(withExif)).toBe(6);
    expect(() => decodeJpegPhoto(withExif)).toThrow("EXIF");
  });
});

// Rotation composed into original + quad (2026-12-27 兩張直式名片橫置、手動轉向後再裁切又變回橫式）: the quad
// must keep pointing at the same card corners after the original
// is quarter-turned, and warping the rotated original with the
// rotated quad must reproduce the rotated display.
describe("rotateCropQuad / rotateRgbaQuarterTurns", () => {
  // Eighths, so 1 - v is exact in binary floating point.
  const quad = [
    { x: 0.25, y: 0.25 },
    { x: 0.875, y: 0.125 },
    { x: 0.75, y: 0.75 },
    { x: 0.125, y: 0.625 },
  ];

  test("90° clockwise: old BL becomes TL, corners stay ordered", () => {
    expect(rotateCropQuad(quad, 90)).toEqual([
      { x: 1 - 0.625, y: 0.125 },
      { x: 1 - 0.25, y: 0.25 },
      { x: 1 - 0.125, y: 0.875 },
      { x: 1 - 0.75, y: 0.75 },
    ]);
  });

  test("-90° and 180° round-trip back to the original quad", () => {
    expect(rotateCropQuad(rotateCropQuad(quad, 90), -90)).toEqual(quad);
    expect(rotateCropQuad(rotateCropQuad(quad, 180), 180)).toEqual(quad);
    expect(rotateCropQuad(quad, 0)).toEqual(quad);
    expect(rotateCropQuad(quad, 360)).toEqual(quad);
  });

  test("full frame stays the full frame under any quarter turn", () => {
    const frame = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    for (const degrees of [90, 180, 270, -90]) {
      expect(isFullFrameQuad(rotateCropQuad(frame, degrees))).toBe(true);
    }
  });

  test("pixel rotation swaps dimensions and moves corners correctly", () => {
    // 3x2 image, each pixel a distinct red value = its index.
    const data = new Uint8ClampedArray(3 * 2 * 4);
    for (let i = 0; i < 6; i++) {
      data[i * 4] = i * 40;
      data[i * 4 + 3] = 255;
    }
    const image: RgbaImage = { data, width: 3, height: 2 };
    const cw = rotateRgbaQuarterTurns(image, 90);
    expect([cw.width, cw.height]).toEqual([2, 3]);
    // Clockwise: old bottom-left (index 3) lands top-left, old
    // top-left (0) top-right, old top-right (2) bottom-right.
    const redAt = (img: RgbaImage, x: number, y: number) =>
      img.data[(y * img.width + x) * 4];
    expect(redAt(cw, 0, 0)).toBe(3 * 40);
    expect(redAt(cw, 1, 0)).toBe(0);
    expect(redAt(cw, 1, 2)).toBe(2 * 40);
    const back = rotateRgbaQuarterTurns(cw, -90);
    expect([back.width, back.height]).toEqual([3, 2]);
    expect(Array.from(back.data)).toEqual(Array.from(data));
  });

  test("warping the rotated original with the rotated quad reproduces the rotated display", () => {
    const { original, quad: cropQuad } = makeOriginal();
    const warped = warpQuadRgba(
      original.data,
      original.width,
      original.height,
      cropQuad.map((p) => ({
        x: p.x * original.width,
        y: p.y * original.height,
      })),
    );
    expect(warped).not.toBeNull();
    if (!warped) return;
    const rotatedDisplay = rotateRgbaQuarterTurns(warped, 90);
    const rotatedOriginal = rotateRgbaQuarterTurns(original, 90);
    const rotatedQuad = rotateCropQuad(cropQuad, 90);
    const rebuilt = warpQuadRgba(
      rotatedOriginal.data,
      rotatedOriginal.width,
      rotatedOriginal.height,
      rotatedQuad.map((p) => ({
        x: p.x * rotatedOriginal.width,
        y: p.y * rotatedOriginal.height,
      })),
    );
    expect(rebuilt).not.toBeNull();
    if (!rebuilt) return;
    expect([rebuilt.width, rebuilt.height]).toEqual([
      rotatedDisplay.width,
      rotatedDisplay.height,
    ]);
    // Same framing: corners land on the same card colours and the
    // mean pixel difference is only warp resampling (the synthetic
    // card's razor-sharp text bars put it just over sameFramingRgba's
    // 8/255 JPEG-generation threshold; a wrong rotation differs by
    // far more and flips the corner colours).
    const corner = (img: RgbaImage, x: number, y: number) =>
      Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
    expect(corner(rebuilt, 5, 5)).toEqual(corner(rotatedDisplay, 5, 5));
    expect(corner(rebuilt, rebuilt.width - 6, 5)).toEqual(
      corner(rotatedDisplay, rotatedDisplay.width - 6, 5),
    );
    let sum = 0;
    for (let i = 0; i < rebuilt.data.length; i += 4) {
      sum += Math.abs((rebuilt.data[i] ?? 0) - (rotatedDisplay.data[i] ?? 0));
    }
    expect(sum / (rebuilt.width * rebuilt.height)).toBeLessThan(16);
  });
});
