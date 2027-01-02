// 名片照片完整驗證（2026-12-27 第二次 code review P2「照片
// 完整驗證」）：先前只驗 magic bytes 前 3–4 bytes，截斷或
// 偽裝的檔案（正確檔頭＋垃圾內容）能存入，之後縮圖／備份／
// 燈箱才失敗。本檔做結構驗證：
// - JPEG：SOI 起走 marker 段，必須有 SOF（尺寸合理）與 SOS，
//   且以 EOI 結尾（截斷檔沒有 EOI）。
// - PNG：完整簽章、逐 chunk 驗長度與 CRC-32、IHDR 尺寸
//   合理、必須有 IDAT 且以 IEND 正好結束。
// 尺寸上限擋 decompression bomb 式宣告（小檔案宣告天文
// 尺寸，解碼時才爆記憶體）。純函式，可單元測試。

export type PhotoType = {
  ext: "jpg" | "png";
  contentType: "image/jpeg" | "image/png";
  width: number;
  height: number;
};

// 名片照片儲存時已壓至長邊 ≤1600px；原圖可能是手機原尺寸。
// 上限與伺服器 JPEG 解碼能力一致（25MP）：存得進去的照片
// 之後縮圖／瘦身驗證也解得開，不留無法處理的存檔。
export const MAX_PHOTO_EDGE = 8_000;
export const MAX_PHOTO_PIXELS = 25_000_000;
const MAX_EDGE = MAX_PHOTO_EDGE;
const MAX_PIXELS = MAX_PHOTO_PIXELS;

function dimensionsOk(width: number, height: number): boolean {
  return (
    width >= 1 &&
    height >= 1 &&
    width <= MAX_EDGE &&
    height <= MAX_EDGE &&
    width * height <= MAX_PIXELS
  );
}

function validateJpeg(bytes: Uint8Array): PhotoType | null {
  const len = bytes.length;
  if (len < 4) return null;
  // SOI
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  // EOI 必須在檔尾（允許尾端少量 0x00 padding，
  // 部分相機／編碼器會補齊；截斷檔找不到 EOI）。
  let tail = len;
  while (tail > 2 && bytes[tail - 1] === 0x00) {
    tail--;
    if (len - tail > 16) return null;
  }
  if (tail < 4 || bytes[tail - 2] !== 0xff || bytes[tail - 1] !== 0xd9) {
    return null;
  }

  let pos = 2;
  let width = 0;
  let height = 0;
  let sawSof = false;
  let sawSos = false;
  while (pos + 1 < len) {
    // Marker 前綴 0xFF（可重複 padding FF）。
    if (bytes[pos] !== 0xff) return null;
    let marker = bytes[pos + 1] ?? 0;
    while (marker === 0xff && pos + 2 < len) {
      pos++;
      marker = bytes[pos + 1] ?? 0;
    }
    if (marker === 0x00 || marker === 0xd8) return null; // 填充／重複 SOI
    if (marker === 0xd9) break; // EOI
    // 無長度欄位的 marker：TEM(0x01)、RSTn(0xD0–0xD7)。
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2;
      continue;
    }
    if (pos + 3 >= len) return null;
    const segmentLength = ((bytes[pos + 2] ?? 0) << 8) | (bytes[pos + 3] ?? 0);
    if (segmentLength < 2 || pos + 2 + segmentLength > len) return null;
    const dataStart = pos + 4;
    // SOF0/1/2（baseline／extended／progressive）：精度 1 byte
    // 後是高、寬各 2 bytes。SOF3+（lossless 等）瀏覽器不支援，
    // 不接受。
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (segmentLength < 7) return null;
      height = ((bytes[dataStart + 1] ?? 0) << 8) | (bytes[dataStart + 2] ?? 0);
      width = ((bytes[dataStart + 3] ?? 0) << 8) | (bytes[dataStart + 4] ?? 0);
      if (!dimensionsOk(width, height)) return null;
      sawSof = true;
    }
    pos += 2 + segmentLength;
    if (marker === 0xda) {
      // SOS 之後是 entropy 資料（內含 0xFF00 跳脫與 RSTn），
      // 不逐 byte 解析；結構完整性由檔尾 EOI 把關（上方已驗）。
      // Progressive JPEG 的後續 SOS 也在 entropy 區內一併通過。
      sawSos = true;
      break;
    }
  }
  if (!sawSof || !sawSos) return null;
  return { ext: "jpg", contentType: "image/jpeg", width, height };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function validatePng(bytes: Uint8Array): PhotoType | null {
  const len = bytes.length;
  if (len < 8 + 12 + 13) return null;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let sawIdat = false;
  let first = true;
  while (pos + 8 <= len) {
    const chunkLength =
      ((bytes[pos] ?? 0) << 24) |
      ((bytes[pos + 1] ?? 0) << 16) |
      ((bytes[pos + 2] ?? 0) << 8) |
      (bytes[pos + 3] ?? 0);
    if (chunkLength < 0 || pos + 12 + chunkLength > len) return null;
    const type = String.fromCharCode(
      bytes[pos + 4] ?? 0,
      bytes[pos + 5] ?? 0,
      bytes[pos + 6] ?? 0,
      bytes[pos + 7] ?? 0,
    );
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    const crcStart = pos + 8 + chunkLength;
    const storedCrc =
      (((bytes[crcStart] ?? 0) << 24) |
        ((bytes[crcStart + 1] ?? 0) << 16) |
        ((bytes[crcStart + 2] ?? 0) << 8) |
        (bytes[crcStart + 3] ?? 0)) >>>
      0;
    if (crc32(bytes, pos + 4, crcStart) !== storedCrc) return null;
    if (first && type !== "IHDR") return null;
    if (type === "IHDR") {
      if (!first || chunkLength !== 13) return null;
      const d = pos + 8;
      width =
        (((bytes[d] ?? 0) << 24) |
          ((bytes[d + 1] ?? 0) << 16) |
          ((bytes[d + 2] ?? 0) << 8) |
          (bytes[d + 3] ?? 0)) >>>
        0;
      height =
        (((bytes[d + 4] ?? 0) << 24) |
          ((bytes[d + 5] ?? 0) << 16) |
          ((bytes[d + 6] ?? 0) << 8) |
          (bytes[d + 7] ?? 0)) >>>
        0;
      if (!dimensionsOk(width, height)) return null;
    } else if (type === "IDAT") {
      sawIdat = true;
    } else if (type === "IEND") {
      if (chunkLength !== 0 || !sawIdat) return null;
      // IEND 必須正好在檔尾（後面多出資料視為偽裝／拼接）。
      if (pos + 12 !== len) return null;
      return { ext: "png", contentType: "image/png", width, height };
    }
    first = false;
    pos += 12 + chunkLength;
  }
  return null;
}

/** 結構完整的 JPEG／PNG 才回傳型別與尺寸，否則 null。 */
export function validatePhotoBytes(bytes: Uint8Array): PhotoType | null {
  if (bytes.length === 0) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return validateJpeg(bytes);
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return validatePng(bytes);
  return null;
}

// ---- Metadata stripping (2026-12-28 code review P2 隱私：
// 原圖 EXIF/GPS 未剝除即存入並隨備份外流）----
// Canvas 產生的照片本來就沒有 EXIF；風險來自匯入的備份
// 照片與 API 直接存入的 bytes。存入前以白名單剝除：JPEG
// 只留 JFIF APP0、ICC APP2、Adobe APP14，其餘 APPn
// （EXIF/XMP APP1、Photoshop APP13 內含 EXIF/IPTC、
// APP12 等）與 COM 全剝——只剝 APP1/COM 會被 APP13
// 繞過（2026-12-28 剩餘 P2）。PNG 只留繪圖必需 chunk，
// eXIf/文字/時間與未知 ancillary 全剝。EXIF 方向
// （orientation ≠ 1）以只含方向標籤的最小 APP1 保留，
// 避免剝除後照片方向改變。GPS／拍攝時間／裝置資訊一律
// 不保留。JPEG／PNG 結構異常時改為 fail-closed 拋錯拒絕，
// 避免中繼資料繞過剝除。
export function jpegOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let pos = 2;
  while (pos + 2 <= bytes.length) {
    if (bytes[pos] !== 0xff) return 1;
    // ITU-T T.81 allows one or more 0xFF fill bytes before any marker.
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) return 1;
    const marker = bytes[pos] ?? 0;
    pos++;
    if (marker === 0x00) continue;
    if (marker === 0xda || marker === 0xd9) return 1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > bytes.length) return 1;
    const length = ((bytes[pos] ?? 0) << 8) | (bytes[pos + 1] ?? 0);
    if (length < 2 || pos + length > bytes.length) return 1;
    if (
      marker === 0xe1 &&
      length >= 8 &&
      bytes[pos + 2] === 0x45 &&
      bytes[pos + 3] === 0x78 &&
      bytes[pos + 4] === 0x69 &&
      bytes[pos + 5] === 0x66
    ) {
      const tiff = pos + 8;
      const end = pos + length;
      if (tiff + 8 > end) return 1;
      const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
      const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
      if (!little && !big) return 1;
      const u16 = (at: number) =>
        little
          ? (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8)
          : ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
      const u32 = (at: number) =>
        little
          ? ((bytes[at] ?? 0) |
              ((bytes[at + 1] ?? 0) << 8) |
              ((bytes[at + 2] ?? 0) << 16) |
              ((bytes[at + 3] ?? 0) << 24)) >>>
            0
          : (((bytes[at] ?? 0) << 24) |
              ((bytes[at + 1] ?? 0) << 16) |
              ((bytes[at + 2] ?? 0) << 8) |
              (bytes[at + 3] ?? 0)) >>>
            0;
      if (u16(tiff + 2) !== 42) return 1;
      const ifd = tiff + u32(tiff + 4);
      if (ifd < tiff || ifd + 2 > end) return 1;
      const entries = u16(ifd);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > end) return 1;
        if (u16(entry) === 0x0112) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    pos += length;
  }
  return 1;
}

function minimalOrientationApp1(orientation: number): Uint8Array {
  // FFE1 + length(34) + "Exif\0\0" + TIFF(II,42,IFD@8) +
  // count(1) + entry(0x0112, SHORT, 1, orientation) + next(0)
  const out = new Uint8Array(36);
  out.set([0xff, 0xe1, 0x00, 0x22], 0);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  out.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00], 10);
  out.set([0x01, 0x00], 18);
  out.set([0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00], 20);
  out[28] = orientation;
  return out;
}

export function stripPhotoMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const orientation = jpegOrientation(bytes);
    const parts: Uint8Array[] = [bytes.subarray(0, 2)];
    let orientationInserted = orientation === 1;
    let pos = 2;
    let changed = orientation !== 1;
    let sawEoi = false;
    const ensureOrientationInserted = () => {
      if (!orientationInserted) {
        parts.push(minimalOrientationApp1(orientation));
        orientationInserted = true;
      }
    };
    while (pos + 2 <= bytes.length) {
      if (bytes[pos] !== 0xff) {
        throw new Error("照片結構異常，無法安全移除中繼資料。");
      }
      const markerStart = pos;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) {
        throw new Error("照片結構異常，無法安全移除中繼資料。");
      }
      const marker = bytes[pos] ?? 0;
      const markerPos = pos - 1;
      pos++;
      if (marker === 0x00) continue;
      if (markerPos > markerStart) changed = true;
      if (marker === 0xda) {
        ensureOrientationInserted();
        if (pos + 2 > bytes.length) {
          throw new Error("照片結構異常，無法安全移除中繼資料。");
        }
        const sosLength = ((bytes[pos] ?? 0) << 8) | (bytes[pos + 1] ?? 0);
        if (sosLength < 2 || pos + sosLength > bytes.length) {
          throw new Error("照片結構異常，無法安全移除中繼資料。");
        }
        // Scan entropy-coded scan data after SOS header (skipping 0xFF 0x00
        // byte stuffing and 0xFFD0-0xFFD7 RSTn markers) until the next real
        // marker so Progressive JPEG inter-scan APPn/COM segments are also stripped.
        let scanPos = pos + sosLength;
        while (scanPos < bytes.length) {
          if (bytes[scanPos] !== 0xff) {
            scanPos++;
            continue;
          }
          const ffStart = scanPos;
          while (scanPos < bytes.length && bytes[scanPos] === 0xff) scanPos++;
          if (scanPos >= bytes.length) break;
          const nextMarker = bytes[scanPos] ?? 0;
          if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
            scanPos++;
            continue;
          }
          // Reached a real marker (e.g. another SOS, DHT, APPn, COM, or EOI).
          scanPos = ffStart;
          break;
        }
        parts.push(bytes.subarray(markerPos, scanPos));
        pos = scanPos;
        continue;
      }
      if (marker === 0xd9) {
        ensureOrientationInserted();
        parts.push(bytes.subarray(markerPos, markerPos + 2));
        sawEoi = true;
        if (pos < bytes.length) changed = true;
        pos = bytes.length;
        break;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        parts.push(bytes.subarray(markerPos, markerPos + 2));
        continue;
      }
      if (pos + 2 > bytes.length) {
        throw new Error("照片結構異常，無法安全移除中繼資料。");
      }
      const length = ((bytes[pos] ?? 0) << 8) | (bytes[pos + 1] ?? 0);
      if (length < 2 || pos + length > bytes.length) {
        throw new Error("照片結構異常，無法安全移除中繼資料。");
      }
      // 白名單：APP0 只留 JFIF（JFXX 縮圖剝除）、APP2 只留
      // ICC_PROFILE、APP14 只留 Adobe；其餘 APPn 與 COM
      // 全剝。量化表／SOF／DHT 等非 APP 段原樣保留。
      const seg = bytes.subarray(pos + 2, pos + length);
      const startsWith = (text: string) =>
        seg.length >= text.length &&
        [...text].every((ch, i) => seg[i] === ch.charCodeAt(0));
      const isJfifApp0 = marker === 0xe0 && startsWith("JFIF\0");
      const keepApp =
        isJfifApp0 ||
        (marker === 0xe2 && startsWith("ICC_PROFILE\0")) ||
        (marker === 0xee && startsWith("Adobe"));
      const isAppOrCom =
        (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
      if (isAppOrCom && !keepApp) {
        changed = true;
      } else {
        if (!isJfifApp0) ensureOrientationInserted();
        parts.push(bytes.subarray(markerPos, pos + length));
        if (isJfifApp0) ensureOrientationInserted();
      }
      pos += length;
    }
    if (!sawEoi) {
      throw new Error("照片結構異常，無法安全移除中繼資料。");
    }
    ensureOrientationInserted();
    if (!changed) return bytes;
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
  const isPngSignature =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  if (isPngSignature) {
    // 白名單：只留繪圖必需 chunk；eXIf/文字/時間與未知
    // ancillary（可能夾帶 GPS/裝置資訊）全剝。
    const keep = new Set([
      "IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM",
      "sRGB", "iCCP", "sBIT", "bKGD", "hIST", "pHYs",
    ]);
    const parts: Uint8Array[] = [bytes.subarray(0, 8)];
    let pos = 8;
    let changed = false;
    let sawIend = false;
    while (pos + 12 <= bytes.length) {
      const length =
        (((bytes[pos] ?? 0) << 24) |
          ((bytes[pos + 1] ?? 0) << 16) |
          ((bytes[pos + 2] ?? 0) << 8) |
          (bytes[pos + 3] ?? 0)) >>>
        0;
      if (pos + 12 + length > bytes.length) {
        throw new Error("照片結構異常，無法安全移除中繼資料。");
      }
      const type = String.fromCharCode(
        bytes[pos + 4] ?? 0,
        bytes[pos + 5] ?? 0,
        bytes[pos + 6] ?? 0,
        bytes[pos + 7] ?? 0,
      );
      if (!keep.has(type)) changed = true;
      else parts.push(bytes.subarray(pos, pos + 12 + length));
      pos += 12 + length;
      if (type === "IEND") {
        sawIend = true;
        if (pos < bytes.length) changed = true;
        break;
      }
    }
    if (!sawIend) {
      throw new Error("照片結構異常，無法安全移除中繼資料。");
    }
    if (!changed) return bytes;
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
  throw new Error("照片格式不支援或結構異常，無法安全移除中繼資料。");
}
