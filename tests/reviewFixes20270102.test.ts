// Regression tests for the 2027-01-02 full code-review fixes:
// owner guard coverage, privileged path containment, shared
// URL/email safety, contact-array salvage, crop-quad geometry,
// long prose limits, import batch budget/timestamp robustness,
// photo dimension limits, and the previously untested
// recognize/recheckCompare/backupPhoto pure helpers.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "@hatch/space-sdk";
import { z } from "@hatch/space-sdk";
import {
  assertOwner,
  contactEntry,
  cropQuadSchema,
  isValidCropQuad,
  parseJsonArray,
} from "../server/src/cardSchema";
import {
  BACKGROUND_LIMIT,
  EMAIL_BODY_LIMIT,
  EMAIL_SUBJECT_LIMIT,
  NOTES_LIMIT,
} from "../server/src/cardLimits";
import { estimateImportPayloadChars } from "../server/src/importSanitize";
import {
  containedObjectPath,
  isCardPhotoBlobKey,
} from "../server/src/privileged";
import { recognizeSchema } from "../server/src/recognize";
import {
  compareCardFields,
  normalizeLooseText,
  parseExtraInfoLines,
} from "../server/src/recheckCompare";
import { cardFields } from "../server/src/cardSchema";
import { buildVCardFromFields } from "../server/src/vcardCore";
import { normalizeEmailAddress, normalizeWebUrl } from "../server/src/webUrl";
import { deriveStructured } from "../client/src/deriveForm";
import { EMPTY } from "../client/src/cardTypes";
import { normalizeImportCard } from "../client/src/importParse";
import { photoDimensionsWithinLimits } from "../client/src/imageCorrection";
import { base64ToUint8Array, formatFileSize } from "../client/src/backupPhoto";

describe("assertOwner + every action guard", () => {
  test("owner and no-viewer pass; non-owner is refused", () => {
    expect(() =>
      assertOwner({ viewer: { isOwner: true } } as unknown as Ctx),
    ).not.toThrow();
    // Deliberate: agent/task callbacks run without a viewer.
    expect(() =>
      assertOwner({ viewer: null } as unknown as Ctx),
    ).not.toThrow();
    expect(() =>
      assertOwner({ viewer: { isOwner: false } } as unknown as Ctx),
    ).toThrow("僅限空間擁有者");
  });

  test("every defineAction handler calls assertOwner first", async () => {
    const source = await Bun.file(
      new URL("../server/src/actions.ts", import.meta.url),
    ).text();
    const handlers = [
      ...source.matchAll(
        /async handler\(ctx(?:, args)?\)[^\n]* \{\s*\n\s*([^\n]+)/g,
      ),
    ];
    // Exact equality (second residual review): a new handler
    // whose signature the regex misses must fail here, not
    // slip past a lower-bound count.
    const defineCount = [...source.matchAll(/: defineAction\(\{/g)].length;
    expect(handlers.length).toBe(defineCount);
    expect(defineCount).toBeGreaterThanOrEqual(29);
    for (const handler of handlers) {
      expect(handler[1]?.trim()).toBe("assertOwner(ctx);");
    }
    // No server blob key may be minted from Math.random.
    expect(source).not.toContain("Math.random");
  });
});

describe("privileged blob path containment", () => {
  test("card photo key whitelist rejects traversal and foreign keys", () => {
    expect(isCardPhotoBlobKey("cards/1-123-abc.jpg")).toBe(true);
    expect(isCardPhotoBlobKey("cards/1-original.png")).toBe(true);
    for (const bad of [
      "../app.db",
      "cards/../app.db",
      "cards/..%2fapp.db",
      "backups/monthly-2026-12.zip",
      "/etc/passwd",
      "cards/1.jpg/extra",
      "",
    ]) {
      expect(isCardPhotoBlobKey(bad)).toBe(false);
    }
  });

  test("containedObjectPath accepts objects, rejects symlink escape", () => {
    const spaceDir = mkdtempSync(join(tmpdir(), "bce-space-"));
    const objects = join(spaceDir, "blobs", "objects", "ab");
    mkdirSync(objects, { recursive: true });
    const inside = join(objects, "photo");
    writeFileSync(inside, "jpeg");
    expect(containedObjectPath(spaceDir, inside)).toContain("photo");

    const outside = join(spaceDir, "secret.txt");
    writeFileSync(outside, "secret");
    const link = join(objects, "escape");
    symlinkSync(outside, link);
    expect(() => containedObjectPath(spaceDir, link)).toThrow();
    expect(() => containedObjectPath(spaceDir, outside)).toThrow();
  });
});

describe("shared URL/email safety (M9)", () => {
  test("host:port is a host, dangerous schemes are rejected", () => {
    expect(normalizeWebUrl("example.com:8080/path")).toBe(
      "https://example.com:8080/path",
    );
    expect(normalizeWebUrl("//example.com/a")).toBe("https://example.com/a");
    expect(normalizeWebUrl("http://example.com")).toBe(
      "http://example.com/",
    );
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "ftp://example.com/",
      "https://user:pass@example.com/",
      "exa mple.com",
      "https://example.com/a b",
      "",
    ]) {
      expect(normalizeWebUrl(bad)).toBe("");
    }
  });

  test("single mailbox only", () => {
    expect(normalizeEmailAddress(" Ming+Tag@Example.com.tw ")).toBe(
      "Ming+Tag@Example.com.tw",
    );
    for (const bad of [
      "a@example.com,b@example.com",
      "Ming <ming@example.com>",
      "ming@example.com?subject=x",
      "ming@example",
      ".ming@example.com",
      "ming..x@example.com",
      "ming@example..com",
      "",
    ]) {
      expect(normalizeEmailAddress(bad)).toBe("");
    }
  });

  test("vCard export omits dangerous URL/email values", () => {
    const fields = cardFields.parse({
      name: "王小明",
      emails: [
        { type: "work", value: "ming@example.com" },
        { type: "home", value: "not-an-email" },
      ],
      urls: [
        { type: "work", value: "example.com:8080/card" },
        { type: "home", value: "javascript:alert(1)" },
      ],
    });
    const vcard = buildVCardFromFields(fields);
    expect(vcard).toContain("ming@example.com");
    expect(vcard).not.toContain("not-an-email");
    expect(vcard).toContain("https://example.com:8080/card");
    expect(vcard).not.toContain("javascript:");
  });
});

describe("contact-array salvage + crop quad geometry (M12)", () => {
  test("one malformed entry does not erase the valid ones", () => {
    const parsed = parseJsonArray(
      JSON.stringify([
        { type: "work", value: "ming@example.com" },
        { type: "bogus", value: 42 },
        null,
        { type: "home", value: "ming@home.example.com" },
      ]),
      z.array(contactEntry),
    );
    expect(parsed.map((entry) => entry.value)).toEqual([
      "ming@example.com",
      "ming@home.example.com",
    ]);
    expect(parseJsonArray("not json", z.array(contactEntry))).toEqual([]);
    expect(parseJsonArray("{}", z.array(contactEntry))).toEqual([]);
  });

  test("bow-tie and degenerate quads rejected; concave allowed", () => {
    const bowTie = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ];
    expect(isValidCropQuad(bowTie)).toBe(false);
    expect(cropQuadSchema.safeParse(bowTie).success).toBe(false);
    expect(
      isValidCropQuad([
        { x: 0.1, y: 0.1 },
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.1, y: 0.9 },
      ]),
    ).toBe(false);
    expect(
      isValidCropQuad([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0.6, y: 0.5 },
        { x: 0, y: 1 },
      ]),
    ).toBe(true);
    expect(
      isValidCropQuad([
        { x: 0.2, y: 0 },
        { x: 1, y: 0.2 },
        { x: 0.8, y: 1 },
        { x: 0, y: 0.8 },
      ]),
    ).toBe(true);
  });
});

describe("long prose fields are not truncated on load/import", () => {
  test("shared limits keep long notes/background/email intact", () => {
    const notes = "備".repeat(5_000);
    const background = "背".repeat(12_000);
    const emailBody = "文".repeat(12_000);
    const derived = deriveStructured({
      ...EMPTY,
      notes,
      background,
      emailSubject: "主".repeat(500),
      emailBody,
    });
    expect(derived.notes).toHaveLength(5_000);
    expect(derived.background.length).toBeGreaterThanOrEqual(12_000);
    expect(derived.emailBody).toHaveLength(12_000);
    expect(NOTES_LIMIT).toBeGreaterThanOrEqual(20_000);
    expect(BACKGROUND_LIMIT).toBeGreaterThanOrEqual(50_000);
    expect(EMAIL_SUBJECT_LIMIT).toBeGreaterThanOrEqual(1_000);
    expect(EMAIL_BODY_LIMIT).toBeGreaterThanOrEqual(50_000);

    const imported = normalizeImportCard({
      name: "王小明",
      notes,
      background,
      emailBody,
    });
    expect(imported.fields.notes).toHaveLength(5_000);
    expect(imported.fields.background.length).toBeGreaterThanOrEqual(12_000);
    expect(imported.fields.emailBody).toHaveLength(12_000);
  });

  test("invalid/huge import timestamps fall back instead of failing", () => {
    expect(
      normalizeImportCard({ name: "王小明", createdAt: "not-a-date" })
        .createdAt,
    ).toBeNull();
    expect(
      normalizeImportCard({ name: "王小明", timestamp: 9e18 }).createdAt,
    ).toBeNull();
    expect(
      normalizeImportCard({
        name: "王小明",
        timestamp: Date.parse("2026-12-31T00:00:00Z"),
      }).createdAt,
    ).toBe("2026-12-31T00:00:00.000Z");
  });
});

describe("import batch payload estimate (M7)", () => {
  test("estimates nested payload and stops at the cap", () => {
    expect(estimateImportPayloadChars({ a: "12345" }, 1_000)).toBeGreaterThan(
      5,
    );
    const huge = { cards: [{ imageBase64: "x".repeat(10_000) }] };
    expect(estimateImportPayloadChars(huge, 100)).toBeGreaterThan(100);
    expect(estimateImportPayloadChars(null, 100)).toBeLessThan(100);
  });
});

describe("photo dimension limits", () => {
  test("normal phone photos pass; extreme dimensions fail", () => {
    expect(photoDimensionsWithinLimits(4032, 3024)).toBe(true);
    expect(photoDimensionsWithinLimits(8000, 6000)).toBe(true);
    expect(photoDimensionsWithinLimits(20000, 100)).toBe(false);
    expect(photoDimensionsWithinLimits(10000, 10000)).toBe(false);
    expect(photoDimensionsWithinLimits(0, 100)).toBe(false);
  });
});

describe("recognize / recheckCompare / backupPhoto helpers", () => {
  test("recognize schema accepts unbounded model text for truncation", () => {
    const parsed = recognizeSchema.parse({
      isBusinessCard: true,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      middleName: "",
      namePrefix: "",
      nameSuffix: "",
      nameEn: "",
      surnameEn: "",
      givenNameEn: "",
      company: "範例公司",
      department: "",
      title: "",
      companyEn: "",
      departmentEn: "",
      titleEn: "",
      taxId: "",
      phones: [],
      faxes: [],
      emails: [],
      urls: [],
      poBox: "",
      extendedAddress: "",
      streetAddress: "",
      district: "",
      city: "",
      postalCode: "",
      country: "",
      extraInfo: "營業項目：".concat("資".repeat(5_000)),
      note: "",
    });
    expect(parsed.extraInfo.length).toBeGreaterThan(5_000);
  });

  test("recheck compare reports only real differences", () => {
    const current = cardFields.parse({
      name: "王小明",
      surname: "王",
      givenName: "小明",
      company: "範例公司",
      title: "經理",
      emails: [{ type: "work", value: "ming@example.com" }],
      notes: "LINE ID：ming123",
    });
    const recognized = recognizeSchema.parse({
      isBusinessCard: true,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      middleName: "",
      namePrefix: "",
      nameSuffix: "",
      nameEn: "",
      surnameEn: "",
      givenNameEn: "",
      company: "範例公司",
      department: "",
      title: "副理",
      companyEn: "",
      departmentEn: "",
      titleEn: "",
      taxId: "",
      phones: [],
      faxes: [],
      emails: [{ type: "work", value: "MING@example.com" }],
      urls: [],
      poBox: "",
      extendedAddress: "",
      streetAddress: "",
      district: "",
      city: "",
      postalCode: "",
      country: "",
      extraInfo: "LINE ID：ming123",
      note: "",
    });
    const diffs = compareCardFields(current, recognized);
    expect(diffs.map((diff) => diff.field)).toEqual(["職稱"]);
    expect(normalizeLooseText(" 範例 公司 ")).toBe("範例公司");
    expect(parseExtraInfoLines("LINE ID：ming123")[0]?.label).toBe("lineid");
  });

  test("backupPhoto byte/format helpers", () => {
    expect([...base64ToUint8Array(btoa("abc"))]).toEqual([97, 98, 99]);
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
