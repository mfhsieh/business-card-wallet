// 列表分頁（2026-12-26 code review 低優先「listCards 全量載入」）：
// listCards／listCardSummaries 每次最多回一頁，呼叫端以
// nextOffset 逐頁組裝（列表分組與備份匯出都取全部，行為不變），
// 單次回應與照片 URL 產生量因此有上限。
export const LIST_PAGE_DEFAULT = 100;
export const LIST_PAGE_MAX = 500;

export function paginate<T>(
  items: T[],
  limit: number,
  offset: number,
): {
  page: T[];
  filteredTotal: number;
  hasMore: boolean;
  nextOffset: number;
} {
  const page = items.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  return {
    page,
    filteredTotal: items.length,
    hasMore: nextOffset < items.length,
    nextOffset,
  };
}
