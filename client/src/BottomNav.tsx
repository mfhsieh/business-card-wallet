// 底部主要導覽列（原 App.tsx 內聯，2027-01-02 code review
// 殘餘項漸進拆分）：三大功能（名片夾／掃描／手動新增）
// 圖示列的呈現；切換邏輯（未儲存確認、回頂部、診斷紀錄）
// 留在 App，以 callback 傳入。下內距 pb-bottom-bar 含
// 主機分頁列／瀏覽器殼層底欄預留（見 theme.css 與
// browserShell.ts，2027-01-02 瀏覽器開啟工具列被擋修正）。
import { Camera, ContactRound, PenLine } from "lucide-react";
import type { View } from "./cardTypes";

export function BottomNav({
  view,
  total,
  scanQueueCount,
  onList,
  onScan,
  onManual,
}: {
  view: View;
  total: number;
  scanQueueCount: number;
  onList: () => void;
  onScan: () => void;
  onManual: () => void;
}) {
  return (
    <nav
      aria-label="主要導覽"
      className="border-t border-[var(--panel-accent)]/30 bg-[var(--panel-bg)] pb-bottom-bar shadow-[0_-6px_24px_rgba(35,32,22,0.14)]"
    >
      <div className="mx-auto grid max-w-xl grid-cols-3 items-end px-4">
        <button
          type="button"
          aria-current={view === "list" ? "page" : undefined}
          onClick={onList}
          className={`flex flex-col items-center gap-0.5 py-2.5 text-sm font-black ${view === "list" ? "text-[var(--panel-accent)]" : "text-[var(--panel-dim)]"}`}
        >
          <ContactRound size={26} />
          名片夾{total ? ` ${total}` : ""}
        </button>
        <button
          type="button"
          aria-current={view === "scan" ? "page" : undefined}
          aria-label={
            scanQueueCount > 0
              ? `掃描名片，佇列處理中 ${scanQueueCount} 張`
              : "掃描名片"
          }
          onClick={onScan}
          className={`flex flex-col items-center gap-0.5 py-1.5 text-sm font-black ${view === "scan" ? "text-[var(--panel-accent)]" : "text-[var(--panel-dim)]"}`}
        >
          {/* 掃描鈕依使用中狀態變色（2026-12-27 使用者
              「掃描鈕依使用中狀態變色」）：使用中才填滿
              --panel-accent（兩模式皆與 --accent 同值，
              淺色銅、深色鮭橘銅）＋標籤同色；不在使用中
              時圓鈕改面板底，相機圖示、圓框與標籤皆與
              未選中的手動新增同為 --panel-dim（同日
              使用者「掃瞄 icon 在沒切換到該頁時，維持
              與手動新增同顏色」），只以凸起圓鈕突出，
              不與使用中的功能同等醒目。 */}
          <span
            className={`relative flex h-14 w-14 -translate-y-3 items-center justify-center rounded-full ring-4 ring-[var(--bg)] ${
              view === "scan"
                ? "bg-[var(--panel-accent)] text-[var(--on-panel-accent)] shadow-[0_10px_24px_color-mix(in_srgb,var(--panel-accent)_45%,transparent)]"
                : "border-2 border-[var(--panel-dim)]/50 bg-[var(--panel-bg)] text-[var(--panel-dim)] shadow-[0_6px_16px_rgba(35,32,22,0.18)]"
            }`}
          >
            <Camera size={28} />
            {scanQueueCount > 0 && (
              <span className="tnum absolute -right-1.5 -top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-[var(--danger)] px-1 text-xs font-black text-[var(--on-danger)]">
                {scanQueueCount}
              </span>
            )}
          </span>
          <span className="-mt-2">掃描</span>
        </button>
        <button
          type="button"
          aria-current={view === "edit" ? "page" : undefined}
          onClick={onManual}
          className={`flex flex-col items-center gap-0.5 py-2.5 text-sm font-black ${view === "edit" ? "text-[var(--panel-accent)]" : "text-[var(--panel-dim)]"}`}
        >
          <PenLine size={26} />
          手動新增
        </button>
      </div>
    </nav>
  );
}
