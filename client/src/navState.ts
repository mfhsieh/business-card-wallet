import type { DetailTab, View } from "./cardTypes";

// Navigation state kept so leaving the space while a long
// background research is running — switching to another page/app
// and coming back, which on the phone recreates the webview —
// restores the page the user was on instead of dropping them
// back on the card list (2026-12-26 user report: 「手動按下查詢
// 後，會等很久，所以會切到別的頁面。當原本查詢結果完成時，頁面
// 好像會切回首頁？」).
//
// The reliable channel is the server copy (getNavState /
// saveNavState actions, nav_state table): the diagnostic log
// (navLog.ts) proved on 2026-12-26 that neither sessionStorage
// nor localStorage survives the phone recreating the webview
// (boot restore-read local=[missing] session=[missing],
// prevLogEntries=0), and a probe reload then proved the host
// also strips the URL hash (hash=[missing] on the next boot), so
// no client-side channel can carry the page across leaving and
// returning. Boot therefore reads the server state back (fresh
// within NAV_RESTORE_MAX_AGE_MS) and restores it; the hash
// (navStateToHash/parseNavHash, synced with replaceState) and
// storage remain instant-paint fallbacks for hosts that do
// preserve them. Only navigation is stored, never card fields.
export const NAV_STORAGE_KEY = "bce-nav-state";

// Restore window: long enough to cover a deep research (10-minute
// poll window) plus the user spending a while on other pages
// before returning, short enough that opening the space hours
// later still starts on the list.
export const NAV_RESTORE_MAX_AGE_MS = 2 * 60 * 60 * 1000;

export type SavedNavState = {
  // "edit" is never stored: an unsaved draft cannot be restored, so
  // editing a saved card restores its detail view and a new draft
  // restores the list.
  view: Exclude<View, "edit">;
  cardId: number | null;
  detailTab: DetailTab;
  detailOrderSource: "recent" | "list" | null;
  scrollY: number;
};

const DETAIL_TABS: DetailTab[] = ["info", "background", "mail", "share"];

type NavStateInput = {
  view: View;
  cardId: number | null;
  detailTab: DetailTab;
  detailOrderSource: "recent" | "list" | null;
};

// The restorable form of a live navigation state: "edit" becomes
// its card's detail (or the list for a new draft), and a detail
// view without a card becomes the list. Shared by the storage
// and hash encodings so both restore the same page.
export function normalizeNavState(
  state: NavStateInput,
  scrollY = 0,
): SavedNavState {
  const view: SavedNavState["view"] =
    state.view === "edit"
      ? state.cardId !== null
        ? "detail"
        : "list"
      : state.view === "detail" && state.cardId === null
        ? "list"
        : state.view;
  return {
    view,
    cardId: view === "detail" ? state.cardId : null,
    detailTab: state.detailTab,
    detailOrderSource: state.detailOrderSource,
    scrollY: Math.max(0, Math.round(scrollY)),
  };
}

export function serializeNavState(
  state: NavStateInput & { scrollY: number },
  savedAt: number = Date.now(),
): string {
  const saved: SavedNavState & { savedAt: number } = {
    ...normalizeNavState(state, state.scrollY),
    savedAt,
  };
  return JSON.stringify(saved);
}

// URL-hash encoding of the navigation state, e.g.
// "#v=detail&card=42&tab=background&order=list". Written with
// history.replaceState on every navigation change and read first
// at boot (see the header: storage does not survive the phone
// recreating the webview, the URL does). scrollY is deliberately
// left out — it changes on every scroll and the browser/shell
// owns scroll restoration for a URL it hands back; storage still
// carries it as a fallback. An explicit "#v=list" matters: it
// distinguishes "the user left on the list" from "no hash at
// all", so a stale storage copy cannot resurrect a detail page.
export function navStateToHash(state: NavStateInput): string {
  const saved = normalizeNavState(state);
  const params = new URLSearchParams();
  params.set("v", saved.view);
  if (saved.cardId !== null) params.set("card", String(saved.cardId));
  params.set("tab", saved.detailTab);
  if (saved.detailOrderSource !== null) {
    params.set("order", saved.detailOrderSource);
  }
  return `#${params.toString()}`;
}

export function parseNavHash(hash: string): SavedNavState | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const view = params.get("v");
  if (
    view !== "list" &&
    view !== "scan" &&
    view !== "detail" &&
    view !== "settings"
  ) {
    return null;
  }
  const cardRaw = params.get("card");
  const cardId =
    cardRaw !== null && /^\d+$/.test(cardRaw) && Number(cardRaw) > 0
      ? Number(cardRaw)
      : null;
  if (view === "detail" && cardId === null) return null;
  const tabRaw = params.get("tab");
  const detailTab = DETAIL_TABS.includes(tabRaw as DetailTab)
    ? (tabRaw as DetailTab)
    : "info";
  const orderRaw = params.get("order");
  const detailOrderSource =
    orderRaw === "recent" || orderRaw === "list" ? orderRaw : null;
  return {
    view,
    cardId: view === "detail" ? cardId : null,
    detailTab,
    detailOrderSource,
    scrollY: 0,
  };
}

// One-line summary of a URL hash for the diagnostic log: parsed
// values only (allowlisted by parseNavHash), never the raw hash.
export function summarizeNavHash(hash: string): string {
  if (!hash || hash === "#") return "missing";
  const parsed = parseNavHash(hash);
  if (!parsed) return `invalid(len=${hash.length})`;
  return (
    `view=${parsed.view} card=${parsed.cardId ?? "-"} ` +
    `tab=${parsed.detailTab} order=${parsed.detailOrderSource ?? "-"}`
  );
}

export function parseSavedNav(
  raw: string | null,
  now: number = Date.now(),
): SavedNavState | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  // Expiry: a state saved long ago is a fresh opening, not a
  // return mid-research — start on the list. A missing savedAt is
  // the pre-localStorage sessionStorage format, which by
  // construction belongs to the current session, so it is still
  // accepted for migration. A savedAt in the future (clock moved)
  // is treated as fresh rather than discarding the page.
  if (typeof record.savedAt === "number" && Number.isFinite(record.savedAt)) {
    if (now - record.savedAt > NAV_RESTORE_MAX_AGE_MS) return null;
  } else if (record.savedAt !== undefined) {
    return null;
  }
  const view = record.view;
  if (
    view !== "list" &&
    view !== "scan" &&
    view !== "detail" &&
    view !== "settings"
  ) {
    return null;
  }
  const cardId =
    typeof record.cardId === "number" &&
    Number.isInteger(record.cardId) &&
    record.cardId > 0
      ? record.cardId
      : null;
  if (view === "detail" && cardId === null) return null;
  const detailTab = DETAIL_TABS.includes(record.detailTab as DetailTab)
    ? (record.detailTab as DetailTab)
    : "info";
  const detailOrderSource =
    record.detailOrderSource === "recent" ||
    record.detailOrderSource === "list"
      ? record.detailOrderSource
      : null;
  const scrollY =
    typeof record.scrollY === "number" &&
    Number.isFinite(record.scrollY) &&
    record.scrollY > 0
      ? record.scrollY
      : 0;
  return { view, cardId, detailTab, detailOrderSource, scrollY };
}

// A background-research completion may only paint its result onto
// the screen when that same card is still the one showing (detail
// or its edit view). If the user has moved to another page or card
// while waiting, the result is already persisted server-side: the
// completion updates data/status and notifies, but must never move
// the current page or overwrite another card's fields.
export function researchAppliesToScreen(
  currentCardId: number | null,
  currentView: View,
  researchedCardId: number,
): boolean {
  return (
    currentCardId === researchedCardId &&
    (currentView === "detail" || currentView === "edit")
  );
}
