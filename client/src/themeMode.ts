// 日夜模式與 localStorage 小工具（原 App.tsx 拆分，行為不變）。
export function loadLocal(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

// Day/night toggle: "system" follows prefers-color-scheme (the CSS
// media query in theme.css); "light"/"dark" are explicit choices that
// override it via data-theme on <html>. The choice is remembered in
// localStorage. Applying it in the state initializer (before first
// paint) keeps opening flash-free.
export type ThemeMode = "system" | "light" | "dark";

export const THEME_LABEL: Record<ThemeMode, string> = {
  system: "跟隨系統",
  light: "淺色",
  dark: "深色",
};

export function applyThemeMode(mode: ThemeMode) {
  if (mode === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = mode;
  }
}

export function loadThemeMode(): ThemeMode {
  const saved = loadLocal("bce-theme", "system");
  const mode: ThemeMode =
    saved === "light" || saved === "dark" ? saved : "system";
  applyThemeMode(mode);
  return mode;
}

