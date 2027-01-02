// 標籤篩選捲動列箭頭判定與點選捲動（原 App.tsx，2027-01-02 code review 漸進拆分抽出）。
// 標籤篩選捲動列的左右箭頭只給滑鼠裝置（2027-01-01
// 使用者「在手機上可以滑動，不用箭頭」）：hover＋精細指標
// 視為桌機、保留箭頭；手機／觸控平板靠滑動，箭頭不渲染、
// 不佔位，捲動區用滿寬度。以指標而非視窗寬度判定，手機
// 橫向（寬度超過 md）也不會冒出箭頭，窄視窗桌機仍保留；
// theme.css .tag-scroll-row 的捲軸顯示用同一判定。
export const TAG_ARROWS_MEDIA = "(hover: hover) and (pointer: fine)";

// 標籤篩選列點選半露標籤時，只捲標籤列本身讓它完整可見
// （2026-12-31 橫向捲動一行）：不用 scrollIntoView——它會
// 連同頁面一起橫捲，整個版面被帶偏；手算位移只動父層列。
// 桌機從最左端點選右緣半露標籤時，捲動會讓左箭頭出現、
// 捲動區從左側變窄 38px（箭頭 32＋間隔 6，隱藏時不佔
// 位），內容整體右移同樣距離，捲動量須預先補上，標籤才
// 真的完整露出而不是又被右緣裁掉（2027-01-01 箭頭佈局
// 修正）；手機無箭頭、捲動區寬度不變，不補償。
// rect 是 zoom 後的視覺座標、scrollBy 是版面座標，位移
// 先除以 zoom 比率（rect 寬／clientWidth）換算。
export function scrollChipIntoRow(chip: HTMLElement) {
  const row = chip.parentElement;
  if (!row) return;
  const rowRect = row.getBoundingClientRect();
  const chipRect = chip.getBoundingClientRect();
  const zoom = row.clientWidth > 0 ? rowRect.width / row.clientWidth : 1;
  if (chipRect.left < rowRect.left) {
    row.scrollBy({
      left: (chipRect.left - rowRect.left - 4) / zoom,
      behavior: "smooth",
    });
  } else if (chipRect.right > rowRect.right) {
    const arrowGain =
      row.scrollLeft <= 4 && window.matchMedia(TAG_ARROWS_MEDIA).matches
        ? 38
        : 0;
    row.scrollBy({
      left: (chipRect.right - rowRect.right + 4) / zoom + arrowGain,
      behavior: "smooth",
    });
  }
}
