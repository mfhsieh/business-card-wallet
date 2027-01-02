// 檔案下載／分享判定（原 App.tsx 拆分，行為不變）。

export function downloadFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function canShareFile(file: File): boolean {
  try {
    return typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

// The File actually handed to navigator.share. QR images and the
// card photo (lightbox 分享圖片， 2027-01-02) are re-labelled
// with a non-image share type — filename and bytes unchanged, so
// receivers still see a .png/.svg/.jpg — because the Muse shell
// routes image/* shares to its own in-app 「分享到」 panel
// instead of the iOS system share sheet, while non-image files
// (.vcf, backup zip) get the system sheet (user compared the two
// 2026-12-25 and asked for the system sheet).
//
// Raster images (QR PNG, card photo) share as
// application/octet-stream: the system sheet treats it as an
// image file and offers 「儲存影像」, which is right for a PNG
// or a photo. SVG must NOT offer 「儲存影像」 — an SVG belongs in
// Files, not Photos (user 2026-12-25:「分享 svg 不應該出現儲存
// 影像，出現儲存到檔案比較好」). Octet-stream alone did not do
// that: the sheet still showed 「影像」 with 「儲存影像」, either
// because iOS derives the type from the .svg extension when the
// MIME type is the generic public.data, or because canShare
// rejected octet-stream and the old fallback shared the real
// image/svg+xml. So SVG tries text/plain first — a specific
// non-image type on the Web Share shareable-types list, and the
// SVG really is UTF-8 text — then octet-stream, and only then the
// real type, so sharing itself never breaks. If iOS still derives
// the type purely from the extension, the sheet keeps 「儲存影像」
// and 「儲存到檔案」 stays under 「檢視較多」; nothing page-side
// can change that without renaming the file. The
// stored/downloaded blob keeps its true type either way — only the
// share copy is re-labelled.
export const IMAGE_SHARE_TYPES = ["application/octet-stream"];
export const SVG_SHARE_TYPES = ["text/plain", "application/octet-stream"];

// 圖片檔名副檔名（燈箱分享圖片用，2027-01-02）：依 blob 的
// MIME type 決定，顯示圖絕大多數是 JPEG、匯入原圖可能是
// PNG/WebP/GIF；未知或缺 type 時用 .jpg（接收端多以內容
// 嗅探判讀，副檔名不符不影響開啟）。
export function imageExtensionForType(type: string): string {
  switch (type.split(";")[0]?.trim().toLowerCase()) {
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return "jpg";
  }
}

export function pickShareFile(
  filename: string,
  blob: Blob,
  shareTypes: string[] = [],
): File {
  for (const type of shareTypes) {
    const relabelled = new File([blob], filename, { type });
    if (canShareFile(relabelled)) return relabelled;
  }
  return new File([blob], filename, { type: blob.type });
}

export function isIOSDevice(): boolean {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

// .VCF 維持一般檔案交付：手機「分享 .VCF」、桌機「下載
// .VCF」（2026-12-27 使用者實測後「還是不會觸發新增聯絡
// 人，還是改回原本的手機分享 .VCF（桌機的下載 .VCF）」）。
// 「加入通訊錄」四種作法在 iPhone 容器內都已實測失敗、
// 不要再試（除非容器能力有新證據）：client blob: 連結被
// WKWebView 靜默丟棄（按下沒反應）；伺服器 text/vcard
// 連結開啟成無 .vcf 副檔名的一般「資料」檔案（blob URL
// 末段是 key 的 base64、blob API 無法指定
// Content-Disposition 檔名）；同上加 download="姓名.vcf"
// 仍被容器忽略、結果一樣；改名「加入通訊錄」走系統分享
// 面板（姓名.vcf＋text/vcard File）同樣不會觸發新增聯絡
// 人。故不另設加入通訊錄入口，.vcf 與其他檔案共用
// deliverFile／willShareFile。

// Phone/tablet vs desktop, for the user's rule 「在手機上用分享，
// 但在桌機上應該是下載」 (2026-12-25): only mobile devices may open
// a share sheet; desktop always downloads directly, even when the
// desktop browser supports file sharing (macOS Safari / Windows
// Chrome do). Coarse-pointer is the fallback for a mobile webview
// whose UA names no phone; a touch laptop's primary pointer is
// still fine, so it stays desktop.
export function isMobileDevice(): boolean {
  return (
    isIOSDevice() ||
    /Android|webOS|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 0 &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches)
  );
}

// Whether pressing a file button will actually open the system share
// sheet, for labelling the button itself (user 2026-12-25:「在手機上
// 用分享，但在桌機上應該是下載！包含 btn 的文字」): 分享 only when
// this is a mobile device AND navigator.canShare accepts a file of
// this name/type; otherwise 下載. Desktop browsers that support file
// sharing still read 下載, because deliverFile downloads there — the
// label must match the behaviour, not the capability alone. Screen
// width plays no part. Mirrors deliverFile/pickShareFile, including
// the share-type relabel for QR images; a 1-byte stand-in file is
// enough because canShare judges name/type, and the real file may
// not exist yet at label time (backup zip, uncached QR PNG).
export function willShareFile(
  filename: string,
  type: string,
  shareTypes: string[] = [],
): boolean {
  if (!isMobileDevice()) return false;
  for (const shareType of shareTypes) {
    if (canShareFile(new File(["x"], filename, { type: shareType }))) {
      return true;
    }
  }
  return canShareFile(new File(["x"], filename, { type }));
}


// 下載檔名主名 sanitize（2026-12-27 第二次 code review P2）：
// 姓名／公司是外來資料，直接當檔名時斜線、控制字元、保留
// 名稱（CON 等）或過長字串會讓下載失敗或路徑被改寫。移除
// 不安全字元、收合空白、去掉頭尾的點與空白、避開 Windows
// 保留名、截斷至 80 字；清完為空時用 fallback。
export function safeFileBaseName(name: string, fallback = "contact"): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s.]+/, "")
    .replace(/\.+$/g, "")
    .trim()
    .slice(0, 80)
    .replace(/\.+$/g, "")
    .trim();
  if (!cleaned) return fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    return `${cleaned}-contact`;
  }
  return cleaned;
}
