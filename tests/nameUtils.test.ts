// Unit tests for stroke grouping (client/src/nameUtils.ts +
// client/src/strokeCounts.ts).
// 2026-12-27 使用者反映某「甯」姓未依筆劃歸類: 「甯」 was
// missing from the hand-written surname table (only 14-畫「寧」
// was listed), so the card fell into「其他」. 教育部《重編國語
// 辭典修訂本》: 甯 共12畫.
// 2026-12-27 使用者反映某「符」姓沒有依筆劃歸類: same cause —
// 「符」(竹部-5畫-共11畫) was missing and fell into「其他」.
// 2026-12-27 使用者反映某「叢」姓未依筆劃歸類: same cause —
// 「叢」(又部-16畫-共18畫) was missing and fell into「其他」.
// 2026-12-27 使用者「把名片以公司筆劃排序，發現很多都沒有
// 按照筆劃歸類？原因為何？不能下載筆劃表來排序嗎？」: company
// grouping reused the 322-char surname table plus a 22-char
// supplement, so many cards (dozens of companies, many first
// characters such as 社／行／奧／華／勞） fell into「其他」.
// Replaced both hand-written tables with the downloaded
// CNS11643 全字庫 stroke table (strokeCounts.ts, 77,811 chars);
// surname and company grouping share it, so counts that differed
// in the hand-written table now follow 全字庫／教育部現代筆劃
// （蔡 14→15、鄭 14→15、誠 14→13、温 13→12).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import type { CardSummary } from "../client/src/cardTypes";
import {
  companyStrokeBucket,
  compareByStroke,
  groupCardsByCompany,
  groupCardsBySurnameStroke,
} from "../client/src/nameUtils";
import { strokeCountOf } from "../client/src/strokeCounts";

function card(partial: Partial<CardSummary>): CardSummary {
  return {
    id: 1,
    name: "",
    surname: "",
    givenName: "",
    nameEn: "",
    surnameEn: "",
    givenNameEn: "",
    company: "",
    ...partial,
  } as CardSummary;
}

describe("surname stroke grouping", () => {
  test("甯 is 12 畫, distinct from 寧 14 畫", () => {
    expect(strokeCountOf("甯")).toBe(12);
    expect(strokeCountOf("寧")).toBe(14);
  });

  test("甯小明 groups under 12 畫, not 其他", () => {
    const groups = groupCardsBySurnameStroke([
      card({ id: 1, name: "甯小明", surname: "甯", givenName: "小明" }),
      card({ id: 2, name: "黃小明", surname: "黃", givenName: "小明" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["12 畫"]);
    expect(groups[0]?.cards.map((c) => c.name)).toContain("甯小明");
  });

  test("符 is 11 畫", () => {
    expect(strokeCountOf("符")).toBe(11);
  });

  test("符小華 groups under 11 畫, not 其他", () => {
    const groups = groupCardsBySurnameStroke([
      card({ id: 1, name: "符小華", surname: "符", givenName: "小華" }),
      card({ id: 2, name: "陳小明", surname: "陳", givenName: "小明" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["11 畫"]);
    expect(groups[0]?.cards.map((c) => c.name)).toContain("符小華");
  });

  test("叢 is 18 畫", () => {
    expect(strokeCountOf("叢")).toBe(18);
  });

  test("叢小明 groups under 18 畫, not 其他", () => {
    const groups = groupCardsBySurnameStroke([
      card({ id: 1, name: "叢小明", surname: "叢", givenName: "小明" }),
      card({ id: 2, name: "簡小明", surname: "簡", givenName: "小明" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["18 畫"]);
    expect(groups[0]?.cards.map((c) => c.name)).toContain("叢小明");
  });

  test("蔡／鄭 follow 全字庫 15 畫 (hand table had 14)", () => {
    expect(strokeCountOf("蔡")).toBe(15);
    expect(strokeCountOf("鄭")).toBe(15);
    const groups = groupCardsBySurnameStroke([
      card({ id: 1, name: "蔡小明", surname: "蔡", givenName: "小明" }),
      card({ id: 2, name: "鄭小明", surname: "鄭", givenName: "小明" }),
      card({ id: 3, name: "廖小明", surname: "廖", givenName: "小明" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["14 畫", "15 畫"]);
  });
});

describe("company stroke grouping", () => {
  test("first characters missing from the old supplement now classify", () => {
    // The 31 missing first characters among the 240 cards on
    // 2026-12-27, with their 全字庫 stroke counts.
    const expected: Record<string, number> = {
      奧: 13, 社: 8, 宜: 8, 誼: 15, 神: 10, 商: 11, 日: 4, 宇: 6,
      普: 12, 華: 12, 南: 9, 淡: 11, 行: 6, 秉: 8, 群: 13, 賽: 17,
      外: 5, 雲: 12, 兆: 6, 澎: 15, 衛: 15, 義: 13, 勞: 12, 遠: 14,
      天: 4, 龍: 16, 聯: 17, 壹: 12, 今: 4, 駐: 15, 彰: 14, 立: 5,
    };
    for (const [ch, strokes] of Object.entries(expected)) {
      expect(strokeCountOf(ch)).toBe(strokes);
      expect(companyStrokeBucket(`${ch}公司`).indexKey).toBe(String(strokes));
    }
  });

  test("company groups sort by first-character strokes, not 其他 last", () => {
    const groups = groupCardsByCompany([
      card({ id: 1, name: "甲", company: "奧義智慧科技" }),
      card({ id: 2, name: "乙", company: "社團法人新北市記帳士公會" }),
      card({ id: 3, name: "丙", company: "行政院" }),
      card({ id: 4, name: "丁", company: "中央研究院" }),
      card({ id: 5, name: "戊", company: "Google Cloud" }),
      card({ id: 6, name: "己", company: "" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual([
      "中央研究院",
      "行政院",
      "社團法人新北市記帳士公會",
      "奧義智慧科技",
      "Google Cloud",
      "未填公司",
    ]);
    expect(groups.map((g) => g.indexKey)).toEqual([
      "4",
      "6",
      "8",
      "13",
      "az",
      "none",
    ]);
  });

  test("誠 is 13 畫 (hand supplement had 14)", () => {
    expect(companyStrokeBucket("誠品").indexKey).toBe("13");
  });

  test("fullwidth and compatibility first characters classify", () => {
    expect(companyStrokeBucket("ＡＢＣ公司").indexKey).toBe("az");
    // 金 (U+F90A compatibility ideograph) NFKC-normalizes to 金 8 畫.
    expect(companyStrokeBucket("金融公司").indexKey).toBe("8");
  });

  test("astral-plane first character classifies", () => {
    // 𠮷 U+20BB7, 6 畫 in 全字庫.
    expect(strokeCountOf("𠮷")).toBe(6);
    expect(companyStrokeBucket("𠮷野家").indexKey).toBe("6");
  });

  test("unknown first character still falls into 其他", () => {
    expect(strokeCountOf("A")).toBeUndefined();
    expect(companyStrokeBucket("101大樓").indexKey).toBe("other");
  });
});

// 2026-12-27 使用者「改整個字串依筆劃排列」: grouping was by
// first-character strokes only, with codepoint order inside the
// group; now the whole string compares character by character
// by stroke count.
describe("whole-string stroke ordering", () => {
  test("second character decides when first strokes tie", () => {
    // 陳／張 both 11 畫；三 3 畫 < 建 9 畫.
    expect(compareByStroke("張三", "陳建")).toBeLessThan(0);
    expect(compareByStroke("陳建", "張三")).toBeGreaterThan(0);
    // 華 12 畫；南 9 < 新 13 < 碩 14.
    const companies = ["華碩電腦", "華新麗華", "華南銀行"].sort(
      compareByStroke,
    );
    expect(companies).toEqual(["華南銀行", "華新麗華", "華碩電腦"]);
    // 台 5 畫；積 16 < 灣 25.
    expect(compareByStroke("台積電", "台灣大哥大")).toBeLessThan(0);
    // 中 4 畫；央 5 < 華 12.
    expect(compareByStroke("中央研究院", "中華電信")).toBeLessThan(0);
  });

  test("identical stroke sequences fall back to codepoint order", () => {
    // 王一／王乙 both (4, 1) 畫；一 U+4E00 < 乙 U+4E59.
    expect(compareByStroke("王一", "王乙")).toBeLessThan(0);
    // 張三／陳三 both (11, 3) 畫；張 U+5F35 < 陳 U+9673.
    expect(compareByStroke("張三", "陳三")).toBeLessThan(0);
    expect(compareByStroke("王小明", "王小明")).toBe(0);
  });

  test("shorter prefix sorts first", () => {
    expect(compareByStroke("王小", "王小明")).toBeLessThan(0);
    expect(compareByStroke("王小明", "王小")).toBeGreaterThan(0);
  });

  test("letters after Han, other characters after letters", () => {
    expect(compareByStroke("王", "A")).toBeLessThan(0);
    expect(compareByStroke("A", "1")).toBeLessThan(0);
    expect(compareByStroke("apple", "Google")).toBeLessThan(0);
    expect(compareByStroke("Google", "google")).toBeLessThan(0);
  });

  test("surname group sorts whole names by strokes", () => {
    const groups = groupCardsBySurnameStroke([
      card({ id: 1, name: "陳建", surname: "陳", givenName: "建" }),
      card({ id: 2, name: "陳三", surname: "陳", givenName: "三" }),
      card({ id: 3, name: "張三", surname: "張", givenName: "三" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["11 畫"]);
    expect(groups[0]?.cards.map((c) => c.name)).toEqual([
      "張三",
      "陳三",
      "陳建",
    ]);
  });

  test("company groups sort whole company names by strokes", () => {
    const groups = groupCardsByCompany([
      card({ id: 1, name: "甲", company: "華碩電腦" }),
      card({ id: 2, name: "乙", company: "中華電信" }),
      card({ id: 3, name: "丙", company: "華南銀行" }),
      card({ id: 4, name: "丁", company: "中央研究院" }),
      card({ id: 5, name: "戊", company: "華新麗華" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual([
      "中央研究院",
      "中華電信",
      "華南銀行",
      "華新麗華",
      "華碩電腦",
    ]);
  });

  test("same name orders by company strokes", () => {
    const groups = groupCardsBySurnameStroke([
      card({
        id: 1,
        name: "王小明",
        surname: "王",
        givenName: "小明",
        company: "華碩電腦",
      }),
      card({
        id: 2,
        name: "王小明",
        surname: "王",
        givenName: "小明",
        company: "華南銀行",
      }),
    ]);
    expect(groups[0]?.cards.map((c) => c.company)).toEqual([
      "華南銀行",
      "華碩電腦",
    ]);
  });
});
