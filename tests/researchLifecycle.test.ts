// Unit tests for the server-side background-research lifecycle
// windows (server/src/researchLifecycle.ts). Regression for
// 2026-12-27「Pending 原因為何？」: a batch re-query spawned 15
// deep tasks in 87s; at 13–15 minutes old none had written back
// and all were past the old single 10-minute window, so nothing
// tracked them yet their rows said "pending" forever.
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  isStaleResearch,
  isSupersededWrite,
  researchSupersededByFieldChange,
  supersedingResearchMarker,
  type ResearchIdentityFields,
  PENDING_WINDOW_MS,
  researchWindowMs,
  SEARCHING_WINDOW_MS,
} from "../server/src/researchLifecycle";

const NOW = 1_800_000_000_000;
const ago = (ms: number) => new Date(NOW - ms);

describe("research windows", () => {
  test("pending (deep) window is longer than searching (inline)", () => {
    expect(researchWindowMs("searching")).toBe(SEARCHING_WINDOW_MS);
    expect(researchWindowMs("pending")).toBe(PENDING_WINDOW_MS);
    expect(PENDING_WINDOW_MS).toBeGreaterThan(SEARCHING_WINDOW_MS);
  });

  test("a 15-minute-old deep task is not stale; a 15-minute inline search is", () => {
    expect(isStaleResearch("pending", ago(15 * 60_000), NOW)).toBe(false);
    expect(isStaleResearch("searching", ago(15 * 60_000), NOW)).toBe(true);
  });

  test("past its window an in-flight status is stale and swept", () => {
    expect(isStaleResearch("pending", ago(PENDING_WINDOW_MS), NOW)).toBe(true);
    expect(isStaleResearch("searching", ago(SEARCHING_WINDOW_MS), NOW)).toBe(
      true,
    );
    expect(isStaleResearch("pending", ago(PENDING_WINDOW_MS - 1), NOW)).toBe(
      false,
    );
  });

  test("in-flight with no start is stale; settled statuses never are", () => {
    expect(isStaleResearch("pending", null, NOW)).toBe(true);
    expect(isStaleResearch("searching", null, NOW)).toBe(true);
    expect(isStaleResearch("", ago(999 * 60_000), NOW)).toBe(false);
    expect(isStaleResearch("failed", ago(999 * 60_000), NOW)).toBe(false);
    expect(isStaleResearch("kept", null, NOW)).toBe(false);
  });
});

describe("superseded write-back", () => {
  const attempt = new Date(NOW - 30 * 60_000).toISOString();

  test("older attempt writing into a newer attempt is ignored", () => {
    // Re-triggering while pending stamps a newer marker; the old
    // task's late write-back is superseded whatever phase the
    // newer attempt is in (the marker is kept after settling).
    expect(isSupersededWrite(ago(60_000), attempt)).toBe(true);
    expect(isSupersededWrite(ago(1_000), attempt)).toBe(true);
  });

  test("a re-trigger seconds after spawning already supersedes", () => {
    const freshAttempt = new Date(NOW - 5_000).toISOString();
    expect(isSupersededWrite(ago(4_000), freshAttempt)).toBe(true);
  });

  test("the current attempt's own write-back lands", () => {
    expect(isSupersededWrite(new Date(NOW - 30 * 60_000), attempt)).toBe(
      false,
    );
    // Swept to failed but never re-triggered: the marker still
    // equals the attempt, so its late write-back lands.
    expect(isSupersededWrite(ago(30 * 60_000), attempt)).toBe(false);
  });

  test("manual saves (no attempt) are never superseded; malformed attempt fails closed", () => {
    expect(isSupersededWrite(ago(60_000), undefined)).toBe(false);
    expect(isSupersededWrite(null, attempt)).toBe(false);
    expect(isSupersededWrite(ago(60_000), "not-a-date")).toBe(true);
  });
});

describe("manual edit supersedes in-flight research (M3)", () => {
  const base: ResearchIdentityFields = {
    background: "舊背景",
    name: "王小明",
    surname: "王",
    givenName: "小明",
    middleName: "",
    namePrefix: "",
    nameSuffix: "",
    nameEn: "",
    surnameEn: "",
    givenNameEn: "",
    company: "範例公司",
    department: "資訊部",
    title: "經理",
    companyEn: "",
    departmentEn: "",
    titleEn: "",
    taxId: "",
    emails: [{ value: "ming@example.com" }],
    urls: [{ value: "https://example.com" }],
  };
  test("identity/background/domain changes supersede", () => {
    expect(researchSupersededByFieldChange(base, { ...base })).toBe(false);
    expect(
      researchSupersededByFieldChange(base, { ...base, title: "副理" }),
    ).toBe(true);
    expect(
      researchSupersededByFieldChange(base, {
        ...base,
        background: "人工修正背景",
      }),
    ).toBe(true);
    expect(
      researchSupersededByFieldChange(base, {
        ...base,
        emails: [{ value: "ming@other.example.com" }],
      }),
    ).toBe(true);
    expect(
      researchSupersededByFieldChange(base, { ...base, urls: [] }),
    ).toBe(true);
  });
  test("marker is strictly newer than the superseded attempt", () => {
    const previous = new Date(NOW);
    expect(
      supersedingResearchMarker(previous, new Date(NOW - 1000)).getTime(),
    ).toBe(NOW + 1);
    expect(supersedingResearchMarker(null, new Date(NOW)).getTime()).toBe(NOW);
  });
});
