import { describe, expect, test } from "bun:test";
import { framingMetricsRgba, sameFramingRgba } from "../server/src/cardPhoto";
import { cardSummaryOut } from "../server/src/cardQuery";
import {
  findUniqueCompatibleCard,
  mergeMissingCardFields,
} from "../server/src/importIdentity";
import { stripPhotoMetadata } from "../server/src/photoValidate";
import { planTagAssignments } from "../server/src/tagging";
import { parseUpdateCheckResult } from "../server/src/updateCheck";
import { normalizeEmailAddress } from "../server/src/webUrl";
import { createBackupZip } from "../server/src/zipWriter";
import { prepareImportImages } from "../client/src/backupPhoto";
import { mergeExtraInfoIntoNotes } from "../client/src/cardTypes";
import { decodeVCardBytes } from "../client/src/importParse";
import type { CardFields } from "../server/src/cardSchema";

function blankCard(overrides: Partial<CardFields> = {}): CardFields {
  return {
    name: "",
    surname: "",
    givenName: "",
    middleName: "",
    namePrefix: "",
    nameSuffix: "",
    nameEn: "",
    surnameEn: "",
    givenNameEn: "",
    company: "",
    department: "",
    title: "",
    companyEn: "",
    departmentEn: "",
    titleEn: "",
    taxId: "",
    mobile: "",
    phone: "",
    fax: "",
    email: "",
    website: "",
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
    address: "",
    category: "",
    notes: "",
    background: "",
    emailSubject: "",
    emailBody: "",
    ...overrides,
  };
}

describe("2027-01-03 main code review fixes", () => {
  test("importIdentity does not treat empty-digit placeholder mobile as strong contact anchor", () => {
    const existing = {
      id: 1,
      fields: blankCard({
        name: "王小明",
        phones: [{ type: "cell", value: "---", ext: "" }],
      }),
    };
    const incoming = blankCard({
      name: "王小明",
      phones: [{ type: "cell", value: "待補", ext: "" }],
    });
    const match = findUniqueCompatibleCard([existing], incoming);
    expect(match).toBeNull();
  });

  test("framingMetricsRgba bounds long edge for extreme vertical strip without OOM", () => {
    const width = 8;
    const height = 4000;
    const data = new Uint8ClampedArray(width * height * 4);
    data.fill(128);
    const img = { width, height, data };
    const metrics = framingMetricsRgba(img, img);
    expect(metrics).not.toBeNull();
    expect(metrics?.mean).toBe(0);
    expect(metrics?.blockMax).toBe(0);
  });

  test("stripPhotoMetadata strips APP1/COM segments appearing after first SOS in progressive JPEG", () => {
    // SOI + SOS1 (minimal header + entropy byte) + COM("SECRET_POST_SOS") + SOS2 + EOI
    const soi = [0xff, 0xd8];
    const sos1 = [0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0x11, 0x22];
    const secret = Array.from(new TextEncoder().encode("SECRET_POST_SOS"));
    const comLen = secret.length + 2;
    const com = [0xff, 0xfe, (comLen >> 8) & 0xff, comLen & 0xff, ...secret];
    const sos2 = [0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0x33, 0x44];
    const eoi = [0xff, 0xd9];
    const progressive = new Uint8Array([...soi, ...sos1, ...com, ...sos2, ...eoi]);

    const stripped = stripPhotoMetadata(progressive);
    const text = new TextDecoder().decode(stripped);
    expect(text).not.toContain("SECRET_POST_SOS");
    expect(stripped[stripped.length - 2]).toBe(0xff);
    expect(stripped[stripped.length - 1]).toBe(0xd9);
  });

  test("parseUpdateCheckResult accepts 300-file truncated compare with codeFileCount=0", () => {
    const parsed = parseUpdateCheckResult({
      status: "update-available",
      currentCommit: "a".repeat(40),
      latestCommit: "b".repeat(40),
      aheadBy: 5,
      changedFileCount: 300,
      codeFileCount: 0,
      docOnly: false,
      latestMessage: "docs update",
      message: "",
      checkedAt: "2027-01-03T00:00:00.000Z",
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.status).toBe("update-available");
  });

  test("normalizeEmailAddress rejects multiple @ signs", () => {
    expect(normalizeEmailAddress("a@b@example.com")).toBe("");
    expect(normalizeEmailAddress("alice@example.com")).toBe("alice@example.com");
  });

  test("createBackupZip rejects invalid entry names before compression", async () => {
    await expect(
      createBackupZip([
        { name: "../escape.txt", data: new Uint8Array([1, 2, 3]), compress: true },
      ]),
    ).rejects.toThrow();
  });

  test("prepareImportImages catches malformed base64 without aborting batch", async () => {
    const cards = [
      {
        name: "王小明",
        imageBase64: "!!!not-valid-base64!!!",
        imageMimeType: "image/jpeg",
      },
    ];
    const prepared = await prepareImportImages(cards as never);
    expect(prepared.length).toBe(1);
    expect(prepared[0]?.imageBase64).toBe("!!!not-valid-base64!!!");
  });

  test("cardSummaryOut accepts overlong historical phone values via storedPhoneEntry", () => {
    const longPhone = "0".repeat(500);
    const parsed = cardSummaryOut.parse({
      id: 1,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      nameEn: "",
      surnameEn: "",
      givenNameEn: "",
      company: "範例公司",
      department: "",
      title: "",
      mobile: longPhone,
      phones: [{ type: "cell", value: longPhone, ext: "" }],
      email: "",
      category: "",
      imageUrl: null,
      thumbUrl: null,
      photoPending: false,
      createdAt: "2027-01-03T00:00:00.000Z",
      version: 1,
      searchText: "",
      backgroundText: "",
    });
    expect(parsed.phones[0]?.value.length).toBe(500);
  });

  test("stripPhotoMetadata strips trailing bytes after PNG IEND and fails closed on missing EOI/IEND or unknown format", () => {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const iend = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
    const trailing = Array.from(new TextEncoder().encode("TRAILING_SECRET"));
    const pngWithTrailing = new Uint8Array([...pngSig, ...iend, ...trailing]);

    const stripped = stripPhotoMetadata(pngWithTrailing);
    expect(new TextDecoder().decode(stripped)).not.toContain("TRAILING_SECRET");
    expect(stripped.length).toBe(pngSig.length + iend.length);

    // JPEG without EOI
    expect(() =>
      stripPhotoMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0x11])),
    ).toThrow();
    // PNG without IEND
    expect(() => stripPhotoMetadata(new Uint8Array(pngSig))).toThrow();
    // Unknown format
    expect(() => stripPhotoMetadata(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toThrow();
  });

  test("sameFramingRgba enforces FRAMING_BLOCK_THRESHOLD=12 by default (not 15)", () => {
    const w = 400;
    const h = 200;
    const a = new Uint8ClampedArray(w * h * 4).fill(100);
    const b = new Uint8ClampedArray(w * h * 4).fill(100);
    // Alter one 20x20 block by +14 (mean stays tiny, blockMax = 14 > 12)
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) {
        const idx = (y * w + x) * 4;
        b[idx] = 114;
        b[idx + 1] = 114;
        b[idx + 2] = 114;
      }
    }
    expect(sameFramingRgba({ width: w, height: h, data: a }, { width: w, height: h, data: b })).toBe(false);
  });

  test("mergeExtraInfoIntoNotes respects NOTES_LIMIT (20000) instead of legacy 2000", () => {
    const existing = "A".repeat(2500);
    const merged = mergeExtraInfoIntoNotes(existing, "LINE：test_id");
    expect(merged).toContain("LINE：test_id");
  });

  test("decodeVCardBytes decodes mixed UTF-8 + Big5 .vcf without garbling Big5", () => {
    const part1 = new TextEncoder().encode("BEGIN:VCARD\r\nFN;CHARSET=UTF-8:王小明\r\nEND:VCARD\r\n");
    // Big5 bytes for 「林」 = 0xAA, 0x4C
    const part2Head = new TextEncoder().encode("BEGIN:VCARD\r\nFN;CHARSET=Big5:");
    const big5Lin = new Uint8Array([0xaa, 0x4c]);
    const part2Tail = new TextEncoder().encode("\r\nEND:VCARD\r\n");
    const combined = new Uint8Array(part1.length + part2Head.length + big5Lin.length + part2Tail.length);
    combined.set(part1, 0);
    combined.set(part2Head, part1.length);
    combined.set(big5Lin, part1.length + part2Head.length);
    combined.set(part2Tail, part1.length + part2Head.length + big5Lin.length);

    const decoded = decodeVCardBytes(combined);
    expect(decoded).toContain("王小明");
    expect(decoded).toContain("FN;CHARSET=Big5:林");
  });

  test("mergeMissingCardFields respects CATEGORY_LIMIT and planTagAssignments skips untouched rows", () => {
    const fullTags = Array.from({ length: 100 }, (_, i) => `標籤${String(i).padStart(3, "0")}`).join("、").slice(0, 498);
    const existing = blankCard({ category: fullTags });
    const incoming = blankCard({ category: "超長新標籤不會放進來" });
    const res = mergeMissingCardFields(existing, incoming);
    expect(res.filledFields).not.toContain("category");

    const plan = planTagAssignments(
      [
        { id: 1, company: "甲公司", category: "客戶" },
        { id: 2, company: "乙公司", category: "舊標籤A, 舊標籤B" },
      ],
      [{ ids: [1], companies: [], tags: ["VIP"] }],
    );
    expect(plan.updates.map((u) => u.id)).toEqual([1]);
  });
});
