// Unit tests for the detail-photo loading state
// (client/src/detailPhotoLogic.ts, 2026-12-27 user「切換時
// 圖片區顯示載入中」): switching cards must never show the
// previous card's photo while the new one downloads. The
// thumbnail-preview cases (2026-12-28「請改善」) pin the
// pairing rule: only the current display photo's own
// thumbnail may preview underneath it.
import { describe, expect, test } from "bun:test";
import {
  detailPhotoLoadState,
  detailPhotoReserveSize,
  detailPhotoShowsThumb,
  matchingDetailThumb,
} from "../client/src/detailPhotoLogic";

describe("detailPhotoLoadState", () => {
  test("a just-switched src is loading even though the previous src loaded", () => {
    expect(
      detailPhotoLoadState(
        "new",
        { src: "old", state: "loaded" },
        new Set(["old"]),
      ),
    ).toBe("loading");
  });

  test("the current src shows once it has loaded", () => {
    expect(
      detailPhotoLoadState("a", { src: "a", state: "loaded" }, new Set()),
    ).toBe("loaded");
  });

  test("swiping back to an already-loaded src shows it immediately", () => {
    expect(
      detailPhotoLoadState(
        "a",
        { src: "b", state: "loaded" },
        new Set(["a", "b"]),
      ),
    ).toBe("loaded");
  });

  test("a failed current src reports failure instead of loading forever", () => {
    expect(
      detailPhotoLoadState("a", { src: "a", state: "failed" }, new Set()),
    ).toBe("failed");
  });

  test("first open with no status yet is loading", () => {
    expect(detailPhotoLoadState("a", null, new Set())).toBe("loading");
  });
});

describe("matchingDetailThumb", () => {
  const pair = { displayUrl: "display-a", thumbUrl: "thumb-a" };

  test("the paired thumbnail previews under its own display photo", () => {
    expect(matchingDetailThumb("display-a", pair)).toBe("thumb-a");
  });

  test("after a photo change the stale thumbnail is not reused", () => {
    expect(matchingDetailThumb("data:image/jpeg;base64,new", pair)).toBeNull();
    expect(matchingDetailThumb("display-b", pair)).toBeNull();
  });

  test("no photo or no pair means no thumbnail", () => {
    expect(matchingDetailThumb(null, pair)).toBeNull();
    expect(matchingDetailThumb("display-a", null)).toBeNull();
  });
});

describe("detailPhotoShowsThumb", () => {
  const base = { src: "display", thumbSrc: "thumb" } as const;

  test("loaded thumbnail previews while the display photo loads", () => {
    expect(
      detailPhotoShowsThumb({
        ...base,
        displayState: "loading",
        thumbState: "loaded",
      }),
    ).toBe(true);
  });

  test("thumbnail stays as the fallback when the display photo fails", () => {
    expect(
      detailPhotoShowsThumb({
        ...base,
        displayState: "failed",
        thumbState: "loaded",
      }),
    ).toBe(true);
  });

  test("display photo takes over once loaded", () => {
    expect(
      detailPhotoShowsThumb({
        ...base,
        displayState: "loaded",
        thumbState: "loaded",
      }),
    ).toBe(false);
  });

  test("an unloaded or failed thumbnail never previews", () => {
    expect(
      detailPhotoShowsThumb({
        ...base,
        displayState: "loading",
        thumbState: "loading",
      }),
    ).toBe(false);
    expect(
      detailPhotoShowsThumb({
        ...base,
        displayState: "loading",
        thumbState: "failed",
      }),
    ).toBe(false);
  });

  test("no thumbnail, or the thumbnail is the display photo itself", () => {
    expect(
      detailPhotoShowsThumb({
        src: "display",
        thumbSrc: null,
        displayState: "loading",
        thumbState: "loaded",
      }),
    ).toBe(false);
    expect(
      detailPhotoShowsThumb({
        src: "same",
        thumbSrc: "same",
        displayState: "loading",
        thumbState: "loaded",
      }),
    ).toBe(false);
  });
});

describe("detailPhotoReserveSize", () => {
  test("side placeholder reuses the previous photo size", () => {
    expect(detailPhotoReserveSize("side", { width: 67, height: 112 })).toEqual(
      { width: 67, height: 112 },
    );
  });

  test("full placeholder reuses the previous photo height", () => {
    expect(detailPhotoReserveSize("full", { width: 390, height: 448 })).toEqual(
      { minHeight: 448 },
    );
  });

  test("defaults are the typical landscape card size", () => {
    expect(detailPhotoReserveSize("side", null)).toEqual({
      width: 176,
      height: 104,
    });
    expect(detailPhotoReserveSize("full", null)).toEqual({ minHeight: 214 });
  });
});
