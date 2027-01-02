// Unit tests for the navigation diagnostic log (client/src/navLog.ts).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  NAV_LOG_MAX_ENTRIES,
  appendNavLog,
  clearNavLog,
  createNavLogEntry,
  formatNavLog,
  logNav,
  navLogGate,
  parseNavLog,
  readNavLog,
  resetNavLogGate,
  setNavLogEnabled,
  summarizeSavedNavRaw,
  type NavLogEntry,
} from "../client/src/navLog";

describe("diagnostic log ring buffer", () => {
  test("keeps only the newest entries up to the cap", () => {
    let entries: NavLogEntry[] = [];
    for (let i = 0; i < NAV_LOG_MAX_ENTRIES + 25; i++) {
      entries = appendNavLog(
        entries,
        createNavLogEntry("nav-change", `n=${i}`, 1_000 + i, "boot01"),
      );
    }
    expect(entries).toHaveLength(NAV_LOG_MAX_ENTRIES);
    expect(entries[0]?.d).toBe("n=25");
    expect(entries[entries.length - 1]?.d).toBe(
      `n=${NAV_LOG_MAX_ENTRIES + 24}`,
    );
  });

  test("detail is flattened to one capped line", () => {
    const entry = createNavLogEntry(
      "research poll",
      `card=5\n${"x".repeat(500)}`,
      1_000,
      "boot01",
    );
    expect(entry.ev).toBe("research-poll");
    expect(entry.d).not.toContain("\n");
    expect(entry.d.length).toBeLessThanOrEqual(320);
  });

  test("parse rejects garbage and malformed entries", () => {
    expect(parseNavLog(null)).toEqual([]);
    expect(parseNavLog("not json")).toEqual([]);
    expect(parseNavLog('{"ev":"boot"}')).toEqual([]);
    expect(
      parseNavLog(
        JSON.stringify([
          { t: 1000, b: "boot01", ev: "boot", d: "initialView=list" },
          { t: "soon", ev: "boot" },
          { ev: "no-time" },
          null,
          { t: 2000, ev: "nav-change" },
        ]),
      ),
    ).toEqual([
      { t: 1000, b: "boot01", ev: "boot", d: "initialView=list" },
      { t: 2000, b: "?", ev: "nav-change", d: "" },
    ]);
  });

  test("format shows time, boot id, event and detail per line", () => {
    const text = formatNavLog([
      createNavLogEntry(
        "nav-change",
        "view=detail->list card=5->- tab=background->background",
        new Date(2026, 11, 26, 18, 55, 1, 123).getTime(),
        "abc123",
      ),
      createNavLogEntry(
        "pagehide",
        "",
        new Date(2026, 11, 26, 18, 55, 2, 0).getTime(),
        "abc123",
      ),
    ]);
    expect(text).toBe(
      "2026-12-26 18:55:01.123 boot=abc123 nav-change " +
        "view=detail->list card=5->- tab=background->background\n" +
        "2026-12-26 18:55:02.000 boot=abc123 pagehide",
    );
  });
});

describe("saved nav storage summary", () => {
  const now = 1_800_000_000_000;

  test("missing and unparsable values are distinguished", () => {
    expect(summarizeSavedNavRaw(null, now)).toBe("missing");
    expect(summarizeSavedNavRaw("not json", now)).toBe("unparsable(len=8)");
    expect(summarizeSavedNavRaw('"detail"', now)).toBe("invalid(len=8)");
  });

  test("detail page summary carries view/card/tab and saved age", () => {
    const raw = JSON.stringify({
      view: "detail",
      cardId: 42,
      detailTab: "background",
      detailOrderSource: "list",
      scrollY: 640,
      savedAt: now - 90_000,
    });
    expect(summarizeSavedNavRaw(raw, now)).toBe(
      "view=detail card=42 tab=background order=list scroll=640 savedAge=90s",
    );
  });

  test("legacy value without savedAt and unknown values stay safe", () => {
    expect(
      summarizeSavedNavRaw('{"view":"list","cardId":null}', now),
    ).toBe("view=list card=- tab=? order=- scroll=? noSavedAt");
    // Unexpected stored strings are never echoed into the log.
    expect(
      summarizeSavedNavRaw(
        JSON.stringify({ view: "secret", detailTab: "secret", savedAt: "x" }),
        now,
      ),
    ).toBe("view=? card=- tab=? order=- scroll=? savedAtInvalid");
  });
});

describe("diagnostic log switch (default off)", () => {
  test("unknown gate buffers in memory only, off discards it", () => {
    clearNavLog();
    expect(navLogGate()).toBe("unknown");
    logNav("boot", "initialView=list");
    // Not recorded anywhere readable while unconfirmed.
    expect(readNavLog()).toHaveLength(0);
    setNavLogEnabled(false);
    expect(navLogGate()).toBe("off");
    expect(readNavLog()).toHaveLength(0);
    logNav("nav-change", "view=list->detail");
    expect(readNavLog()).toHaveLength(0);
  });

  test("turning on flushes the boot buffer and starts recording", () => {
    clearNavLog();
    resetNavLogGate();
    logNav("boot", "initialView=detail");
    logNav("restore-read", "source=server");
    expect(readNavLog()).toHaveLength(0);
    setNavLogEnabled(true);
    expect(navLogGate()).toBe("on");
    expect(readNavLog().map((e) => e.ev)).toEqual(["boot", "restore-read"]);
    logNav("nav-change", "view=list->detail");
    expect(readNavLog()).toHaveLength(3);
  });

  test("turning off stops recording, existing entries stay", () => {
    setNavLogEnabled(false);
    logNav("nav-change", "view=detail->list");
    expect(readNavLog()).toHaveLength(3);
    clearNavLog();
    expect(readNavLog()).toHaveLength(0);
  });
});
