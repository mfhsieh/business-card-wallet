// 詳情頁名片照片（2026-12-27 使用者選定「切換時圖片區顯示
// 載入中」，狀態機見 detailPhotoLogic.ts）：左右滑動／鍵盤
// 切換名片時文字立即更新，照片要重新下載；同一個 img 換
// src 時瀏覽器保留舊圖畫面，會誤以為照片屬於新名片。改為
// src 一換就隱藏 img（不淡出，立即消失）、圖片區顯示
// 「照片載入中…」，新圖載入完成才淡入顯示；載入失敗顯示
// 「照片載入失敗」，不無限轉圈。佔位沿用上一張的實際尺寸，
// 切換時版面不跳動。桌機側圖（side）與手機全寬（full）
// 各掛一份，同一網址瀏覽器合併下載。
//
// 縮圖先預覽（2026-12-28 使用者「請改善」）：顯示圖下載
// 期間先露出同一張名片的縮圖（thumbSrc，列表多半已載入、
// 快取命中即刻顯示），右下角小膠囊標示載入中；顯示圖載入
// 完成淡入換上（縮圖留在底下襯淡入）。顯示圖失敗時保留
// 縮圖＋失敗膠囊，不留空白。無縮圖／縮圖也失敗時維持原
// 轉圈佔位。顯示圖與縮圖都以高優先序載入，鄰近預載與原圖
// 背景下載不搶頻寬（App.tsx）。
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Loader2 } from "lucide-react";
import {
  detailPhotoLoadState,
  detailPhotoReserveSize,
  detailPhotoShowsThumb,
  type DetailPhotoSize,
  type DetailPhotoStatus,
} from "./detailPhotoLogic";

export function DetailPhoto({
  src,
  thumbSrc = null,
  variant,
  onOpen,
  onDisplaySettled,
}: {
  src: string;
  /** 同一張名片的縮圖網址（配對核對在 App.tsx）；無縮圖傳 null。 */
  thumbSrc?: string | null;
  variant: "side" | "full";
  onOpen: () => void;
  /** 顯示圖載入完成（ok）或失敗時通知父層：原圖延後下載與
   * 鄰近預載都等這一刻才啟動，不與顯示圖搶頻寬。兩份
   * （side／full）都會呼叫，父層以網址去重。 */
  onDisplaySettled?: (src: string, ok: boolean) => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const thumbRef = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<DetailPhotoStatus>(null);
  const [thumbStatus, setThumbStatus] = useState<DetailPhotoStatus>(null);
  // 本次開啟期間已載入完成的網址：滑回看過的名片直接顯示，
  // 不閃載入中（網址字串而已，量小不清理）。
  const loadedSrcsRef = useRef<Set<string>>(new Set());
  const loadedThumbsRef = useRef<Set<string>>(new Set());
  const [lastSize, setLastSize] = useState<DetailPhotoSize | null>(null);
  const loadState = detailPhotoLoadState(src, status, loadedSrcsRef.current);
  const loaded = loadState === "loaded";
  const thumbState = thumbSrc
    ? detailPhotoLoadState(thumbSrc, thumbStatus, loadedThumbsRef.current)
    : "loading";
  const showsThumb = detailPhotoShowsThumb({
    src,
    thumbSrc,
    displayState: loadState,
    thumbState,
  });

  const measure = (img: HTMLImageElement) => {
    // 隱藏中的那份（另一種寬度）尺寸為 0，不覆寫已量到的。
    if (img.clientWidth > 0 && img.clientHeight > 0) {
      setLastSize({ width: img.clientWidth, height: img.clientHeight });
    }
  };

  // 快取命中的照片在繪製前就已 complete：先標記已載入，
  // 避免已看過的照片還閃一下載入中；縮圖同理（列表已載入
  // 者第一幀就露出預覽）。
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) {
      loadedSrcsRef.current.add(src);
      measure(img);
      setStatus((prev) =>
        prev?.src === src && prev.state === "loaded"
          ? prev
          : { src, state: "loaded" },
      );
      onDisplaySettled?.(src, true);
    }
    const thumb = thumbRef.current;
    if (thumbSrc && thumb?.complete && thumb.naturalWidth > 0) {
      loadedThumbsRef.current.add(thumbSrc);
      measure(thumb);
      setThumbStatus((prev) =>
        prev?.src === thumbSrc && prev.state === "loaded"
          ? prev
          : { src: thumbSrc, state: "loaded" },
      );
    }
    // measure／onDisplaySettled 只寫 state 或由父層去重，
    // 不需列入依賴。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, thumbSrc]);

  // 縮圖已露出時由縮圖本身定義版面尺寸（與顯示圖同比例），
  // 不需佔位；否則沿用上一張尺寸佔位。
  const reserveStyle: CSSProperties | undefined =
    loaded || showsThumb
      ? undefined
      : detailPhotoReserveSize(variant, lastSize);

  // 照片依原比例完整顯示，不用固定橫框 object-cover
  // 裁切（2026-12-27 使用者「某名片 的名片，直立式的。
  // 裁剪的效果很差」）：side 以 max-h/max-w 封頂、邊框
  // 貼合實際影像；full 橫式卡滿寬，直立卡以 max-h 封頂
  // 置中，左右留面板色襯底。縮圖與顯示圖疊在同一格
  // （grid-area 1/1）、同尺寸規格，換圖不跳版。
  const imgClass =
    variant === "side"
      ? "col-start-1 row-start-1 block h-auto max-h-28 w-auto max-w-44 justify-self-start rounded-lg border border-[var(--border)] shadow-[0_6px_18px_rgba(35,32,22,0.16)]"
      : "col-start-1 row-start-1 mx-auto block h-auto max-h-[28rem] w-auto max-w-full justify-self-center";

  return (
    <button
      type="button"
      aria-label="放大檢視名片照片"
      onClick={onOpen}
      style={reserveStyle}
      className={
        variant === "side"
          ? "relative z-10 hidden shrink-0 cursor-zoom-in sm:grid"
          : "relative grid w-full cursor-zoom-in border-t border-[var(--border)] bg-[var(--panel-bg)] sm:hidden"
      }
    >
      {/* 縮圖預覽墊底：onLoad/onError 寫在 src 之前，事件
          處理先掛上才換網址，快取快速載入也不漏。未載入
          完成時 opacity-0，絕不露出上一張的縮圖。 */}
      {thumbSrc && thumbSrc !== src && (
        <img
          ref={thumbRef}
          onLoad={(e) => {
            loadedThumbsRef.current.add(thumbSrc);
            setThumbStatus({ src: thumbSrc, state: "loaded" });
            measure(e.currentTarget);
          }}
          onError={() => {
            loadedThumbsRef.current.delete(thumbSrc);
            setThumbStatus({ src: thumbSrc, state: "failed" });
          }}
          src={thumbSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          decoding="async"
          fetchPriority="high"
          className={`${imgClass} ${thumbState === "loaded" ? "opacity-100" : "opacity-0"}`}
        />
      )}
      {/* 未載入完成時 opacity-0 立即隱藏（不加 transition，
          舊圖不淡出停留），載入完成才淡入換上縮圖。 */}
      <img
        ref={imgRef}
        onLoad={(e) => {
          loadedSrcsRef.current.add(src);
          setStatus({ src, state: "loaded" });
          measure(e.currentTarget);
          onDisplaySettled?.(src, true);
        }}
        onError={() => {
          loadedSrcsRef.current.delete(src);
          setStatus({ src, state: "failed" });
          onDisplaySettled?.(src, false);
        }}
        src={src}
        alt="名片照片"
        draggable={false}
        decoding="async"
        fetchPriority="high"
        className={`${imgClass} ${loaded ? "opacity-100 transition-opacity duration-200" : "opacity-0"}`}
      />
      {!loaded &&
        (showsThumb ? (
          // 縮圖已露出：只在角落標示顯示圖還在載入／已失敗，
          // 不遮住預覽。
          <span
            role="status"
            aria-label={
              loadState === "failed" ? "名片照片載入失敗" : "名片照片載入中"
            }
            className={`absolute bottom-2 right-2 flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)]/90 px-2.5 py-1 text-[var(--panel-dim)] shadow-[0_2px_8px_rgba(35,32,22,0.14)] ${
              variant === "side" ? "text-xs" : "text-sm"
            }`}
          >
            {loadState === "failed" ? (
              "照片載入失敗"
            ) : (
              <>
                <Loader2
                  size={variant === "side" ? 14 : 16}
                  className="animate-spin text-[var(--panel-accent)]"
                />
                載入中…
              </>
            )}
          </span>
        ) : (
          <span
            role="status"
            aria-label={
              loadState === "failed" ? "名片照片載入失敗" : "名片照片載入中"
            }
            className={`absolute inset-0 flex items-center justify-center gap-2 text-[var(--panel-dim)] ${
              variant === "side"
                ? "rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm"
                : "text-base"
            }`}
          >
            {loadState === "failed" ? (
              "照片載入失敗"
            ) : (
              <>
                <Loader2
                  size={variant === "side" ? 20 : 24}
                  className="animate-spin text-[var(--panel-accent)]"
                />
                照片載入中…
              </>
            )}
          </span>
        ))}
    </button>
  );
}
