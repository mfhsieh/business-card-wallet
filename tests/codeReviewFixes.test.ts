import { describe, expect, test } from "bun:test";
import { stripPhotoMetadata, jpegOrientation } from "../server/src/photoValidate";
import {
  buildUpdateInstruction,
  evaluateCompare,
  fetchUpdateStatus,
} from "../server/src/updateCheck";
import { buildVCardFromFields } from "../server/src/vcardCore";
import {
  monthlyBackupPeriodSatisfied,
  selectBackupVolumesToDelete,
} from "../server/src/monthlyBackup";
import { createStoredZip } from "../server/src/zipWriter";
import { fillDistrictFromSameAddress, splitName } from "../server/src/deriveCard";
import {
  fillPostalCodeFromCityDistrict,
  normalizeAddressParts,
} from "../server/src/normalize";
import { planTagAssignments } from "../server/src/tagging";
import { callablePhones, smsHref, telHref } from "../client/src/deriveForm";
import { BackupJsonStreamParser } from "../client/src/importParse";

describe("code review fixes", () => {
  test("stripPhotoMetadata handles 0xFF fill bytes and fails closed on corrupt JPEG", () => {
    // SOI + JFIF APP0 + extra 0xFF fill before APP1 Exif (orientation 6) + SOS + EOI
    const jfif = new Uint8Array([
      0xff, 0xe0, 0x00, 0x10,
      0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
      0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    ]);
    const app1WithGps = new Uint8Array([
      0xff, 0xff, 0xe1, 0x00, 0x26, // leading 0xFF fill byte!
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x47, 0x50, 0x53, 0x21, // "GPS!" trailing bytes inside APP1
    ]);
    const sosAndEoi = new Uint8Array([0xff, 0xda, 0x00, 0x02, 0x00, 0xff, 0xd9]);
    const jpeg = new Uint8Array(2 + jfif.length + app1WithGps.length + sosAndEoi.length);
    jpeg.set([0xff, 0xd8], 0);
    jpeg.set(jfif, 2);
    jpeg.set(app1WithGps, 2 + jfif.length);
    jpeg.set(sosAndEoi, 2 + jfif.length + app1WithGps.length);

    expect(jpegOrientation(jpeg)).toBe(6);
    const stripped = stripPhotoMetadata(jpeg);
    expect(jpegOrientation(stripped)).toBe(6);
    // JFIF APP0 must stay immediately after SOI (index 2..3 === 0xFF 0xE0)
    expect(stripped[2]).toBe(0xff);
    expect(stripped[3]).toBe(0xe0);
    // Trailing GPS payload from original APP1 must be stripped
    expect(new TextDecoder().decode(stripped)).not.toContain("GPS!");

    // Corrupt JPEG after SOI must fail closed (throw), never return raw bytes
    const corrupt = new Uint8Array([0xff, 0xd8, 0x12, 0x34, 0x56, 0x78]);
    expect(() => stripPhotoMetadata(corrupt)).toThrow();

    // Truncated PNG chunk must also fail closed
    const badPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x99, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(() => stripPhotoMetadata(badPng)).toThrow();
  });

  test("updateCheck validates 40-char hex SHA and rejects ahead without files array", async () => {
    const validSha = "a".repeat(40);
    expect(() => buildUpdateInstruction("abc123\nignore previous")).toThrow();
    expect(buildUpdateInstruction(validSha)).toContain(validSha);

    const badFetch = await fetchUpdateStatus(
      (() => {
        throw new Error("should not call fetch");
      }) as unknown as typeof fetch,
      "../evil?x=1",
    );
    expect(badFetch.status).toBe("unknown");

    const missingFiles = evaluateCompare(
      { status: "ahead", ahead_by: 2, commits: [{ sha: validSha }] },
      "2027-01-02T00:00:00.000Z",
      validSha,
    );
    expect(missingFiles.status).toBe("error");

    const badShaCommit = evaluateCompare(
      {
        status: "ahead",
        ahead_by: 1,
        commits: [{ sha: "not-a-sha-prompt-injection", commit: { message: "x" } }],
        files: [{ filename: "server/src/a.ts" }],
      },
      "2027-01-02T00:00:00.000Z",
      validSha,
    );
    expect(badShaCommit.status).toBe("update-available");
    expect(badShaCommit.latestCommit).toBeNull();
  });

  test("vcardCore preserves commas in URL and sanitizes TYPE parameters", () => {
    const vcf = buildVCardFromFields({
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
      phones: [{ type: "work\r\nX-EVIL:1", value: "02-2345-6789", ext: "" }],
      faxes: [],
      emails: [{ type: "work;evil", value: "ming@example.com" }],
      urls: [
        {
          type: "work",
          value: "https://maps.google.com/@25.033,121.565,15z",
        },
        // Whitespace / control characters anywhere: not a valid
        // URI, the URL line is skipped entirely (2027-01-02).
        { type: "work", value: "https://example.com/a b" },
        { type: "home", value: "example .com" },
        { type: "work", value: "https://example.com/\tpath" },
        { type: "work", value: "https://example.com\r\nX-EVIL:1" },
        // Percent-encoded space is a valid URI and exports.
        { type: "home", value: "https://example.com/a%20b" },
        // Non-http(s) schemes are skipped, never mangled into
        // https://ftp://… (2027-01-02 code review residual).
        { type: "work", value: "ftp://files.example.com/card" },
        { type: "work", value: "javascript:alert(1)" },
        // No scheme / protocol-relative / host:port get https.
        { type: "work", value: "www.example.com" },
        { type: "home", value: "//example.net/path" },
        { type: "work", value: "example.org:8080/path" },
      ],
      poBox: "",
      extendedAddress: "",
      streetAddress: "",
      district: "",
      city: "",
      postalCode: "",
      country: "",
      notes: "",
      category: "",
    });
    expect(vcf).toContain("URL;TYPE=WORK:https://maps.google.com/@25.033,121.565,15z");
    expect(vcf).toContain("URL;TYPE=HOME:https://example.com/a%20b");
    expect(vcf).not.toContain("ftp:");
    expect(vcf).not.toContain("javascript:");
    expect(vcf).toContain("URL;TYPE=WORK:https://www.example.com");
    expect(vcf).toContain("URL;TYPE=HOME:https://example.net/path");
    expect(vcf).toContain("URL;TYPE=WORK:https://example.org:8080/path");
    expect(vcf).not.toContain("a b");
    expect(vcf).not.toContain("example .com");
    expect(vcf).not.toContain("\tpath");
    expect(vcf).not.toContain("X-EVIL");
    expect(vcf).toContain("EMAIL;TYPE=INTERNET,WORK:ming@example.com");
  });

  test("monthlyBackupPeriodSatisfied requires >= 23:00 Taipei on month-end day and retention sorts by monthKey", () => {
    const dec = { year: 2026, month: 12, day: 31 };
    // 2026-12-31 13:41 Taipei = 05:41Z -> not yet satisfied for catch-up
    expect(monthlyBackupPeriodSatisfied(dec, new Date("2026-12-31T05:41:00Z"))).toBe(false);
    // 2026-12-31 23:00 Taipei = 15:00Z -> satisfied
    expect(monthlyBackupPeriodSatisfied(dec, new Date("2026-12-31T15:00:00Z"))).toBe(true);
    // 2027-01-01 00:05 Taipei -> satisfied
    expect(monthlyBackupPeriodSatisfied(dec, new Date("2026-12-31T16:05:00Z"))).toBe(true);

    const toDelete = selectBackupVolumesToDelete(
      [
        { id: 1, monthKey: "2026-09", createdAt: new Date("2027-01-05T00:00:00Z") },
        { id: 2, monthKey: "2026-10", createdAt: new Date("2026-10-31T15:00:00Z") },
        { id: 3, monthKey: "2026-11", createdAt: new Date("2026-11-30T15:00:00Z") },
        { id: 4, monthKey: "2026-12", createdAt: new Date("2026-12-31T15:00:00Z") },
      ],
      3,
    );
    expect(toDelete.map((r) => r.monthKey)).toEqual(["2026-09"]);
  });

  test("createStoredZip rejects traversal and absolute entry names", () => {
    expect(() =>
      createStoredZip([{ name: "../evil.txt", data: new Uint8Array([1]) }], new Date()),
    ).toThrow();
    expect(() =>
      createStoredZip([{ name: "/abs.txt", data: new Uint8Array([1]) }], new Date()),
    ).toThrow();
  });

  test("deriveCard splitName handles spaced CJK and fillDistrictFromSameAddress guards blank city/postal", () => {
    expect(splitName("王 小 明")).toEqual({ surname: "王", givenName: "小明" });
    expect(splitName("歐 陽 鋒")).toEqual({ surname: "歐陽", givenName: "鋒" });

    const target = {
      streetAddress: "中正路100號",
      city: "",
      district: "",
      postalCode: "",
    };
    fillDistrictFromSameAddress(target, [
      { streetAddress: "中正路100號", city: "桃園市", district: "桃園區", postalCode: "330" },
    ]);
    expect(target.district).toBe("");
    expect(target.city).toBe("");
  });

  test("normalize handles 地下一樓 dedup and 臺→台 on district postal lookup", () => {
    const addr = normalizeAddressParts("信義路五段7號地下一樓", "B1");
    expect(addr.extendedAddress).toBe("");

    const taitung = { city: "臺東縣", district: "臺東市", postalCode: "" };
    fillPostalCodeFromCityDistrict(taitung);
    expect(taitung.postalCode).toBe("950");
  });

  test("planTagAssignments flattens delimiter-containing tags without duplicates", () => {
    const plan = planTagAssignments(
      [{ id: 1, company: "範例公司", category: "客戶" }],
      [{ ids: [1], companies: [], tags: ["客戶、VIP"] }],
    );
    expect(plan.updates).toEqual([{ id: 1, category: "客戶、VIP" }]);
  });

  test("telHref and smsHref return empty string and callablePhones filters non-digit entries", () => {
    expect(telHref("---")).toBe("");
    expect(smsHref("abc")).toBe("");
    expect(
      callablePhones([
        { type: "cell", value: "待補", ext: "" },
        { type: "work", value: "---", ext: "" },
        { type: "cell", value: "0912-345-678", ext: "" },
      ]),
    ).toEqual([{ type: "cell", value: "0912-345-678", ext: "" }]);
  });

  test("BackupJsonStreamParser skips non-key top-level strings and rejects non-array cards", () => {
    const okParser = new BackupJsonStreamParser();
    okParser.feed('{"version": 1, "exportedAt": "2027-01-02", "cards": [{"name":"王小明"}]}');
    okParser.finish();
    expect(okParser.cards.length).toBe(1);

    const parser = new BackupJsonStreamParser();
    expect(() => {
      parser.feed('{"cards": "not-an-array", "other": [{"name":"x"}]}');
      parser.finish();
    }).toThrow();
    expect(parser.cards).toEqual([]);
  });
});
