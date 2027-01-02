// 對話框焦點陷阱的純邏輯（DialogShell 使用）：Tab／Shift+Tab
// 在框內可聚焦元素間循環，不讓鍵盤焦點落到背景頁面
// （2027-01-02 code review 小項：aria-modal 已宣告但無 focus
// trap，鍵盤使用者 Tab 會走到被遮住的背景控制項）。
// currentIndex 為 -1（焦點不在框內任何元素上）時，Tab 回到
// 第一個、Shift+Tab 回到最後一個；count 為 0 回 -1（無可
// 聚焦元素，呼叫端聚焦對話框本身）。
export function nextTrapFocusIndex(
  count: number,
  currentIndex: number,
  shiftKey: boolean,
): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  return shiftKey
    ? (currentIndex - 1 + count) % count
    : (currentIndex + 1) % count;
}
