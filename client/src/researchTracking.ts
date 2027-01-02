// Tracking for background-research queries (2026-12-26 user:
// 「使用者可能同時觸發多個查詢的動作，點完一個查詢後，不想等待，
// 就到下一個頁面，一樣按了查詢，再到下一個頁面。應該要能處理
// 這樣的狀況」). Every in-flight query is tracked independently,
// keyed by card id: starting, finishing, failing or timing out one
// card's research never overwrites or cancels another's, the same
// card is deduped, and a page rebuild resumes tracking all of them
// (the server persists each card's status: "searching" for the
// inline quick search, "pending" for the deep-research task).
// Pure helpers so the merge rules are unit-tested
// (tests/researchTracking.test.ts); App.tsx owns the state, the
// poll timer and the toasts.

export interface ResearchEntry {
  id: number;
  // Person/company label captured when the research started, so the
  // completion toast can name whose work finished even after the
  // user has moved to another page/card.
  label: string;
  baseline: string;
  startedAt: number;
  // "failed" = spawn failed or the window elapsed with no
  // write-back; kept on screen (button re-enabled) so the outcome
  // is visible instead of silently reverting to the old 查無 text.
  // "kept" = the query completed but found no person data, so the
  // existing substantive background was kept (server status
  // "kept") — shown as 查無新資料、已保留原背景， not an error
  // (2026-12-26 兩張名片 re-queries read as 錯誤 when this
  // outcome shared the failed marker).
  // "stale" = identity fields changed after the background was
  // researched (server status "stale", M3 residual): shown as
  // 名片資訊已變更，背景可能過期，建議重新查詢.
  phase: "pending" | "failed" | "kept" | "stale";
  // True once the query is known to be in the deep phase
  // (server status "pending"): its timeout window is far longer
  // than the inline quick search's, because a burst of deep
  // tasks queues behind each other (2026-12-27: 15 spawned in
  // 87s during a batch re-query, all past the old single
  // 10-minute window with no write-back, so tracking stopped
  // while the rows still said pending).
  deep?: boolean;
}

export type ResearchEntries = Record<number, ResearchEntry>;

// How long a started query is tracked before it reads as timed
// out. Matches the server's windows (researchLifecycle.ts): the
// inline quick search ("searching") gets 10 minutes; the deep
// task ("pending") gets 60, since concurrent deep tasks queue.
// Past its window a status is a task that never wrote back —
// the server sweeps it to "failed" and it may be re-run.
export const RESEARCH_WINDOW_MS = 10 * 60 * 1000;
export const DEEP_RESEARCH_WINDOW_MS = 60 * 60 * 1000;

export function researchWindowMs(status: string): number {
  return status === "pending"
    ? DEEP_RESEARCH_WINDOW_MS
    : RESEARCH_WINDOW_MS;
}

// Server-side lifecycle values that mean work is still running:
// "searching" (inline quick search) and "pending" (deep task).
export function isResearchInFlight(status: string): boolean {
  return status === "pending" || status === "searching";
}

export function researchTimedOut(
  entry: ResearchEntry,
  now: number,
): boolean {
  const windowMs = entry.deep
    ? DEEP_RESEARCH_WINDOW_MS
    : RESEARCH_WINDOW_MS;
  return entry.phase === "pending" && now - entry.startedAt > windowMs;
}

export function upsertResearchEntry(
  entries: ResearchEntries,
  entry: ResearchEntry,
): ResearchEntries {
  return { ...entries, [entry.id]: entry };
}

export function removeResearchEntry(
  entries: ResearchEntries,
  id: number,
): ResearchEntries {
  if (!(id in entries)) return entries;
  const next = { ...entries };
  delete next[id];
  return next;
}

export function updateResearchEntry(
  entries: ResearchEntries,
  id: number,
  patch: Partial<ResearchEntry>,
): ResearchEntries {
  const prev = entries[id];
  if (!prev) return entries;
  return { ...entries, [id]: { ...prev, ...patch } };
}

// Merge the server's still-running list after a page rebuild.
// Entries this session already tracks keep their own label (they
// are the same work) — unless the server start is newer, meaning
// the query was re-triggered and superseded the tracked attempt
// (2026-12-27「pending 中重新觸發應取代舊 attempt」): then the
// entry adopts the new start/deep flag so its timeout window
// runs from the new attempt, not the replaced one. Every other
// running query is added, so all of them deliver their
// completion toast.
export function mergeResumedResearch(
  entries: ResearchEntries,
  pending: { id: number; label: string; startedAt: number; status?: string }[],
): ResearchEntries {
  let next = entries;
  for (const item of pending) {
    const existing = next[item.id];
    if (existing?.phase === "pending") {
      if (item.startedAt > existing.startedAt) {
        next = upsertResearchEntry(next, {
          ...existing,
          startedAt: item.startedAt,
          deep: item.status === "pending",
        });
      }
      continue;
    }
    next = upsertResearchEntry(next, {
      id: item.id,
      label: item.label,
      baseline: existing?.baseline ?? "",
      startedAt: item.startedAt,
      phase: "pending",
      deep: item.status === "pending",
    });
  }
  return next;
}

// Merge one opened card's persisted research state into the
// tracked set, without touching other cards' entries. A query
// this session is already tracking is never cancelled by the
// opened snapshot (it may be a stale prefetch): the poll reads
// the live status and resolves it — except a snapshot with a
// strictly newer in-flight start, which is a re-trigger that
// superseded the tracked attempt, so the entry adopts the new
// start/deep flag. Otherwise fresh in-flight resumes tracking,
// stale in-flight / failed surfaces the retryable failure, and
// a cleared status drops a leftover failure marker.
export function mergeLoadedCardResearch(
  entries: ResearchEntries,
  card: {
    id: number;
    label: string;
    baseline: string;
    status: string;
    startedAt: number | null;
  },
  now: number,
): ResearchEntries {
  const existing = entries[card.id];
  if (existing?.phase === "pending") {
    if (
      isResearchInFlight(card.status) &&
      card.startedAt !== null &&
      Number.isFinite(card.startedAt) &&
      card.startedAt > existing.startedAt
    ) {
      return upsertResearchEntry(entries, {
        ...existing,
        startedAt: card.startedAt,
        deep: card.status === "pending",
      });
    }
    return entries;
  }
  if (
    isResearchInFlight(card.status) &&
    card.startedAt !== null &&
    Number.isFinite(card.startedAt) &&
    now - card.startedAt <= researchWindowMs(card.status)
  ) {
    return upsertResearchEntry(entries, {
      id: card.id,
      label: card.label,
      baseline: card.baseline,
      startedAt: card.startedAt,
      phase: "pending",
      deep: card.status === "pending",
    });
  }
  if (card.status === "stale") {
    return upsertResearchEntry(entries, {
      id: card.id,
      label: card.label,
      baseline: card.baseline,
      startedAt: now,
      phase: "stale",
    });
  }
  if (card.status === "kept") {
    return upsertResearchEntry(entries, {
      id: card.id,
      label: card.label,
      baseline: card.baseline,
      startedAt: now,
      phase: "kept",
    });
  }
  if (card.status === "failed" || isResearchInFlight(card.status)) {
    return upsertResearchEntry(entries, {
      id: card.id,
      label: card.label,
      baseline: card.baseline,
      startedAt:
        card.startedAt !== null && Number.isFinite(card.startedAt)
          ? card.startedAt
          : now,
      phase: "failed",
    });
  }
  return existing ? removeResearchEntry(entries, card.id) : entries;
}

// What one poll result means for a tracked entry. Completion is
// the persisted status clearing (write-back clears it even when
// the new text equals the baseline, e.g. a confirmed 查無）, not a
// text diff.
export function researchPollOutcome(
  status: string,
): "wait" | "failed" | "kept" | "complete" {
  if (isResearchInFlight(status)) return "wait";
  if (status === "failed") return "failed";
  if (status === "kept") return "kept";
  return "complete";
}
