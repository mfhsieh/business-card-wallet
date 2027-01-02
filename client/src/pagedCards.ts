// 分頁組裝一致性（2027-01-02 code review 後使用者「修匯出
// 一致性：去重＋張數核對」）：匯出備份（與列表摘要）平行抓
// 多頁組裝成完整清單，抓取當下若有名片新增／刪除／異動，
// 頁面邊界會位移，組裝結果可能重複一張、漏一張，或各頁
// 回報的總數彼此不一致——備份是還原依據，不可靜默接受。
// 組裝時以 id 去重（保留先出現者與原順序），並核對：
// 各頁 filteredTotal 必須一致、去重後張數必須等於該總數。
// 任一不符回 null，由呼叫端整批重抓（cardApi.ts），重抓
// 仍不符就報錯，不產出可能漏／重的備份。
//
// 本模組自 cardApi.ts 抽出（2027-01-02 使用者同意巨型檔案
// 漸進拆分、不大重構）：純函式可單獨測試，不碰網路。

export type CardPage<T extends { id: number }> = {
  cards: T[];
  filteredTotal: number;
  // Server snapshot stamp (count/id-sum/version-sum/
  // max-updatedAt within the snapshot): a delete or edit
  // mid-assembly changes it even when totals cancel out.
  snapshotStamp?: string;
};

// 組裝多頁名片：一致回完整清單（已去重），不一致回 null。
export function assemblePagedCards<T extends { id: number }>(
  pages: CardPage<T>[],
): T[] | null {
  const first = pages[0];
  if (!first) return null;
  const total = first.filteredTotal;
  if (!Number.isInteger(total) || total < 0) return null;
  const seen = new Set<number>();
  const cards: T[] = [];
  for (const page of pages) {
    // 抓取途中總數變了：名片有新增／刪除，頁面邊界已位移，
    // 這批組裝不可信（即使去重後張數剛好對上也一樣）。
    if (page.filteredTotal !== total) return null;
    if (
      first.snapshotStamp !== undefined &&
      page.snapshotStamp !== first.snapshotStamp
    ) {
      return null;
    }
    for (const card of page.cards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
  }
  // 去重後張數與總數不符：漏抓（邊界位移跳過一張）或
  // 多抓（總數與實際列數對不上），整批重抓。
  if (cards.length !== total) return null;
  return cards;
}
