// vCard 產生與 QR 靜區（原 App.tsx 拆分）。QR 編碼本身在 qrCode.ts。
// vCard 寫入共用 server/src/vcardCore.ts（2027-01-02 統一雙份
// 實作）：這裡先 deriveStructured，再交共用 writer，輸出與
// 月備份 contacts.vcf 一致。
import { type FormFields } from "./cardTypes";
import { deriveStructured } from "./deriveForm";
import { buildVCardFromFields } from "../../server/src/vcardCore";

export { vcardEscape, foldLine } from "../../server/src/vcardCore";

// The QR svg (qrCode.ts matrix, drawn in App) is the bare module grid
// (viewBox "0 0 N N", one unit per module) with no quiet zone, so a
// shared QR PNG pasted onto
// a dark background is hard to scan (user report 2026-12-25:「圖片應
// 該加個白邊比較好」). Expand the viewBox by the standard 4-module
// white quiet zone on every side; the white background (container on
// screen, bg rect in the exported SVG/PNG) shows through the margin.
// Idempotent: an already-expanded viewBox (negative origin) is left
// alone, which also covers React re-rendering a same-size QR without
// resetting the attribute mutated here.
export const QR_QUIET_ZONE_MODULES = 4;
export function addQrQuietZone(svg: SVGSVGElement): void {
  const parts = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/\s+/)
    .map(Number);
  const [minX, minY, width, height] = parts;
  if (
    parts.length !== 4 ||
    minX === undefined ||
    minY === undefined ||
    width === undefined ||
    height === undefined ||
    parts.some(Number.isNaN)
  ) {
    return;
  }
  if (minX < 0 || minY < 0) return;
  const q = QR_QUIET_ZONE_MODULES;
  svg.setAttribute(
    "viewBox",
    `${minX - q} ${minY - q} ${width + q * 2} ${height + q * 2}`,
  );
}


export function buildVCard(f: FormFields, revIso?: string | null): string {
  return buildVCardFromFields(deriveStructured(f), revIso);
}
