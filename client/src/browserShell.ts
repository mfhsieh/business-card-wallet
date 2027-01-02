// 瀏覽器開啟時下方工具列被擋住（2027-01-02 使用者附截圖
// 「在app開啟，畫面正常，如果用瀏覽器開啟，下方工具列會被
// 擋住？」）：Muse App 內開啟時主機以 --bottom-padding 回報
// 底部列高度（或根本沒有底部列疊在頁面上），底部導覽正常；
// 但手機瀏覽器開啟 Muse 網頁版時，網頁殼層的底部導覽列
// 疊在 iframe 下方，主機只回報約 34px 的安全區，
// pb-bottom-bar 預留不足，名片夾／掃描／手動新增整列被
// 殼層底欄蓋住，只剩掃描圓鈕上緣露出。
//
// 修法：偵測「被殼層 iframe 嵌入＋手機瀏覽器」時，在 <html>
// 標記 data-browser-shell 並設定 --browser-shell-bottom，
// theme.css 的底部預留（pb-bottom-bar／toast／筆劃索引／
// pb-safe／根容器下內距）取它與主機回報值的較大者。主機
// 日後若正確回報底欄高度（達所需預留），本偵測自動停用，
// 回到主機值主導，不需再改程式。
//
// 預留高度依開啟方式分兩種（2027-01-02 使用者附截圖
// 「在瀏覽器及主畫面開啟的底部工具列位置不對？」修正：
// 原先一律預留殼層底欄的截圖總高 107px，但底欄並非整段
// 疊在 iframe 上——瀏覽器分頁時 Safari 底部工具列占去
// 安全區、主畫面 standalone 時 iframe 底緣又在螢幕底緣
// 之上，107px 把工具列推得太高，標籤下方多出一大段
// 面板空白。依兩張截圖量測標籤下方空白與 App 正常值
// 的差回推：瀏覽器分頁實際遮擋約 52px、standalone 約
// 86px（差約 34px 安全區），各加正常下內距 10px，
// 預留 62px／96px，標籤下方留白回到與 App 相同。
//
// 偵測條件缺一不可，避免誤傷正常情境：
// - embedded：直接開啟 Space 網址（頂層文件、無殼層）不預留。
// - 手機尺寸＋粗指標：桌機瀏覽器殼層無底部列（側邊導覽），
//   不預留；橫向手機以短邊判斷，仍算手機。
// - 瀏覽器 UA：Muse App 的 WKWebView／Android WebView UA
//   沒有 Safari 的 Version/…Safari/ 組合（Android WebView
//   另有 "; wv" 標記），App 內開啟維持原行為、不多留空白。
export const BROWSER_TAB_SHELL_BOTTOM_PX = 62;
export const STANDALONE_SHELL_BOTTOM_PX = 96;

// 主機回報達到「該開啟方式所需預留」視為已含殼層底欄，
// 不再套用本檔的推估值，改由主機值主導（2027-01-02
// code review 邊界修正：原一律以 80px 為界，主機回報
// 80–95px 時 standalone 仍少預留最多 16px；改依開啟
// 方式分界——分頁需 62px、standalone 需 96px，主機值
// 未達所需時照常套推估，CSS 取較大者，不重複預留）。

export type BrowserShellSignals = {
  embedded: boolean;
  userAgent: string;
  coarsePointer: boolean;
  viewportWidth: number;
  viewportHeight: number;
  hostBottomPaddingPx: number;
  // 主畫面捷徑（standalone PWA）開啟：殼層底欄遮擋含
  // 安全區，預留比瀏覽器分頁多約 34px（見檔頭量測）。
  standalone: boolean;
};

function isMobileBrowserUserAgent(userAgent: string): boolean {
  // Android WebView（App 內嵌）帶 "; wv" 標記，先排除；
  // 其餘 Android Chrome／Samsung Internet 帶 Chrome/。
  if (userAgent.includes("; wv")) return false;
  if (/CriOS\/|FxiOS\/|EdgiOS\/|OPiOS\//.test(userAgent)) return true;
  // iOS Safari：Version/ 與 Safari/ 同時出現；WKWebView
  // 預設 UA 兩者皆無（只有 Mobile/…）。
  if (/Version\/[\d.]+/.test(userAgent) && /Safari\//.test(userAgent)) {
    return true;
  }
  // Android Firefox（2027-01-02 code review 邊界修正：
  // 原只認 Chrome/，Firefox 開啟網頁版時底欄同樣疊壓卻
  // 未預留）：UA 為 Android＋Mobile＋Firefox/，無 Chrome/。
  if (/Android/.test(userAgent) && /Firefox\//.test(userAgent)) return true;
  return /Android/.test(userAgent) && /Chrome\//.test(userAgent);
}

export function needsBrowserShellBottomReserve(
  signals: BrowserShellSignals,
): boolean {
  if (!signals.embedded) return false;
  if (!signals.coarsePointer) return false;
  // 手機短邊（含橫向）不超過 600px；平板／桌機殼層不以
  // 底部列疊壓，不推估預留。
  if (Math.min(signals.viewportWidth, signals.viewportHeight) > 600) {
    return false;
  }
  const neededPx = signals.standalone
    ? STANDALONE_SHELL_BOTTOM_PX
    : BROWSER_TAB_SHELL_BOTTOM_PX;
  if (signals.hostBottomPaddingPx >= neededPx) {
    return false;
  }
  return isMobileBrowserUserAgent(signals.userAgent);
}

/** 應預留的殼層底欄高度（px）；不需預留時為 0。
 * standalone（主畫面）遮擋含安全區，預留較多。 */
export function browserShellBottomReservePx(
  signals: BrowserShellSignals,
): number {
  if (!needsBrowserShellBottomReserve(signals)) return 0;
  return signals.standalone
    ? STANDALONE_SHELL_BOTTOM_PX
    : BROWSER_TAB_SHELL_BOTTOM_PX;
}

/** 啟動時偵測一次並標記 <html>；視窗尺寸變化（旋轉／
 * 瀏覽器工具列收合改變高度）時重測，標記與推估值同步
 * 開關。回傳是否已套用預留（供測試與診斷）。 */
export function installBrowserShellBottomReserve(): boolean {
  const apply = (): boolean => {
    const hostBottomPaddingPx = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--bottom-padding",
      ),
    );
    const reservePx = browserShellBottomReservePx({
      embedded: window.parent !== window,
      userAgent: navigator.userAgent,
      coarsePointer: window.matchMedia("(pointer: coarse)").matches,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      hostBottomPaddingPx: Number.isFinite(hostBottomPaddingPx)
        ? hostBottomPaddingPx
        : 0,
      // iOS 主畫面捷徑另有 navigator.standalone，舊版
      // Safari 的 display-mode 媒體查詢不一定回報。
      standalone:
        window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as { standalone?: boolean }).standalone === true,
    });
    if (reservePx > 0) {
      document.documentElement.dataset.browserShell = "1";
      document.documentElement.style.setProperty(
        "--browser-shell-bottom",
        `${reservePx}px`,
      );
    } else {
      delete document.documentElement.dataset.browserShell;
      document.documentElement.style.removeProperty(
        "--browser-shell-bottom",
      );
    }
    return reservePx > 0;
  };
  const applied = apply();
  // 主機變數若在文件載入後才注入，load 時再測一次，
  // 免得推估值與主機回報同時生效而留白過多（CSS 取
  // 較大者本已防重複，load 重測是讓標記及時撤下）。
  if (document.readyState !== "complete") {
    window.addEventListener("load", apply, { once: true });
  }
  window.addEventListener("resize", apply);
  window.addEventListener("orientationchange", apply);
  return applied;
}
