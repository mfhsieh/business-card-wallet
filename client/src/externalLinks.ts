// 外部協定連結（mailto:／tel:／sms:）的開啟方式（2026-12-26
// 使用者回報「在桌機上，Email mailto 沒有喚出我的 email
// client？xdg-open 有作用」＋同日 iPhone 實測「簡訊可以，但
// 撥打不行」）。
//
// 桌機版跑在 Muse 外殼的 sandboxed iframe 裡。無 target 的
// mailto: 連結是「目前 frame 導覽到自訂協定」，沙盒在沒有
// allow-top-navigation（或 Firefox/Safari 的
// allow-top-navigation-to-custom-protocols；Chromium 未實作該
// token）時會直接丟棄這次導覽——點擊毫無反應，郵件程式不會
// 被喚出。xdg-open 正常證明系統端的 mailto 處理器沒問題，
// 被擋的是 frame 內的導覽。
//
// 地圖／網站連結一直用 target="_blank"，走 allow-popups 的
// 彈出路徑，在桌機正常開啟；mailto 改走同一條路徑即可喚出
// 郵件程式。作法：桌機點擊時以 window.open(href, "_blank")
// 開啟（連結本身也帶 target="_blank"，中鍵／右鍵開新分頁
// 同樣有效），window.open 被擋（回傳 null，例如彈出視窗被
// 封鎖）時退回一般導覽 location.href，至少在非沙盒環境
// （直接開啟頁面）仍能喚出。手機／觸控裝置維持原本的無
// target 連結：App webview 直接把 mailto 交給系統處理，
// target="_blank" 反而可能被 webview 忽略。

import { logNav } from "./navLog";

export interface MailtoOpenDeps {
  openWindow?: (url: string) => { opener: unknown } | null;
  navigate?: (url: string) => void;
}

// 開啟 mailto 連結（桌機路徑）。回傳實際走的路徑供測試與
// 診斷："popup" = window.open 成功、"navigate" = 退回導覽。
export function openMailto(
  href: string,
  deps: MailtoOpenDeps = {},
): "popup" | "navigate" {
  const openWindow =
    deps.openWindow ?? ((url: string) => window.open(url, "_blank"));
  const navigate =
    deps.navigate ??
    ((url: string) => {
      window.location.href = url;
    });
  let popup: { opener: unknown } | null = null;
  try {
    popup = openWindow(href);
  } catch {
    popup = null;
  }
  if (!popup) {
    navigate(href);
    return "navigate";
  }
  // 切斷 opener 參照（等同 rel="noopener"）：window.open 帶
  // noopener 時部分瀏覽器一律回傳 null，會誤判成被擋而退回
  // 導覽，所以開窗不帶 noopener、成功後再清掉。
  try {
    popup.opener = null;
  } catch {
    // 跨來源視窗可能拒絕寫入，忽略即可。
  }
  return "popup";
}

// 桌機 mailto 連結的點擊處理：攔下一般左鍵點擊改走
// openMailto；修飾鍵／中鍵交給瀏覽器（連結的 target="_blank"
// 會開新分頁），手機（desktop=false）完全不攔。
export function handleMailtoClick(
  event: {
    button: number;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    preventDefault: () => void;
  },
  href: string,
  desktop: boolean,
  deps: MailtoOpenDeps = {},
): boolean {
  if (!desktop) return false;
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  event.preventDefault();
  openMailto(href, deps);
  return true;
}

// 撥打／簡訊走原生連結，絕不攔截（2026-12-26 使用者 iPhone
// 兩度實測「簡訊可以，但撥打不行」）：
//
// 第一版 iOS 用 telprompt:（只跳致電確認、免系統的致電／
// 發訊息選單），一般連結導覽被 Muse App 的 WKWebView 容器
// 丟棄——容器 delegate 只把 tel:／sms:／mailto: 白名單協定
// 交給系統，telprompt: 不在名單內。sms: 同樣寫法正常，
// 證明原生連結這條路是通的。
//
// 第二版改攔截點擊（preventDefault）後以
// window.open(telprompt:, "_top") 試觸發、無反應再以
// location.href = tel: 退回，iPhone 實測仍毫無反應：
// preventDefault 先把唯一實測可行的原生 link-activated
// 導覽取消掉，之後兩條程式化路徑（window.open 的 top
// 導覽、700ms 後脫離使用者手勢的 location 指派）都被容器
// 擋下——容器只放行使用者點連結觸發的白名單協定導覽。
//
// 所以撥打回到與簡訊完全相同的原生 tel: 連結：不攔截、
// 不 preventDefault、不 window.open、無退回計時。代價是
// iOS 會再跳系統的致電／發訊息選單（選號清單之後多一層），
// 那是 tel: 的系統行為；telprompt: 不被容器放行時無法
// 移除，撥得通優先。
//
// 診斷（使用者同日問「需要我啟用 log 機制嗎？」）：點擊全程
// 寫入既有診斷紀錄（navLog，設定頁開關開啟才記錄）——
// handler 進入、scheme、原生路徑確認（open=skipped
// fallback=none 明示沒有走程式化路徑）、以及點擊後 15 秒內
// 的 blur／pagehide／hidden／focus（系統選單／通話接管的
// 跡象）與觀察結束摘要。只記 scheme 與來源，不記號碼。
// 簡訊點擊同樣記錄，作為可正常運作的對照組。
export interface ProtocolClickDeps {
  log?: (ev: string, detail: string) => void;
  // 點擊後監聽系統接管跡象；cb(kind) kind 為
  // blur／pagehide／hidden／focus。回傳解除監聽函式。
  onInterrupt?: (cb: (kind: string) => void) => () => void;
  schedule?: (fn: () => void, ms: number) => () => void;
  now?: () => number;
}

export const PROTOCOL_WATCH_MS = 15000;

const KNOWN_SCHEMES = ["tel", "sms", "mailto"];

// 只取 scheme 進 log，號碼／地址永不記錄。
export function protocolScheme(href: string): string {
  const scheme = href.split(":", 1)[0]?.toLowerCase() ?? "";
  return KNOWN_SCHEMES.includes(scheme) ? scheme : "?";
}

// 同一時間只觀察最近一次點擊：新點擊取代舊觀察（舊的直接
// 解除、不寫結束摘要，避免兩組事件混在一起）。
let stopCurrentWatch: (() => void) | null = null;

// 原生協定連結（tel:／sms:）的點擊記錄：只記錄、不攔截，
// 回傳 false 表示瀏覽器照常以原生連結導覽。source 為點擊
// 位置（list／detail／picker），供 log 分辨入口。
export function logNativeProtocolClick(
  href: string,
  source: string,
  deps: ProtocolClickDeps = {},
): boolean {
  const log = deps.log ?? logNav;
  const now = deps.now ?? Date.now;
  const scheme = protocolScheme(href);
  const startedAt = now();
  log(
    "protocol-click",
    `src=${source} scheme=${scheme} native=1 open=skipped fallback=none ext=${href.includes(",,") ? 1 : 0}`,
  );

  stopCurrentWatch?.();
  const seen = new Set<string>();
  const onInterrupt =
    deps.onInterrupt ??
    ((cb: (kind: string) => void) => {
      const onVisibility = () => {
        if (document.visibilityState === "hidden") cb("hidden");
      };
      const onBlur = () => cb("blur");
      const onFocus = () => cb("focus");
      const onPageHide = () => cb("pagehide");
      window.addEventListener("blur", onBlur);
      window.addEventListener("focus", onFocus);
      window.addEventListener("pagehide", onPageHide);
      document.addEventListener("visibilitychange", onVisibility);
      return () => {
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("pagehide", onPageHide);
        document.removeEventListener("visibilitychange", onVisibility);
      };
    });
  const schedule =
    deps.schedule ??
    ((fn: () => void, ms: number) => {
      const id = window.setTimeout(fn, ms);
      return () => window.clearTimeout(id);
    });

  let stopListening: () => void = () => undefined;
  let cancelTimer: () => void = () => undefined;
  const stop = () => {
    cancelTimer();
    stopListening();
    if (stopCurrentWatch === stop) stopCurrentWatch = null;
  };
  stopListening = onInterrupt((kind) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    log(
      "protocol-interrupt",
      `src=${source} scheme=${scheme} kind=${kind} dt=${now() - startedAt}ms`,
    );
  });
  cancelTimer = schedule(() => {
    log(
      "protocol-watch-end",
      `src=${source} scheme=${scheme} seen=${seen.size ? [...seen].join(",") : "none"}`,
    );
    stop();
  }, PROTOCOL_WATCH_MS);
  stopCurrentWatch = stop;
  return false;
}

// ---- href 組裝安全（2026-12-27 第二次 code review P2
// prompt/href 注入）：名片欄位是外來資料（掃描辨識／匯入），
// 直接拼進 href 時，Email 裡的 ?subject=、網站欄位的
// javascript: 或空白／控制字元都可能改變連結語意。以下
// helper 驗證不過一律回 ""，呼叫端顯示停用狀態、不產生
// 連結。tel:/sms: 的號碼清理在 deriveForm.ts telHref。

const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/;

// mailto: 只接受單一、形狀合理的 Email（無空白、?#&;,<> 等
// 會改變 mailto 語意的字元）；主旨／內文一律 encodeURIComponent。
export function mailtoHref(
  email: string,
  subject?: string,
  body?: string,
): string {
  const address = email.trim();
  if (
    !address ||
    CONTROL_OR_SPACE.test(address) ||
    /[?#&;,<>"'()[\]\\]/.test(address)
  ) {
    return "";
  }
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1) return "";
  const domain = address.slice(at + 1);
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) {
    return "";
  }
  const params: string[] = [];
  if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
  if (body) params.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${address}${params.length ? `?${params.join("&")}` : ""}`;
}

// 網站連結：只允許 http/https；無 scheme 時補 https://。
// javascript:/data:/file: 等一律拒絕，空白／控制字元拒絕，
// 含帳密的 URL（user:pass@host，釣魚常用）拒絕。
export function webHref(value: string): string {
  const raw = value.trim();
  if (!raw || CONTROL_OR_SPACE.test(raw)) return "";
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)
    ? raw
    : raw.startsWith("//")
      ? `https:${raw}`
      : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (!url.hostname || url.username || url.password) return "";
  return url.href;
}

// 背景來源連結：只允許 https（與伺服器 fitBackground 同規則，
// 用戶端再擋一次，舊資料／手改資料也不產生危險連結）。
export function httpsHref(value: string): string {
  const href = webHref(value);
  return href.startsWith("https://") ? href : "";
}
