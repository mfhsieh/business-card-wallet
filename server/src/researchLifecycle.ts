// Background-research lifecycle windows (2026-12-27 user
// 「Pending 原因為何？」: a batch re-query of 104 人物查無 cards
// spawned 15 deep-research tasks within 87 seconds; at capture
// they were 13–15 minutes old, none had written back, and every
// one was already past the old single 10-minute window — so the
// client had stopped tracking them, getPendingBackgroundResearch
// excluded them, yet their rows still said "pending" forever:
// nothing server-side ever expired or retried them, and the
// batch that spawned them had already ended).
//
// The two in-flight phases age differently. "searching" is the
// inline quick search inside one action call — 10 minutes is
// already generous. "pending" is a background agent task doing
// multi-angle zh search plus full-page reads; a burst of them
// queues behind each other and legitimately takes far longer
// than 10 minutes, so its window is 60 minutes. Past its window
// an in-flight status is a dead attempt: actions sweep it to
// "failed" (retryable, old background untouched) instead of
// leaving "pending" in the row indefinitely. The client mirrors
// these windows in client/src/researchTracking.ts — keep in sync.
export const SEARCHING_WINDOW_MS = 10 * 60 * 1000;
export const PENDING_WINDOW_MS = 60 * 60 * 1000;

export function researchWindowMs(status: string): number {
  return status === "pending" ? PENDING_WINDOW_MS : SEARCHING_WINDOW_MS;
}

export function isResearchInFlight(status: string): boolean {
  return status === "pending" || status === "searching";
}

// An in-flight status past its window (or with no start time at
// all) is a task that never wrote back.
export function isStaleResearch(
  status: string,
  startedAt: Date | null,
  now: number,
): boolean {
  if (!isResearchInFlight(status)) return false;
  if (!startedAt) return true;
  return now - startedAt.getTime() >= researchWindowMs(status);
}

// A deep task that finally writes back after the user already
// re-ran the query must not clobber the newer attempt (its
// pending state, or a result the newer attempt already stored).
// Re-triggering while "pending" supersedes the old attempt
// (2026-12-27 user「pending 中重新觸發應取代舊 attempt」after
// choosing to re-trigger the 15 stuck pending cards one by one
// instead of waiting out the 60-minute window): the new attempt
// stamps a strictly newer start, and the row keeps that start
// even after the new attempt settles ("" / "kept" / "failed"),
// so the old task's late write-back is superseded in every
// phase — including after the newer attempt already stored its
// result, which the old in-flight-only check let it overwrite.
// The task prompt carries its attempt start; a write-back whose
// attempt predates the row's recorded attempt start is ignored.
// The current attempt's own write-back carries the exact
// persisted instant (same Date object at spawn), so equality
// lands and no slack is needed — a re-trigger even a second
// after spawning already supersedes. Manual saves pass no
// attempt start and are never superseded (they stamp their own
// start instead, superseding any pending task).
export function isSupersededWrite(
  rowStartedAt: Date | null,
  attemptStartedAt: string | undefined,
): boolean {
  if (!attemptStartedAt || !rowStartedAt) return false;
  const attempt = Date.parse(attemptStartedAt);
  // Fail-closed: if a caller sent an unparseable attemptStartedAt while
  // a recorded start exists, treat the write as superseded rather than
  // risking overwriting a newer research state.
  if (!Number.isFinite(attempt)) return true;
  return rowStartedAt.getTime() > attempt;
}

export type ResearchIdentityFields = {
  background: string;
  name: string;
  surname: string;
  givenName: string;
  middleName: string;
  namePrefix: string;
  nameSuffix: string;
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
  company: string;
  department: string;
  title: string;
  companyEn: string;
  departmentEn: string;
  titleEn: string;
  taxId: string;
  emails: readonly { value: string }[];
  urls: readonly { value: string }[];
};

const RESEARCH_IDENTITY_KEYS = [
  "background",
  "name",
  "surname",
  "givenName",
  "middleName",
  "namePrefix",
  "nameSuffix",
  "nameEn",
  "surnameEn",
  "givenNameEn",
  "company",
  "department",
  "title",
  "companyEn",
  "departmentEn",
  "titleEn",
  "taxId",
] as const;

function contactValueSet(
  entries: readonly { value: string }[],
): string {
  return [
    ...new Set(
      entries.map((entry) => entry.value.trim().toLowerCase()).filter(Boolean),
    ),
  ]
    .sort()
    .join("\n");
}

/** Whether a manual/import field change invalidates an
 * in-flight background query: the background text itself or
 * any identity/domain input the query was based on changed.
 * Notes/tags/photos/email drafts do not cancel research. */
export function researchSupersededByFieldChange(
  before: ResearchIdentityFields,
  after: ResearchIdentityFields,
): boolean {
  if (
    RESEARCH_IDENTITY_KEYS.some(
      (key) => before[key].trim() !== after[key].trim(),
    )
  ) {
    return true;
  }
  return (
    contactValueSet(before.emails) !== contactValueSet(after.emails) ||
    contactValueSet(before.urls) !== contactValueSet(after.urls)
  );
}

/** Completed-background staleness (M3 residual): identity
 * fields changed after the background was researched, the
 * background text itself was not edited in the same save, and
 * a substantive background exists — mark it "stale" so the UI
 * can say it may be outdated instead of presenting it as
 * current. Editing the background text by hand clears
 * staleness (the user owns the text then); in-flight statuses
 * are handled by the supersede path, never marked stale. */
export function backgroundStaleAfterSave(args: {
  before: ResearchIdentityFields;
  after: ResearchIdentityFields;
  status: string;
  hasSubstantiveBackground: boolean;
}): boolean {
  if (isResearchInFlight(args.status)) return false;
  if (!args.hasSubstantiveBackground) return false;
  if (args.before.background.trim() !== args.after.background.trim()) {
    return false;
  }
  // Identity change excluding the background itself.
  return researchSupersededByFieldChange(
    { ...args.before, background: "" },
    { ...args.after, background: "" },
  );
}

/** Identity edited while research is in flight: the query is
 * superseded (marker advances, late write-back ignored) AND
 * the existing substantive background no longer matches the
 * edited identity, so it must read "stale", not idle-current
 * (2027-01-02 second residual review). Editing the
 * background text itself in the same save clears this. */
export function backgroundStaleOnSupersede(args: {
  before: ResearchIdentityFields;
  after: ResearchIdentityFields;
  hasSubstantiveBackground: boolean;
}): boolean {
  if (!args.hasSubstantiveBackground) return false;
  if (args.before.background.trim() !== args.after.background.trim()) {
    return false;
  }
  return researchSupersededByFieldChange(
    { ...args.before, background: "" },
    { ...args.after, background: "" },
  );
}

/** Race a promise against a deadline (background-research
 * total budget, review low item): resolves to the fallback
 * on timeout instead of waiting unboundedly. The underlying
 * work is not cancelled (no abort channel), but the action
 * stops waiting and moves to its fallback path. */
export async function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), Math.max(0, timeoutMs));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function supersedingResearchMarker(
  previousStartedAt: Date | null,
  now: Date,
): Date {
  return new Date(
    Math.max(now.getTime(), (previousStartedAt?.getTime() ?? 0) + 1),
  );
}
