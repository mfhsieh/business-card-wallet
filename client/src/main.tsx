import { spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installBrowserShellBottomReserve } from "./browserShell";
import "./theme.css";

// 手機瀏覽器開啟 Muse 網頁版時，殼層底部導覽列疊在頁面
// 下方但主機未回報其高度（2027-01-02 使用者截圖）：
// 偵測到該情境才預留底欄高度，App 內／桌機／直接開啟
// 不受影響（見 browserShell.ts）。
installBrowserShellBottomReserve();

// ErrorBoundary（2026-12-28 code review P2：無 ErrorBoundary，
// render throw 白畫面丟佇列）：攔截渲染錯誤，顯示可讀訊息與
// 重新載入，不白畫面；已存檔名片不受影響，未完成的連拍佇列
// 照片需重新拍攝（明示，不假裝保留）。
class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          padding: "48px 24px",
          textAlign: "center",
          fontFamily:
            '"Noto Sans TC", system-ui, -apple-system, "PingFang TC", sans-serif',
        }}
      >
        <p style={{ fontSize: 20, fontWeight: 900 }}>畫面發生錯誤</p>
        <p style={{ marginTop: 12, lineHeight: 1.7 }}>
          已存檔資料不受影響，重新載入即可繼續；未存檔的連拍照片需重拍。
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            marginTop: 24,
            padding: "12px 32px",
            borderRadius: 16,
            border: "none",
            background: "var(--accent, #b4552d)",
            color: "var(--on-accent, #ffffff)",
            fontSize: 18,
            fontWeight: 900,
            cursor: "pointer",
          }}
        >
          重新載入
        </button>
      </div>
    );
  }
}

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
