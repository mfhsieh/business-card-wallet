// Unit tests for the list thumbnail loading state machine
// (client/src/cardThumbLogic.ts, 2026-12-27 user「排在後面的
// 名片的縮圖無法載入」): thumbnail first, display-photo
// fallback, then backoff retries with freshly signed URLs,
// giving up to the initial-letter tile only after retries.
import { describe, expect, test } from "bun:test";
import {
  THUMB_MAX_RETRIES,
  nextThumbStage,
  thumbRetryDelayMs,
  thumbSrc,
} from "../client/src/cardThumbLogic";

describe("thumbSrc", () => {
  test("thumb stage prefers the thumbnail, falls back to display", () => {
    expect(thumbSrc("thumb", "t", "i")).toBe("t");
    expect(thumbSrc("thumb", null, "i")).toBe("i");
    expect(thumbSrc("thumb", null, null)).toBeNull();
  });

  test("image stage uses the display photo; waiting/failed load nothing", () => {
    expect(thumbSrc("image", "t", "i")).toBe("i");
    expect(thumbSrc("waiting", "t", "i")).toBeNull();
    expect(thumbSrc("failed", "t", "i")).toBeNull();
  });
});

describe("nextThumbStage", () => {
  test("thumbnail failure falls back to the display photo once", () => {
    expect(nextThumbStage("thumb", "t", "i", 0)).toBe("image");
  });

  test("display failure waits for a retry with fresh URLs", () => {
    expect(nextThumbStage("image", "t", "i", 0)).toBe("waiting");
    // No thumbnail at all: the display photo is the first load.
    expect(nextThumbStage("thumb", null, "i", 0)).toBe("waiting");
  });

  test("retries exhaust to failed (initial-letter tile)", () => {
    expect(nextThumbStage("image", "t", "i", THUMB_MAX_RETRIES)).toBe("failed");
    expect(nextThumbStage("thumb", null, "i", THUMB_MAX_RETRIES)).toBe("failed");
  });
});

describe("thumbRetryDelayMs", () => {
  test("backoff grows per retry", () => {
    expect(thumbRetryDelayMs(0)).toBe(1500);
    expect(thumbRetryDelayMs(1)).toBe(3000);
    expect(thumbRetryDelayMs(2)).toBe(4500);
  });
});
