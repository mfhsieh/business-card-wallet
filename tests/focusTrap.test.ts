// 對話框焦點陷阱純邏輯（client/src/focusTrap.ts）：Tab 循環
// 不離開對話框。
import { describe, expect, test } from "bun:test";
import { nextTrapFocusIndex } from "../client/src/focusTrap";

describe("nextTrapFocusIndex", () => {
  test("tab moves forward and wraps to the first", () => {
    expect(nextTrapFocusIndex(3, 0, false)).toBe(1);
    expect(nextTrapFocusIndex(3, 2, false)).toBe(0);
  });

  test("shift+tab moves backward and wraps to the last", () => {
    expect(nextTrapFocusIndex(3, 2, true)).toBe(1);
    expect(nextTrapFocusIndex(3, 0, true)).toBe(2);
  });

  test("focus outside the dialog re-enters at an end", () => {
    expect(nextTrapFocusIndex(3, -1, false)).toBe(0);
    expect(nextTrapFocusIndex(3, -1, true)).toBe(2);
    expect(nextTrapFocusIndex(3, 99, false)).toBe(0);
  });

  test("no focusable elements yields -1", () => {
    expect(nextTrapFocusIndex(0, -1, false)).toBe(-1);
    expect(nextTrapFocusIndex(0, 0, true)).toBe(-1);
  });
});
