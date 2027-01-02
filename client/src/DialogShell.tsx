import { useEffect, useRef, type ReactNode } from "react";
import { nextTrapFocusIndex } from "./focusTrap";

// 三個底部對話框（選擇電話／刪除確認／未儲存離開確認）共用的
// 外殼（2026-12-26 使用者「統一彈窗關閉行為」）：手機貼底、
// 桌機置中，內距統一 p-5；關閉行為一律相同——點背景或按 Esc
// 都等同按取消（onCancel），絕不執行對話框的主要動作（刪除／
// 放棄修改離開只能按框內的確認鈕）。cancelDisabled 時（刪除
// 進行中，取消鈕本就停用）點背景與 Esc 同樣無效，與取消鈕
// 的停用狀態一致。
//
// 焦點陷阱（2027-01-02 code review 小項）：開啟時焦點移入
// 對話框本身（不直接落在主要動作鈕上，避免 Enter 誤觸刪除），
// Tab／Shift+Tab 只在框內循環，關閉時焦點還原到開啟前的
// 元素。aria-modal 與實際鍵盤行為因此一致。
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Dialog stack (2027-01-02 second residual review): with two
// dialogs open, only the topmost handles Esc/Tab, and
// everything outside it is inert (not just aria-modal), so
// pointer/keyboard/AT cannot reach the page or the dialog
// underneath. Inert is applied to siblings along the
// ancestor chain and restored exactly on close.
const dialogStack: symbol[] = [];

function inertOutside(root: HTMLElement): () => void {
  const touched: { el: HTMLElement; had: boolean }[] = [];
  let node: HTMLElement | null = root;
  while (node && node !== document.body) {
    const parent: HTMLElement | null = node.parentElement;
    if (!parent) break;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === node || !(sibling instanceof HTMLElement)) continue;
      touched.push({ el: sibling, had: sibling.hasAttribute("inert") });
      sibling.setAttribute("inert", "");
    }
    node = parent;
  }
  return () => {
    for (const { el, had } of touched) {
      if (!had) el.removeAttribute("inert");
    }
  };
}

export function DialogShell({
  label,
  alert = false,
  cancelDisabled = false,
  onCancel,
  children,
}: {
  label: string;
  alert?: boolean;
  cancelDisabled?: boolean;
  onCancel: () => void;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const idRef = useRef<symbol>(Symbol("dialog"));

  useEffect(() => {
    const id = idRef.current;
    dialogStack.push(id);
    const restoreInert = rootRef.current
      ? inertOutside(rootRef.current)
      : () => undefined;
    return () => {
      const at = dialogStack.indexOf(id);
      if (at >= 0) dialogStack.splice(at, 1);
      restoreInert();
    };
  }, []);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    boxRef.current?.focus();
    return () => {
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Only the topmost dialog responds.
      if (dialogStack[dialogStack.length - 1] !== idRef.current) return;
      if (e.key === "Escape") {
        if (!cancelDisabled) onCancel();
        return;
      }
      if (e.key !== "Tab" || !boxRef.current) return;
      const focusable = Array.from(
        boxRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      const currentIndex = focusable.indexOf(
        document.activeElement as HTMLElement,
      );
      const nextIndex = nextTrapFocusIndex(
        focusable.length,
        currentIndex,
        e.shiftKey,
      );
      e.preventDefault();
      if (nextIndex >= 0) focusable[nextIndex]?.focus();
      else boxRef.current.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelDisabled, onCancel]);

  return (
    <div
      ref={rootRef}
      role={alert ? "alertdialog" : "dialog"}
      aria-modal="true"
      aria-label={label}
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 px-4 pb-safe sm:items-center"
      onClick={() => {
        if (
          !cancelDisabled &&
          dialogStack[dialogStack.length - 1] === idRef.current
        ) {
          onCancel();
        }
      }}
    >
      <div
        ref={boxRef}
        tabIndex={-1}
        className="paper-card mb-6 w-full max-w-md rounded-[var(--radius)] p-5 outline-none sm:mb-0"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
