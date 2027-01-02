// Shared card-photo pixel math — the ONE copy both sides run
// (extracted 2026-12-26 for the batch enhancement of existing cards:
// the client enhances on canvas at scan/crop time, the server action
// enhanceExistingCardPhotos rebuilds + enhances stored photos with
// jpeg-js; two copies would drift). Pure RGBA functions only — no
// DOM, no server APIs — so the client bundle and the server actions
// import the same module, like normalize.ts. Unit tests:
// tests/imageEnhance.test.ts, tests/cardPhoto.test.ts.

import {
  FRAMING_BLOCK_SIZE,
  FRAMING_BLOCK_THRESHOLD,
  FRAMING_MEAN_THRESHOLD,
  FRAMING_THUMB_WIDTH,
} from "./framingThresholds";

export type CardPoint = { x: number; y: number };

export type RgbaImage = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

/** Side lengths of a quad ordered TL, TR, BR, BL. */
export function quadSideLengths(points: CardPoint[]): number[] {
  return points.map((p, i) => {
    const q = points[(i + 1) % points.length] as CardPoint;
    return Math.hypot(q.x - p.x, q.y - p.y);
  });
}

/** Rotate a crop quad (TL, TR, BR, BL, normalised 0–1 against the
 * original photo) by a quarter turn, so the quad keeps pointing at
 * the same card corners after the original itself is rotated.
 * Rotation must be composed into BOTH the original and the quad
 * (2026-12-27 兩張直式名片直式名片：rotation used to change only
 * the display photo, so 調整裁切 reopened on the unrotated original
 * and applying the crop silently discarded the manual rotation,
 * leaving the card landscape again whenever the orientation check
 * then misjudged it). Non-quarter-turn angles return a copy. */
export function rotateCropQuad(
  quad: CardPoint[],
  degreesClockwise: number,
): CardPoint[] {
  const normalized = ((Math.round(degreesClockwise / 90) * 90) % 360 + 360) % 360;
  const [tl, tr, br, bl] = quad;
  if (!tl || !tr || !br || !bl || normalized === 0) {
    return quad.map((p) => ({ ...p }));
  }
  if (normalized === 90) {
    // (x, y) -> (1 - y, x); old BL becomes the new TL, and so on.
    return [bl, tl, tr, br].map((p) => ({ x: 1 - p.y, y: p.x }));
  }
  if (normalized === 180) {
    return [br, bl, tl, tr].map((p) => ({ x: 1 - p.x, y: 1 - p.y }));
  }
  // 270 clockwise: (x, y) -> (y, 1 - x); old TR becomes the new TL.
  return [tr, br, bl, tl].map((p) => ({ x: p.y, y: 1 - p.x }));
}

/** Rotate RGBA pixels by a quarter turn (server-side photo repair;
 * the client rotates on canvas). Non-quarter-turn angles return a
 * copy. Alpha is preserved; the input is not mutated. */
export function rotateRgbaQuarterTurns(
  image: RgbaImage,
  degreesClockwise: number,
): RgbaImage {
  const normalized = ((Math.round(degreesClockwise / 90) * 90) % 360 + 360) % 360;
  const { data, width, height } = image;
  if (normalized === 0) {
    return { data: new Uint8ClampedArray(data), width, height };
  }
  const outWidth = normalized === 180 ? width : height;
  const outHeight = normalized === 180 ? height : width;
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      let dx: number;
      let dy: number;
      if (normalized === 90) {
        dx = height - 1 - y;
        dy = x;
      } else if (normalized === 180) {
        dx = width - 1 - x;
        dy = height - 1 - y;
      } else {
        dx = y;
        dy = width - 1 - x;
      }
      const dst = (dy * outWidth + dx) * 4;
      out[dst] = data[src] ?? 0;
      out[dst + 1] = data[src + 1] ?? 0;
      out[dst + 2] = data[src + 2] ?? 0;
      out[dst + 3] = data[src + 3] ?? 255;
    }
  }
  return { data: out, width: outWidth, height: outHeight };
}

/** True when the crop quad is the whole frame (display photo is the
 * original, nothing cropped away). Small epsilon for float noise. */
export function isFullFrameQuad(quad: CardPoint[] | null): boolean {
  if (!quad || quad.length !== 4) return false;
  const frame = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  return quad.every((p, i) => {
    const f = frame[i] as CardPoint;
    return Math.abs(p.x - f.x) < 0.001 && Math.abs(p.y - f.y) < 0.001;
  });
}

// ---------------------------------------------------------------------------
// Card-photo enhancement (2026-12-26 user「可以加上影像強化流程嗎？
// 針對名片這種影像類型」): applied to the cropped display/recognition
// photo only — never to the stored original. Cards saved before it
// existed pick it up on re-crop or re-recognition, or through the
// batch enhanceExistingCardPhotos action (2026-12-26 user「可以套用
// 在現有名片嗎？」), tracked by the photoEnhanced flag so no card is
// ever enhanced twice.
//
// Three conservative steps, tuned for printed cards (large flat paper
// area, small dark text, often a coloured band/logo):
// 1. White balance from near-neutral bright pixels (the paper, or
//    white text on a dark card): per-channel gains clamped to
//    0.90–1.10 and damped to 50%, so a warm-lit white card loses its
//    cast but a beige/coloured card is not neutralised away. When
//    too few neutral pixels exist (saturated card), no WB at all.
// 2. Percentile contrast: gain from the 1st–99th luminance
//    percentiles (robust to a few black/white specks), capped at
//    1.30× around the percentile midpoint, through a soft-knee curve
//    that compresses toward 0/255 asymptotically instead of clipping
//    highlights/shadows into flat plateaus. One LUT for all channels
//    keeps hues intact.
// 3. Mild unsharp masking (3×3 Gaussian, amount 0.32, small
//    dead-zone so flat paper JPEG noise is not amplified) to restore
//    text-edge crispness lost to perspective-warp resampling.
// Pure RGBA function for testability; alpha is preserved and the
// input is not mutated.
export function enhanceCardRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const total = width * height;
  if (width < 8 || height < 8 || data.length < total * 4) {
    return new Uint8ClampedArray(data);
  }

  // Sampled statistics (~200k samples is plenty for percentiles and
  // paper colour, and keeps this fast on a phone).
  const stride = Math.max(1, Math.floor(total / 200_000));
  const hist = new Array<number>(256).fill(0);
  let samples = 0;
  let neutralCount = 0;
  let neutralR = 0;
  let neutralG = 0;
  let neutralB = 0;
  for (let i = 0; i < total; i += stride) {
    const idx = i * 4;
    const r = data[idx] ?? 0;
    const g = data[idx + 1] ?? 0;
    const b = data[idx + 2] ?? 0;
    const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    hist[lum] = (hist[lum] ?? 0) + 1;
    samples++;
    const saturation = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum >= 80 && lum <= 250 && saturation <= 64) {
      neutralCount++;
      neutralR += r;
      neutralG += g;
      neutralB += b;
    }
  }
  if (samples === 0) return new Uint8ClampedArray(data);

  let gainR = 1;
  let gainG = 1;
  let gainB = 1;
  if (neutralCount >= Math.max(200, samples * 0.02)) {
    const meanR = neutralR / neutralCount;
    const meanG = neutralG / neutralCount;
    const meanB = neutralB / neutralCount;
    const target = (meanR + meanG + meanB) / 3;
    const dampedGain = (mean: number): number => {
      if (mean <= 0) return 1;
      const clamped = Math.min(1.1, Math.max(0.9, target / mean));
      return 1 + (clamped - 1) * 0.5;
    };
    gainR = dampedGain(meanR);
    gainG = dampedGain(meanG);
    gainB = dampedGain(meanB);
  }

  const percentile = (fraction: number): number => {
    const wanted = samples * fraction;
    let seen = 0;
    for (let i = 0; i < 256; i++) {
      seen += hist[i] ?? 0;
      if (seen >= wanted) return i;
    }
    return 255;
  };
  const lo = percentile(0.01);
  const hi = percentile(0.99);
  const range = hi - lo;
  // Already full-range: leave tone alone. Very flat (range < 50):
  // stretching would mostly amplify noise/compression artefacts.
  const contrastGain =
    range >= 50 && range < 240 ? Math.min(1.3, 240 / range) : 1;
  const pivot = (lo + hi) / 2;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    // No contrast gain: identity, so an already bright card's white
    // paper is not dulled by the soft knees below.
    if (contrastGain === 1) {
      lut[v] = v;
      continue;
    }
    let y = pivot + (v - pivot) * contrastGain;
    // Soft knees: compress asymptotically toward 0/255 rather than
    // clipping, so paper texture and dark print keep gradation.
    if (y > 240) y = 240 + 15 * (1 - Math.exp(-(y - 240) / 15));
    else if (y < 15) y = 15 - 15 * (1 - Math.exp(-(15 - y) / 15));
    lut[v] = Math.round(y);
  }

  const toned = new Uint8ClampedArray(data.length);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    toned[idx] = lut[Math.min(255, Math.round((data[idx] ?? 0) * gainR))] ?? 0;
    toned[idx + 1] =
      lut[Math.min(255, Math.round((data[idx + 1] ?? 0) * gainG))] ?? 0;
    toned[idx + 2] =
      lut[Math.min(255, Math.round((data[idx + 2] ?? 0) * gainB))] ?? 0;
    toned[idx + 3] = data[idx + 3] ?? 255;
  }

  // Unsharp masking against a 3×3 Gaussian blur, edge-replicated.
  const out = new Uint8ClampedArray(data.length);
  const amount = 0.32;
  const deadZone = 2;
  for (let y = 0; y < height; y++) {
    const yUp = Math.max(0, y - 1) * width;
    const yMid = y * width;
    const yDown = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) {
      const xLeft = Math.max(0, x - 1);
      const xRight = Math.min(width - 1, x + 1);
      const idx = (yMid + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = toned[idx + c] ?? 0;
        const blur =
          ((toned[(yUp + xLeft) * 4 + c] ?? 0) +
            2 * (toned[(yUp + x) * 4 + c] ?? 0) +
            (toned[(yUp + xRight) * 4 + c] ?? 0) +
            2 * (toned[(yMid + xLeft) * 4 + c] ?? 0) +
            4 * center +
            2 * (toned[(yMid + xRight) * 4 + c] ?? 0) +
            (toned[(yDown + xLeft) * 4 + c] ?? 0) +
            2 * (toned[(yDown + x) * 4 + c] ?? 0) +
            (toned[(yDown + xRight) * 4 + c] ?? 0)) /
          16;
        const diff = center - blur;
        // Clamp the overshoot inside 1–254 so sharpening itself
        // never creates a clipped plateau at text edges.
        const sharpened =
          Math.abs(diff) <= deadZone
            ? center
            : Math.min(
                254,
                Math.max(
                  1,
                  center +
                    Math.sign(diff) * (Math.abs(diff) - deadZone) * amount,
                ),
              );
        out[idx + c] = Math.round(sharpened);
      }
      out[idx + 3] = toned[idx + 3] ?? 255;
    }
  }
  return out;
}

function solveLinearSystem(matrix: number[][], vector: number[]): number[] | null {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i] as number]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row]?.[col] ?? 0) > Math.abs(a[pivot]?.[col] ?? 0)) pivot = row;
    }
    if (Math.abs(a[pivot]?.[col] ?? 0) < 1e-12) return null;
    const swap = a[col] as number[];
    a[col] = a[pivot] as number[];
    a[pivot] = swap;
    const pivotRow = a[col] as number[];
    const pivotVal = pivotRow[col] as number;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = (a[row]?.[col] ?? 0) / pivotVal;
      if (factor === 0) continue;
      const target = a[row] as number[];
      for (let k = col; k <= n; k++) {
        target[k] = (target[k] ?? 0) - factor * (pivotRow[k] ?? 0);
      }
    }
  }
  return a.map((row, i) => (row[n] ?? 0) / (row[i] ?? 1));
}

/**
 * Perspective-warp a quadrilateral region of an RGBA image into a
 * rectangle (the card, straightened). Pure function for testability.
 * quadPx corners are TL, TR, BR, BL in source pixels.
 */
export function warpQuadRgba(
  src: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  quadPx: CardPoint[],
  // Output long-edge cap (default the stored-photo 1600px). The
  // monthly-backup slimming verification warps straight from the
  // full original to an 800px output instead of box-resizing the
  // original first (2026-12-28 timeout fix: the resize scanned
  // every source pixel for a comparison that only reads 200px).
  maxEdge = 1600,
): { data: Uint8ClampedArray; width: number; height: number } | null {
  if (quadPx.length !== 4) return null;
  const sides = quadSideLengths(quadPx);
  let outWidth = Math.round(((sides[0] ?? 0) + (sides[2] ?? 0)) / 2);
  let outHeight = Math.round(((sides[1] ?? 0) + (sides[3] ?? 0)) / 2);
  if (outWidth < 40 || outHeight < 40) return null;
  const cap = Math.min(1, maxEdge / Math.max(outWidth, outHeight));
  outWidth = Math.max(40, Math.round(outWidth * cap));
  outHeight = Math.max(40, Math.round(outHeight * cap));

  const dst: CardPoint[] = [
    { x: 0, y: 0 },
    { x: outWidth - 1, y: 0 },
    { x: outWidth - 1, y: outHeight - 1 },
    { x: 0, y: outHeight - 1 },
  ];
  // Homography mapping output rectangle → source quad (inverse warp).
  const matrix: number[][] = [];
  const vector: number[] = [];
  for (let i = 0; i < 4; i++) {
    const d = dst[i] as CardPoint;
    const s = quadPx[i] as CardPoint;
    matrix.push([d.x, d.y, 1, 0, 0, 0, -s.x * d.x, -s.x * d.y]);
    vector.push(s.x);
    matrix.push([0, 0, 0, d.x, d.y, 1, -s.y * d.x, -s.y * d.y]);
    vector.push(s.y);
  }
  const h = solveLinearSystem(matrix, vector);
  if (!h) return null;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number, number, number, number, number, number, number, number,
  ];

  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const den = h6 * x + h7 * y + 1;
      if (Math.abs(den) < 1e-12) continue;
      const sx = Math.min(srcWidth - 1, Math.max(0, (h0 * x + h1 * y + h2) / den));
      const sy = Math.min(srcHeight - 1, Math.max(0, (h3 * x + h4 * y + h5) / den));
      const x0 = Math.min(srcWidth - 2, Math.floor(sx));
      const y0 = Math.min(srcHeight - 2, Math.floor(sy));
      const fx = sx - x0;
      const fy = sy - y0;
      const outIdx = (y * outWidth + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top =
          (src[(y0 * srcWidth + x0) * 4 + c] ?? 0) * (1 - fx) +
          (src[(y0 * srcWidth + x0 + 1) * 4 + c] ?? 0) * fx;
        const bottom =
          (src[((y0 + 1) * srcWidth + x0) * 4 + c] ?? 0) * (1 - fx) +
          (src[((y0 + 1) * srcWidth + x0 + 1) * 4 + c] ?? 0) * fx;
        out[outIdx + c] = Math.round(top * (1 - fy) + bottom * fy);
      }
    }
  }
  return { data: out, width: outWidth, height: outHeight };
}

// Same framing? Aspect must agree and both the whole-image
// colour mean and the worst local block mean must be tiny.
// The block check (2027-01-02 review H1) prevents a small
// logo/number/colour patch from being averaged away by an
// otherwise identical card. Thumbnails are 400px long-edge box
// averages; blocks are 20×20 thumbnail pixels.

function colorThumbRgba(image: RgbaImage): {
  rgb: Uint8Array;
  w: number;
  h: number;
} {
  // Bound the long edge to FRAMING_THUMB_WIDTH so extreme vertical strips
  // (e.g. 8×8000) cannot allocate hundreds of megabytes.
  const longEdge = Math.max(image.width, image.height);
  const scale = FRAMING_THUMB_WIDTH / longEdge;
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const rgb = new Uint8Array(w * h * 3);
  for (let ty = 0; ty < h; ty++) {
    const y0 = Math.floor((ty * image.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * image.height) / h));
    for (let tx = 0; tx < w; tx++) {
      const x0 = Math.floor((tx * image.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * image.width) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * image.width + x) * 4;
          r += image.data[idx] ?? 0;
          g += image.data[idx + 1] ?? 0;
          b += image.data[idx + 2] ?? 0;
          count++;
        }
      }
      const out = (ty * w + tx) * 3;
      const divisor = Math.max(1, count);
      rgb[out] = Math.round(r / divisor);
      rgb[out + 1] = Math.round(g / divisor);
      rgb[out + 2] = Math.round(b / divisor);
    }
  }
  return { rgb, w, h };
}

export type FramingMetrics = {
  /** Mean absolute per-channel colour difference, 0–255. */
  mean: number;
  /** Worst 20×20 block's mean absolute colour difference. */
  blockMax: number;
};

export function framingMetricsRgba(
  a: RgbaImage,
  b: RgbaImage,
): FramingMetrics | null {
  if (a.width < 1 || a.height < 1 || b.width < 1 || b.height < 1) return null;
  if (Math.abs(a.width / a.height - b.width / b.height) > 0.03) return null;
  const ta = colorThumbRgba(a);
  const tb = colorThumbRgba(b);
  if (Math.abs(ta.w - tb.w) > 4 || Math.abs(ta.h - tb.h) > 4) return null;
  const cols = Math.min(ta.w, tb.w);
  const rows = Math.min(ta.h, tb.h);
  const blockCols = Math.ceil(cols / FRAMING_BLOCK_SIZE);
  const blockRows = Math.ceil(rows / FRAMING_BLOCK_SIZE);
  const blockSums = new Float64Array(blockCols * blockRows);
  const blockCounts = new Uint32Array(blockCols * blockRows);
  let sum = 0;
  for (let y = 0; y < rows; y++) {
    const blockRow = Math.floor(y / FRAMING_BLOCK_SIZE);
    for (let x = 0; x < cols; x++) {
      const idxA = (y * ta.w + x) * 3;
      const idxB = (y * tb.w + x) * 3;
      const diff =
        (Math.abs((ta.rgb[idxA] ?? 0) - (tb.rgb[idxB] ?? 0)) +
          Math.abs((ta.rgb[idxA + 1] ?? 0) - (tb.rgb[idxB + 1] ?? 0)) +
          Math.abs((ta.rgb[idxA + 2] ?? 0) - (tb.rgb[idxB + 2] ?? 0))) /
        3;
      sum += diff;
      const block =
        blockRow * blockCols + Math.floor(x / FRAMING_BLOCK_SIZE);
      blockSums[block] = (blockSums[block] ?? 0) + diff;
      blockCounts[block] = (blockCounts[block] ?? 0) + 1;
    }
  }
  let blockMax = 0;
  for (let i = 0; i < blockSums.length; i++) {
    const count = blockCounts[i] ?? 0;
    if (count > 0) {
      blockMax = Math.max(blockMax, (blockSums[i] ?? 0) / count);
    }
  }
  return { mean: sum / (rows * cols), blockMax };
}

export function sameFramingRgba(
  a: RgbaImage,
  b: RgbaImage,
  threshold = FRAMING_MEAN_THRESHOLD,
  blockThreshold = FRAMING_BLOCK_THRESHOLD,
): boolean {
  const metrics = framingMetricsRgba(a, b);
  return (
    metrics !== null &&
    metrics.mean <= threshold &&
    metrics.blockMax <= blockThreshold
  );
}
