// 追蹤信署名欄位＋曾輸入值歷史清單 (2026-12-26 user「使用者
// 點至文字框時，會顯示之前曾輸入過的值。每個值旁邊有 X，可以
// 讓使用者砍掉覺得不再需要保留的項目」). The history itself is
// server-side (senderHistory.ts, cross-device); this component
// only renders the dropdown and reports focus/change/select/
// delete/blur-commit back to App, which owns the syncing.
import { useRef, type FocusEvent, type KeyboardEvent } from "react";
import { Check, X } from "lucide-react";
import type { SenderField } from "../../server/src/senderHistory";

interface SenderHistoryFieldProps {
  field: SenderField;
  id: string;
  label: string;
  ariaLabel: string;
  value: string;
  history: string[];
  open: boolean;
  // Server field limits from the draftEmail action schema
  // (actionFields), spread onto the input like the other fields.
  fieldProps: object;
  inputClass: string;
  labelClass: string;
  onChange: (value: string) => void;
  onFocus: () => void;
  onSelect: (value: string) => void;
  onDelete: (value: string) => void;
  // Focus left the whole field (input + dropdown): close the list
  // and commit the typed value into the history.
  onBlurCommit: () => void;
  // refocus=true when focus is about to return to the input
  // (Escape from inside the dropdown), so App can suppress the
  // focus handler reopening the list it just closed.
  onClose: (refocus: boolean) => void;
}

export function SenderHistoryField({
  field,
  id,
  label,
  ariaLabel,
  value,
  history,
  open,
  fieldProps,
  inputClass,
  labelClass,
  onChange,
  onFocus,
  onSelect,
  onDelete,
  onBlurCommit,
  onClose,
}: SenderHistoryFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const showHistory = open && history.length > 0;

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    // Moving focus into the dropdown (tapping a value or its ✕)
    // is not leaving the field.
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    onBlurCommit();
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      onBlurCommit();
      inputRef.current?.blur();
    } else if (event.key === "Escape" && showHistory) {
      event.preventDefault();
      onClose(false);
    } else if (event.key === "ArrowDown" && history.length > 0) {
      event.preventDefault();
      onFocus();
      // Focus the first history value once the list is rendered.
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLButtonElement>(
            `[data-sender-history-option="${field}"]`,
          )
          ?.focus();
      });
    }
  }

  function handleWrapperKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && showHistory) {
      event.preventDefault();
      onClose(true);
      inputRef.current?.focus();
    }
  }

  return (
    <div className="relative" onBlur={handleBlur} onKeyDown={handleWrapperKeyDown}>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={showHistory}
        aria-controls={`${id}-history`}
        autoComplete="off"
        {...fieldProps}
        className={inputClass}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onClick={onFocus}
        onKeyDown={handleInputKeyDown}
      />
      {showHistory && (
        <div
          id={`${id}-history`}
          role="listbox"
          aria-label={`${ariaLabel}曾輸入的值`}
          className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[0_16px_40px_rgba(35,32,22,0.22)]"
          // 2026-12-26 user「X 無法刪除」(phone): tapping a button
          // in iOS Safari does not focus it, so the input's blur
          // fires with relatedTarget=null, handleBlur reads it as
          // leaving the field, and the dropdown unmounts before
          // the tap's click is delivered — the ✕ (and value
          // select) never ran. preventDefault on pointerdown /
          // mousedown over the buttons keeps focus in the input
          // so no blur-close happens and the click still fires;
          // a scroll gesture starting on a button still cancels
          // the click, so pruning only happens on a real tap.
          // Scoped to buttons so the list scrollbar stays usable.
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest("button")) {
              event.preventDefault();
            }
          }}
          onMouseDown={(event) => {
            if ((event.target as HTMLElement).closest("button")) {
              event.preventDefault();
            }
          }}
        >
          <p className="px-4 pt-2.5 text-sm font-black tracking-[0.14em] text-[var(--dim)]">
            曾輸入的值
          </p>
          <ul className="max-h-72 overflow-y-auto py-1">
            {history.map((item) => (
              <li key={item} className="flex items-stretch">
                <button
                  type="button"
                  data-sender-history-option={field}
                  aria-label={`帶入${ariaLabel}：${item}`}
                  className="flex min-w-0 flex-1 items-center gap-2 px-4 py-3 text-left text-base text-[var(--text)] hover:bg-[var(--bg)] focus:bg-[var(--bg)]"
                  onClick={() => {
                    onSelect(item);
                    inputRef.current?.focus();
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{item}</span>
                  {item === value.trim() && (
                    <Check
                      size={18}
                      aria-hidden
                      className="shrink-0 text-[var(--accent)]"
                    />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`刪除${ariaLabel}歷史紀錄：${item}`}
                  title="刪除這個歷史紀錄"
                  className="grid w-12 shrink-0 place-items-center text-[var(--dim)] hover:text-[var(--danger)] focus:text-[var(--danger)]"
                  onClick={() => {
                    onDelete(item);
                    // Keep focus in the field so the list stays
                    // open for pruning more items.
                    inputRef.current?.focus();
                  }}
                >
                  <X size={20} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
