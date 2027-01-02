// 分頁載入（2026-12-26 code review 低優先「listCards 全量載入」）：
// 伺服器每頁最多回 100 張（上限 500），這裡組裝成完整清單，
// 列表分組／筆劃索引／詳情滑動順序與備份匯出都維持取全部，
// 行為與全量載入時相同，單次回應大小則有上限。
//
// 載入改善（2026-12-28 使用者「請改善」：數百張循序抓 4 頁約
// 4.5 秒）：第一頁回來先交給畫面渲染（onFirstPage），其餘頁
// 依 filteredTotal 平行抓取，不再一頁等一頁；匯出取全部完整
// 名片同樣改平行（先取第一頁得總數，再平行取其餘頁）。
//
// 本機搜尋索引（2027-01-02 使用者「用本機索引，搜尋即時
// 反應」）：摘要恆取全部（不帶搜尋／標籤參數），每張附
// 已存欄位的 searchText/backgroundText（異動時更新，
// 開啟直接讀取），用戶端打字即時篩選（searchIndex.ts），
// 不再每次輸入往返伺服器。
//
// 組裝一致性（2027-01-02 使用者「修匯出一致性：去重＋張數
// 核對」）：平行抓頁期間若有名片新增／刪除，頁面邊界位移
// 會讓組裝結果重複或漏張。assemblePagedCards（pagedCards.ts）
// 以 id 去重並核對各頁總數一致、去重後張數等於總數；不符
// 就整批重抓（最多 3 次），仍不符就丟錯——匯出寧可失敗
// 重試，也不產出可能漏／重的備份。摘要清單共用同一套。
//
// 載入分段計時已移除（2027-01-02 使用者「記時的部分可以
// 移除了嗎？」）：量測結論（伺服器逐張組裝索引為主要成本）
// 已落實為索引存成欄位，計時埋點與設定頁顯示一併拿掉。
import { api } from "./api";
import { assemblePagedCards, type CardPage } from "./pagedCards";

const PAGE_SIZE = 100;
const MAX_ATTEMPTS = 3;

type SummariesResult = Awaited<ReturnType<typeof api.listCardSummaries>>;
type CardsResult = Awaited<ReturnType<typeof api.listCards>>;

type PagedResult<T extends { id: number }> = CardPage<T> & {
  hasMore: boolean;
  nextOffset: number;
  snapshotMaxId?: number;
  snapshotStamp?: string;
};

// 抓全部頁並組裝核對：不一致（抓取途中資料變動）整批重抓，
// 上限 MAX_ATTEMPTS 次；網路錯誤不重試、直接往上丟（呼叫端
// 既有的錯誤處理接手）。onFirstPage 只在第一個嘗試的第一頁
// 回來時通知畫面先渲染，重抓時不重複通知。
async function fetchAllPages<R extends PagedResult<{ id: number }>>(
  fetchPage: (
    offset: number,
    snapshotMaxId: number | null,
    snapshotStamp: string | null,
  ) => Promise<R>,
  onFirstPage?: (first: R) => void,
): Promise<{ first: R; cards: R["cards"]; attempts: number }> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const first = await fetchPage(0, null, null);
    if (attempt === 1 && first.hasMore) onFirstPage?.(first);
    const offsets: number[] = [];
    for (
      let offset = first.nextOffset;
      offset < first.filteredTotal;
      offset += PAGE_SIZE
    ) {
      offsets.push(offset);
    }
    const pages =
      offsets.length > 0
        ? await Promise.all(
            offsets.map((offset) =>
              fetchPage(
                offset,
                first.snapshotMaxId ?? null,
                first.snapshotStamp ?? null,
              ),
            ),
          )
        : [];
    const cards = assemblePagedCards<R["cards"][number]>([first, ...pages]);
    if (cards) return { first, cards, attempts: attempt };
    // 組裝不一致：資料在抓取期間變動，整批重抓。
  }
  throw new Error("名片資料在讀取期間有變動，請再試一次。");
}

export async function fetchAllCardSummaries(
  onFirstPage?: (first: SummariesResult) => void,
): Promise<SummariesResult> {
  const { first, cards } = await fetchAllPages(
    (offset, snapshotMaxId, snapshotStamp) =>
      api.listCardSummaries({
        query: "",
        category: "",
        limit: PAGE_SIZE,
        offset,
        snapshotMaxId,
        snapshotStamp,
      }),
    onFirstPage,
  );
  return { ...first, cards, hasMore: false, nextOffset: cards.length };
}

// 匯出備份與簽名核對用：取全部完整名片，不可只取第一頁；
// 組裝經去重＋張數核對（見檔頭），不一致重抓、仍不符丟錯。
export async function fetchAllCards(): Promise<CardsResult["cards"]> {
  const { cards } = await fetchAllPages((offset, snapshotMaxId, snapshotStamp) =>
    api.listCards({
      query: "",
      category: "",
      limit: PAGE_SIZE,
      offset,
      snapshotMaxId,
      snapshotStamp,
    }),
  );
  return cards;
}
