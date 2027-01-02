// 列表縮圖（2026-12-27 使用者「排在後面的名片的縮圖無法
// 載入」，狀態機見 cardThumbLogic.ts）：IntersectionObserver
// 讓縮圖接近畫面（上下 900px 內）才開始載入，不再數百張
// lazy 請求排隊餓死後段；載入前／失敗等待時顯示姓名首字
// 磚（與無照片名片相同），不留空白或破圖。失敗時先換顯示
// 圖，再通知父層重抓清單（新簽名網址）並退避重試。
import { useEffect, useRef, useState } from "react";
import {
  nextThumbStage,
  thumbRetryDelayMs,
  thumbSrc,
  type ThumbStage,
} from "./cardThumbLogic";

export function CardThumb({
  cardId,
  photoVersion,
  name,
  thumbUrl,
  imageUrl,
  onLoadError,
}: {
  cardId: number;
  /** Row version: changes when the card (incl. its photo) is
   * rewritten, so a same-card photo replacement reloads the
   * thumbnail instead of keeping the old one (code review
   * 2026-12-27 P2). Signed-URL refreshes alone do not reset. */
  photoVersion: number;
  name: string;
  thumbUrl: string | null;
  imageUrl: string | null;
  /** 縮圖與顯示圖都載入失敗、即將重試時通知父層重抓新網址。 */
  onLoadError: () => void;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [stage, setStage] = useState<ThumbStage>("thumb");
  const [retriesUsed, setRetriesUsed] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // 目前實際掛在 img 上的網址。父層重抓清單會換掉所有簽名
  // 網址；已載入成功的縮圖不跟著換（避免整排閃爍重載），
  // 只有失敗等待中的才採用新網址重試。
  const [activeSrc, setActiveSrc] = useState<string | null>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;

  // 換一張名片（列表重排重用元件）或同卡照片被替換
  // （photoVersion 改變）時全部重置。
  useEffect(() => {
    setStage("thumb");
    setRetriesUsed(0);
    setLoaded(false);
    setActiveSrc(null);
  }, [cardId, photoVersion]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || nearViewport) return;
    if (typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "900px 0px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [nearViewport]);

  // 決定要載入的網址：接近畫面後依階段取網址；已成功載入
  // 者保留原網址，等待重試者採用父層重抓的新網址。
  useEffect(() => {
    if (!nearViewport || loaded) return;
    const next = thumbSrc(stage, thumbUrl, imageUrl);
    if (next && next !== activeSrc) setActiveSrc(next);
  }, [nearViewport, loaded, stage, thumbUrl, imageUrl, activeSrc]);

  // waiting：退避後回到縮圖階段重試（此時 props 已是新網址，
  // 上方 effect 會把 activeSrc 換成新網址）。
  useEffect(() => {
    if (stage !== "waiting") return;
    const timer = setTimeout(() => {
      setRetriesUsed((used) => used + 1);
      setActiveSrc(null);
      setStage("thumb");
    }, thumbRetryDelayMs(retriesUsed));
    return () => clearTimeout(timer);
  }, [stage, retriesUsed]);

  const handleError = () => {
    const next = nextThumbStage(stageRef.current, thumbUrl, imageUrl, retriesUsed);
    setLoaded(false);
    if (next === "waiting") onLoadError();
    if (next !== "image") setActiveSrc(null);
    setStage(next);
  };

  return (
    <span
      ref={hostRef}
      aria-hidden="true"
      className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[var(--avatar-bg)] text-xl font-black text-[var(--avatar-text)]"
    >
      {name.slice(0, 1)}
      {activeSrc && (
        <img
          src={activeSrc}
          alt=""
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={handleError}
          className={`absolute inset-0 h-full w-full rounded-xl border border-[var(--border)] object-cover transition-opacity duration-200 ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </span>
  );
}
