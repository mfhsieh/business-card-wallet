// 匯入身分鍵（server/src/importIdentity.ts，2027-01-02
// 自 actions.ts 抽出）：同張名片同鍵（重匯略過）、同人
// 不同名片不同鍵（照常匯入）、備註／標籤等註記不進鍵。
import { describe, expect, test } from "bun:test";
import { cardFields, type CardFields } from "../server/src/cardSchema";
import {
  cardIdentityKey,
  findUniqueCompatibleCard,
  isCompatibleCardIdentity,
  mergeMissingCardFields,
} from "../server/src/importIdentity";

const base = (): CardFields =>
  cardFields.parse({
    name: "王小明",
    surname: "王",
    givenName: "小明",
    company: "範例公司",
    department: "資訊部",
    title: "經理",
    taxId: "12345678",
    phones: [
      { type: "cell", value: "0912-345-678", ext: "" },
      { type: "work", value: "02-2345-6789", ext: "123" },
    ],
    emails: [{ type: "work", value: "Ming@Example.com" }],
    urls: [{ type: "work", value: "https://example.com" }],
    streetAddress: "中山路1號",
    city: "台北市",
    district: "中正區",
    notes: "備註一",
    category: "常用",
    background: "背景一",
  });

describe("cardIdentityKey", () => {
  test("same card produces the same key regardless of entry order and formatting", () => {
    const a = base();
    const b = base();
    b.phones = [...b.phones].reverse();
    b.phones[1] = { type: "cell", value: "+886 912 345 678", ext: "" };
    b.emails = [{ type: "work", value: "ming@example.com" }];
    expect(cardIdentityKey(b)).toBe(cardIdentityKey(a));
  });

  test("same person, different card (company/title) differs", () => {
    const a = base();
    const b = base();
    b.company = "另一家公司";
    b.title = "顧問";
    expect(cardIdentityKey(b)).not.toBe(cardIdentityKey(a));
  });

  test("annotations (notes/category/background/email draft) stay out of the key", () => {
    const a = base();
    const b = base();
    b.notes = "完全不同的備註";
    b.category = "客戶";
    b.background = "不同的背景";
    b.emailSubject = "主旨";
    b.emailBody = "內文";
    expect(cardIdentityKey(b)).toBe(cardIdentityKey(a));
  });

  test("printed identity differences (tax id, English title) differ", () => {
    const a = base();
    const b = base();
    b.taxId = "87654321";
    expect(cardIdentityKey(b)).not.toBe(cardIdentityKey(a));
    const c = base();
    c.titleEn = "Manager";
    expect(cardIdentityKey(c)).not.toBe(cardIdentityKey(a));
  });
});

describe("compatible import identity (M2 missing-field fill)", () => {
  test("same card with missing fields is compatible and fills them", () => {
    const existing = base();
    existing.companyEn = "";
    existing.titleEn = "";
    existing.streetAddress = "";
    existing.notes = "";
    const incoming = base();
    incoming.companyEn = "Example Co.";
    incoming.titleEn = "Manager";
    incoming.notes = "新備註";
    incoming.category = "客戶";
    incoming.emails = [
      { type: "work", value: "ming@example.com" },
      { type: "home", value: "ming@home.example.com" },
    ];
    expect(isCompatibleCardIdentity(existing, incoming)).toBe(true);
    const { merged, filled } = mergeMissingCardFields(existing, incoming);
    expect(filled).toBe(true);
    expect(merged.companyEn).toBe("Example Co.");
    expect(merged.titleEn).toBe("Manager");
    expect(merged.streetAddress).toBe("中山路1號");
    expect(merged.notes).toBe("新備註");
    expect(merged.emails).toHaveLength(2);
    expect(merged.category).toContain("常用");
    expect(merged.category).toContain("客戶");
    // Existing non-empty values win.
    expect(merged.company).toBe(existing.company);
  });

  test("same person, different card is not compatible", () => {
    const existing = base();
    const otherCompany = base();
    otherCompany.company = "另一家公司";
    expect(isCompatibleCardIdentity(existing, otherCompany)).toBe(false);
    const otherTitle = base();
    otherTitle.title = "顧問";
    expect(isCompatibleCardIdentity(existing, otherTitle)).toBe(false);
    const otherContacts = base();
    otherContacts.emails = [{ type: "work", value: "other@example.com" }];
    otherContacts.phones = [
      { type: "cell", value: "0987-654-321", ext: "" },
    ];
    expect(isCompatibleCardIdentity(existing, otherContacts)).toBe(false);
  });

  test("ambiguous candidates never merge (per-card rule)", () => {
    const a = base();
    const b = base();
    b.notes = "另一張";
    expect(
      findUniqueCompatibleCard([{ fields: a }, { fields: b }], base()),
    ).toBeNull();
    expect(findUniqueCompatibleCard([{ fields: a }], base())?.fields).toBe(a);
    expect(findUniqueCompatibleCard([], base())).toBeNull();
  });
});
