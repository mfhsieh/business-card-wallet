// Agent batch-photo action time budget (2027-01-02 code review
// 剩餘項：enhanceExistingCardPhotos／backfillCardThumbnails
// 全表逐張處理無時間預算，張數成長後單次呼叫會撞 action
// 時限且整批結果遺失）。Both actions are idempotent/resumable
// by flag, so stopping early and reporting `remaining` is
// safe: re-running continues where this call stopped. At
// least one card always processes, so progress is guaranteed
// even if a single card is slow.
export const BATCH_PHOTO_BUDGET_MS = 90_000;

export function batchBudgetExhausted(
  startedAtMs: number,
  nowMs: number,
  processed: number,
  budgetMs: number = BATCH_PHOTO_BUDGET_MS,
): boolean {
  return processed > 0 && nowMs - startedAtMs > budgetMs;
}
