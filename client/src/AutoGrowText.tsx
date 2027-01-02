// Auto-growing, drag-resizable long-text blocks (2026-12-26 user
// 「編輯備註、人物與公司背景、追蹤信、診斷紀錄……類似這種長文字的
// 文字區塊，應該自動擴展至包含所有文字，而且可以拖拉延長或縮短
// 高度，為避免高度太長（例如：診斷紀錄），應設定最高高度的
// 上限」).
//
// Behaviour shared by every long-text surface (備註／背景／追蹤信
// textareas, 詳情頁備註顯示, 診斷紀錄):
// - Height fits the whole content automatically (measured from
//   scrollHeight, re-measured on content change, width change,
//   window resize and font load), so no inner scrollbar while the
//   content is under the cap.
// - A max-height cap (px and viewport-height, whichever is
//   smaller; 診斷紀錄 gets a stricter one) keeps very long text
//   from taking over the page — past the cap the block scrolls
//   internally.
// - A grip handle under the block drags the height longer or
//   shorter (Pointer Events, so touch and mouse both work —
//   native CSS `resize` has no touch support on iOS). The manual
//   height sticks while typing; content replaced from outside
//   (switching cards, a finished background query, a new draft)
//   returns to auto-fit. Double-click / double-tap on the handle
//   also restores auto-fit, and the handle is keyboard-operable
//   (↑/↓, PgUp/PgDn, Home/End) as a resizable separator.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";

export function clampTextHeight(
  height: number,
  minHeight: number,
  maxHeight: number,
): number {
  if (!Number.isFinite(height)) return minHeight;
  return Math.min(Math.max(height, minHeight), Math.max(minHeight, maxHeight));
}

/** Height that shows all content: scrollHeight includes padding but
 * not borders, so the border thickness is added back. */
export function autoTextHeight(
  scrollHeight: number,
  borderY: number,
  minHeight: number,
  maxHeight: number,
): number {
  return clampTextHeight(scrollHeight + borderY, minHeight, maxHeight);
}

/** The cap in layout px: the smaller of the px cap and the
 * viewport-height cap. The page may be zoomed (字型大小), and vh is
 * in visual px while style heights are layout px, so the vh cap is
 * divided by the effective zoom. */
export function effectiveMaxHeight(
  maxHeightPx: number,
  maxHeightVh: number,
  viewportHeight: number,
  zoom: number,
): number {
  if (viewportHeight <= 0) return maxHeightPx;
  const vhCap = ((maxHeightVh / 100) * viewportHeight) / (zoom > 0 ? zoom : 1);
  return Math.min(maxHeightPx, vhCap);
}

/** Manual height while dragging: pointer deltas are visual px,
 * converted back to layout px under the page zoom. */
export function dragTextHeight(
  startHeight: number,
  deltaClientY: number,
  zoom: number,
  minHeight: number,
  maxHeight: number,
): number {
  return clampTextHeight(
    startHeight + deltaClientY / (zoom > 0 ? zoom : 1),
    minHeight,
    maxHeight,
  );
}

type HeightOptions = {
  /** The text being shown; a change not caused by typing in this
   * block (see markInternalEdit) drops any manual height. */
  content: string;
  minHeight: number;
  maxHeightPx: number;
  maxHeightVh: number;
};

function useAutoGrowHeight(options: HeightOptions) {
  const { content, minHeight, maxHeightPx, maxHeightVh } = options;
  const elRef = useRef<HTMLElement | null>(null);
  const [autoHeight, setAutoHeight] = useState(minHeight);
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const [maxHeight, setMaxHeight] = useState(maxHeightPx);
  const prevContentRef = useRef(content);
  // Last value produced by typing in this block, so the content
  // effect can tell the user's own edits (keep manual height) from
  // an external replacement (back to auto-fit).
  const internalValueRef = useRef<string | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    zoom: number;
  } | null>(null);

  const measure = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const zoom =
      el.offsetHeight > 0
        ? el.getBoundingClientRect().height / el.offsetHeight
        : 1;
    const cap = effectiveMaxHeight(
      maxHeightPx,
      maxHeightVh,
      window.innerHeight,
      zoom,
    );
    setMaxHeight(cap);
    const prevStyleHeight = el.style.height;
    el.style.height = "auto";
    const borderY = el.offsetHeight - el.clientHeight;
    const fitted = autoTextHeight(el.scrollHeight, borderY, minHeight, cap);
    el.style.height = prevStyleHeight;
    setAutoHeight(fitted);
  }, [maxHeightPx, maxHeightVh, minHeight]);

  useLayoutEffect(() => {
    if (content !== prevContentRef.current) {
      if (content !== internalValueRef.current) setManualHeight(null);
      prevContentRef.current = content;
    }
    measure();
  }, [content, measure]);

  // Width changes (rotation, window resize, 字型大小 zoom) rewrap
  // the text, so the fitted height changes with them.
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth) {
        lastWidth = el.clientWidth;
        measure();
      }
    });
    observer.observe(el);
    window.addEventListener("resize", measure);
    // The webfont arriving late rewraps text measured in the
    // fallback font.
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  const height = clampTextHeight(manualHeight ?? autoHeight, minHeight, maxHeight);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = elRef.current;
    if (!el || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: el.offsetHeight,
      zoom:
        el.offsetHeight > 0
          ? el.getBoundingClientRect().height / el.offsetHeight
          : 1,
    };
    setManualHeight(el.offsetHeight);
  };
  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setManualHeight(
      dragTextHeight(
        drag.startHeight,
        e.clientY - drag.startY,
        drag.zoom,
        minHeight,
        maxHeight,
      ),
    );
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
  };
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 84 : 28;
    let next: number | null = null;
    if (e.key === "ArrowDown") next = height + step;
    else if (e.key === "ArrowUp") next = height - step;
    else if (e.key === "PageDown") next = height + 112;
    else if (e.key === "PageUp") next = height - 112;
    else if (e.key === "Home") next = minHeight;
    else if (e.key === "End") next = maxHeight;
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setManualHeight(null);
      return;
    } else return;
    e.preventDefault();
    setManualHeight(clampTextHeight(next, minHeight, maxHeight));
  };

  return {
    elRef,
    height,
    maxHeight,
    markInternalEdit: (value: string) => {
      internalValueRef.current = value;
    },
    handleProps: {
      role: "separator" as const,
      tabIndex: 0,
      "aria-orientation": "horizontal" as const,
      "aria-valuemin": Math.round(minHeight),
      "aria-valuemax": Math.round(maxHeight),
      "aria-valuenow": Math.round(height),
      title: "拖拉調整高度，雙擊恢復自動高度",
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onDoubleClick: () => setManualHeight(null),
      onKeyDown: handleKeyDown,
    },
  };
}

function ResizeHandle({
  label,
  handleProps,
}: {
  label: string;
  handleProps: ReturnType<typeof useAutoGrowHeight>["handleProps"];
}) {
  return (
    <div
      {...handleProps}
      data-resize-handle=""
      aria-label={`${label}高度：拖拉調整，雙擊恢復自動`}
      className="group flex h-8 cursor-ns-resize touch-none select-none items-center justify-center outline-none"
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-16 rounded-full bg-[var(--border)] transition-colors group-hover:bg-[var(--accent)] group-focus-visible:bg-[var(--accent)] group-active:bg-[var(--accent)]"
      />
    </div>
  );
}

const blockStyle = (height: number, maxHeight: number): CSSProperties => ({
  height,
  maxHeight,
  overflowY: "auto",
  overscrollBehavior: "contain",
});

type AutoGrowTextareaProps = Omit<HeightOptions, "content"> & {
  /** Short name for the resize handle, e.g. 備註. */
  label: string;
  id?: string;
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  wrapperClassName?: string;
  placeholder?: string;
  rows?: number;
  /** Server-schema field props (maxLength etc. from actionFields). */
  fieldProps?: TextareaHTMLAttributes<HTMLTextAreaElement>;
};

export function AutoGrowTextarea(props: AutoGrowTextareaProps) {
  const {
    label,
    id,
    ariaLabel,
    value,
    onChange,
    className,
    wrapperClassName,
    placeholder,
    rows = 3,
    fieldProps,
    minHeight,
    maxHeightPx,
    maxHeightVh,
  } = props;
  const { elRef, height, maxHeight, markInternalEdit, handleProps } =
    useAutoGrowHeight({
      content: value,
      minHeight,
      maxHeightPx,
      maxHeightVh,
    });
  return (
    <div className={wrapperClassName}>
      <textarea
        {...fieldProps}
        ref={(el) => {
          elRef.current = el;
        }}
        id={id}
        aria-label={ariaLabel}
        rows={rows}
        placeholder={placeholder}
        className={`${className ?? ""} block resize-none`}
        style={blockStyle(height, maxHeight)}
        value={value}
        onChange={(e) => {
          markInternalEdit(e.target.value);
          onChange(e.target.value);
        }}
      />
      <ResizeHandle label={label} handleProps={handleProps} />
    </div>
  );
}

type ResizableTextBlockProps = Omit<HeightOptions, "content"> & {
  label: string;
  ariaLabel?: string;
  /** The text itself; also the measured content. */
  text: string;
  className?: string;
  wrapperClassName?: string;
  /** Render as <pre> (診斷紀錄) instead of a plain block. */
  pre?: boolean;
  children?: ReactNode;
};

export function ResizableTextBlock(props: ResizableTextBlockProps) {
  const {
    label,
    ariaLabel,
    text,
    className,
    wrapperClassName,
    pre,
    children,
    minHeight,
    maxHeightPx,
    maxHeightVh,
  } = props;
  const { elRef, height, maxHeight, handleProps } = useAutoGrowHeight({
    content: text,
    minHeight,
    maxHeightPx,
    maxHeightVh,
  });
  const shared = {
    ref: (el: HTMLElement | null) => {
      elRef.current = el;
    },
    "aria-label": ariaLabel,
    className: `${className ?? ""} block w-full`,
    style: blockStyle(height, maxHeight),
  };
  return (
    <div className={wrapperClassName}>
      {pre ? (
        <pre {...shared}>{children ?? text}</pre>
      ) : (
        <div {...shared}>{children ?? text}</div>
      )}
      <ResizeHandle label={label} handleProps={handleProps} />
    </div>
  );
}
