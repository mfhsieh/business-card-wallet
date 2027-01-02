// Unit tests for full photo structural validation
// (server/src/photoValidate.ts, 2026-12-27 second code review
// P2): magic bytes alone let truncated/disguised photos in.
import { describe, expect, test } from "bun:test";
import { validatePhotoBytes } from "../server/src/photoValidate";
import { encodeJpegPhoto } from "../server/src/enhanceExisting";
import { crc32 } from "../server/src/monthlyBackup";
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

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export function makePng(width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x00, 0x00])),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

describe("validatePhotoBytes JPEG", () => {
  test("accepts a real JPEG with dimensions", () => {
    const jpeg = encodeJpegPhoto(makeImage(320, 200));
    expect(validatePhotoBytes(jpeg)).toEqual({
      ext: "jpg",
      contentType: "image/jpeg",
      width: 320,
      height: 200,
    });
  });

  test("rejects magic-bytes-only and truncated JPEGs", () => {
    expect(
      validatePhotoBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])),
    ).toBeNull();
    const jpeg = encodeJpegPhoto(makeImage(320, 200));
    // Truncated: EOI gone.
    expect(validatePhotoBytes(jpeg.subarray(0, jpeg.length - 20))).toBeNull();
    // Header intact, body replaced with garbage, EOI appended:
    // marker walk must fail.
    const disguised = new Uint8Array(jpeg.length);
    disguised.set(jpeg.subarray(0, 4));
    disguised.set([0xff, 0xd9], disguised.length - 2);
    expect(validatePhotoBytes(disguised)).toBeNull();
  });
});

describe("validatePhotoBytes PNG", () => {
  test("accepts a structurally complete PNG", () => {
    expect(validatePhotoBytes(makePng(192, 120))).toEqual({
      ext: "png",
      contentType: "image/png",
      width: 192,
      height: 120,
    });
  });

  test("rejects truncated, CRC-corrupt, appended and oversized PNGs", () => {
    const png = makePng(192, 120);
    expect(validatePhotoBytes(png.subarray(0, png.length - 5))).toBeNull();
    const corrupt = new Uint8Array(png);
    corrupt[20] = (corrupt[20] ?? 0) ^ 0xff; // inside IHDR data
    expect(validatePhotoBytes(corrupt)).toBeNull();
    const appended = new Uint8Array(png.length + 4);
    appended.set(png);
    expect(validatePhotoBytes(appended)).toBeNull();
    expect(validatePhotoBytes(makePng(20000, 20000))).toBeNull();
    expect(
      validatePhotoBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])),
    ).toBeNull();
  });
});

describe("stripPhotoMetadata (2026-12-28 review P2 EXIF/GPS)", () => {
  function withApp1(jpeg: Uint8Array, payload: Uint8Array): Uint8Array {
    const segment = new Uint8Array(4 + payload.length);
    segment.set([0xff, 0xe1], 0);
    const length = payload.length + 2;
    segment[2] = (length >> 8) & 0xff;
    segment[3] = length & 0xff;
    segment.set(payload, 4);
    const out = new Uint8Array(jpeg.length + segment.length);
    out.set(jpeg.subarray(0, 2), 0);
    out.set(segment, 2);
    out.set(jpeg.subarray(2), 2 + segment.length);
    return out;
  }

  test("strips EXIF GPS payload, keeps a valid JPEG", async () => {
    const { stripPhotoMetadata } = await import(
      "../server/src/photoValidate"
    );
    const jpeg = encodeJpegPhoto(makeImage(64, 40));
    const gps = new TextEncoder().encode(
      "Exif\0\0GPSLatitude 25.0330 GPSLongitude 121.5654",
    );
    const stripped = stripPhotoMetadata(withApp1(jpeg, gps));
    expect(new TextDecoder().decode(stripped)).not.toContain("GPSLatitude");
    expect(validatePhotoBytes(stripped)?.width).toBe(64);
  });

  test("preserves orientation as a minimal APP1 only", async () => {
    const { stripPhotoMetadata } = await import(
      "../server/src/photoValidate"
    );
    const { jpegExifOrientation } = await import(
      "../server/src/enhanceExisting"
    );
    const jpeg = encodeJpegPhoto(makeImage(64, 40));
    // Exif header + TIFF with orientation=6 plus a GPS-ish tail.
    const payload = new Uint8Array([
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, 42, IFD@8
      0x01, 0x00, // 1 entry
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, // next IFD
      ...new TextEncoder().encode("GPS-SECRET"),
    ]);
    const stripped = stripPhotoMetadata(withApp1(jpeg, payload));
    expect(jpegExifOrientation(stripped)).toBe(6);
    expect(new TextDecoder().decode(stripped)).not.toContain("GPS-SECRET");
    expect(validatePhotoBytes(stripped)?.width).toBe(64);
  });

  test("strips APP13 Photoshop EXIF bypass, keeps JFIF/ICC", async () => {
    const { stripPhotoMetadata } = await import(
      "../server/src/photoValidate"
    );
    const jpeg = encodeJpegPhoto(makeImage(64, 40));
    const segment = (marker: number, payload: Uint8Array) => {
      const out = new Uint8Array(4 + payload.length);
      out.set([0xff, marker], 0);
      const length = payload.length + 2;
      out[2] = (length >> 8) & 0xff;
      out[3] = length & 0xff;
      out.set(payload, 4);
      return out;
    };
    const app13 = segment(
      0xed,
      new TextEncoder().encode("Photoshop 3.0\0GPS-SECRET-APP13"),
    );
    const app2 = segment(
      0xe2,
      new TextEncoder().encode("ICC_PROFILE\0\x01\x01profile"),
    );
    const withSegments = new Uint8Array(
      jpeg.length + app13.length + app2.length,
    );
    withSegments.set(jpeg.subarray(0, 2), 0);
    withSegments.set(app13, 2);
    withSegments.set(app2, 2 + app13.length);
    withSegments.set(jpeg.subarray(2), 2 + app13.length + app2.length);
    const stripped = stripPhotoMetadata(withSegments);
    const text = new TextDecoder().decode(stripped);
    expect(text).not.toContain("GPS-SECRET-APP13");
    expect(text).toContain("ICC_PROFILE");
    expect(validatePhotoBytes(stripped)?.width).toBe(64);
  });

  test("strips PNG text/eXIf chunks", async () => {
    const { stripPhotoMetadata } = await import(
      "../server/src/photoValidate"
    );
    const png = makePng(10, 10);
    const text = pngChunk(
      "tEXt",
      new TextEncoder().encode("GPS\0 25.0330,121.5654"),
    );
    const withText = new Uint8Array(png.length + text.length);
    withText.set(png.subarray(0, 33), 0); // signature + IHDR
    withText.set(text, 33);
    withText.set(png.subarray(33), 33 + text.length);
    const stripped = stripPhotoMetadata(withText);
    expect(new TextDecoder().decode(stripped)).not.toContain("25.0330");
    expect(validatePhotoBytes(stripped)?.width).toBe(10);
  });
});
