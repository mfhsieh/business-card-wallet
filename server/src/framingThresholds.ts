// Shared display-photo slimming thresholds (2027-01-02 review
// residual H1: client export used blockMax<=15 while the monthly
// backup used <=12, so the same card could slim in one backup and
// not the other). One definition for both sides: a display photo
// is dropped only when the rebuilt framing matches in colour
// overall AND in every local block. Sampling geometry is shared
// too (400px-wide thumbnail, 20px blocks); the resampling itself
// differs by platform (canvas smoothing vs server box average),
// which is why the thresholds stay strict on both sides.
export const FRAMING_MEAN_THRESHOLD = 5;
export const FRAMING_BLOCK_THRESHOLD = 12;
export const FRAMING_THUMB_WIDTH = 400;
export const FRAMING_BLOCK_SIZE = 20;

export function framingMetricsPass(
  metrics: { mean: number; blockMax: number } | null,
): boolean {
  return (
    metrics !== null &&
    metrics.mean <= FRAMING_MEAN_THRESHOLD &&
    metrics.blockMax <= FRAMING_BLOCK_THRESHOLD
  );
}
