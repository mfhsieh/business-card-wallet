// Unit tests for card-photo enhancement (client/src/imageCorrection.ts
// enhanceCardRgba): conservative white balance, percentile contrast
// with soft knees, mild unsharp masking. Synthetic card-like images:
// large flat paper area + dark text stripes.
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import { enhanceCardRgba } from "../client/src/imageCorrection";

type Rgb = [number, number, number];

function makeImage(
  width: number,
  height: number,
  paint: (x: number, y: number) => Rgb,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return data;
}

function pixel(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): Rgb {
  const idx = (y * width + x) * 4;
  return [data[idx] ?? 0, data[idx + 1] ?? 0, data[idx + 2] ?? 0];
}

const luminance = ([r, g, b]: Rgb) => 0.299 * r + 0.587 * g + 0.114 * b;
const spread = ([r, g, b]: Rgb) => Math.max(r, g, b) - Math.min(r, g, b);

describe("enhanceCardRgba", () => {
  test("warm dim card: cast reduced, paper brightened, text darkened, nothing clipped", () => {
    const width = 200;
    const height = 120;
    // Warm-lit white paper (170,150,125) with dark text stripes.
    const input = makeImage(width, height, (x, y) =>
      y % 20 < 4 && x > 20 && x < 180 ? [55, 48, 42] : [170, 150, 125],
    );
    const before = new Uint8ClampedArray(input);
    const out = enhanceCardRgba(input, width, height);

    // Input not mutated, alpha preserved.
    expect(input).toEqual(before);
    expect(out[3]).toBe(255);

    const paperIn = pixel(input, width, 10, 10);
    const paperOut = pixel(out, width, 10, 10);
    const textIn = pixel(input, width, 100, 20);
    const textOut = pixel(out, width, 100, 21);
    // White balance: channel spread shrinks but is not erased to
    // pure grey in one step (conservative/damped).
    expect(spread(paperOut)).toBeLessThan(spread(paperIn));
    expect(spread(paperOut)).toBeGreaterThan(0);
    // Contrast: paper brighter, text darker, wider separation.
    expect(luminance(paperOut)).toBeGreaterThan(luminance(paperIn));
    expect(luminance(textOut)).toBeLessThan(luminance(textIn));
    expect(luminance(paperOut) - luminance(textOut)).toBeGreaterThan(
      luminance(paperIn) - luminance(textIn),
    );
    // Soft knees: no flat clipping at either end.
    expect(Math.max(...paperOut)).toBeLessThan(255);
    expect(Math.min(...textOut)).toBeGreaterThan(0);
  });

  test("saturated colour card keeps its hue (no aggressive neutralisation)", () => {
    const width = 200;
    const height = 120;
    // Deep blue card, white text stripes: blue must stay dominant.
    const input = makeImage(width, height, (x, y) =>
      y % 20 < 4 && x > 20 && x < 180 ? [240, 242, 245] : [28, 66, 178],
    );
    const out = enhanceCardRgba(input, width, height);
    const blue = pixel(out, width, 10, 10);
    expect(blue[2]).toBeGreaterThan(blue[0] + 80);
    expect(blue[2]).toBeGreaterThan(blue[1] + 60);
    // White text stays near-white and unclipped.
    const text = pixel(out, width, 100, 21);
    expect(luminance(text)).toBeGreaterThan(235);
    expect(Math.max(...text)).toBeLessThanOrEqual(255);
  });

  test("already full-range image: extremes are not pushed into clipped plateaus", () => {
    const width = 200;
    const height = 120;
    // Mostly mid paper/text with 1% pure black and 1% pure white,
    // so the percentile range is already ~full and tone stays put.
    const input = makeImage(width, height, (x, y) => {
      if (y < 2) return [0, 0, 0];
      if (y >= height - 2) return [255, 255, 255];
      return y % 20 < 4 && x > 20 && x < 180
        ? [40, 40, 40]
        : [238, 238, 238];
    });
    const out = enhanceCardRgba(input, width, height);
    const countAt = (data: Uint8ClampedArray, value: number) => {
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === value) n++;
      }
      return n;
    };
    // No new clipped area beyond what the input already had
    // (unsharp edge overshoot may touch a few edge pixels).
    expect(countAt(out, 255)).toBeLessThanOrEqual(countAt(input, 255) + width);
    expect(countAt(out, 0)).toBeLessThanOrEqual(countAt(input, 0) + width);
    // Paper stays paper-coloured, text stays dark.
    expect(luminance(pixel(out, width, 10, 10))).toBeGreaterThan(225);
    expect(luminance(pixel(out, width, 100, 21))).toBeLessThan(60);
  });

  test("unsharp masking crisps a text-like edge without moving flat areas", () => {
    const width = 200;
    const height = 60;
    // Left half grey 80, right half 180, with black/white rows
    // pinning the percentile range full so only sharpening acts.
    const input = makeImage(width, height, (x, y) => {
      if (y < 2) return [0, 0, 0];
      if (y >= height - 2) return [255, 255, 255];
      const v = x < width / 2 ? 80 : 180;
      return [v, v, v];
    });
    const out = enhanceCardRgba(input, width, height);
    // Flat areas unchanged (dead-zone + no tone/WB shift).
    expect(pixel(out, width, 20, 30)[0]).toBe(80);
    expect(pixel(out, width, 180, 30)[0]).toBe(180);
    // Edge overshoot on both sides of the step.
    expect(pixel(out, width, width / 2 - 1, 30)[0]).toBeLessThan(80);
    expect(pixel(out, width, width / 2, 30)[0]).toBeGreaterThan(180);
    // Overshoot is mild, not a harsh halo.
    expect(pixel(out, width, width / 2 - 1, 30)[0]).toBeGreaterThan(55);
    expect(pixel(out, width, width / 2, 30)[0]).toBeLessThan(205);
  });

  test("flat image passes through essentially unchanged", () => {
    const width = 64;
    const height = 64;
    const input = makeImage(width, height, () => [200, 200, 200]);
    const out = enhanceCardRgba(input, width, height);
    expect(pixel(out, width, 32, 32)).toEqual([200, 200, 200]);
  });

  test("tiny images are returned unenhanced", () => {
    const input = makeImage(4, 4, () => [170, 150, 125]);
    const out = enhanceCardRgba(input, 4, 4);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });
});
