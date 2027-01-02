// 匯入身分鍵（server/src/importIdentity.ts，2027-01-02
// 自 actions.ts 抽出）：同張名片同鍵（重匯略過）、同人
// 不同名片不同鍵（照常匯入）、備註／標籤等註記不進鍵。
import { describe, expect, test } from "bun:test";
import { cardFields, type CardFields } from "../server/src/cardSchema";
import { cardIdentityKey } from "../server/src/importIdentity";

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
