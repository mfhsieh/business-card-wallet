// 詳情頁名片照片載入狀態（2026-12-27 使用者「在名片詳情
// 左右滑動時，文字會先更新，圖片會延遲，會導致誤解」後選定
// 「切換時圖片區顯示載入中」）：同一個 img 換 src 時瀏覽器會
// 保留舊圖畫面直到新圖載入完成，文字已是新名片、照片卻還是
// 上一張。改由 DetailPhoto 依此狀態決定顯示：目前 src 尚未
// 載入完成就隱藏 img、顯示載入中，絕不露出上一張的照片；
// 本次開啟期間已載入過的 src（滑回去）直接顯示，不閃載入中。
//
// 縮圖先預覽（2026-12-28 使用者「請改善」詳細頁照片載入）：
// 顯示圖下載期間先露出同一張名片的 ≤192px 縮圖（列表多半已
// 載入、快取命中即刻顯示），顯示圖載入完成再淡入換上，不再
// 只剩轉圈佔位。縮圖與顯示圖以配對保存（DetailThumbPair）：
// 編輯換圖／裁切／還原後 previewUrl 換成新網址，配對對不上
// 就不露出舊縮圖，避免新照片底下墊著舊圖。

export type DetailPhotoStatus = {
  src: string;
  state: "loaded" | "failed";
} | null;

export type DetailPhotoLoadState = "loading" | "loaded" | "failed";

/**
 * 目前 src 的顯示狀態：已載入過（loadedSrcs）或剛載入完成
 * 才顯示照片；載入失敗顯示失敗訊息；其餘（含剛切換、src 已
 * 換但事件未到）一律載入中，舊圖不露出。
 */
export function detailPhotoLoadState(
  src: string,
  status: DetailPhotoStatus,
  loadedSrcs: ReadonlySet<string>,
): DetailPhotoLoadState {
  if (loadedSrcs.has(src)) return "loaded";
  if (status?.src === src) return status.state;
  return "loading";
}

// 詳情縮圖配對：thumbUrl 只屬於 displayUrl 那張顯示圖。
export type DetailThumbPair = {
  displayUrl: string;
  thumbUrl: string;
} | null;

/**
 * 目前 previewUrl 可用的縮圖網址：配對的顯示圖必須正是目前
 * 這張，否則（換圖／裁切／還原後）回 null，不墊舊縮圖。
 */
export function matchingDetailThumb(
  previewUrl: string | null,
  pair: DetailThumbPair,
): string | null {
  if (!previewUrl || !pair) return null;
  return pair.displayUrl === previewUrl ? pair.thumbUrl : null;
}

/**
 * 是否露出縮圖預覽：縮圖已載入、與顯示圖不同網址，且顯示圖
 * 尚未載入完成（載入中墊底預覽；載入失敗也保留縮圖，不留
 * 空白）。顯示圖一載入完成就由它接手，縮圖只留在底下襯
 * 淡入，不再算預覽。
 */
export function detailPhotoShowsThumb(args: {
  src: string;
  thumbSrc: string | null;
  displayState: DetailPhotoLoadState;
  thumbState: DetailPhotoLoadState;
}): boolean {
  return (
    !!args.thumbSrc &&
    args.thumbSrc !== args.src &&
    args.thumbState === "loaded" &&
    args.displayState !== "loaded"
  );
}

export type DetailPhotoSize = { width: number; height: number };

// 載入中佔位尺寸：沿用上一張照片的實際顯示尺寸，切換時
// 圖片區高度不跳動；尚無上一張（剛進詳情）用橫式名片的
// 典型尺寸——桌機側圖 max-w-44（176px）寬、約 104px 高，
// 手機全寬約 214px 高。直立名片載入完成後高度再依原比例
// 調整（佔位無法預知新圖比例）。
export function detailPhotoReserveSize(
  variant: "side" | "full",
  lastSize: DetailPhotoSize | null,
): DetailPhotoSize | { minHeight: number } {
  if (variant === "side") {
    return lastSize ?? { width: 176, height: 104 };
  }
  return { minHeight: lastSize?.height ?? 214 };
}
