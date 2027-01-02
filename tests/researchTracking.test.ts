// Unit tests for concurrent background-research tracking
// (client/src/researchTracking.ts): several cards' queries run at
// once, each tracked independently by card id.
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  DEEP_RESEARCH_WINDOW_MS,
  RESEARCH_WINDOW_MS,
  isResearchInFlight,
  mergeLoadedCardResearch,
  mergeResumedResearch,
  removeResearchEntry,
  researchPollOutcome,
  researchTimedOut,
  updateResearchEntry,
  upsertResearchEntry,
  type ResearchEntries,
  type ResearchEntry,
} from "../client/src/researchTracking";

const NOW = 1_800_000_000_000;
const entry = (
  id: number,
  phase: ResearchEntry["phase"] = "pending",
  startedAt = NOW,
): ResearchEntry => ({
  id,
  label: `聯絡人${id}`,
  baseline: "",
  startedAt,
  phase,
});

describe("concurrent research entries", () => {
  test("starting a second query keeps the first tracked", () => {
    let entries: ResearchEntries = {};
    entries = upsertResearchEntry(entries, entry(1));
    entries = upsertResearchEntry(entries, entry(2));
    entries = upsertResearchEntry(entries, entry(3));
    expect(Object.keys(entries).sort()).toEqual(["1", "2", "3"]);
    expect(entries[1]?.phase).toBe("pending");
  });

  test("one finishing or failing never touches the others", () => {
    let entries: ResearchEntries = {
      1: entry(1),
      2: entry(2),
      3: entry(3),
    };
    entries = removeResearchEntry(entries, 2);
    expect(entries[1]?.phase).toBe("pending");
    expect(entries[3]?.phase).toBe("pending");
    entries = updateResearchEntry(entries, 1, { phase: "failed" });
    expect(entries[1]?.phase).toBe("failed");
    expect(entries[3]?.phase).toBe("pending");
    // Removing an untracked id is a no-op keeping identity.
    expect(removeResearchEntry(entries, 99)).toBe(entries);
  });

  test("timeout is per entry, from its own start", () => {
    const old = entry(1, "pending", NOW - RESEARCH_WINDOW_MS - 1);
    const fresh = entry(2, "pending", NOW - 60_000);
    expect(researchTimedOut(old, NOW)).toBe(true);
    expect(researchTimedOut(fresh, NOW)).toBe(false);
    expect(researchTimedOut(entry(3, "failed", 0), NOW)).toBe(false);
  });

  test("deep entries get the longer window (batch bursts queue)", () => {
    // 2026-12-27: 15 deep tasks spawned in 87s were all past
    // 10 min with no write-back; deep tracking must not give up
    // at the inline window, but still times out eventually.
    const deep = {
      ...entry(1, "pending", NOW - RESEARCH_WINDOW_MS - 60_000),
      deep: true,
    };
    expect(researchTimedOut(deep, NOW)).toBe(false);
    const deepOld = {
      ...entry(2, "pending", NOW - DEEP_RESEARCH_WINDOW_MS - 1),
      deep: true,
    };
    expect(researchTimedOut(deepOld, NOW)).toBe(true);
  });
});

describe("resume after page rebuild", () => {
  test("all running queries resume, not just the freshest", () => {
    const merged = mergeResumedResearch(
      {},
      [
        { id: 5, label: "甲", startedAt: NOW - 300_000 },
        { id: 6, label: "乙", startedAt: NOW - 120_000 },
        { id: 7, label: "丙", startedAt: NOW - 10_000 },
      ],
    );
    expect(Object.keys(merged).sort()).toEqual(["5", "6", "7"]);
    expect(merged[5]?.label).toBe("甲");
    expect(merged[7]?.startedAt).toBe(NOW - 10_000);
  });

  test("an already-tracked query is not overwritten by resume", () => {
    const mine = entry(5, "pending", NOW - 5_000);
    const merged = mergeResumedResearch({ 5: mine }, [
      { id: 5, label: "甲", startedAt: NOW - 300_000 },
      { id: 6, label: "乙", startedAt: NOW - 1_000 },
    ]);
    expect(merged[5]).toBe(mine);
    expect(merged[6]?.phase).toBe("pending");
  });

  test("resume with a newer start adopts the superseding attempt", () => {
    // Re-triggered while pending (2026-12-27): the server start
    // is newer than the tracked attempt, so the entry's timeout
    // window runs from the new attempt.
    const mine = { ...entry(5, "pending", NOW - 300_000), deep: true };
    const merged = mergeResumedResearch({ 5: mine }, [
      { id: 5, label: "甲", startedAt: NOW - 5_000, status: "pending" },
    ]);
    expect(merged[5]?.startedAt).toBe(NOW - 5_000);
    expect(merged[5]?.deep).toBe(true);
    expect(merged[5]?.label).toBe(mine.label);
  });
});

describe("opening a card merges only that card", () => {
  const loaded = (
    id: number,
    status: string,
    startedAt: number | null,
  ) => ({
    id,
    label: `聯絡人${id}`,
    baseline: "舊背景",
    status,
    startedAt,
  });

  test("fresh pending/searching resumes; other entries untouched", () => {
    const other = entry(1);
    let entries: ResearchEntries = { 1: other };
    entries = mergeLoadedCardResearch(
      entries,
      loaded(2, "searching", NOW - 30_000),
      NOW,
    );
    entries = mergeLoadedCardResearch(
      entries,
      loaded(3, "pending", NOW - 60_000),
      NOW,
    );
    expect(entries[1]).toBe(other);
    expect(entries[2]?.phase).toBe("pending");
    expect(entries[3]?.phase).toBe("pending");
  });

  test("a stale snapshot never cancels a tracked query", () => {
    const mine = entry(2);
    const entries = mergeLoadedCardResearch(
      { 1: entry(1), 2: mine },
      loaded(2, "", null),
      NOW,
    );
    expect(entries[2]).toBe(mine);
    expect(entries[1]?.phase).toBe("pending");
  });

  test("a newer in-flight snapshot supersedes the tracked attempt", () => {
    const mine = { ...entry(2, "pending", NOW - 300_000), deep: true };
    const entries = mergeLoadedCardResearch(
      { 2: mine },
      loaded(2, "searching", NOW - 5_000),
      NOW,
    );
    expect(entries[2]?.startedAt).toBe(NOW - 5_000);
    expect(entries[2]?.deep).toBe(false);
    expect(entries[2]?.phase).toBe("pending");
  });

  test("stale in-flight and failed surface as retryable failure", () => {
    // Pending past the inline window but inside the deep window
    // is still running (batch burst), not a failure.
    const deepRunning = mergeLoadedCardResearch(
      {},
      loaded(2, "pending", NOW - RESEARCH_WINDOW_MS - 60_000),
      NOW,
    );
    expect(deepRunning[2]?.phase).toBe("pending");
    expect(deepRunning[2]?.deep).toBe(true);
    let entries = mergeLoadedCardResearch(
      {},
      loaded(2, "pending", NOW - DEEP_RESEARCH_WINDOW_MS - 1),
      NOW,
    );
    expect(entries[2]?.phase).toBe("failed");
    entries = mergeLoadedCardResearch(
      entries,
      loaded(4, "searching", NOW - RESEARCH_WINDOW_MS - 1),
      NOW,
    );
    expect(entries[4]?.phase).toBe("failed");
    entries = mergeLoadedCardResearch(entries, loaded(3, "failed", null), NOW);
    expect(entries[3]?.phase).toBe("failed");
  });

  test("kept status surfaces as kept, not failed", () => {
    // 查無新資料、保留原背景 (2026-12-26 兩張名片）: a
    // completed no-find must not read as an error.
    const entries = mergeLoadedCardResearch({}, loaded(2, "kept", null), NOW);
    expect(entries[2]?.phase).toBe("kept");
    const cleared = mergeLoadedCardResearch(
      entries,
      loaded(2, "", null),
      NOW,
    );
    expect(cleared[2]).toBeUndefined();
  });

  test("cleared status drops only that card's failure marker", () => {
    const entries = mergeLoadedCardResearch(
      { 1: entry(1), 2: entry(2, "failed") },
      loaded(2, "", null),
      NOW,
    );
    expect(entries[2]).toBeUndefined();
    expect(entries[1]?.phase).toBe("pending");
  });
});

describe("poll outcome", () => {
  test("searching and pending keep waiting", () => {
    expect(isResearchInFlight("searching")).toBe(true);
    expect(isResearchInFlight("pending")).toBe(true);
    expect(researchPollOutcome("searching")).toBe("wait");
    expect(researchPollOutcome("pending")).toBe("wait");
    expect(researchPollOutcome("failed")).toBe("failed");
    expect(researchPollOutcome("kept")).toBe("kept");
    expect(researchPollOutcome("")).toBe("complete");
  });
});
