// Unit tests for the card-photo lightbox transform math
// (client/src/PhotoLightbox.tsx).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  LIGHTBOX_MAX_SCALE,
  clampLightboxPan,
  clampLightboxScale,
  zoomAroundPoint,
} from "../client/src/PhotoLightbox";

describe("lightbox zoom math", () => {
  test("scale clamps to fit..max", () => {
    expect(clampLightboxScale(0.2)).toBe(1);
    expect(clampLightboxScale(2.5)).toBe(2.5);
    expect(clampLightboxScale(99)).toBe(LIGHTBOX_MAX_SCALE);
  });

  test("zooming around the centre keeps pan at zero", () => {
    const t = zoomAroundPoint({ scale: 1, tx: 0, ty: 0 }, 3, 0, 0);
    expect(t).toEqual({ scale: 3, tx: 0, ty: 0 });
  });

  test("the point under the cursor stays under the cursor", () => {
    // Content point at centre-relative (100, 50) when scale=1:
    // after zooming to 2 around it, translate must move it back.
    const t = zoomAroundPoint({ scale: 1, tx: 0, ty: 0 }, 2, 100, 50);
    expect(t.scale).toBe(2);
    expect(t.tx).toBe(-100);
    expect(t.ty).toBe(-50);
    // Screen position of that content point: tx + scale * 100.
    expect(t.tx + t.scale * 100).toBe(100);
    expect(t.ty + t.scale * 50).toBe(50);
  });

  test("zooming back out to fit recentres", () => {
    const zoomed = zoomAroundPoint({ scale: 1, tx: 0, ty: 0 }, 2, 100, 50);
    const back = zoomAroundPoint(zoomed, 1, 100, 50);
    expect(back).toEqual({ scale: 1, tx: 0, ty: 0 });
  });
});

describe("lightbox pan clamp", () => {
  test("fit image cannot be panned off centre", () => {
    const t = clampLightboxPan(
      { scale: 1, tx: 300, ty: -300 },
      800,
      500,
      1000,
      700,
    );
    expect(t.tx).toBe(0);
    expect(t.ty).toBe(0);
  });

  test("zoomed image pans within its overflow only", () => {
    // 800x500 at 2x in 1000x700: overflow (1600-1000)/2=300 x,
    // (1000-700)/2=150 y.
    const t = clampLightboxPan(
      { scale: 2, tx: 999, ty: -999 },
      800,
      500,
      1000,
      700,
    );
    expect(t.tx).toBe(300);
    expect(t.ty).toBe(-150);
    const inside = clampLightboxPan(
      { scale: 2, tx: 120, ty: -40 },
      800,
      500,
      1000,
      700,
    );
    expect(inside.tx).toBe(120);
    expect(inside.ty).toBe(-40);
  });
});
