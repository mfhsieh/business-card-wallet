// 本機搜尋索引（2027-01-02 使用者「用本機索引，搜尋即時
// 反應」）：開啟名片夾時隨摘要一次載入全部名片的可搜尋
// 文字（伺服器 cardQuery.ts buildSearchTexts 組字、存成
// cards 欄位、名片異動時更新——同日使用者「預先準備
// 索引：存成欄位，異動時更新」；欄位文字 searchText 與
// 背景摘要 backgroundText 分開），之後打字／切標籤都在
// 本機即時篩選，不再每次輸入 debounce 後往返伺服器全
// 欄位比對。名片異動（儲存／刪除／匯入／標籤）沿用既有
// ["cards"] 失效重抓整份索引；背景查詢完成只換該張的
// backgroundText（見 App.tsx applyResearchCompletion；
// 伺服器已存欄位同步更新），不重抓列表。
//
// 比對規則與伺服器 matchesSearchTexts 同一份語意（改一邊
// 要同步另一邊，tests/searchIndex.test.ts 鎖住一致）：
// 多關鍵字 AND（空白分隔、每個都要命中），不分大小寫，
// 台/臺等同（索引已小寫、臺→台，這裡只正規化查詢字串）。
import { normalizeTaiChar } from "../../server/src/normalize";
import { parseTags } from "./cardTypes";

export type SearchIndexedCard = {
  category: string;
  searchText: string;
  backgroundText: string;
};

// 背景摘要換成索引形式（小寫、臺→台），供背景查詢完成時
// 就地更新該張名片的 backgroundText，與伺服器
// buildSearchTexts 的 backgroundText 組法一致。
export function backgroundIndexText(background: string): string {
  return background.toLowerCase().replace(/臺/g, "台");
}

export function matchesSearch(card: SearchIndexedCard, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/臺/g, "台");
  if (!q) return true;
  return q
    .split(/\s+/)
    .every(
      (part) =>
        card.searchText.includes(part) || card.backgroundText.includes(part),
    );
}

// 搜尋＋標籤篩選（與舊版伺服器 loadFilteredCards 同語意）：
// 標籤依任一命中（名片標籤清單包含所選標籤），搜尋再疊加。
export function filterCardsBySearchAndTag<T extends SearchIndexedCard>(
  cards: readonly T[],
  query: string,
  category: string,
): T[] {
  const wantedTag = category ? normalizeTaiChar(category.trim()) : "";
  if (!wantedTag && !query.trim()) return [...cards];
  return cards.filter((card) => {
    if (
      wantedTag &&
      !parseTags(normalizeTaiChar(card.category)).includes(wantedTag)
    ) {
      return false;
    }
    return matchesSearch(card, query);
  });
}
