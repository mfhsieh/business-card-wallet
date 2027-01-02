// Navigation diagnostic log (2026-12-26 user「同樣問題還是產生，
// 請埋下 log，來理解問題在那」): the page still jumps back to the
// card list after a background research the user waited on from
// another page, despite the localStorage nav restore in
// navState.ts. This records the event sequence around that jump —
// boot/restore reads, nav writes, view/card/tab changes, research
// start/poll/complete, visibility/pagehide/pageshow — in a
// localStorage ring buffer the user can view/copy from 設定 →
// 診斷紀錄 after reproducing it, so the next fix is based on what
// actually happened on the phone instead of another guess.
//
// Entries carry only navigation/research state (view, card id,
// tab, timestamps, storage summaries). Never card content: no
// names, fields, background text, or notices. Callers pass
// preformatted key=value details built from ids and enums only;
// createNavLogEntry also flattens whitespace and caps the length
// so a stray multi-line value can never bloat the buffer.
//
// Recording is OFF by default (2026-12-26 user「診斷紀錄預設
// 關閉，設定頁開關開啟後才開始記錄（關閉不記錄）」): the switch
// lives server-side (nav_state.diag_log_enabled) because client
// storage does not survive the phone host, and the client applies
// it via setNavLogEnabled once read back. Until that answer
// arrives the gate is "unknown" and entries are held in a small
// in-memory buffer only — flushed into the log if the switch is
// on (so boot/restore events are not lost), discarded if off
// (nothing is recorded). Turning it off stops recording at once;
// existing entries stay until the user clears them.
//
// Every entry is stamped with a per-page-load boot id: a jump
// caused by the webview being recreated shows a new boot id (and
// what restore-read found in storage), while a jump inside one
// page load keeps the same boot id and shows the nav-change with
// the events right before it. If localStorage itself does not
// survive leaving/returning, the returned page's log starts over
// with just its own boot entry and prevLogEntries=0 — that, too,
// is the answer.

export const NAV_LOG_KEY = "bce-nav-log";
export const NAV_LOG_MAX_ENTRIES = 300;

export type NavLogEntry = {
  // Epoch ms.
  t: number;
  // Per-page-load id (see above).
  b: string;
  // Event name, e.g. "boot", "nav-change", "research-poll".
  ev: string;
  // Preformatted key=value detail (ids/enums only, no card data).
  d: string;
};

function makeBootId(): string {
  return Math.random().toString(36).slice(2, 8).padStart(6, "0");
}

export const NAV_LOG_BOOT_ID = makeBootId();

export function createNavLogEntry(
  ev: string,
  detail = "",
  now: number = Date.now(),
  bootId: string = NAV_LOG_BOOT_ID,
): NavLogEntry {
  return {
    t: now,
    b: bootId,
    ev: ev.replace(/\s+/g, "-").slice(0, 48),
    d: detail.replace(/\s+/g, " ").trim().slice(0, 320),
  };
}

export function parseNavLog(raw: string | null): NavLogEntry[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const entries: NavLogEntry[] = [];
  for (const item of data) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.t !== "number" ||
      !Number.isFinite(record.t) ||
      typeof record.ev !== "string" ||
      !record.ev
    ) {
      continue;
    }
    entries.push({
      t: record.t,
      b: typeof record.b === "string" ? record.b.slice(0, 16) : "?",
      ev: record.ev.slice(0, 48),
      d: typeof record.d === "string" ? record.d.slice(0, 320) : "",
    });
  }
  return entries.slice(-NAV_LOG_MAX_ENTRIES);
}

export function appendNavLog(
  entries: NavLogEntry[],
  entry: NavLogEntry,
  max: number = NAV_LOG_MAX_ENTRIES,
): NavLogEntry[] {
  return [...entries, entry].slice(-max);
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

// Local time (the phone's timezone) with milliseconds, so events
// around a jump can be ordered and matched against what the user
// saw happen.
export function formatNavLogTime(t: number): string {
  const date = new Date(t);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}`
  );
}

export function formatNavLog(entries: NavLogEntry[]): string {
  return entries
    .map(
      (entry) =>
        `${formatNavLogTime(entry.t)} boot=${entry.b} ${entry.ev}` +
        (entry.d ? ` ${entry.d}` : ""),
    )
    .join("\n");
}

const KNOWN_VIEWS = ["list", "scan", "edit", "detail", "settings"];
const KNOWN_TABS = ["info", "background", "mail", "share"];

// One-line summary of a stored nav-state value (see navState.ts)
// for restore-read / nav-write / storage-event entries: enough to
// tell missing vs expired vs wrong-page apart, with values
// allowlisted so nothing unexpected from storage is echoed.
export function summarizeSavedNavRaw(
  raw: string | null,
  now: number = Date.now(),
): string {
  if (raw === null) return "missing";
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return `unparsable(len=${raw.length})`;
  }
  if (typeof data !== "object" || data === null) {
    return `invalid(len=${raw.length})`;
  }
  const record = data as Record<string, unknown>;
  const view =
    typeof record.view === "string" && KNOWN_VIEWS.includes(record.view)
      ? record.view
      : "?";
  const cardId =
    typeof record.cardId === "number" && Number.isInteger(record.cardId)
      ? record.cardId
      : "-";
  const tab =
    typeof record.detailTab === "string" &&
    KNOWN_TABS.includes(record.detailTab)
      ? record.detailTab
      : "?";
  const order =
    record.detailOrderSource === "recent" ||
    record.detailOrderSource === "list"
      ? record.detailOrderSource
      : "-";
  const scroll =
    typeof record.scrollY === "number" && Number.isFinite(record.scrollY)
      ? Math.round(record.scrollY)
      : "?";
  let saved: string;
  if (typeof record.savedAt === "number" && Number.isFinite(record.savedAt)) {
    const ageSec = Math.round((now - record.savedAt) / 1000);
    saved = ageSec >= 0 ? `savedAge=${ageSec}s` : `savedInFuture=${-ageSec}s`;
  } else if (record.savedAt === undefined) {
    saved = "noSavedAt";
  } else {
    saved = "savedAtInvalid";
  }
  return `view=${view} card=${cardId} tab=${tab} order=${order} scroll=${scroll} ${saved}`;
}

// In-memory mirror: if localStorage writes start failing (quota,
// private mode), this session's entries still show in 設定 instead
// of the log silently going empty exactly when it is needed.
let memoryEntries: NavLogEntry[] = [];

function readStoredNavLog(): NavLogEntry[] | null {
  try {
    return parseNavLog(localStorage.getItem(NAV_LOG_KEY));
  } catch {
    return null;
  }
}

export function readNavLog(): NavLogEntry[] {
  const stored = readStoredNavLog();
  if (stored === null) return memoryEntries;
  // A failed write leaves memory ahead of storage; prefer whichever
  // ends later so no entries from this session are hidden.
  const storedLast = stored[stored.length - 1]?.t ?? 0;
  const memoryLast = memoryEntries[memoryEntries.length - 1]?.t ?? 0;
  return memoryLast > storedLast ? memoryEntries : stored;
}

export type NavLogGate = "unknown" | "on" | "off";

let gate: NavLogGate = "unknown";
let pendingEntries: NavLogEntry[] = [];
const NAV_LOG_PENDING_MAX = 100;

export function navLogGate(): NavLogGate {
  return gate;
}

function writeNavLog(entries: NavLogEntry[]): void {
  memoryEntries = entries;
  try {
    localStorage.setItem(NAV_LOG_KEY, JSON.stringify(entries));
  } catch {
    // Kept in memoryEntries; readNavLog still surfaces them.
  }
}

// Apply the server-persisted switch (or a settings toggle).
// Turning on flushes the boot buffer held while the answer was
// unknown; turning off discards it and records nothing further.
export function setNavLogEnabled(enabled: boolean): void {
  gate = enabled ? "on" : "off";
  if (!enabled) {
    pendingEntries = [];
    return;
  }
  if (pendingEntries.length > 0) {
    const buffered = pendingEntries;
    pendingEntries = [];
    let next = readNavLog();
    for (const entry of buffered) next = appendNavLog(next, entry);
    writeNavLog(next);
  }
}

// Back to the unconfirmed state, as on a fresh page load before
// the server switch is read back. Exported for tests.
export function resetNavLogGate(): void {
  gate = "unknown";
  pendingEntries = [];
}

export function logNav(ev: string, detail = ""): void {
  if (gate === "off") return;
  const entry = createNavLogEntry(ev, detail);
  if (gate === "unknown") {
    pendingEntries = [...pendingEntries, entry].slice(-NAV_LOG_PENDING_MAX);
    return;
  }
  writeNavLog(appendNavLog(readNavLog(), entry));
}

export function clearNavLog(): void {
  memoryEntries = [];
  try {
    localStorage.removeItem(NAV_LOG_KEY);
  } catch {
    // Nothing else to clear; the in-memory copy is already gone.
  }
}
