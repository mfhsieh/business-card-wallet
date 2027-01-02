// Restore ceiling tests (2026-12-27 second code review P1):
// the 500-card import cap would have stopped the user's own
// monthly backup restoring once the collection passed 500.
import { describe, expect, test } from "bun:test";
import {
  assertImportTextFileSize,
  MAX_IMPORT_CARDS,
  MAX_IMPORT_JSON_BYTES,
  MAX_IMPORT_VCF_BYTES,
  chunkImportCards,
  normalizeImport,
  parseVCardImport,
} from "../client/src/importParse";

describe("chunkImportCards", () => {
  test("splits into bounded batches, order kept", () => {
    const cards = Array.from({ length: 501 }, (_, i) => i);
    const chunks = chunkImportCards(cards);
    expect(chunks.map((c) => c.length)).toEqual([
      50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 1,
    ]);
    expect(chunks.flat()).toEqual(cards);
    expect(chunkImportCards([])).toEqual([]);
  });
});

describe("import card ceiling", () => {
  test("a backup with more than 500 cards parses", () => {
    const cards = Array.from({ length: 501 }, (_, i) => ({
      fn: `測試${i}`,
      orgName: "範例公司",
    }));
    expect(normalizeImport({ cards })).toHaveLength(501);
  });

  test("a .vcf with more than 500 cards parses", () => {
    const text = Array.from(
      { length: 501 },
      (_, i) => `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:測試${i}\r\nEND:VCARD`,
    ).join("\r\n");
    expect(parseVCardImport(text)).toHaveLength(501);
  });

  test("over the ceiling still refuses with the new limit", () => {
    const cards = Array.from({ length: MAX_IMPORT_CARDS + 1 }, () => ({
      fn: "測試",
    }));
    expect(() => normalizeImport({ cards })).toThrow(
      `${MAX_IMPORT_CARDS} 張`,
    );
  });
});

// Byte-budgeted batches (2026-12-28 串流分批匯入）: count-only
// batches made ~53 MB requests from the 230 MB monthly backup.
import {
  IMPORT_BATCH_MAX_BYTES,
  estimateNormalizedCardBytes,
  estimateZipCardBytes,
  planImportBatches,
} from "../client/src/importParse";

describe("planImportBatches", () => {
  const MB = 1024 * 1024;
  test("closes batches on the byte budget", () => {
    expect(planImportBatches([6 * MB, 6 * MB, 6 * MB])).toEqual([
      [0],
      [1],
      [2],
    ]);
    expect(planImportBatches([3 * MB, 3 * MB, 3 * MB])).toEqual([
      [0, 1],
      [2],
    ]);
  });

  test("count cap still applies to small cards", () => {
    const batches = planImportBatches(new Array(120).fill(1024));
    expect(batches.map((b) => b.length)).toEqual([50, 50, 20]);
  });

  test("a single over-budget card travels alone", () => {
    expect(planImportBatches([20 * MB, MB, MB])).toEqual([[0], [1, 2]]);
    expect(planImportBatches([])).toEqual([]);
  });

  test("monthly-backup-shaped cards stay near the budget", () => {
    // ~762 KB of photos per card (230 MB / 302) as base64 is
    // ~1 MB per card; batches must hold far fewer than 50.
    const estimates = new Array(302).fill(1024 * 1024);
    const batches = planImportBatches(estimates);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(8);
      expect(batch.length * MB).toBeLessThanOrEqual(IMPORT_BATCH_MAX_BYTES);
    }
    expect(batches.flat()).toHaveLength(302);
  });
});

describe("import byte estimates", () => {
  test("zip estimate counts base64, thumbnail and rebuilt display", () => {
    const base = estimateZipCardBytes({
      fieldsBytes: 1000,
      originalBytes: 300_000,
      displayBytes: 200_000,
      thumbnailBytes: 15_000,
      rebuildsDisplay: false,
    });
    // 4/3 base64 inflation on each photo.
    expect(base).toBe(1000 + 400_000 + 266_668 + 20_000);
    const rebuilt = estimateZipCardBytes({
      fieldsBytes: 1000,
      originalBytes: 300_000,
      displayBytes: null,
      thumbnailBytes: 15_000,
      rebuildsDisplay: true,
    });
    // Original travels twice (original + rebuilt display).
    expect(rebuilt).toBe(1000 + 400_000 * 2 + 20_000);
  });

  test("zip estimate caps oversized photos at the drop ceiling", () => {
    const estimate = estimateZipCardBytes({
      fieldsBytes: 0,
      originalBytes: 10_000_000,
      displayBytes: null,
      thumbnailBytes: null,
      rebuildsDisplay: false,
    });
    expect(estimate).toBe(9_000_000);
  });

  test("normalised estimate mirrors the payload", () => {
    const [card] = normalizeImport({
      cards: [
        {
          fn: "王小明",
          orgName: "範例公司",
          originalImage: {
            mimeType: "image/jpeg",
            dataBase64: "A".repeat(400_000),
          },
        },
      ],
    });
    const estimate = estimateNormalizedCardBytes(card as never);
    // Original + rebuilt display copy, plus fields.
    expect(estimate).toBeGreaterThan(800_000);
    expect(estimate).toBeLessThan(810_000);
  });
});

// Deferred-photo import (2026-12-28「照片延後：先匯資料、照片
// 背景補」): the text phase declares what the file holds and
// sends no photo bytes; the server marks owed cards pending and
// the photo phase revisits only those.
import {
  hasPhotoExpect,
  photoExpectOf,
  textPhasePayload,
} from "../client/src/importParse";
import { sanitizeImportCard } from "../server/src/importSanitize";

describe("deferred-photo import helpers", () => {
  test("an original alone expects display + original + thumbnail", () => {
    expect(
      photoExpectOf({
        imageBase64: null,
        originalImageBase64: "AAAA",
        thumbImageBase64: null,
      }),
    ).toEqual({ display: true, original: true, thumbnail: true });
    expect(
      photoExpectOf({
        imageBase64: null,
        originalImageBase64: null,
        thumbImageBase64: null,
      }),
    ).toEqual({ display: false, original: false, thumbnail: false });
    // Zip references not yet read merge in.
    expect(
      photoExpectOf(
        { imageBase64: null, originalImageBase64: null, thumbImageBase64: null },
        { original: true },
      ),
    ).toEqual({ display: true, original: true, thumbnail: true });
    expect(hasPhotoExpect({ display: false, original: false, thumbnail: true })).toBe(false);
  });

  test("text-phase payload strips photo bytes and issues, keeps quad", () => {
    const [card] = normalizeImport({
      cards: [
        {
          fn: "王小明",
          orgName: "範例公司",
          cropQuad: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
            { x: 0, y: 1 },
          ],
          originalImage: { mimeType: "image/jpeg", dataBase64: "AAAA" },
          image: { mimeType: "image/jpeg", dataBase64: "BBBB" },
        },
      ],
    });
    const expectPhoto = photoExpectOf(card as never);
    const payload = textPhasePayload(card as never, expectPhoto);
    expect(payload.imageBase64).toBeNull();
    expect(payload.originalImageBase64).toBeNull();
    expect(payload.thumbImageBase64).toBeNull();
    expect(payload.photoIssues).toEqual([]);
    expect(payload.photoExpect).toEqual(expectPhoto);
    expect(payload.cropQuad).toHaveLength(4);
    expect(payload.fields.name).toBe("王小明");
    expect("displayIsOriginal" in payload).toBe(false);
  });

  test("server sanitize keeps cropQuad when the original is only declared", () => {
    const { card } = sanitizeImportCard({
      fields: { name: "王小明", company: "範例公司" },
      cropQuad: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
      photoExpect: { display: true, original: true, thumbnail: true },
    });
    expect(card?.cropQuad).toHaveLength(4);
    expect(card?.photoExpect).toEqual({
      display: true,
      original: true,
      thumbnail: true,
    });
    // Without the declaration (and no original bytes) the quad
    // still drops, as before.
    const legacy = sanitizeImportCard({
      fields: { name: "王小明", company: "範例公司" },
      cropQuad: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    });
    expect(legacy.card?.cropQuad).toBeNull();
    expect(legacy.card?.photoExpect).toBeNull();
  });
});

describe("JSON/.vcf file size caps (before whole-file read)", () => {
  test("oversized files rejected, normal sizes pass", () => {
    expect(() => assertImportTextFileSize(MAX_IMPORT_JSON_BYTES + 1, "json")).toThrow("檔案過大");
    expect(() => assertImportTextFileSize(MAX_IMPORT_VCF_BYTES + 1, "vcf")).toThrow("檔案過大");
    expect(() => assertImportTextFileSize(1024, "json")).not.toThrow();
    expect(() => assertImportTextFileSize(MAX_IMPORT_VCF_BYTES, "vcf")).not.toThrow();
  });
});
