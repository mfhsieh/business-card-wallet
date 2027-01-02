// 瀏覽器殼層底欄預留偵測（client/src/browserShell.ts，
// 2027-01-02 使用者「用瀏覽器開啟，下方工具列會被擋住」，
// 同日「在瀏覽器及主畫面開啟的底部工具列位置不對？」
// 修正預留高度）：只有 iframe 嵌入＋手機瀏覽器＋主機未
// 回報底欄高度時才推估預留，App 內（WKWebView／Android
// WebView）、桌機、直接開啟、主機已回報足夠高度時皆不
// 預留；預留高度瀏覽器分頁 62px、主畫面 standalone
// 96px（實際遮擋約 52／86px 加正常下內距 10px，原一律
// 107px 把工具列推太高、標籤下方多一大段空白）。
import { describe, expect, test } from "bun:test";
import {
  BROWSER_TAB_SHELL_BOTTOM_PX,
  STANDALONE_SHELL_BOTTOM_PX,
  browserShellBottomReservePx,
  needsBrowserShellBottomReserve,
  type BrowserShellSignals,
} from "../client/src/browserShell";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 " +
  "Mobile/15E148 Safari/604.1";
const IPHONE_WKWEBVIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_WEBVIEW =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A; wv) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 " +
  "Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_FIREFOX =
  "Mozilla/5.0 (Android 15; Mobile; rv:134.0) Gecko/134.0 Firefox/134.0";

const base: BrowserShellSignals = {
  embedded: true,
  userAgent: IPHONE_SAFARI,
  coarsePointer: true,
  viewportWidth: 393,
  viewportHeight: 717,
  hostBottomPaddingPx: 34,
  standalone: false,
};

describe("browser shell bottom reserve detection", () => {
  test("reserve heights match the measured overlap plus normal padding", () => {
    expect(BROWSER_TAB_SHELL_BOTTOM_PX).toBe(62);
    expect(STANDALONE_SHELL_BOTTOM_PX).toBe(96);
  });

  test("iPhone Safari tab embedded in the web shell reserves 62px", () => {
    expect(needsBrowserShellBottomReserve(base)).toBe(true);
    expect(browserShellBottomReservePx(base)).toBe(62);
  });

  test("home-screen standalone reserves 96px (overlap includes safe area)", () => {
    expect(browserShellBottomReservePx({ ...base, standalone: true })).toBe(
      96,
    );
  });

  test("landscape phone still reserves (short edge decides)", () => {
    expect(
      needsBrowserShellBottomReserve({
        ...base,
        viewportWidth: 852,
        viewportHeight: 393,
      }),
    ).toBe(true);
  });

  test("Android Chrome embedded reserves", () => {
    expect(
      needsBrowserShellBottomReserve({ ...base, userAgent: ANDROID_CHROME }),
    ).toBe(true);
  });

  test("Android Firefox embedded reserves (no Chrome/ in its UA)", () => {
    expect(
      needsBrowserShellBottomReserve({ ...base, userAgent: ANDROID_FIREFOX }),
    ).toBe(true);
    expect(
      browserShellBottomReservePx({ ...base, userAgent: ANDROID_FIREFOX }),
    ).toBe(62);
  });

  test("Muse app webviews do not reserve", () => {
    expect(
      needsBrowserShellBottomReserve({
        ...base,
        userAgent: IPHONE_WKWEBVIEW,
      }),
    ).toBe(false);
    expect(
      needsBrowserShellBottomReserve({
        ...base,
        userAgent: ANDROID_WEBVIEW,
      }),
    ).toBe(false);
    expect(
      browserShellBottomReservePx({ ...base, userAgent: IPHONE_WKWEBVIEW }),
    ).toBe(0);
  });

  test("top-level document (direct open) does not reserve", () => {
    expect(
      needsBrowserShellBottomReserve({ ...base, embedded: false }),
    ).toBe(false);
  });

  test("desktop / tablet sizes and fine pointers do not reserve", () => {
    expect(
      needsBrowserShellBottomReserve({
        ...base,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
    ).toBe(false);
    expect(
      needsBrowserShellBottomReserve({ ...base, coarsePointer: false }),
    ).toBe(false);
  });

  test("host already reporting the tab bar height disables the estimate", () => {
    expect(
      needsBrowserShellBottomReserve({ ...base, hostBottomPaddingPx: 107 }),
    ).toBe(false);
    expect(
      browserShellBottomReservePx({
        ...base,
        standalone: true,
        hostBottomPaddingPx: 96,
      }),
    ).toBe(0);
    expect(
      needsBrowserShellBottomReserve({ ...base, hostBottomPaddingPx: 0 }),
    ).toBe(true);
  });

  test("host padding between the two reserves still tops up standalone", () => {
    // 80–95px：分頁所需 62px 已足夠、不推估；standalone
    // 所需 96px 未達，照常推估 96px（CSS 取較大者補足，
    // 不重複預留）。原一律 80px 為界時 standalone 少留。
    expect(
      needsBrowserShellBottomReserve({ ...base, hostBottomPaddingPx: 80 }),
    ).toBe(false);
    expect(
      browserShellBottomReservePx({
        ...base,
        standalone: true,
        hostBottomPaddingPx: 80,
      }),
    ).toBe(96);
    expect(
      browserShellBottomReservePx({
        ...base,
        standalone: true,
        hostBottomPaddingPx: 95,
      }),
    ).toBe(96);
    expect(
      browserShellBottomReservePx({ ...base, hostBottomPaddingPx: 61 }),
    ).toBe(62);
    expect(
      browserShellBottomReservePx({ ...base, hostBottomPaddingPx: 62 }),
    ).toBe(0);
  });
});
