// Card-photo correction: automatic card crop (edge/Hough quadrilateral
// detection + perspective warp, so only the card itself is kept, not the
// desk around it), quarter-turn rotation (direction judged by the
// detectOrientation action), small-angle deskew estimated locally
// with a text-line projection profile, and — after a crop — a
// conservative card-photo enhancement (clamped white balance from
// near-neutral paper pixels, percentile contrast with soft knees so
// highlights/shadows are not clipped flat, mild unsharp masking to
// offset the warp's resampling softness). Everything is conservative:
// when detection is weak or ambiguous the original pixels are kept and
// the user can adjust the crop corners or rotate manually in the
// confirm view, or restore the original photo. A quarter-turn
// rotation (manual or auto-orientation) is composed into the
// original photo and the crop quad as well as the display photo
// (rotateCropQuad), so re-cropping afterwards keeps the chosen
// orientation instead of reverting to the unrotated original
// (2026-12-27 兩張直式名片直式名片橫置、手動轉向後再裁切又
// 變回橫式）. The pre-crop original
// is never enhanced; only the cropped display/recognition photo is,
// and a persisted photoEnhanced flag records that it already was, so
// re-recognition never enhances twice and backup rebuilds reproduce
// exactly the display photo that was exported.

import {
  enhanceCardRgba,
  quadSideLengths,
  rotateCropQuad,
  warpQuadRgba,
  type CardPoint,
} from "../../server/src/cardPhoto";

// Pure pixel math (enhancement, perspective warp) lives in the shared
// server/src/cardPhoto.ts so the server batch enhancement runs the
// exact same code; re-exported here for existing client imports.
export { enhanceCardRgba, rotateCropQuad, warpQuadRgba, type CardPoint };

export type SkewEstimate = {
  /** Clockwise degrees to rotate the image so text lines run level. */
  correctionDegrees: number;
  /** Projection-score gain over leaving the image as-is (0.1 = +10%). */
  improvement: number;
};

function otsuThreshold(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const value of gray) hist[value] = (hist[value] ?? 0) + 1;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * (hist[i] ?? 0);
  let sumBackground = 0;
  let weightBackground = 0;
  let bestVariance = -1;
  let threshold = 127;
  for (let i = 0; i < 256; i++) {
    weightBackground += hist[i] ?? 0;
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;
    sumBackground += i * (hist[i] ?? 0);
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      threshold = i;
    }
  }
  return threshold;
}

/**
 * Estimate the small rotation that levels the text lines, by trying
 * candidate corrections and scoring how sharply ink pixels concentrate
 * into horizontal rows (sum of squared row counts). Returns null when
 * there is too little ink, the text looks vertical (still sideways), or
 * the best angle sits at the search boundary — all cases where rotating
 * would be a guess.
 */
export function estimateSkewCorrection(
  gray: Uint8Array,
  width: number,
  height: number,
): SkewEstimate | null {
  if (width < 40 || height < 40 || gray.length < width * height) return null;
  const threshold = otsuThreshold(gray);
  let darkCount = 0;
  for (const value of gray) if (value <= threshold) darkCount++;
  const darkFraction = darkCount / gray.length;
  // Ink is whichever side of the threshold is the minority (dark text on
  // light card, or light text on a dark card).
  const inkIsDark = darkFraction <= 0.5;
  const inkFraction = inkIsDark ? darkFraction : 1 - darkFraction;
  if (inkFraction < 0.003 || inkFraction > 0.45) return null;

  const cx = width / 2;
  const cy = height / 2;
  const xs: number[] = [];
  const ys: number[] = [];
  const stride = Math.max(1, Math.floor(darkCount / 50000));
  let seen = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = gray[y * width + x] ?? 255;
      const isInk = inkIsDark ? value <= threshold : value > threshold;
      if (!isInk) continue;
      seen++;
      if (seen % stride !== 0) continue;
      xs.push(x - cx);
      ys.push(y - cy);
    }
  }
  if (xs.length < 500) return null;

  const diagonal = Math.ceil(Math.hypot(width, height)) + 2;
  const score = (degrees: number, axis: "row" | "column"): number => {
    const rad = (degrees * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const bins = new Float64Array(diagonal);
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i] ?? 0;
      const y = ys[i] ?? 0;
      // Screen coordinates (y down): this matrix rotates visually
      // clockwise for positive angles, matching canvas rotate().
      const projected =
        axis === "row" ? x * sin + y * cos : x * cos - y * sin;
      const bin = Math.round(projected) + (diagonal >> 1);
      if (bin >= 0 && bin < diagonal) bins[bin] = (bins[bin] ?? 0) + 1;
    }
    let total = 0;
    for (const count of bins) total += count * count;
    return total;
  };

  // Text still running vertically means the quarter-turn was not (or
  // could not be) applied; a small deskew would only tilt it further.
  const rowScore0 = score(0, "row");
  if (score(0, "column") > rowScore0 * 1.2) return null;

  let bestAngle = 0;
  let bestScore = rowScore0;
  for (let angle = -15; angle <= 15; angle += 0.5) {
    const s = score(angle, "row");
    if (s > bestScore) {
      bestScore = s;
      bestAngle = angle;
    }
  }
  for (let angle = bestAngle - 0.5; angle <= bestAngle + 0.5; angle += 0.1) {
    const s = score(angle, "row");
    if (s > bestScore) {
      bestScore = s;
      bestAngle = angle;
    }
  }
  if (Math.abs(bestAngle) >= 14.5) return null;
  return {
    correctionDegrees: Math.round(bestAngle * 10) / 10,
    improvement: rowScore0 > 0 ? bestScore / rowScore0 - 1 : 0,
  };
}

// Input guards: a single photo file past 32 MB, or decoding past
// 60 MP / 16000px on an edge, is not a business-card photo this
// app can safely process on a phone (the stored photo is capped
// at 1600px anyway). Normal phone photos (including 48 MP
// captures) stay well inside these bounds.
export const MAX_PHOTO_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_PHOTO_PIXELS = 60_000_000;
export const MAX_PHOTO_EDGE = 16_000;
export const MAX_SOURCE_CANVAS_EDGE = 4_000;

export function photoDimensionsWithinLimits(
  width: number,
  height: number,
): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_PHOTO_EDGE &&
    height <= MAX_PHOTO_EDGE &&
    width * height <= MAX_PHOTO_PIXELS
  );
}

function assertPhotoDimensions(width: number, height: number): void {
  if (!photoDimensionsWithinLimits(width, height)) {
    throw new Error(
      "這張照片尺寸過大，無法處理，請改用較小的照片或直接拍照。",
    );
  }
}

/** Read pixel dimensions from the file header (PNG IHDR /
 * JPEG SOF) without decoding, so an oversized photo is
 * refused before the browser allocates a full-size bitmap
 * (2027-01-02 review residual: the size check ran after
 * decode). Returns null when the header is not recognised —
 * the post-decode check still applies then. */
export function photoHeaderDimensions(
  bytes: Uint8Array,
): { width: number; height: number } | null {
  // PNG: 8-byte signature, IHDR length+type, width/height BE.
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // JPEG: scan markers for a Start-Of-Frame segment.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1] ?? 0;
      // Standalone markers carry no length.
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length =
        ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
      if (length < 2) return null;
      const isSof =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (isSof) {
        const height =
          ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
        const width =
          ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
        return { width, height };
      }
      if (marker === 0xda) return null; // SOS: no SOF before scan data
      offset += 2 + length;
    }
  }
  return null;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error("無法讀取這張影像，請改用 JPG／PNG，或直接拍照。"));
    img.src = src;
  });
}

/** Decode an uploaded file into a canvas capped at maxSide (EXIF
 * orientation is applied by the browser's image decoder). */
export async function fileToCanvas(
  file: File,
  maxSide = 1600,
): Promise<HTMLCanvasElement> {
  if (file.size > MAX_PHOTO_FILE_BYTES) {
    throw new Error(
      "這張照片檔案過大（超過 32 MB），無法處理，請改用較小的照片或直接拍照。",
    );
  }
  // Header pre-check: refuse oversized dimensions before decode.
  const header = photoHeaderDimensions(
    new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()),
  );
  if (header) assertPhotoDimensions(header.width, header.height);
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    assertPhotoDimensions(img.naturalWidth, img.naturalHeight);
    const scale = Math.min(
      1,
      maxSide / Math.max(img.naturalWidth, img.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("影像處理失敗，請再試一次。");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function cornerColor(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext("2d");
  if (!ctx) return "#ffffff";
  const points: [number, number][] = [
    [0, 0],
    [canvas.width - 1, 0],
    [0, canvas.height - 1],
    [canvas.width - 1, canvas.height - 1],
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  for (const [x, y] of points) {
    const data = ctx.getImageData(x, y, 1, 1).data;
    r += data[0] ?? 255;
    g += data[1] ?? 255;
    b += data[2] ?? 255;
  }
  const n = points.length;
  return `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
}

/** Rotate a canvas by clockwise degrees, expanding the frame so nothing
 * is cropped; exposed corners take the photo's corner colour. */
export function rotateCanvas(
  source: HTMLCanvasElement,
  degreesClockwise: number,
): HTMLCanvasElement {
  const normalized = ((degreesClockwise % 360) + 360) % 360;
  if (normalized === 0) return source;
  const rad = (normalized * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(
    1,
    Math.ceil(source.width * cos + source.height * sin),
  );
  canvas.height = Math.max(
    1,
    Math.ceil(source.width * sin + source.height * cos),
  );
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("影像處理失敗，請再試一次。");
  ctx.fillStyle = cornerColor(source);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rad);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

/**
 * Level small-angle skew when the estimate is confident; otherwise
 * return the source untouched with correctionDegrees 0.
 */
export function deskewCanvas(source: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  correctionDegrees: number;
} {
  try {
    const scale = Math.min(1, 800 / Math.max(source.width, source.height));
    const probe = document.createElement("canvas");
    probe.width = Math.max(1, Math.round(source.width * scale));
    probe.height = Math.max(1, Math.round(source.height * scale));
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { canvas: source, correctionDegrees: 0 };
    ctx.drawImage(source, 0, 0, probe.width, probe.height);
    const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
    const gray = new Uint8Array(probe.width * probe.height);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = Math.round(
        0.299 * (data[i * 4] ?? 0) +
          0.587 * (data[i * 4 + 1] ?? 0) +
          0.114 * (data[i * 4 + 2] ?? 0),
      );
    }
    const estimate = estimateSkewCorrection(gray, probe.width, probe.height);
    if (
      !estimate ||
      Math.abs(estimate.correctionDegrees) < 0.4 ||
      estimate.improvement < 0.03
    ) {
      return { canvas: source, correctionDegrees: 0 };
    }
    return {
      canvas: rotateCanvas(source, estimate.correctionDegrees),
      correctionDegrees: estimate.correctionDegrees,
    };
  } catch {
    return { canvas: source, correctionDegrees: 0 };
  }
}

export function canvasToJpeg(canvas: HTMLCanvasElement): {
  dataBase64: string;
  previewUrl: string;
} {
  const previewUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { dataBase64: previewUrl.split(",")[1] ?? "", previewUrl };
}

/** Enhance a cropped card canvas; null when enhancement could not
 * run (caller keeps the unenhanced photo and does not set the
 * photoEnhanced flag). */
export function enhanceCardCanvas(
  source: HTMLCanvasElement,
): HTMLCanvasElement | null {
  try {
    const ctx = source.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const { data } = ctx.getImageData(0, 0, source.width, source.height);
    const enhanced = enhanceCardRgba(data, source.width, source.height);
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const outCtx = canvas.getContext("2d");
    if (!outCtx) return null;
    outCtx.putImageData(
      new ImageData(enhanced, source.width, source.height),
      0,
      0,
    );
    return canvas;
  } catch {
    return null;
  }
}

/** Manual quarter-turn of the currently previewed photo (data URL or
 * same-origin blob URL of a saved card). */
export async function rotateImageSource(
  src: string,
  degreesClockwise: number,
): Promise<{ dataBase64: string; previewUrl: string }> {
  const canvas = await imageSourceToCanvas(src);
  return canvasToJpeg(rotateCanvas(canvas, degreesClockwise));
}

// ---------------------------------------------------------------------------
// Card quadrilateral detection (crop to the card, drop the background)
//
// Pipeline on a downscaled grayscale copy: blur → gradient magnitude →
// Hough transform for straight lines → candidate quadrilaterals from two
// pairs of roughly-parallel lines → validate (convex, card-like aspect,
// area) and score by how much strong edge actually runs along each side.
// The best quad's sides are then snapped outward to a stronger parallel
// edge when one sits just outside (e.g. a coloured band at the card edge
// whose inner boundary is the strongest line). Returns null when nothing
// passes the support thresholds — the caller keeps the original photo.
//
// Prototyped and verified 2026-12-24 against the user's real photo (card
// rotated 90°, right half of frame, desk background: corners found with
// ~1.0 edge support) and synthetic scenes (rotated/tilted/dark card, no
// card → null).


export type CardQuadDetection = {
  /** Corners normalised to 0–1, ordered TL, TR, BR, BL. */
  corners: CardPoint[];
  /** Mean fraction of each side backed by a strong edge (0–1). */
  support: number;
  /** Quad area as a fraction of the whole frame. */
  areaFraction: number;
};

/** The whole frame as a crop quad: the range saved when the display
 * photo IS the original (automatic detection found no boundary, so
 * nothing was cropped away). Persisting this instead of null keeps
 * 調整裁切 opening on the saved range — a null range made the editor
 * re-run detection on reopen, which could find a boundary the scan
 * missed and show a range different from the saved photo (某名片
 * id 72, 2026-12-25). Same full-frame quad 某名片 was
 * backfilled with. */
export function fullFrameCropQuad(): CardPoint[] {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

/** Inset rectangle used as the starting quad for manual adjustment when
 * automatic detection found nothing. */
export function defaultCropQuad(): CardPoint[] {
  return [
    { x: 0.08, y: 0.08 },
    { x: 0.92, y: 0.08 },
    { x: 0.92, y: 0.92 },
    { x: 0.08, y: 0.92 },
  ];
}

function boxBlurGray(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    let acc = 0;
    for (let x = -radius; x <= radius; x++) {
      acc += src[y * width + Math.min(width - 1, Math.max(0, x))] ?? 0;
    }
    for (let x = 0; x < width; x++) {
      tmp[y * width + x] = acc / span;
      const leave = src[y * width + Math.max(0, x - radius)] ?? 0;
      const enter = src[y * width + Math.min(width - 1, x + radius + 1)] ?? 0;
      acc += enter - leave;
    }
  }
  for (let x = 0; x < width; x++) {
    let acc = 0;
    for (let y = -radius; y <= radius; y++) {
      acc += tmp[Math.min(height - 1, Math.max(0, y)) * width + x] ?? 0;
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = acc / span;
      const leave = tmp[Math.max(0, y - radius) * width + x] ?? 0;
      const enter = tmp[Math.min(height - 1, y + radius + 1) * width + x] ?? 0;
      acc += enter - leave;
    }
  }
  return out;
}

type HoughLine = {
  thetaDeg: number;
  rho: number;
  votes: number;
  cos: number;
  sin: number;
};

function angleDiff180(a: number, b: number): number {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

function intersectLines(a: HoughLine, b: HoughLine): CardPoint | null {
  const det = a.cos * b.sin - b.cos * a.sin;
  if (Math.abs(det) < 1e-6) return null;
  return {
    x: (a.rho * b.sin - b.rho * a.sin) / det,
    y: (b.rho * a.cos - a.rho * b.cos) / det,
  };
}

/** Order four corners TL, TR, BR, BL (clockwise in screen coordinates). */
export function orderQuadCorners(points: CardPoint[]): CardPoint[] {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  const sorted = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );
  let start = 0;
  let best = Infinity;
  sorted.forEach((p, i) => {
    if (p.x + p.y < best) {
      best = p.x + p.y;
      start = i;
    }
  });
  const ordered = sorted.map((_, i) => sorted[(start + i) % sorted.length] as CardPoint);
  // Shoelace sign: TL→TR→BR→BL is positive with y pointing down.
  let area2 = 0;
  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i] as CardPoint;
    const q = ordered[(i + 1) % ordered.length] as CardPoint;
    area2 += p.x * q.y - q.x * p.y;
  }
  if (area2 < 0) {
    return [ordered[0] as CardPoint, ordered[3] as CardPoint, ordered[2] as CardPoint, ordered[1] as CardPoint];
  }
  return ordered;
}

function quadArea(points: CardPoint[]): number {
  let area2 = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i] as CardPoint;
    const q = points[(i + 1) % points.length] as CardPoint;
    area2 += p.x * q.y - q.x * p.y;
  }
  return Math.abs(area2) / 2;
}

function isConvexQuad(points: CardPoint[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = points[i] as CardPoint;
    const b = points[(i + 1) % 4] as CardPoint;
    const c = points[(i + 2) % 4] as CardPoint;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) return false;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
    // Interior angle between 50° and 130° (perspective, not a sliver).
    const v1x = a.x - b.x;
    const v1y = a.y - b.y;
    const v2x = c.x - b.x;
    const v2y = c.y - b.y;
    const cos =
      (v1x * v2x + v1y * v2y) /
      (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
    if (cos > 0.64 || cos < -0.64) return false;
  }
  return true;
}

/**
 * Detect the business card's four corners in a grayscale image.
 * Pure function (no DOM) so it can be tested outside the browser.
 * Returns normalised corners, or null when no quadrilateral is backed
 * by enough edge evidence.
 */
export function detectCardQuad(
  grayIn: Uint8Array,
  width: number,
  height: number,
): CardQuadDetection | null {
  if (width < 80 || height < 80 || grayIn.length < width * height) return null;
  let gray = new Float32Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = grayIn[i] ?? 0;
  gray = boxBlurGray(boxBlurGray(gray, width, height, 2), width, height, 2);

  const gx = new Float32Array(width * height);
  const gy = new Float32Array(width * height);
  const mag = new Float32Array(width * height);
  const hist = new Array<number>(256).fill(0);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const dx = (gray[i + 1] ?? 0) - (gray[i - 1] ?? 0);
      const dy = (gray[i + width] ?? 0) - (gray[i - width] ?? 0);
      gx[i] = dx;
      gy[i] = dy;
      const m = Math.hypot(dx, dy);
      mag[i] = m;
      const bin = Math.min(255, Math.round(m));
      hist[bin] = (hist[bin] ?? 0) + 1;
    }
  }
  // Edge threshold: 97th percentile of gradient magnitude, floored so a
  // flat desk scene does not promote noise to "edges".
  let cumulative = 0;
  let p97 = 255;
  const target = width * height * 0.97;
  for (let i = 0; i < 256; i++) {
    cumulative += hist[i] ?? 0;
    if (cumulative >= target) {
      p97 = i;
      break;
    }
  }
  const edgeThreshold = Math.max(22, p97);

  const edgeX: number[] = [];
  const edgeY: number[] = [];
  const edgeW: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const m = mag[y * width + x] ?? 0;
      if (m > edgeThreshold) {
        edgeX.push(x);
        edgeY.push(y);
        edgeW.push(Math.min(m, 120));
      }
    }
  }
  if (edgeX.length < 300) return null;
  const stride = Math.max(1, Math.floor(edgeX.length / 45000));

  // Hough transform over normal angle theta (0–179°) and rho (1px bins).
  const diag = Math.ceil(Math.hypot(width, height)) + 2;
  const rhoBins = 2 * diag + 1;
  const acc = new Float32Array(180 * rhoBins);
  const cosT = new Float64Array(180);
  const sinT = new Float64Array(180);
  for (let t = 0; t < 180; t++) {
    cosT[t] = Math.cos((t * Math.PI) / 180);
    sinT[t] = Math.sin((t * Math.PI) / 180);
  }
  for (let i = 0; i < edgeX.length; i += stride) {
    const x = edgeX[i] as number;
    const y = edgeY[i] as number;
    const w = edgeW[i] as number;
    for (let t = 0; t < 180; t++) {
      const rho = Math.round(x * (cosT[t] as number) + y * (sinT[t] as number)) + diag;
      acc[t * rhoBins + rho] = (acc[t * rhoBins + rho] ?? 0) + w;
    }
  }

  // Peak picking with non-maximum suppression (theta ±6°, rho ±12px;
  // wrapping theta past 0/180 flips the rho sign).
  const work = new Float32Array(acc);
  const lines: HoughLine[] = [];
  for (let peak = 0; peak < 44; peak++) {
    let bestIdx = -1;
    let bestVal = 0;
    for (let i = 0; i < work.length; i++) {
      const v = work[i] ?? 0;
      if (v > bestVal) {
        bestVal = v;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || bestVal <= 0) break;
    if (lines.length >= 12 && bestVal < (lines[0]?.votes ?? 0) * 0.08) break;
    const theta = Math.floor(bestIdx / rhoBins);
    const rhoBin = bestIdx % rhoBins;
    lines.push({
      thetaDeg: theta,
      rho: rhoBin - diag,
      votes: bestVal,
      cos: cosT[theta] as number,
      sin: sinT[theta] as number,
    });
    for (let dt = -6; dt <= 6; dt++) {
      const raw = theta + dt;
      const tt = ((raw % 180) + 180) % 180;
      const centre = raw === tt ? rhoBin : 2 * diag - rhoBin;
      for (let dr = -12; dr <= 12; dr++) {
        const rr = centre + dr;
        if (rr >= 0 && rr < rhoBins) work[tt * rhoBins + rr] = 0;
      }
    }
  }
  if (lines.length < 4) return null;

  // Fraction of a segment backed by a strong gradient perpendicular to
  // it, searching ±3px sideways for the actual edge.
  const supportOf = (p: CardPoint, q: CardPoint): number => {
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const steps = Math.max(8, Math.floor(length / 2));
    const dx = (q.x - p.x) / (length || 1);
    const dy = (q.y - p.y) / (length || 1);
    const px = -dy;
    const py = dx;
    let hits = 0;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const bx = p.x + (q.x - p.x) * t;
      const by = p.y + (q.y - p.y) * t;
      let best = 0;
      for (let off = -3; off <= 3; off++) {
        const xi = Math.min(width - 1, Math.max(0, Math.round(bx + px * off)));
        const yi = Math.min(height - 1, Math.max(0, Math.round(by + py * off)));
        const idx = yi * width + xi;
        const comp = Math.abs((gx[idx] ?? 0) * px + (gy[idx] ?? 0) * py);
        if (comp > best) best = comp;
      }
      if (best > edgeThreshold * 0.8) hits++;
    }
    return hits / (steps + 1);
  };

  // Pairs of roughly parallel lines far enough apart to be opposite
  // sides of a card.
  type LinePair = { a: number; b: number; thetaDeg: number; separation: number };
  const pairs: LinePair[] = [];
  const minSep = 0.22 * Math.min(width, height);
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const li = lines[i] as HoughLine;
      const lj = lines[j] as HoughLine;
      if (angleDiff180(li.thetaDeg, lj.thetaDeg) > 12) continue;
      const rhoJ = Math.abs(li.thetaDeg - lj.thetaDeg) > 90 ? -lj.rho : lj.rho;
      const separation = Math.abs(li.rho - rhoJ);
      if (separation < minSep) continue;
      pairs.push({ a: i, b: j, thetaDeg: li.thetaDeg, separation });
    }
  }

  type Candidate = { corners: CardPoint[]; areaFraction: number };
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const pairA of pairs) {
    for (const pairB of pairs) {
      if (angleDiff180(pairA.thetaDeg, pairB.thetaDeg) < 65) continue;
      const keyA = `${pairA.a},${pairA.b}`;
      const keyB = `${pairB.a},${pairB.b}`;
      const key = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const la1 = lines[pairA.a] as HoughLine;
      const la2 = lines[pairA.b] as HoughLine;
      const lb1 = lines[pairB.a] as HoughLine;
      const lb2 = lines[pairB.b] as HoughLine;
      const raw = [
        intersectLines(la1, lb1),
        intersectLines(la1, lb2),
        intersectLines(la2, lb2),
        intersectLines(la2, lb1),
      ];
      if (raw.some((p) => p === null)) continue;
      const points = raw as CardPoint[];
      if (
        points.some(
          (p) =>
            p.x < -0.05 * width || p.x > 1.05 * width ||
            p.y < -0.05 * height || p.y > 1.05 * height,
        )
      ) {
        continue;
      }
      const corners = orderQuadCorners(points);
      if (!isConvexQuad(corners)) continue;
      const sides = quadSideLengths(corners);
      const minSide = Math.min(...sides);
      const maxSide = Math.max(...sides);
      if (minSide < 0.2 * Math.min(width, height)) continue;
      const aspect = maxSide / (minSide || 1);
      if (aspect < 1.2 || aspect > 2.4) continue;
      const areaFraction = quadArea(corners) / (width * height);
      if (areaFraction < 0.1 || areaFraction > 0.99) continue;
      candidates.push({ corners, areaFraction });
    }
  }
  if (candidates.length === 0) return null;

  // Score by edge support, preferring larger quads among well-supported
  // ones. Largest first so the score bound prunes most support checks.
  candidates.sort((a, b) => b.areaFraction - a.areaFraction);
  let best: { corners: CardPoint[]; support: number; areaFraction: number; score: number } | null =
    null;
  for (const candidate of candidates) {
    if (best && Math.sqrt(candidate.areaFraction) <= best.score) continue;
    const supports = candidate.corners.map((p, i) =>
      supportOf(p, candidate.corners[(i + 1) % 4] as CardPoint),
    );
    const minSupport = Math.min(...supports);
    const meanSupport = supports.reduce((s, v) => s + v, 0) / 4;
    if (minSupport < 0.52 || meanSupport < 0.68) continue;
    const score = meanSupport * Math.sqrt(candidate.areaFraction);
    if (!best || score > best.score) {
      best = { corners: candidate.corners, support: meanSupport, areaFraction: candidate.areaFraction, score };
    }
  }
  if (!best) return null;

  // Snap each side outward to a farther parallel edge when one is just
  // outside with comparable support (coloured edge band, shadow line).
  // Only outward, at most ~3.5% of the frame width, so the crop can
  // include the whole card but not wander into the desk.
  let corners = best.corners;
  {
    const centroid = {
      x: corners.reduce((s, p) => s + p.x, 0) / 4,
      y: corners.reduce((s, p) => s + p.y, 0) / 4,
    };
    type SideLine = { cos: number; sin: number; rho: number };
    const sideLines: SideLine[] = corners.map((p, i) => {
      const q = corners[(i + 1) % 4] as CardPoint;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.hypot(dx, dy) || 1;
      let nx = -dy / len;
      let ny = dx / len;
      const mx = (p.x + q.x) / 2;
      const my = (p.y + q.y) / 2;
      if ((mx - centroid.x) * nx + (my - centroid.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      return { cos: nx, sin: ny, rho: nx * mx + ny * my };
    });
    const maxOffset = Math.max(8, Math.round(0.035 * width));
    const refined = sideLines.map((side, i) => {
      const p = corners[i] as CardPoint;
      const q = corners[(i + 1) % 4] as CardPoint;
      const baseSupport = supportOf(p, q);
      let chosen = 0;
      for (let offset = 6; offset <= maxOffset; offset += 3) {
        const shiftedP = { x: p.x + side.cos * offset, y: p.y + side.sin * offset };
        const shiftedQ = { x: q.x + side.cos * offset, y: q.y + side.sin * offset };
        const s = supportOf(shiftedP, shiftedQ);
        if (s >= Math.max(0.58, baseSupport * 0.72)) chosen = offset;
      }
      return { ...side, rho: side.rho + chosen };
    });
    const refinedCorners: CardPoint[] = [];
    let ok = true;
    for (let i = 0; i < 4; i++) {
      const prev = refined[(i + 3) % 4] as SideLine;
      const next = refined[i] as SideLine;
      const det = prev.cos * next.sin - next.cos * prev.sin;
      if (Math.abs(det) < 1e-6) {
        ok = false;
        break;
      }
      refinedCorners.push({
        x: (prev.rho * next.sin - next.rho * prev.sin) / det,
        y: (next.rho * prev.cos - prev.rho * next.cos) / det,
      });
    }
    if (
      ok &&
      isConvexQuad(refinedCorners) &&
      refinedCorners.every(
        (p) => p.x >= -0.02 * width && p.x <= 1.02 * width && p.y >= -0.02 * height && p.y <= 1.02 * height,
      )
    ) {
      const sides = quadSideLengths(refinedCorners);
      const aspect = Math.max(...sides) / (Math.min(...sides) || 1);
      if (aspect >= 1.15 && aspect <= 2.5) corners = refinedCorners;
    }
  }

  // Small safety margin so anti-aliased card edges are not shaved off.
  const centroid = {
    x: corners.reduce((s, p) => s + p.x, 0) / 4,
    y: corners.reduce((s, p) => s + p.y, 0) / 4,
  };
  const expanded = corners.map((p) => ({
    x: Math.min(width - 1, Math.max(0, centroid.x + (p.x - centroid.x) * 1.012)),
    y: Math.min(height - 1, Math.max(0, centroid.y + (p.y - centroid.y) * 1.012)),
  }));

  return {
    corners: expanded.map((p) => ({ x: p.x / width, y: p.y / height })),
    support: best.support,
    areaFraction: quadArea(expanded) / (width * height),
  };
}

/** Detect the card quad in a canvas (downscaled to ≤800px for speed). */
export function detectCardQuadInCanvas(
  source: HTMLCanvasElement,
): CardQuadDetection | null {
  try {
    const scale = Math.min(1, 800 / Math.max(source.width, source.height));
    const probe = document.createElement("canvas");
    probe.width = Math.max(1, Math.round(source.width * scale));
    probe.height = Math.max(1, Math.round(source.height * scale));
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, probe.width, probe.height);
    const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
    const gray = new Uint8Array(probe.width * probe.height);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = Math.round(
        0.299 * (data[i * 4] ?? 0) +
          0.587 * (data[i * 4 + 1] ?? 0) +
          0.114 * (data[i * 4 + 2] ?? 0),
      );
    }
    return detectCardQuad(gray, probe.width, probe.height);
  } catch {
    return null;
  }
}

/** Crop a canvas to a normalised quad with perspective correction.
 * Returns the source unchanged when the warp is not possible. */
export function cropCanvasToQuad(
  source: HTMLCanvasElement,
  quadNormalized: CardPoint[],
): HTMLCanvasElement {
  try {
    const ctx = source.getContext("2d", { willReadFrequently: true });
    if (!ctx) return source;
    const { data } = ctx.getImageData(0, 0, source.width, source.height);
    const quadPx = quadNormalized.map((p) => ({
      x: p.x * source.width,
      y: p.y * source.height,
    }));
    const warped = warpQuadRgba(data, source.width, source.height, quadPx);
    if (!warped) return source;
    const canvas = document.createElement("canvas");
    canvas.width = warped.width;
    canvas.height = warped.height;
    const outCtx = canvas.getContext("2d");
    if (!outCtx) return source;
    outCtx.putImageData(
      new ImageData(warped.data, warped.width, warped.height),
      0,
      0,
    );
    return canvas;
  } catch {
    return source;
  }
}

/**
 * Load an image source (data URL or same-origin blob URL) into a
 * canvas capped at MAX_SOURCE_CANVAS_EDGE on the long edge.
 * Stored photos are already ≤1600px; the cap only bounds
 * imported/legacy originals so crop/rotate/rebuild never allocate
 * a full 25 MP RGBA canvas. Crop quads are normalized, so the
 * framing is unchanged.
 */
export async function imageSourceToCanvas(
  src: string,
  maxSide = MAX_SOURCE_CANVAS_EDGE,
): Promise<HTMLCanvasElement> {
  const img = await loadImage(src);
  assertPhotoDimensions(img.naturalWidth, img.naturalHeight);
  const scale = Math.min(
    1,
    maxSide / Math.max(img.naturalWidth, img.naturalHeight),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("影像處理失敗，請再試一次。");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}
