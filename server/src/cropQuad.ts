// 裁切四角驗證（client 與 server 共用，避免兩邊規則不一致）：
// 四點依序為左上、右上、右下、左下（TL→TR→BR→BL，螢幕座標
// y 向下時為順時針），正規化 0–1。
export type CropPoint = { x: number; y: number };

function orientation(a: CropPoint, b: CropPoint, c: CropPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsIntersect(
  a: CropPoint,
  b: CropPoint,
  c: CropPoint,
  d: CropPoint,
): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/** A usable crop quad: four distinct corners in TL→TR→BR→BL
 * order enclosing a non-degenerate area, with no bow-tie
 * self-intersection. Concave manual adjustments remain allowed.
 *
 * Order is checked, not just shape (2027-01-03 evaluation: a
 * rotated start TR→BR→BL→TL or a reversed BL→BR→TR→TL is
 * still a simple quad, but warping it rotates/flips the card):
 * the signed area must be positive (clockwise in y-down screen
 * coordinates, which rejects the reversed order), TL must
 * minimise x+y and BR must maximise it (the same start-corner
 * rule orderQuadCorners uses when detection orders corners,
 * which rejects a rotated start). A card photographed at a
 * steep angle still passes: its geometric TL minimises x+y
 * however the card itself is turned. */
export function isValidCropQuad(points: readonly CropPoint[]): boolean {
  if (points.length !== 4) return false;
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return false;
    }
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
      return false;
    }
    for (let j = i + 1; j < points.length; j++) {
      const other = points[j];
      if (!other) return false;
      if (Math.hypot(point.x - other.x, point.y - other.y) < 0.001) {
        return false;
      }
    }
  }
  const [a, b, c, d] = points as [CropPoint, CropPoint, CropPoint, CropPoint];
  const signedTwiceArea =
    a.x * b.y - b.x * a.y +
    b.x * c.y - c.x * b.y +
    c.x * d.y - d.x * c.y +
    d.x * a.y - a.x * d.y;
  if (signedTwiceArea < 0.001) return false;
  const sums = points.map((point) => point.x + point.y);
  const tlSum = sums[0] ?? 0;
  const brSum = sums[2] ?? 0;
  if (sums.some((sum) => sum < tlSum - 1e-9)) return false;
  if (sums.some((sum) => sum > brSum + 1e-9)) return false;
  return !segmentsIntersect(a, b, c, d) && !segmentsIntersect(b, c, d, a);
}
