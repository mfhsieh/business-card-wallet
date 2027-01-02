// 手動裁切四角編輯元件（原 App.tsx 拆分，行為不變）。
import { useEffect, useRef, useState } from "react";
import { Crop, Loader2 } from "lucide-react";
import { type CardPoint } from "./imageCorrection";
import { primaryBtn, secondaryBtn } from "./buttonStyles";
import { isValidCropQuad } from "../../server/src/cropQuad";

// Manual crop adjustment: drag the four corners over the original
// photo to frame the card; applying perspective-warps that quad.
export const CROP_CORNER_LABELS = ["左上", "右上", "右下", "左下"];
export function CropEditor(props: {
  imageUrl: string;
  initialQuad: CardPoint[];
  applying: boolean;
  onApply: (quad: CardPoint[]) => void;
  onCancel: () => void;
}) {
  // Clone so the editor never shares point objects with the parent's
  // cropQuad state; the parent also keys this component per opening,
  // so every 調整裁切 starts from the current quad, never a stale one.
  const [quad, setQuad] = useState<CardPoint[]>(() =>
    props.initialQuad.map((p) => ({ ...p })),
  );
  const [error, setError] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const dragIndex = useRef<number | null>(null);

  // 按下「調整裁切」開啟編輯區後，畫面自動捲到編輯區
  // （2026-12-25 使用者「按下編輯裁切，應該要把畫面跳到編輯的
  // 地方」）：編輯區在照片面板下方、欄位表單上方，不捲動的話
  // 使用者看不到可拖曳的四角。父層以 key 讓每次開啟都重新
  // 掛載，所以 mount 時捲一次即可；已開啟時再按一次也會
  // 重新掛載並捲回編輯區。
  useEffect(() => {
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    sectionRef.current?.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
  }, []);

  const moveCorner = (clientX: number, clientY: number) => {
    const index = dragIndex.current;
    const container = containerRef.current;
    if (index === null || !container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const x = Math.min(0.995, Math.max(0.005, (clientX - rect.left) / rect.width));
    const y = Math.min(0.995, Math.max(0.005, (clientY - rect.top) / rect.height));
    setQuad((prev) => prev.map((p, i) => (i === index ? { x, y } : p)));
    setError("");
  };

  const apply = () => {
    // Reject crossed/self-intersecting quads before warping.
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i] as CardPoint;
      const b = quad[(i + 1) % 4] as CardPoint;
      const c = quad[(i + 2) % 4] as CardPoint;
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 0.0005 || (sign !== 0 && Math.sign(cross) !== sign)) {
        setError("四個角落交叉或太接近，請把角落拉到名片的四個角。");
        return;
      }
      sign = Math.sign(cross);
    }
    // Corner order (TL->TR->BR->BL), same rule the server
    // enforces on save: a corner dragged across the card can
    // leave a convex quad whose labels no longer match the
    // geometric corners, which would warp rotated/flipped.
    if (!isValidCropQuad(quad)) {
      setError("四個角落順序不正確，請把左上、右上、右下、左下分別拉到名片對應的角。");
      return;
    }
    props.onApply(quad.map((p) => ({ ...p })));
  };

  return (
    <section ref={sectionRef} aria-label="調整裁切範圍" className="paper-card mt-4 scroll-mt-4 rounded-[var(--radius)] p-5 sm:p-6">
      <h2 className="text-xl font-black tracking-wide">調整裁切範圍</h2>
      <p className="mt-1 text-base text-[var(--dim)]">
        拖曳四角框住名片，套用後拉直成矩形。
      </p>
      {/* No overflow-hidden: a full-frame saved range puts the four
          corner handles exactly on the photo's corners, and clipping
          would cut each handle in half (某名片 id 72). The photo
          itself carries the rounded corners instead. */}
      <div
        ref={containerRef}
        className="relative mt-4 touch-none select-none rounded-xl border border-[var(--border)] bg-[var(--bg)]"
        onPointerMove={(e) => moveCorner(e.clientX, e.clientY)}
        onPointerUp={(e) => {
          dragIndex.current = null;
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={(e) => {
          dragIndex.current = null;
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onLostPointerCapture={() => {
          dragIndex.current = null;
        }}
      >
        <img src={props.imageUrl} alt="原圖（調整裁切範圍）" className="block w-full rounded-[11px]" draggable={false} />
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <polygon
            points={quad.map((p) => `${p.x * 100},${p.y * 100}`).join(" ")}
            style={{ fill: "color-mix(in srgb, var(--accent) 14%, transparent)" }}
            stroke="var(--accent)"
            strokeWidth={2.5}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {quad.map((point, index) => (
          <button
            key={CROP_CORNER_LABELS[index]}
            type="button"
            aria-label={`裁切角落：${CROP_CORNER_LABELS[index]}`}
            className="absolute flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-full border-[3px] border-[var(--accent)] bg-[var(--surface)]/90 shadow-[0_2px_10px_rgba(35,32,22,0.35)]"
            style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
            onPointerDown={(e) => {
              e.preventDefault();
              dragIndex.current = index;
              try {
                containerRef.current?.setPointerCapture?.(e.pointerId);
              } catch {
                // Ignore synthetic or non-capturable pointer events.
              }
              moveCorner(e.clientX, e.clientY);
            }}
          >
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-base font-bold text-[var(--danger)]">{error}</p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryBtn}
          onClick={apply}
          disabled={props.applying}
        >
          {props.applying ? <Loader2 size={18} className="animate-spin" /> : <Crop size={18} />}
          套用裁切
        </button>
        <button
          type="button"
          className={secondaryBtn}
          onClick={() => { setQuad(props.initialQuad.map((p) => ({ ...p }))); setError(""); }}
          disabled={props.applying}
        >
          重設
        </button>
        <button
          type="button"
          className={secondaryBtn}
          onClick={props.onCancel}
          disabled={props.applying}
        >
          取消
        </button>
      </div>
    </section>
  );
}

