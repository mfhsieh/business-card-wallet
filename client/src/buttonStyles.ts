// 按鈕慣例（2026-12-27 使用者「主要 btn 一律在左」，盤點後
// 統一）：橫排時主要動作永遠在左、次要／取消在右。主要＝銅色
// 填滿（primaryBtn），次要只有一種描邊紙面（secondaryBtn），
// 危險動作紅色填滿（dangerBtn）同樣靠左，取消一律 secondaryBtn
// 靠右。Lg 是編輯頁底部儲存／取消的大尺寸變體，配色與一般版
// 完全相同。特例僅兩處保留語意色、幾何對齊同一套尺寸：選電話
// 的簡訊（accent-soft 柔色＋深銅字，撥打為 primaryBtn 在左）、
// 檔案儲存卡（面板上的分享在左——--panel-accent，兩模式皆
// 與 --accent 同值：淺色銅、深色鮭橘銅——面板色下載／關閉
// 在右）。主要鈕投影以
// color-mix 跟隨 --accent，不再寫死銅色 rgba（深色投影才不會
// 停留在淺色銅）。分類 chips
// 未選中統一為描邊紙面＋dim 字（chipClass），列表篩選與編輯頁
// 分類共用，不再一邊 paper-card 投影、一邊透明底。
export const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-6 py-3 text-base font-black text-[var(--on-accent)] shadow-[0_6px_16px_color-mix(in_srgb,var(--accent)_30%,transparent)] disabled:opacity-50";
export const secondaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 text-base font-bold text-[var(--text)] disabled:opacity-50";
export const dangerBtn =
  "inline-flex items-center justify-center gap-2 rounded-2xl bg-[var(--danger)] px-5 py-3 text-base font-black text-[var(--on-danger)] disabled:opacity-50";
export const primaryBtnLg =
  "inline-flex items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-6 py-3.5 text-lg font-black text-[var(--on-accent)] shadow-[0_8px_20px_color-mix(in_srgb,var(--accent)_32%,transparent)] disabled:opacity-50";
export const secondaryBtnLg =
  "inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-6 py-3.5 text-lg font-black text-[var(--text)] disabled:opacity-50";
export const chipClass = (selected: boolean) =>
  `rounded-t-2xl rounded-b-lg border px-4 py-2.5 text-base font-black ${
    selected
      ? "border-[var(--selected-bg)] bg-[var(--selected-bg)] text-[var(--selected-text)]"
      : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
  }`;
