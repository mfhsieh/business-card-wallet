// 列表縮圖載入狀態機（2026-12-27 使用者「排在後面的名片的
// 縮圖無法載入」）：數百張縮圖原先全以 loading="lazy" +
// fetchPriority="low" 掛在 DOM 上，手機 WebView 會把整串請求
// 排隊，捲到後段時縮圖遲遲不出現；blob 網址又是簽名網址，
// 等太久還可能過期，舊 onError 只換一次同樣可能過期的顯示圖
// 就放棄，留下空白。改由 CardThumb 以 IntersectionObserver
// 控制：接近畫面才開始載入，失敗先換顯示圖，再請父層重抓
// 清單取得新簽名網址並退避重試；重試用盡才停在姓名首字磚。

export type ThumbStage = "thumb" | "image" | "waiting" | "failed";

export const THUMB_MAX_RETRIES = 3;

/** 目前階段要載入的網址；waiting/failed 不載入任何網址。 */
export function thumbSrc(
  stage: ThumbStage,
  thumbUrl: string | null,
  imageUrl: string | null,
): string | null {
  if (stage === "thumb") return thumbUrl ?? imageUrl;
  if (stage === "image") return imageUrl;
  return null;
}

/**
 * 載入失敗後的下一步：縮圖失敗先換顯示圖；顯示圖（或無縮圖
 * 時的顯示圖）失敗則進入 waiting 等待重試（父層同時重抓新
 * 簽名網址）；重試次數用盡停在 failed（顯示首字磚）。
 */
export function nextThumbStage(
  stage: ThumbStage,
  thumbUrl: string | null,
  imageUrl: string | null,
  retriesUsed: number,
): ThumbStage {
  if (stage === "thumb" && thumbUrl && imageUrl) return "image";
  if (retriesUsed < THUMB_MAX_RETRIES) return "waiting";
  return "failed";
}

/** 第 n 次重試（0 起）前的等待毫秒，逐次拉長避免同時重打。 */
export function thumbRetryDelayMs(retriesUsed: number): number {
  return 1500 * (retriesUsed + 1);
}
