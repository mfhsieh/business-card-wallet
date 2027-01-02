// Copying text to the clipboard (2026-12-26 user report
// 「複製 vcf 文字失敗？」): navigator.clipboard.writeText rejects
// in some webviews / iframe permission setups even from a tap, so
// a failed (or missing) Clipboard API falls back to the legacy
// hidden-textarea + execCommand("copy") route, which still works
// in those containers. Only when both fail does the caller ask
// the user to copy manually. Every copy in the app （複製 .VCF、
// 診斷紀錄、欄位複製、追蹤信） goes through here.

export type ClipboardDeps = {
  /** Clipboard API write; undefined when unavailable. */
  writeText?: (text: string) => Promise<void>;
  /** Legacy fallback; returns whether the copy succeeded. */
  execCopy?: (text: string) => boolean;
};

function legacyExecCopy(text: string): boolean {
  const previouslyFocused =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  // Off-screen but selectable: display:none / visibility:hidden
  // cannot be selected, so keep it rendered at 1×1, transparent.
  // 16px font stops iOS zooming the page when it takes focus.
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.width = "1px";
  textarea.style.height = "1px";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  textarea.style.fontSize = "16px";
  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    // iOS Safari ignores select() alone on some versions; the
    // explicit range is what makes the selection (and copy) work.
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    previouslyFocused?.focus({ preventScroll: true });
  }
}

export async function copyTextToClipboard(
  text: string,
  deps: ClipboardDeps = {
    writeText:
      typeof navigator !== "undefined" && navigator.clipboard?.writeText
        ? (t) => navigator.clipboard.writeText(t)
        : undefined,
    execCopy: legacyExecCopy,
  },
): Promise<boolean> {
  if (deps.writeText) {
    try {
      await deps.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy route below.
    }
  }
  try {
    return deps.execCopy?.(text) ?? false;
  } catch {
    return false;
  }
}
