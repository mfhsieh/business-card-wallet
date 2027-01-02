// Unit tests for navigation-state persistence and the background
// research completion guard (client/src/navState.ts).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  NAV_RESTORE_MAX_AGE_MS,
  navStateToHash,
  parseNavHash,
  parseSavedNav,
  researchAppliesToScreen,
  serializeNavState,
  summarizeNavHash,
} from "../client/src/navState";

describe("saved navigation state", () => {
  test("detail page with tab and scroll round-trips", () => {
    const raw = serializeNavState({
      view: "detail",
      cardId: 42,
      detailTab: "background",
      detailOrderSource: "recent",
      scrollY: 640.4,
    });
    expect(parseSavedNav(raw)).toEqual({
      view: "detail",
      cardId: 42,
      detailTab: "background",
      detailOrderSource: "recent",
      scrollY: 640,
    });
  });

  test("editing a saved card restores its detail, a draft the list", () => {
    expect(
      parseSavedNav(
        serializeNavState({
          view: "edit",
          cardId: 7,
          detailTab: "info",
          detailOrderSource: "list",
          scrollY: 0,
        }),
      )?.view,
    ).toBe("detail");
    expect(
      parseSavedNav(
        serializeNavState({
          view: "edit",
          cardId: null,
          detailTab: "info",
          detailOrderSource: null,
          scrollY: 0,
        }),
      )?.view,
    ).toBe("list");
  });

  test("restore window: recent return restores, stale opening does not", () => {
    const savedAt = 1_800_000_000_000;
    const raw = serializeNavState(
      {
        view: "detail",
        cardId: 42,
        detailTab: "background",
        detailOrderSource: "list",
        scrollY: 120,
      },
      savedAt,
    );
    // Returning minutes later (fresh webview session, localStorage
    // copy) restores the card and tab the research was started on.
    expect(parseSavedNav(raw, savedAt + 15 * 60 * 1000)?.cardId).toBe(42);
    expect(
      parseSavedNav(raw, savedAt + NAV_RESTORE_MAX_AGE_MS)?.cardId,
    ).toBe(42);
    // Hours later is a fresh opening: start on the list.
    expect(
      parseSavedNav(raw, savedAt + NAV_RESTORE_MAX_AGE_MS + 1),
    ).toBeNull();
    // Clock moved backwards: still restore rather than discard.
    expect(parseSavedNav(raw, savedAt - 60_000)?.cardId).toBe(42);
  });

  test("pre-localStorage session format still migrates", () => {
    expect(
      parseSavedNav(
        '{"view":"detail","cardId":9,"detailTab":"background","detailOrderSource":null,"scrollY":0}',
      ),
    ).toEqual({
      view: "detail",
      cardId: 9,
      detailTab: "background",
      detailOrderSource: null,
      scrollY: 0,
    });
    expect(
      parseSavedNav('{"view":"detail","cardId":9,"savedAt":"soon"}'),
    ).toBeNull();
  });

  test("garbage and detail-without-card are rejected", () => {
    expect(parseSavedNav(null)).toBeNull();
    expect(parseSavedNav("not json")).toBeNull();
    expect(parseSavedNav('{"view":"detail","cardId":null}')).toBeNull();
    expect(parseSavedNav('{"view":"edit","cardId":3}')).toBeNull();
  });
});

describe("URL hash navigation state", () => {
  test("detail page with card, tab and order round-trips", () => {
    const hash = navStateToHash({
      view: "detail",
      cardId: 42,
      detailTab: "background",
      detailOrderSource: "recent",
    });
    expect(hash).toBe("#v=detail&card=42&tab=background&order=recent");
    expect(parseNavHash(hash)).toEqual({
      view: "detail",
      cardId: 42,
      detailTab: "background",
      detailOrderSource: "recent",
      scrollY: 0,
    });
  });

  test("list is explicit, edit maps like storage, garbage rejected", () => {
    // "#v=list" distinguishes leaving on the list from no hash.
    expect(
      parseNavHash(
        navStateToHash({
          view: "list",
          cardId: 42,
          detailTab: "info",
          detailOrderSource: null,
        }),
      ),
    ).toEqual({
      view: "list",
      cardId: null,
      detailTab: "info",
      detailOrderSource: null,
      scrollY: 0,
    });
    expect(
      parseNavHash(
        navStateToHash({
          view: "edit",
          cardId: 7,
          detailTab: "mail",
          detailOrderSource: "list",
        }),
      )?.view,
    ).toBe("detail");
    expect(parseNavHash("")).toBeNull();
    expect(parseNavHash("#")).toBeNull();
    expect(parseNavHash("#v=detail")).toBeNull();
    expect(parseNavHash("#v=detail&card=abc")).toBeNull();
    expect(parseNavHash("#v=edit&card=3")).toBeNull();
    expect(parseNavHash("#other=1")).toBeNull();
  });

  test("unknown tab/order fall back, summary is allowlisted", () => {
    expect(parseNavHash("#v=settings&tab=nope&order=nope")).toEqual({
      view: "settings",
      cardId: null,
      detailTab: "info",
      detailOrderSource: null,
      scrollY: 0,
    });
    expect(summarizeNavHash("")).toBe("missing");
    expect(summarizeNavHash("#v=detail&card=42&tab=background")).toBe(
      "view=detail card=42 tab=background order=-",
    );
    expect(summarizeNavHash("#secret-stuff")).toBe("invalid(len=13)");
  });
});

describe("research completion guard", () => {
  test("applies only on the researched card's detail/edit screen", () => {
    expect(researchAppliesToScreen(5, "detail", 5)).toBe(true);
    expect(researchAppliesToScreen(5, "edit", 5)).toBe(true);
    // Moved to another card, or to list/settings/scan while waiting:
    // completion must not touch the current page.
    expect(researchAppliesToScreen(6, "detail", 5)).toBe(false);
    expect(researchAppliesToScreen(5, "list", 5)).toBe(false);
    expect(researchAppliesToScreen(5, "settings", 5)).toBe(false);
    expect(researchAppliesToScreen(null, "scan", 5)).toBe(false);
  });
});
