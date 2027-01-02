// Shared ZIP writer (2027-01-02 code review 剩餘項：client
// backupZip 與 server monthlyBackup 各有一份 writer）。
// Reader stays in client/src/backupZip.ts. Pure module
// (CompressionStream/Blob only for deflate), importable from
// client and server: buildZipParts returns header/name/stored
// parts without copying photo bytes (client wraps them in a
// Blob); createBackupZip/createStoredZip concatenate for the
// server, releasing each entry's bytes as it copies (memory peak).

export type ZipEntryInput = {
  name: string;
  // createBackupZip／createStoredZip 會消耗 entries：打包
  // 過程中逐筆釋放 data 參照（見下方），呼叫後不可再用
  // 同一份 entries 打包第二次。
  data: Uint8Array;
  /** Deflate this entry (data.json / contacts.vcf; JPEG photos
   * do not shrink and stay stored). createBackupZip honours it,
   * createStoredZip ignores it. */
  compress?: boolean;
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32；previous 傳前一段的回傳值即可分段續算
 * （crc32(b, crc32(a)) === crc32(concat(a, b))），供
 * 大型 stored 條目分塊驗證、不整檔載入（2027-01-02
 * code review 殘餘項：readEntryBlob stored 路徑未驗
 * CRC）。 */
export function crc32(data: Uint8Array, previous = 0): number {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) {
    crc = (CRC_TABLE[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
    day:
      ((year - 1980) << 9) |
      ((date.getMonth() + 1) << 5) |
      date.getDate(),
  };
}

export type PreparedZipEntry = {
  nameBytes: Uint8Array;
  method: 0 | 8;
  crc: number;
  size: number;
  stored: Uint8Array;
  // stored.length 的快照：寫入時 stored 逐筆釋放（記憶體
  // 峰值），central directory 仍需要壓縮後長度。
  storedLength: number;
};

// 匯入端上限（client backupZip.ts 同一組數字）：月備份
// 打包前先驗證，超限拒絕產出還原不回來的備份（2026-12-28
// code review P1；zip writer 無 ZIP64，總量上限同時保證
// offset 不溢位 32 位元）。
export const BACKUP_MAX_CARDS = 5000;
export const BACKUP_MAX_ENTRIES = 16000;

// 名片張數上限前置檢查（2026-12-28 code review P1 再修：
// 上一輪把這道檢查誤放在 enhanceExistingCardPhotos——批次
// 強化與備份匯入上限無關，超過 5,000 張反而擋下強化；
// 真正打包的 createMonthlyBackup 卻沒檢查，會讀完所有照片
// 產出匯入端拒絕、還原不回來的月備份並取代舊備份。
// assertBackupWithinImportLimits 只看條目／單檔／總量，
// 瘦身後 5,001 張的條目與總量都可能在上限內，擋不住。
// 故張數檢查獨立成函式，由 createMonthlyBackup 在讀照片
// 前呼叫；超限直接拒絕，既有備份保留不動。
export function assertMonthlyBackupCardCount(cardCount: number): void {
  if (cardCount > BACKUP_MAX_CARDS) {
    throw new Error(
      `名片 ${cardCount} 張，超過備份匯入上限 ${BACKUP_MAX_CARDS} 張，無法建立可還原的月備份。`,
    );
  }
}
export const BACKUP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const BACKUP_MAX_TOTAL_BYTES = 600 * 1024 * 1024;

export function assertBackupWithinImportLimits(
  entries: readonly { name: string; data: Uint8Array }[],
): void {
  if (entries.length > BACKUP_MAX_ENTRIES) {
    throw new Error(
      `備份條目 ${entries.length} 個，超過匯入上限 ${BACKUP_MAX_ENTRIES} 個，無法打包成可還原的單一備份。`,
    );
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.data.length > BACKUP_MAX_ENTRY_BYTES) {
      throw new Error(
        `備份中有單檔超過匯入上限 64MB（${entry.name}），無法打包成可還原的備份。`,
      );
    }
    total += entry.data.length;
    if (total > BACKUP_MAX_TOTAL_BYTES) {
      throw new Error(
        "備份總量超過匯入上限 600MB，無法打包成可還原的單一備份；請先刪除不需要的名片或照片後再試。",
      );
    }
  }
}

function validateZipEntries(
  entries: ZipEntryInput[],
): Map<string, Uint8Array> {
  assertBackupWithinImportLimits(entries);
  if (entries.length > 0xffff) {
    throw new Error("名片數量過多，無法打包成單一備份檔案。");
  }
  const seenNames = new Set<string>();
  const encoder = new TextEncoder();
  const encodedNames = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (
      !entry.name ||
      entry.name.startsWith("/") ||
      entry.name.includes("\\") ||
      entry.name.includes("\0") ||
      entry.name.split("/").some((part) => part === "..")
    ) {
      throw new Error(`備份打包時檔名不合法（${entry.name}）。`);
    }
    const nameBytes = encoder.encode(entry.name);
    if (nameBytes.length > 0xffff) {
      throw new Error(`備份打包時檔名過長（${entry.name}）。`);
    }
    if (seenNames.has(entry.name)) {
      throw new Error(`備份打包時檔名重複（${entry.name}），請再試一次。`);
    }
    seenNames.add(entry.name);
    encodedNames.set(entry.name, nameBytes);
    if (entry.data.length > 0xffffffff) {
      throw new Error("備份檔案過大，無法打包。");
    }
  }
  return encodedNames;
}

export function prepareZipEntries(
  entries: ZipEntryInput[],
  deflated: Map<string, Uint8Array>,
  prevalidatedNames?: Map<string, Uint8Array>,
): PreparedZipEntry[] {
  const encodedNames = prevalidatedNames ?? validateZipEntries(entries);
  return entries.map((entry) => {
    const compressed = deflated.get(entry.name);
    const useDeflate =
      compressed !== undefined && compressed.length < entry.data.length;
    return {
      nameBytes: encodedNames.get(entry.name)!,
      method: useDeflate ? (8 as const) : (0 as const),
      crc: crc32(entry.data),
      size: entry.data.length,
      stored: useDeflate ? compressed : entry.data,
      storedLength: useDeflate ? compressed.length : entry.data.length,
    };
  });
}

function writeZipEntries(
  encoded: PreparedZipEntry[],
  now: Date,
): Uint8Array {
  const { time, day } = dosDateTime(now);
  const localSize = encoded.reduce(
    (sum, entry) => sum + 30 + entry.nameBytes.length + entry.stored.length,
    0,
  );
  if (localSize > 0xffffffff) {
    throw new Error("備份檔案超過 ZIP 32 位元大小上限，無法打包。");
  }
  const centralSize = encoded.reduce(
    (sum, entry) => sum + 46 + entry.nameBytes.length,
    0,
  );
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let offset = 0;
  const localOffsets: number[] = [];

  for (const entry of encoded) {
    localOffsets.push(offset);
    view.setUint32(offset, 0x04034b50, true); // local file header
    view.setUint16(offset + 4, 20, true); // version needed (deflate)
    view.setUint16(offset + 6, 0x0800, true); // UTF-8 filenames
    view.setUint16(offset + 8, entry.method, true);
    view.setUint16(offset + 10, time, true);
    view.setUint16(offset + 12, day, true);
    view.setUint32(offset + 14, entry.crc, true);
    view.setUint32(offset + 18, entry.stored.length, true);
    view.setUint32(offset + 22, entry.size, true);
    view.setUint16(offset + 26, entry.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra field length
    out.set(entry.nameBytes, offset + 30);
    out.set(entry.stored, offset + 30 + entry.nameBytes.length);
    offset += 30 + entry.nameBytes.length + entry.stored.length;
    // 記憶體峰值（2027-01-02 code review 擴展性：單卷
    // 約 256 MB，entries bytes 與整包 zip 同時常駐約兩倍
    // 卷大小）：複製進 zip 後即釋放該筆 bytes 參照，
    // 峰值趨近 zip 本身＋尚未複製的尾段，不再整卷兩份。
    entry.stored = EMPTY_BYTES;
  }

  const centralOffset = offset;
  encoded.forEach((entry, index) => {
    view.setUint32(offset, 0x02014b50, true); // central directory header
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, 0x0800, true);
    view.setUint16(offset + 10, entry.method, true);
    view.setUint16(offset + 12, time, true);
    view.setUint16(offset + 14, day, true);
    view.setUint32(offset + 16, entry.crc, true);
    view.setUint32(offset + 20, entry.storedLength, true);
    view.setUint32(offset + 24, entry.size, true);
    view.setUint16(offset + 28, entry.nameBytes.length, true);
    // extra/comment/disk/internal/external attributes stay 0.
    view.setUint32(offset + 42, localOffsets[index] ?? 0, true);
    out.set(entry.nameBytes, offset + 46);
    offset += 46 + entry.nameBytes.length;
  });

  view.setUint32(offset, 0x06054b50, true); // end of central directory
  view.setUint16(offset + 8, encoded.length, true);
  view.setUint16(offset + 10, encoded.length, true);
  view.setUint32(offset + 12, centralSize, true);
  view.setUint32(offset + 16, centralOffset, true);
  return out;
}

const EMPTY_BYTES = new Uint8Array(0);

// 打包前釋放呼叫端 entries 的 data 參照：prepared 已持有
// 寫入所需的 bytes（stored 與 entry.data 同一參照，或
// deflate 後的壓縮 bytes），原參照留著只會讓整卷照片在
// zip 複製期間無法回收。deflate 條目的原始 bytes 在此
// 一併釋放（只剩壓縮版）。
export function consumeEntries(entries: ZipEntryInput[]): void {
  for (const entry of entries) entry.data = EMPTY_BYTES;
}

export function createStoredZip(
  entries: ZipEntryInput[],
  now: Date = new Date(),
): Uint8Array {
  const prepared = prepareZipEntries(entries, new Map());
  consumeEntries(entries);
  return writeZipEntries(prepared, now);
}

export async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data.slice().buffer as ArrayBuffer])
      .stream()
      .pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** Monthly-backup zip: compress-flagged text entries deflated
 * (same as the manual export), photos stored as-is. Falls back
 * to store per entry when deflate is unavailable or larger. */
export async function createBackupZip(
  entries: ZipEntryInput[],
  now: Date = new Date(),
): Promise<Uint8Array> {
  // Validate limits and entry names before spending CPU/memory on deflate.
  const encodedNames = validateZipEntries(entries);
  const deflated = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (!entry.compress) continue;
    const compressed = await deflateRaw(entry.data);
    if (compressed) deflated.set(entry.name, compressed);
  }
  const prepared = prepareZipEntries(entries, deflated, encodedNames);
  consumeEntries(entries);
  return writeZipEntries(prepared, now);
}

/** Zip as uncopied parts (local headers, names, stored bytes,
 * central directory, end record) for Blob assembly on the
 * client. Prepared entries are consumed (stored released is
 * NOT done here — the parts hold the references the Blob
 * needs; the caller drops entries after constructing it). */
export function buildZipParts(
  encoded: PreparedZipEntry[],
  now: Date,
): Uint8Array[] {
  const { time, day } = dosDateTime(now);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of encoded) {
    const local = new Uint8Array(30);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, entry.method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, day, true);
    lv.setUint32(14, entry.crc, true);
    lv.setUint32(18, entry.storedLength, true);
    lv.setUint32(22, entry.size, true);
    lv.setUint16(26, entry.nameBytes.length, true);
    lv.setUint16(28, 0, true);
    parts.push(local, entry.nameBytes, entry.stored);
    const header = new Uint8Array(46);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, 0x02014b50, true);
    hv.setUint16(4, 20, true);
    hv.setUint16(6, 20, true);
    hv.setUint16(8, 0x0800, true);
    hv.setUint16(10, entry.method, true);
    hv.setUint16(12, time, true);
    hv.setUint16(14, day, true);
    hv.setUint32(16, entry.crc, true);
    hv.setUint32(20, entry.storedLength, true);
    hv.setUint32(24, entry.size, true);
    hv.setUint16(28, entry.nameBytes.length, true);
    hv.setUint32(42, offset, true);
    central.push(header, entry.nameBytes);
    offset += 30 + entry.nameBytes.length + entry.storedLength;
    if (offset > 0xffffffff) throw new Error("備份檔案過大，無法打包。");
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, encoded.length, true);
  ev.setUint16(10, encoded.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return [...parts, ...central, end];
}
