// Full-screen card-photo viewer (2026-12-26 user: 「點擊名片照片
// 開啟 lightbox，支援放大縮小（滾輪/雙指/按鈕）與平移拖曳、
// 關閉；手機桌機皆可」). Wheel zooms around the cursor, two
// fingers pinch around their midpoint, one finger/mouse drags to
// pan, double-tap/double-click toggles fit ↔ zoomed, and the
// toolbar buttons zoom/reset/share/close (分享圖片 added
// 2027-01-02 user「在燈箱的工具列，新增一個分享圖片的
// 功能」; the share/download delivery itself lives in App.tsx,
// this component only renders the button with the label/kind
// App computed so the wording matches the actual behaviour —
// 手機「分享圖片」、桌機「下載圖片」). Esc and tapping the
// backdrop also close. Transform math is exported pure for
// unit tests.

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { Download, Loader2, Maximize, Share2, X, ZoomIn, ZoomOut } from "lucide-react";
import { nextTrapFocusIndex } from "./focusTrap";
import { isTopOverlay, pushOverlay } from "./overlayStack";

export const LIGHTBOX_MIN_SCALE = 1;
export const LIGHTBOX_MAX_SCALE = 6;

export interface LightboxTransform {
  scale: number;
  tx: number;
  ty: number;
}

export function clampLightboxScale(scale: number): number {
  return Math.min(LIGHTBOX_MAX_SCALE, Math.max(LIGHTBOX_MIN_SCALE, scale));
}

// Zoom keeping the content point under (px, py) — coordinates
// relative to the container centre — fixed on screen. Transform
// is translate(tx, ty) scale(scale) with origin at the centre.
export function zoomAroundPoint(
  prev: LightboxTransform,
  nextScale: number,
  px: number,
  py: number,
): LightboxTransform {
  const scale = clampLightboxScale(nextScale);
  const ratio = scale / prev.scale;
  return {
    scale,
    tx: px - (px - prev.tx) * ratio,
    ty: py - (py - prev.ty) * ratio,
  };
}

// Keep the image from being panned away: when the scaled image
// is smaller than the container on an axis it stays centred;
// otherwise its edge may not pass the container centre line by
// more than the overflow (plus a small margin to peek the edge).
export function clampLightboxPan(
  t: LightboxTransform,
  imageWidth: number,
  imageHeight: number,
  containerWidth: number,
  containerHeight: number,
): LightboxTransform {
  const maxTx = Math.max(0, (imageWidth * t.scale - containerWidth) / 2);
  const maxTy = Math.max(0, (imageHeight * t.scale - containerHeight) / 2);
  return {
    scale: t.scale,
    // `|| 0` normalises -0 when the bound is zero.
    tx: Math.min(maxTx, Math.max(-maxTx, t.tx)) || 0,
    ty: Math.min(maxTy, Math.max(-maxTy, t.ty)) || 0,
  };
}

const FIT: LightboxTransform = { scale: 1, tx: 0, ty: 0 };

// Centring is within the Space's available area (the webview),
// not the physical screen (2027-01-02 user「改回在 Space
// 可用空間置中」after trying a host-header compensation that
// centred on the screen and read as off-centre within the
// Space). Do not re-add shell-chrome compensation.

export function PhotoLightbox({
  src,
  alt,
  onClose,
  onShareImage,
  shareImageLabel = "分享圖片",
  shareImageKind = "share",
  shareImageBusy = false,
}: {
  src: string;
  alt: string;
  onClose: () => void;
  // 分享／下載目前這張圖片（見檔頭說明）；未提供時不顯示按鈕。
  onShareImage?: () => void;
  shareImageLabel?: string;
  shareImageKind?: "share" | "download";
  shareImageBusy?: boolean;
}) {
  const [transform, setTransformState] = useState<LightboxTransform>(FIT);
  const transformRef = useRef<LightboxTransform>(FIT);
  const setTransform = (
    updater:
      | LightboxTransform
      | ((prev: LightboxTransform) => LightboxTransform),
  ) => {
    const next =
      typeof updater === "function" ? updater(transformRef.current) : updater;
    transformRef.current = next;
    setTransformState(next);
  };
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  // Active pointers by id, for drag (1) and pinch (2).
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{
    // Pinch start: finger distance, midpoint, transform then.
    pinchDistance: number;
    pinchMid: { x: number; y: number };
    startTransform: LightboxTransform;
    // Drag start point + transform then (single pointer).
    dragStart: { x: number; y: number };
    moved: number;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(
    null,
  );
  // A drag/pinch ending on the backdrop must not read as a
  // backdrop tap that closes the viewer.
  const suppressBackdropCloseRef = useRef(false);

  const clamp = (t: LightboxTransform): LightboxTransform => {
    const container = containerRef.current;
    const image = imageRef.current;
    if (!container || !image) return t;
    return clampLightboxPan(
      t,
      image.offsetWidth,
      image.offsetHeight,
      container.clientWidth,
      container.clientHeight,
    );
  };

  // Point relative to the container centre, matching the
  // transform-origin the math assumes.
  const centrePoint = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: clientX - (rect.left + rect.width / 2),
      y: clientY - (rect.top + rect.height / 2),
    };
  };

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const overlayIdRef = useRef<symbol>(Symbol("lightbox"));

  useEffect(() => {
    // Shared overlay stack: only the topmost overlay (this
    // lightbox or a DialogShell dialog) handles Esc/Tab.
    const popOverlay = pushOverlay(overlayIdRef.current);
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const container = containerRef.current;
    const focusables = () =>
      container
        ? Array.from(
            container.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    const initial = focusables()[0] ?? container;
    initial?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (!isTopOverlay(overlayIdRef.current)) return;
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab") {
        const items = focusables();
        if (items.length === 0) {
          e.preventDefault();
          container?.focus();
          return;
        }
        const current = document.activeElement as HTMLElement | null;
        const nextIdx = nextTrapFocusIndex(
          items.length,
          current ? items.indexOf(current) : -1,
          e.shiftKey,
        );
        if (nextIdx >= 0) {
          e.preventDefault();
          items[nextIdx]?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      popOverlay();
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  const zoomBy = (factor: number) => {
    setTransform((prev) =>
      clamp(zoomAroundPoint(prev, prev.scale * factor, 0, 0)),
    );
  };

  const onWheel = (e: ReactWheelEvent) => {
    const p = centrePoint(e.clientX, e.clientY);
    // deltaY sign/magnitude vary by device (mouse notch vs
    // trackpad); exponential factor keeps both smooth.
    const factor = Math.exp(-e.deltaY * 0.0015);
    setTransform((prev) =>
      clamp(zoomAroundPoint(prev, prev.scale * factor, p.x, p.y)),
    );
  };

  const beginGesture = () => {
    const points = [...pointersRef.current.values()];
    const first = points[0];
    if (!first) return;
    if (points.length >= 2) {
      const second = points[1] ?? first;
      gestureRef.current = {
        pinchDistance: Math.hypot(second.x - first.x, second.y - first.y),
        pinchMid: {
          x: (first.x + second.x) / 2,
          y: (first.y + second.y) / 2,
        },
        startTransform: transformRef.current,
        dragStart: first,
        moved: gestureRef.current?.moved ?? 0,
      };
    } else {
      gestureRef.current = {
        pinchDistance: 0,
        pinchMid: first,
        startTransform: transformRef.current,
        dragStart: first,
        moved: 0,
      };
    }
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    beginGesture();
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const gesture = gestureRef.current;
    if (!gesture) return;
    const points = [...pointersRef.current.values()];
    if (points.length >= 2) {
      const [first, second] = points;
      if (!first || !second || gesture.pinchDistance === 0) return;
      const distance = Math.hypot(second.x - first.x, second.y - first.y);
      const mid = {
        x: (first.x + second.x) / 2,
        y: (first.y + second.y) / 2,
      };
      gesture.moved = Math.max(gesture.moved, Math.abs(distance - gesture.pinchDistance));
      // Zoom around the pinch midpoint, then follow its movement.
      const startMid = centrePoint(gesture.pinchMid.x, gesture.pinchMid.y);
      const zoomed = zoomAroundPoint(
        gesture.startTransform,
        gesture.startTransform.scale * (distance / gesture.pinchDistance),
        startMid.x,
        startMid.y,
      );
      setTransform(
        clamp({
          ...zoomed,
          tx: zoomed.tx + (mid.x - gesture.pinchMid.x),
          ty: zoomed.ty + (mid.y - gesture.pinchMid.y),
        }),
      );
      return;
    }
    const dx = e.clientX - gesture.dragStart.x;
    const dy = e.clientY - gesture.dragStart.y;
    gesture.moved = Math.max(gesture.moved, Math.hypot(dx, dy));
    if (gesture.startTransform.scale > 1) {
      setTransform(
        clamp({
          ...gesture.startTransform,
          tx: gesture.startTransform.tx + dx,
          ty: gesture.startTransform.ty + dy,
        }),
      );
    }
  };

  const endPointer = (e: ReactPointerEvent, cancelled: boolean) => {
    const wasPinching = pointersRef.current.size >= 2;
    pointersRef.current.delete(e.pointerId);
    const gesture = gestureRef.current;
    if (pointersRef.current.size === 1) {
      // Pinch → one finger left: re-anchor the drag so the image
      // does not jump.
      beginGesture();
      if (gestureRef.current && gesture) {
        gestureRef.current.moved = gesture.moved;
      }
      return;
    }
    if (pointersRef.current.size > 0) return;
    gestureRef.current = null;
    if (cancelled || wasPinching || !gesture) return;
    if (gesture.moved > 6) {
      suppressBackdropCloseRef.current = true;
      window.setTimeout(() => {
        suppressBackdropCloseRef.current = false;
      }, 50);
      return;
    }
    // Double-tap / double-click toggles fit ↔ 2.5× at the point.
    const now = Date.now();
    const last = lastTapRef.current;
    if (
      last &&
      now - last.time < 320 &&
      Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40
    ) {
      lastTapRef.current = null;
      suppressBackdropCloseRef.current = true;
      window.setTimeout(() => {
        suppressBackdropCloseRef.current = false;
      }, 50);
      const p = centrePoint(e.clientX, e.clientY);
      setTransform((prev) =>
        prev.scale > 1
          ? FIT
          : clamp(zoomAroundPoint(prev, 2.5, p.x, p.y)),
      );
    } else {
      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
    }
  };

  const toolbarBtn =
    "flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-white disabled:opacity-35";

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="名片照片放大檢視"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-black/92 outline-none"
      style={{ touchAction: "none" }}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endPointer(e, false)}
      onPointerCancel={(e) => endPointer(e, true)}
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          !suppressBackdropCloseRef.current &&
          isTopOverlay(overlayIdRef.current)
        ) {
          onClose();
        }
      }}
    >
      <img
        ref={imageRef}
        src={src}
        alt={alt}
        draggable={false}
        className="max-h-full max-w-full select-none object-contain"
        style={{
          transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`,
          cursor: transform.scale > 1 ? "grab" : "zoom-in",
        }}
      />
      <button
        type="button"
        aria-label="關閉照片檢視"
        title="關閉"
        onClick={onClose}
        onPointerDown={(e) => e.stopPropagation()}
        className={`${toolbarBtn} absolute right-4 top-safe-offset-3 bg-black/55`}
      >
        <X size={26} />
      </button>
      <div
        className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-3 pb-safe"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center gap-2 rounded-full bg-black/55 px-3 py-2">
          <button
            type="button"
            aria-label="縮小"
            title="縮小"
            disabled={transform.scale <= LIGHTBOX_MIN_SCALE}
            onClick={() => zoomBy(1 / 1.4)}
            className={toolbarBtn}
          >
            <ZoomOut size={24} />
          </button>
          <span className="tnum min-w-14 text-center text-base font-bold text-white">
            {Math.round(transform.scale * 100)}%
          </span>
          <button
            type="button"
            aria-label="放大"
            title="放大"
            disabled={transform.scale >= LIGHTBOX_MAX_SCALE}
            onClick={() => zoomBy(1.4)}
            className={toolbarBtn}
          >
            <ZoomIn size={24} />
          </button>
          <button
            type="button"
            aria-label="還原大小"
            title="還原大小"
            disabled={
              transform.scale === 1 && transform.tx === 0 && transform.ty === 0
            }
            onClick={() => setTransform(FIT)}
            className={toolbarBtn}
          >
            <Maximize size={22} />
          </button>
          {onShareImage && (
            <button
              type="button"
              aria-label={shareImageLabel}
              title={shareImageLabel}
              disabled={shareImageBusy}
              onClick={onShareImage}
              className={toolbarBtn}
            >
              {shareImageBusy ? (
                <Loader2 size={24} className="animate-spin" />
              ) : shareImageKind === "download" ? (
                <Download size={24} />
              ) : (
                <Share2 size={24} />
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
