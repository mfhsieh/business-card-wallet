// 詳情頁翻看範圍：從最近新增點入，翻看範圍是全部名片依
// 建立時間新到舊（2026-12-27 使用者「希望可以滑動所有
// 名片，由新至舊」；2026-12-31 最近新增改為標籤捲動列的
// 選項、列表本身即全部新到舊，不再限 10 張，兩者一致）。
// 從分群／篩選列表點入則維持該列表順序。範圍在點入當下
// 快照順序 id，計數／左右滑／桌機箭頭／預載都用同一份
// 快照，不隨列表重抓或還原流程改寫來源標記而變動；
// 還原（無快照）時依來源推導。

export type DetailOrderSource = "recent" | "list" | null;

// 點入當下的翻看順序快照：最近新增＝全部名片新到舊
// （recentAllIds，未截斷），其餘＝目前列表（分群模式＋
// 搜尋／分類篩選後）的全部順序。
export function snapshotDetailOrder(
  source: "recent" | "list",
  recentAllIds: number[],
  listIds: number[],
): number[] {
  return [...(source === "recent" ? recentAllIds : listIds)];
}

// 剛儲存的新名片經「先儲存再查詢背景」直接進詳情：它是最新
// 一張，翻看範圍是含它的全部名片新到舊（新卡排第一，其後
// 接儲存前的全部名片新到舊）。
export function snapshotDetailOrderForNewCard(
  newCardId: number,
  recentAllIds: number[],
): number[] {
  return [newCardId, ...recentAllIds.filter((id) => id !== newCardId)];
}

export function resolveDetailOrderIds(args: {
  source: DetailOrderSource;
  cardId: number | null;
  snapshotIds: number[] | null;
  recentAllIds: number[];
  listIds: number[];
}): number[] {
  const { source, cardId, snapshotIds, recentAllIds, listIds } = args;
  // 快照優先：點入當下的範圍就此固定，之後列表重抓、新名片
  // 加入或來源標記被還原流程改寫都不改變翻看順序。
  if (
    snapshotIds !== null &&
    snapshotIds.length > 0 &&
    (cardId === null || snapshotIds.includes(cardId))
  ) {
    return snapshotIds;
  }
  if (source === "recent") {
    // 全部名片新到舊。目前這張不在摘要清單中（篩選中還原
    // 等）時排第一，仍可往後翻全部。
    if (cardId === null || recentAllIds.includes(cardId)) {
      return recentAllIds;
    }
    return [cardId, ...recentAllIds];
  }
  return listIds;
}
