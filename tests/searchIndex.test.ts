// 本機搜尋索引測試（2027-01-02 使用者「用本機索引，搜尋
// 即時反應」；同日「預先準備索引：存成欄位，異動時更新」）：
// 伺服器 buildSearchTexts 組字存成欄位、用戶端
// searchIndex.ts 即時篩選，兩邊比對語意必須一致（多關鍵字
// AND、不分大小寫、台/臺等同、電話各種寫法、客服專線／
// 統一編號／分機標籤、背景摘要可搜尋、標籤依任一命中）。
// 測試資料為通用假資料（2027-01-02 使用者「改成通用假資料」）。
import { describe, expect, test } from "bun:test";
import {
  backgroundIndexText as serverBackgroundIndexText,
  buildSearchTexts,
  matchesSearchTexts,
  searchQueryParts,
  SEARCH_INDEX_VERSION,
  searchIndexColumns,
  type SearchableRow,
} from "../server/src/cardQuery";
import {
  backgroundIndexText,
  filterCardsBySearchAndTag,
  matchesSearch,
} from "../client/src/searchIndex";

const row: SearchableRow = {
  name: "林小華",
  surname: "林",
  givenName: "小華",
  middleName: "",
  namePrefix: "",
  nameSuffix: "",
  nameEn: "Hsiao-Hua Lin",
  surnameEn: "Lin",
  givenNameEn: "Hsiao-Hua",
  company: "台灣範例銀行",
  department: "資訊處",
  title: "處長",
  companyEn: "Example Bank of Taiwan",
  departmentEn: "",
  titleEn: "Director",
  taxId: "12345678",
  mobile: "+886-912-345-678",
  phone: "+886-2-2345-6789",
  fax: "",
  email: "hsiao-hua.lin@example.com",
  website: "",
  phones: JSON.stringify([
    { type: "cell", value: "+886-912-345-678", ext: "" },
    { type: "work", value: "+886-2-2345-6789", ext: "123" },
    { type: "service", value: "0800-123-456", ext: "" },
  ]),
  faxes: "[]",
  emails: JSON.stringify([{ type: "work", value: "hsiao-hua.lin@example.com" }]),
  urls: "[]",
  address: "100台北市中正區範例路一段1號",
  streetAddress: "範例路一段1號",
  extendedAddress: "",
  poBox: "",
  postalCode: "100",
  city: "台北市",
  district: "中正區",
  country: "台灣",
  category: "常用、金融",
  notes: "會議認識",
  background: "人物：曾任臺北市政府顧問。公司：以範例業務為主。",
};

const texts = buildSearchTexts(row);
const card = { category: row.category, ...texts };

describe("buildSearchTexts + matchesSearch (local index)", () => {
  test("name/company/title/notes match; absent term does not", () => {
    expect(matchesSearch(card, "林小華")).toBe(true);
    expect(matchesSearch(card, "台灣範例銀行 處長")).toBe(true);
    expect(matchesSearch(card, "會議認識")).toBe(true);
    expect(matchesSearch(card, "不存在的人")).toBe(false);
  });

  test("multi-keyword AND across fields and background", () => {
    expect(matchesSearch(card, "林小華 範例業務")).toBe(true);
    expect(matchesSearch(card, "林小華 不存在")).toBe(false);
    expect(matchesSearch(card, "")).toBe(true);
    expect(matchesSearch(card, "   ")).toBe(true);
  });

  test("case-insensitive and English comma form", () => {
    expect(matchesSearch(card, "LIN")).toBe(true);
    expect(matchesSearch(card, "lin, hsiao-hua")).toBe(true); // 空白拆詞、兩詞皆命中逗號形式
    expect(matchesSearch(card, "Lin,")).toBe(true);
    expect(matchesSearch(card, "bank of taiwan")).toBe(true);
  });

  test("台/臺 equivalent both ways", () => {
    expect(matchesSearch(card, "臺北市")).toBe(true);
    expect(matchesSearch(card, "台北市政府顧問")).toBe(true); // 背景原文臺北
    expect(matchesSearch(card, "臺灣範例銀行")).toBe(true);
  });

  test("phone in every written form, service label, extension label", () => {
    expect(matchesSearch(card, "0912-345-678")).toBe(true);
    expect(matchesSearch(card, "0912345678")).toBe(true);
    expect(matchesSearch(card, "+886912345678")).toBe(true);
    expect(matchesSearch(card, "02-2345-6789")).toBe(true);
    expect(matchesSearch(card, "客服專線")).toBe(true);
    expect(matchesSearch(card, "0800-123-456")).toBe(true);
    expect(matchesSearch(card, "分機 123")).toBe(true);
  });

  test("tax id by value and by label", () => {
    expect(matchesSearch(card, "12345678")).toBe(true);
    expect(matchesSearch(card, "統一編號")).toBe(true);
    expect(matchesSearch(card, "統編")).toBe(true);
  });

  test("backgroundText is separate and replaceable", () => {
    expect(texts.searchText).not.toContain("範例業務");
    expect(texts.backgroundText).toContain("範例業務");
    const updated = {
      ...card,
      backgroundText: backgroundIndexText("人物：新背景，臺南出身。"),
    };
    expect(matchesSearch(updated, "台南出身")).toBe(true);
    expect(matchesSearch(updated, "範例業務")).toBe(false);
    expect(matchesSearch(updated, "林小華")).toBe(true);
  });

  test("v2 slimming: no raw JSON, no duplicate parts, all values kept", () => {
    // 原始 JSON 的鍵名不進索引（值由變體／值本身涵蓋）。
    expect(texts.searchText).not.toContain('"type"');
    expect(texts.searchText).not.toContain('"value"');
    expect(texts.searchText).not.toContain('"ext"');
    // 完全相同的片段只留一份（mobile 與 phones 陣列同一號碼）。
    expect(texts.searchText.split("0912345678").length - 1).toBe(1);
    // 次要 Email／URL 值與分機裸數字仍可搜尋。
    const multi = buildSearchTexts({
      ...row,
      emails: JSON.stringify([
        { type: "work", value: "hsiao-hua.lin@example.com" },
        { type: "home", value: "second@example.net" },
      ]),
      urls: JSON.stringify([
        { type: "work", value: "https://example.com/about" },
      ]),
    });
    expect(matchesSearchTexts(multi, "second@example.net")).toBe(true);
    expect(matchesSearchTexts(multi, "example.com/about")).toBe(true);
    expect(matchesSearchTexts(texts, "123")).toBe(true);
    expect(SEARCH_INDEX_VERSION).toBe(2);
  });

  test("stored index columns carry texts + builder version", () => {
    const columns = searchIndexColumns(row);
    expect(columns.searchText).toBe(texts.searchText);
    expect(columns.backgroundText).toBe(texts.backgroundText);
    expect(columns.searchIndexVersion).toBe(SEARCH_INDEX_VERSION);
    expect(SEARCH_INDEX_VERSION).toBeGreaterThan(0);
    // 異動後重組：改公司／標籤，新索引只含新值。
    const changed = searchIndexColumns({
      ...row,
      company: "範例科技公司",
      category: "客戶",
    });
    expect(changed.searchText).toContain("範例科技公司");
    expect(changed.searchText).not.toContain("台灣範例銀行");
    expect(changed.searchText).toContain("客戶");
  });

  test("server/client background index text agree", () => {
    const background = "人物：曾任臺北市政府顧問。ABC";
    expect(serverBackgroundIndexText(background)).toBe(
      backgroundIndexText(background),
    );
    expect(serverBackgroundIndexText(row.background)).toBe(
      texts.backgroundText,
    );
  });

  test("client matcher agrees with server matcher", () => {
    const queries = [
      "",
      "林小華",
      "台灣範例銀行 處長",
      "臺北市",
      "0912345678",
      "客服專線",
      "分機 123",
      "統一編號",
      "範例業務",
      "不存在",
      "LIN 不存在",
    ];
    for (const q of queries) {
      expect(matchesSearch(card, q)).toBe(matchesSearchTexts(texts, q));
    }
  });
});

describe("filterCardsBySearchAndTag", () => {
  const other = {
    category: "客戶",
    searchText: "王小明 科技公司",
    backgroundText: "",
  };
  const cards = [card, other];

  test("tag filter matches any one tag", () => {
    expect(filterCardsBySearchAndTag(cards, "", "金融")).toEqual([card]);
    expect(filterCardsBySearchAndTag(cards, "", "常用")).toEqual([card]);
    expect(filterCardsBySearchAndTag(cards, "", "客戶")).toEqual([other]);
    expect(filterCardsBySearchAndTag(cards, "", "廠商")).toEqual([]);
  });

  test("search stacks on tag filter; no filter returns all", () => {
    expect(filterCardsBySearchAndTag(cards, "林小華", "金融")).toEqual([card]);
    expect(filterCardsBySearchAndTag(cards, "林小華", "客戶")).toEqual([]);
    expect(filterCardsBySearchAndTag(cards, "", "")).toEqual(cards);
  });
});

describe("searchQueryParts (SQL prefilter shares the JS split)", () => {
  test("normalises case, 臺→台 and whitespace runs", () => {
    expect(searchQueryParts("  臺北  Example\t銀行 ")).toEqual([
      "台北",
      "example",
      "銀行",
    ]);
    expect(searchQueryParts("")).toEqual([]);
    expect(searchQueryParts("   ")).toEqual([]);
  });
});
