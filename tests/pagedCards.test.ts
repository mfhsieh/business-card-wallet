// 分頁組裝一致性（2027-01-02 使用者「修匯出一致性：去重＋
// 張數核對」）：平行抓頁期間名片新增／刪除會讓頁面邊界
// 位移，組裝結果可能重複或漏張。assemblePagedCards 以 id
// 去重並核對張數，不一致回 null 觸發整批重抓（cardApi.ts）。
import { describe, expect, test } from "bun:test";
import { assemblePagedCards } from "../client/src/pagedCards";

const page = (ids: number[], filteredTotal: number) => ({
  cards: ids.map((id) => ({ id })),
  filteredTotal,
});

describe("assemblePagedCards", () => {
  test("多頁組裝完整清單，順序不變", () => {
    const cards = assemblePagedCards([
      page([3, 2], 5),
      page([1, 5], 5),
      page([4], 5),
    ]);
    expect(cards?.map((c) => c.id)).toEqual([3, 2, 1, 5, 4]);
  });

  test("單頁與空清單", () => {
    expect(assemblePagedCards([page([1, 2], 2)])?.map((c) => c.id)).toEqual([
      1, 2,
    ]);
    expect(assemblePagedCards([page([], 0)])).toEqual([]);
  });

  test("頁面重疊重複一張：去重後張數對上即接受", () => {
    // 抓取途中新增一張使邊界位移、同一張出現在兩頁，
    // 但全部名片都在：去重保留先出現者。
    const cards = assemblePagedCards([page([1, 2], 3), page([2, 3], 3)]);
    expect(cards?.map((c) => c.id)).toEqual([1, 2, 3]);
  });

  test("漏一張（去重後張數不足）回 null 重抓", () => {
    expect(assemblePagedCards([page([1, 2], 4), page([2, 3], 4)])).toBeNull();
    expect(assemblePagedCards([page([1, 2], 3)])).toBeNull();
  });

  test("各頁總數不一致（途中新增／刪除）回 null 重抓", () => {
    // 即使去重後張數剛好等於第一頁總數也不可信。
    expect(assemblePagedCards([page([1, 2], 3), page([3], 4)])).toBeNull();
    expect(assemblePagedCards([page([1, 2], 3), page([3], 2)])).toBeNull();
  });

  test("張數多於總數回 null", () => {
    expect(assemblePagedCards([page([1, 2, 3], 2)])).toBeNull();
  });

  test("無頁面或總數異常回 null", () => {
    expect(assemblePagedCards([])).toBeNull();
    expect(assemblePagedCards([page([], -1)])).toBeNull();
  });
});
