// 2027-01-03 評估後修正（使用者「依據你評估的結果修正」）：
// entries 先截 100 再過濾、0008 損壞 JSON 誤標 known、
// cropQuad 順序、FN 截 200、H2 legacy 口徑、短欄位擋存
// 清單、Big5 混排、overlay stack、sources 上限對齊。
import { describe, expect, test } from "bun:test";
import { sanitizeImportCard, sanitizeImportFields } from "../server/src/importSanitize";
import {
  isMissingPhotosRecordValid,
  shouldReplaceMonthlyBackupByIdentity,
} from "../server/src/monthlyBackup";
import { isValidCropQuad } from "../server/src/cropQuad";
import { alignBackgroundCitations, isSafeHttpsUrl } from "../server/src/backgroundText";
import {
  decodeVCardBytes,
  parseVCardImport,
  pickCropQuad,
  pickEntries,
} from "../client/src/importParse";
import { EMPTY, overLimitFieldLabels } from "../client/src/cardTypes";
import { isTopOverlay, pushOverlay } from "../client/src/overlayStack";

describe("entries: valid contacts behind malformed ones survive", () => {
  const malformed = Array.from({ length: 150 }, () => null);
  const blank = Array.from({ length: 50 }, () => ({ type: "work", value: "  " }));

  test("server sanitize scans past 100 malformed entries", () => {
    const fields = sanitizeImportFields({
      name: "王小明",
      phones: [
        ...malformed,
        ...blank,
        { type: "cell", value: "0912-345-678", ext: "" },
      ],
      emails: [
        ...malformed,
        { type: "work", value: "ming@example.com" },
      ],
    });
    expect(fields?.phones).toEqual([
      { type: "cell", value: "0912-345-678", ext: "" },
    ]);
    expect(fields?.emails).toEqual([
      { type: "work", value: "ming@example.com" },
    ]);
  });

  test("server sanitize still caps at 20 valid entries", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      type: "work",
      value: `02-0000-${i}`,
      ext: "",
    }));
    expect(sanitizeImportFields({ phones: many })?.phones.length).toBe(20);
  });

  test("client pickEntries scans past malformed entries", () => {
    const kept = pickEntries(
      [...malformed, { type: "cell", value: "0912-345-678", ext: "" }],
      ["work", "cell", "home", "service"],
      "work",
      true,
      200,
    );
    expect(kept).toEqual([
      { type: "cell", value: "0912-345-678", ext: "" },
    ]);
  });
});

describe("H2 legacy identity", () => {
  test("corrupt identity record is not valid", () => {
    expect(isMissingPhotosRecordValid("[]")).toBe(true);
    expect(isMissingPhotosRecordValid('["1:display:cards/a.jpg"]')).toBe(true);
    expect(isMissingPhotosRecordValid("not json")).toBe(false);
    expect(isMissingPhotosRecordValid('{"a":1}')).toBe(false);
    expect(isMissingPhotosRecordValid('["x",3]')).toBe(false);
    expect(isMissingPhotosRecordValid('[""]')).toBe(false);
  });

  test("caliber mismatch counterexample no longer replaces", () => {
    // Legacy count 4 = files incl. thumbnails; new missing
    // 1 card. The old strictly-smaller comparison replaced
    // even though the new period might miss a photo the
    // legacy copy has.
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 4,
        existingIdentityKnown: false,
        hasExisting: true,
        newMissing: ["9:display:cards/z.jpg"],
      }),
    ).toBe(false);
  });
});

describe("cropQuad order TL->TR->BR->BL", () => {
  const tl = { x: 0.1, y: 0.1 };
  const tr = { x: 0.9, y: 0.1 };
  const br = { x: 0.9, y: 0.9 };
  const bl = { x: 0.1, y: 0.9 };

  test("ordered quad passes; rotated start and reversed fail", () => {
    expect(isValidCropQuad([tl, tr, br, bl])).toBe(true);
    expect(isValidCropQuad([tr, br, bl, tl])).toBe(false);
    expect(isValidCropQuad([br, bl, tl, tr])).toBe(false);
    expect(isValidCropQuad([bl, br, tr, tl])).toBe(false);
    expect(isValidCropQuad([tl, bl, br, tr])).toBe(false);
  });

  test("steeply rotated card quad still passes", () => {
    // Geometric TL minimises x+y however the card is turned.
    expect(
      isValidCropQuad([
        { x: 0.6, y: 0 },
        { x: 0.65, y: 0.4 },
        { x: 0.4, y: 1 },
        { x: 0.35, y: 0.6 },
      ]),
    ).toBe(true);
  });

  test("client pickCropQuad rejects out-of-order quads", () => {
    expect(pickCropQuad([tl, tr, br, bl])).toEqual([tl, tr, br, bl]);
    expect(pickCropQuad([tr, br, bl, tl])).toBeNull();
  });
});

describe("vCard FN cap and Big5 mixed lines", () => {
  test("FN-only long name keeps up to 401 chars", () => {
    const longName = "王".repeat(300);
    const cards = parseVCardImport(
      `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${longName}\r\nEND:VCARD`,
    );
    expect(cards[0]?.fields.name.length).toBe(300);
  });

  test("raw Big5 line beside QP UTF-8 and raw UTF-8 lines", () => {
    // FN raw Big5 王小明 (A4FD A470 A9FA); ORG quoted-printable
    // UTF-8 範例公司； TITLE raw UTF-8 經理. Whole-file Big5
    // decoding garbled the UTF-8 lines.
    const bytes = new Uint8Array([
      ...new TextEncoder().encode(
        "BEGIN:VCARD\r\nVERSION:3.0\r\nFN;CHARSET=BIG5:",
      ),
      0xa4, 0xfd, 0xa4, 0x70, 0xa9, 0xfa,
      ...new TextEncoder().encode(
        "\r\nORG;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:" +
          "=E7=AF=84=E4=BE=8B=E5=85=AC=E5=8F=B8\r\nTITLE:",
      ),
      ...new TextEncoder().encode("經理"),
      ...new TextEncoder().encode("\r\nEND:VCARD\r\n"),
    ]);
    const cards = parseVCardImport(decodeVCardBytes(bytes));
    expect(cards[0]?.fields.name).toBe("王小明");
    expect(cards[0]?.fields.company).toBe("範例公司");
    expect(cards[0]?.fields.title).toBe("經理");
  });
});

describe("short-field save block list is complete", () => {
  test("previously missed fields and entry counts block", () => {
    const fields = {
      ...EMPTY,
      middleName: "中".repeat(201),
      namePrefix: "P".repeat(201),
      surnameEn: "S".repeat(201),
      poBox: "箱".repeat(201),
      extendedAddress: "棟".repeat(201),
      country: "國".repeat(201),
      phones: Array.from({ length: 21 }, () => ({
        type: "work" as const,
        value: "02-0000-0000",
        ext: "",
      })),
      emails: Array.from({ length: 21 }, () => ({
        type: "work" as const,
        value: "a@example.com",
      })),
    };
    const labels = overLimitFieldLabels(fields);
    for (const label of [
      "中間名", "稱謂前綴", "英文姓", "郵政信箱",
      "延伸地址", "國家", "電話／傳真", "Email／網站",
    ]) {
      expect(labels).toContain(label);
    }
  });

  test("within-limit fields do not block; draft can be excluded", () => {
    expect(overLimitFieldLabels({ ...EMPTY, name: "王小明" })).toEqual([]);
    const draft = { ...EMPTY, emailBody: "文".repeat(50_001) };
    expect(overLimitFieldLabels(draft)).toContain("信件內文");
    expect(
      overLimitFieldLabels(draft, { includeDraft: false }),
    ).toEqual([]);
  });
});

describe("overlay stack", () => {
  test("only the topmost overlay is top; pop restores", () => {
    const a = Symbol("a");
    const b = Symbol("b");
    const popA = pushOverlay(a);
    expect(isTopOverlay(a)).toBe(true);
    const popB = pushOverlay(b);
    expect(isTopOverlay(a)).toBe(false);
    expect(isTopOverlay(b)).toBe(true);
    popB();
    expect(isTopOverlay(a)).toBe(true);
    popA();
    expect(isTopOverlay(a)).toBe(false);
  });
});

describe("sources caps align across import/store", () => {
  test("long title/url survive import sanitize and alignment", () => {
    const title = "題".repeat(800);
    const url = `https://example.com/${"a".repeat(2500)}`;
    const result = sanitizeImportCard({
      fields: { name: "王小明" },
      backgroundSources: [{ title, url }],
    });
    expect(result.card?.backgroundSources[0]?.title).toBe(title);
    expect(result.card?.backgroundSources[0]?.url).toBe(url);
    expect(isSafeHttpsUrl(url)).toBe(true);
    const aligned = alignBackgroundCitations("事實[1]。", [{ title, url }]);
    expect(aligned.sources[0]?.title).toBe(title);
    expect(aligned.sources[0]?.url).toBe(url);
  });
});
