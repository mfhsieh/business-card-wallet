// Unit tests for the auto-growing / drag-resizable long-text
// block math (client/src/AutoGrowText.tsx).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  autoTextHeight,
  clampTextHeight,
  dragTextHeight,
  effectiveMaxHeight,
} from "../client/src/AutoGrowText";

describe("long-text block heights", () => {
  test("auto height fits content plus borders, within min/max", () => {
    // Short content: min height wins.
    expect(autoTextHeight(40, 2, 96, 480)).toBe(96);
    // Content under the cap: exact fit, no inner scrollbar.
    expect(autoTextHeight(300, 2, 96, 480)).toBe(302);
    // Very long content （診斷紀錄）: capped, scrolls internally.
    expect(autoTextHeight(5000, 2, 120, 320)).toBe(320);
  });

  test("cap is the smaller of px and viewport-height limits", () => {
    // Desktop: 75vh of 1000 = 750, so the 640px cap wins.
    expect(effectiveMaxHeight(640, 75, 1000, 1)).toBe(640);
    // Phone: 75vh of 700 = 525, so the vh cap wins.
    expect(effectiveMaxHeight(640, 75, 700, 1)).toBe(525);
    // 診斷紀錄 stricter cap on a phone: 45vh of 700 = 315 < 320.
    expect(effectiveMaxHeight(320, 45, 700, 1)).toBe(315);
    // Zoomed page （字型大小大 1.1): vh cap converts to layout px.
    expect(effectiveMaxHeight(640, 75, 700, 1.1)).toBeCloseTo(525 / 1.1);
    // Unknown viewport: fall back to the px cap.
    expect(effectiveMaxHeight(640, 75, 0, 1)).toBe(640);
  });

  test("dragging extends and shortens within min/max", () => {
    expect(dragTextHeight(200, 80, 1, 96, 480)).toBe(280);
    expect(dragTextHeight(200, -60, 1, 96, 480)).toBe(140);
    // Cannot drag past the cap or below the minimum.
    expect(dragTextHeight(200, 9999, 1, 96, 480)).toBe(480);
    expect(dragTextHeight(200, -9999, 1, 96, 480)).toBe(96);
    // Pointer deltas are visual px: divided by the page zoom.
    expect(dragTextHeight(200, 110, 1.1, 96, 480)).toBeCloseTo(300);
  });

  test("clamp guards non-finite heights", () => {
    expect(clampTextHeight(Number.NaN, 96, 480)).toBe(96);
    expect(clampTextHeight(200, 96, 480)).toBe(200);
  });
});
