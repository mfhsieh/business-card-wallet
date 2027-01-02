// Minimal ZIP writer/reader for the backup file (v4, 2026-12-25
// 「壓縮＋zip 一起做」): data.json (deflated) + images/ photos stored
// as binary JPEG instead of base64-in-JSON, which inflated the old
// backup by a third before any photo bytes. Hand-rolled rather than
// a dependency: the format needed is small (store + raw deflate via
// CompressionStream, CRC-32, UTF-8 names, no zip64 — backups are far
// below 4 GB / 65535 entries, and both sides guard those limits).
// The reader also accepts zips produced by other tools (e.g. the
// user unzipping and re-zipping on a computer): it walks the central
// directory, supports store/deflate, and verifies size + CRC-32 so a
// damaged backup fails loudly instead of importing broken photos.
//
// Streaming import (2026-12-28 user「先做串流分批匯入＋月備份
// 瘦身」after the 230 MB monthly backup could no longer be
// imported): openZipIndex reads only the end-of-central-directory
// tail slice and the central directory itself (tens of KB for
// hundreds of cards), never the whole file. openZipBackup then
// reads data.json alone, resolves every photo reference to an
// entry (missing/ambiguous photos still fail before anything is
// imported), and the caller reads each batch's photos entry by
// entry — peak memory is one batch, however large the backup is.
// readZip (whole-file Map) remains for tests and small callers,
// implemented on the same index reader.

import { bytesToBase64 } from "@hatch/space-sdk/client";


// Inflate with a hard output cap, enforced while streaming
// (code review 2026-12-26): the declared uncompressed size in
// the header is checked before this runs, but a lying header
// must not be able to expand unboundedly in memory before the
// length check afterwards — abort as soon as output passes the
// declared size.
async function inflateRaw(
  data: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("備份檔解壓後大小異常，檔案可能已損壞。");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

// Zip writer 共用 server/src/zipWriter.ts（2027-01-02 統一
// 雙份實作）：上限檢查、CRC、header 組裝只有一份；這裡只把
// parts 包成 Blob（不複製照片 bytes）。
export {
  assertBackupWithinImportLimits,
  crc32,
  type ZipEntryInput,
} from "../../server/src/zipWriter";
import {
  buildZipParts,
  consumeEntries,
  deflateRaw,
  prepareZipEntries,
  type ZipEntryInput,
} from "../../server/src/zipWriter";
import { crc32 } from "../../server/src/zipWriter";

export async function createZip(entries: ZipEntryInput[]): Promise<Blob> {
  const deflated = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (!entry.compress) continue;
    const compressed = await deflateRaw(entry.data);
    if (compressed) deflated.set(entry.name, compressed);
  }
  const prepared = prepareZipEntries(entries, deflated);
  consumeEntries(entries);
  const parts = buildZipParts(prepared, new Date());
  return new Blob(parts as BlobPart[], { type: "application/zip" });
}

// 5000 cards x up to 3 images (original/display/thumbnail) + 2
// text entries, matching MAX_IMPORT_CARDS in importParse.ts —
// the old 5000-entry cap would have rejected a monthly backup
// of ~1700 cards even after the card cap was raised.
const MAX_ENTRIES = 16000;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 600 * 1024 * 1024;
// The zip file itself: stored photos make it roughly the
// uncompressed total, so anything far past that cap is not a
// backup this app wrote — reject before reading its index.
const MAX_ZIP_BYTES = MAX_TOTAL_BYTES + 64 * 1024 * 1024;
// Central directory sanity cap: 16000 entries with long names
// stay far below this; anything larger is not a backup index
// worth loading into memory.
const MAX_CENTRAL_BYTES = 64 * 1024 * 1024;

const corruptError = () =>
  new Error("備份檔已損壞或不是有效的 zip 檔案，請重新選擇。");

/** One central-directory entry: metadata only, no bytes read. */
export type ZipEntryMeta = {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  /** Declared uncompressed size. */
  size: number;
  localOffset: number;
};

export type ZipIndex = {
  /** File entries (directory entries excluded, duplicates
   * de-duplicated — see openZipIndex). */
  entries: ZipEntryMeta[];
  /** Sum of declared uncompressed sizes, duplicates included. */
  totalDeclaredBytes: number;
  /** Read one entry's bytes (slice of the file, inflated when
   * deflated), verifying declared size + CRC-32. */
  readEntry: (entry: ZipEntryMeta) => Promise<Uint8Array>;
  /** The entry as a Blob without loading it (stored entries are
   * a file slice, verified size + CRC-32 in chunks; deflated
   * entries are inflated once). Used to unwrap a backup zip
   * that was zipped again. */
  readEntryBlob: (entry: ZipEntryMeta) => Promise<Blob>;
};

/** Parse a zip's central directory by reading only the tail
 * slice (end-of-central-directory) and the directory slice —
 * the photo bytes are never touched. Duplicate names with the
 * same size + CRC-32 de-duplicate to one entry; duplicates that
 * differ are ambiguous and fail loudly, as the whole-file
 * reader did by byte comparison. */
export async function openZipIndex(
  blob: Blob,
  maxTotalBytes: number = MAX_TOTAL_BYTES,
): Promise<ZipIndex> {
  if (blob.size > MAX_ZIP_BYTES) {
    throw new Error("備份檔過大，無法匯入，請確認選擇的是先前匯出的備份檔案。");
  }
  if (blob.size < 22) throw corruptError();
  // Locate the end-of-central-directory record (comment up to
  // 64 KB) in the tail slice only. Trailing zero padding up
  // to 1 MB is tolerated (some transfer tools pad files;
  // 2027-01-02 review residual) — anything else after the
  // EOCD still fails, and every central-directory check below
  // is unchanged.
  const MAX_TRAILING_PADDING = 1024 * 1024;
  const tailStart = Math.max(
    0,
    blob.size - 22 - 0xffff - MAX_TRAILING_PADDING,
  );
  const tail = new Uint8Array(
    await blob.slice(tailStart, blob.size).arrayBuffer(),
  );
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1; // absolute offset
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) !== 0x06054b50) continue;
    const end = tailStart + i + 22 + tailView.getUint16(i + 20, true);
    if (end > blob.size) continue;
    const padding = blob.size - end;
    if (padding > MAX_TRAILING_PADDING) continue;
    let allZero = true;
    for (let j = end - tailStart; j < tail.length; j++) {
      if (tail[j] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      eocd = tailStart + i;
      break;
    }
  }
  if (eocd < 0) throw corruptError();
  const eocdAt = eocd - tailStart;
  const disk = tailView.getUint16(eocdAt + 4, true);
  const centralDisk = tailView.getUint16(eocdAt + 6, true);
  const count = tailView.getUint16(eocdAt + 10, true);
  const centralSize = tailView.getUint32(eocdAt + 12, true);
  const centralOffset = tailView.getUint32(eocdAt + 16, true);
  if (
    count === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    throw new Error(
      "備份檔使用了不支援的 zip 格式（zip64），請選擇先前匯出的備份檔案。",
    );
  }
  if (
    disk !== 0 ||
    centralDisk !== 0 ||
    count > MAX_ENTRIES ||
    centralSize > MAX_CENTRAL_BYTES ||
    centralOffset > eocd ||
    centralOffset + centralSize > eocd
  ) {
    throw corruptError();
  }

  const central = new Uint8Array(
    await blob.slice(centralOffset, centralOffset + centralSize).arrayBuffer(),
  );
  const view = new DataView(
    central.buffer,
    central.byteOffset,
    central.byteLength,
  );
  const decoder = new TextDecoder();
  const entries: ZipEntryMeta[] = [];
  const byName = new Map<string, ZipEntryMeta>();
  let totalDeclaredBytes = 0;
  let totalCompressedBytes = 0;
  let pos = 0;
  for (let index = 0; index < count; index++) {
    if (pos + 46 > central.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw corruptError();
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    const entryEnd = nameStart + nameLength + extraLength + commentLength;
    if (entryEnd > central.length) throw corruptError();
    const name = decoder.decode(
      central.subarray(nameStart, nameStart + nameLength),
    );
    pos = entryEnd;

    if (name.endsWith("/")) continue; // directory entry
    if (flags & 0x0001) {
      throw new Error("備份檔已加密，無法匯入，請選擇先前匯出的備份檔案。");
    }
    if (
      size === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      throw new Error(
        "備份檔使用了不支援的 zip 格式（zip64），請選擇先前匯出的備份檔案。",
      );
    }
    if (size > MAX_ENTRY_BYTES) throw corruptError();
    // Compressed segment bound: readEntry loads the whole segment
    // before inflating, so a crafted header declaring a tiny
    // output but a huge compressed segment must be rejected at
    // index time, not after allocating hundreds of MB. Deflate
    // output is never legitimately far past the input size
    // (stored blocks add only a few bytes per 64 KB), so allow
    // 1 MB of slack past the declared size / entry cap.
    if (
      (method !== 0 && method !== 8) ||
      compressedSize > MAX_ENTRY_BYTES + 1024 * 1024 ||
      compressedSize > size + 1024 * 1024 ||
      localOffset >= centralOffset
    ) {
      throw corruptError();
    }
    totalCompressedBytes += compressedSize;
    if (totalCompressedBytes > MAX_ZIP_BYTES) throw corruptError();
    totalDeclaredBytes += size;
    if (totalDeclaredBytes > maxTotalBytes) {
      throw new Error("備份檔解壓後過大，無法匯入，請確認選擇的是先前匯出的備份檔案。");
    }
    const meta: ZipEntryMeta = {
      name,
      method,
      crc,
      compressedSize,
      size,
      localOffset,
    };
    const existing = byName.get(name);
    if (existing) {
      if (existing.size !== size || existing.crc !== crc) {
        throw new Error(
          `備份檔內有重複檔案（${name}）且內容不同，無法判定正確內容，請重新匯出備份。`,
        );
      }
      continue;
    }
    byName.set(name, meta);
    entries.push(meta);
  }
  // The parsed entries must consume the central directory
  // exactly: trailing bytes mean the directory size/count lied.
  if (pos !== central.length) throw corruptError();

  const entryDataRange = async (
    entry: ZipEntryMeta,
  ): Promise<{ start: number; end: number }> => {
    if (entry.localOffset + 30 > blob.size) throw corruptError();
    const local = new Uint8Array(
      await blob.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer(),
    );
    const localView = new DataView(
      local.buffer,
      local.byteOffset,
      local.byteLength,
    );
    if (localView.getUint32(0, true) !== 0x04034b50) throw corruptError();
    const localNameLength = localView.getUint16(26, true);
    const localExtraLength = localView.getUint16(28, true);
    // Local 與 central 檔名必須一致（2027-01-02 code review
    // 殘餘項）：索引以 central 目錄為準挑檔、內容以 central
    // 的 size/CRC 校驗，local 檔頭指向的若是另一個檔案
    // （損壞或刻意竄改的 zip），兩邊不一致即視為損壞，
    // 不把 A 檔名下的 bytes 當 B 檔讀入。比對解碼後字串：
    // 同一組 bytes 兩邊解碼結果相同，非 UTF-8 檔名亦然。
    const localNameStart = entry.localOffset + 30;
    if (localNameStart + localNameLength > blob.size) throw corruptError();
    const localName = decoder.decode(
      new Uint8Array(
        await blob
          .slice(localNameStart, localNameStart + localNameLength)
          .arrayBuffer(),
      ),
    );
    if (localName !== entry.name) throw corruptError();
    const start = entry.localOffset + 30 + localNameLength + localExtraLength;
    const end = start + entry.compressedSize;
    // Entry data lives before the central directory; a segment
    // reaching into/over it (or past the file) is corrupt.
    if (start > centralOffset || end > centralOffset) throw corruptError();
    return { start, end };
  };

  const readEntry = async (entry: ZipEntryMeta): Promise<Uint8Array> => {
    const { start, end } = await entryDataRange(entry);
    const stored = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    let data: Uint8Array;
    if (entry.method === 0) {
      data = stored;
    } else if (entry.method === 8) {
      try {
        data = await inflateRaw(stored, entry.size);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith("備份檔解壓後")
        ) {
          throw error;
        }
        throw corruptError();
      }
    } else {
      throw new Error("備份檔使用了不支援的壓縮方式，請選擇先前匯出的備份檔案。");
    }
    if (data.length !== entry.size || crc32(data) !== entry.crc) {
      throw new Error(
        `備份檔已損壞（${entry.name} 校驗失敗），請重新選擇備份檔案。`,
      );
    }
    return data;
  };

  const readEntryBlob = async (entry: ZipEntryMeta): Promise<Blob> => {
    if (entry.method === 0) {
      const { start, end } = await entryDataRange(entry);
      // Stored 路徑同樣驗 size + CRC-32（2027-01-02 code
      // review 殘餘項：原直接回傳檔案切片，巢狀備份的
      // 內層 zip 損壞要到內層逐檔讀取才爆、甚至被當成
      // 另一份備份誤讀）。分塊串流驗證，不整檔載入，
      // 切片仍是零複製回傳。
      if (entry.compressedSize !== entry.size || end - start !== entry.size) {
        throw new Error(
          `備份檔已損壞（${entry.name} 校驗失敗），請重新選擇備份檔案。`,
        );
      }
      let crc = 0;
      const CHUNK_BYTES = 8 * 1024 * 1024;
      for (let offset = start; offset < end; offset += CHUNK_BYTES) {
        const chunk = new Uint8Array(
          await blob
            .slice(offset, Math.min(end, offset + CHUNK_BYTES))
            .arrayBuffer(),
        );
        crc = crc32(chunk, crc);
      }
      if (crc !== entry.crc) {
        throw new Error(
          `備份檔已損壞（${entry.name} 校驗失敗），請重新選擇備份檔案。`,
        );
      }
      return blob.slice(start, end);
    }
    const bytes = await readEntry(entry);
    return new Blob([bytes as BlobPart]);
  };

  return { entries, totalDeclaredBytes, readEntry, readEntryBlob };
}

/** Whole-file reader (every entry into a Map), kept for tests
 * and small callers; the import path streams via openZipBackup
 * instead so a large backup never loads at once. */
export async function readZip(
  blob: Blob,
  maxTotalBytes: number = MAX_TOTAL_BYTES,
): Promise<Map<string, Uint8Array>> {
  const index = await openZipIndex(blob, maxTotalBytes);
  const files = new Map<string, Uint8Array>();
  for (const entry of index.entries) {
    files.set(entry.name, await index.readEntry(entry));
  }
  return files;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  return typeof value === "string" ? value : "";
}

// Turn a v4 zip's entries back into the JSON shape normalizeImport
// already understands: parse data.json, then inline each referenced
// photo file as the { mimeType, dataBase64 } object older backups
// carried. A referenced-but-missing photo means a damaged backup —
// fail with the filename instead of silently importing photo-less
// cards. References must stay under images/ (no path traversal).
function normalizeZipName(name: string): string {
  return name
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\//, "")
    .replace(/\/{2,}/g, "/");
}

// macOS AppleDouble sidecars (__MACOSX/, ._* files) are not
// backup content and are ignored.
function isSidecarName(normalizedName: string): boolean {
  const base = normalizedName.split("/").pop() ?? "";
  return normalizedName.startsWith("__MACOSX/") || base.startsWith("._");
}

// Locate data.json among normalised entry names. A backup
// re-zipped inside a folder (folder/data.json + folder/images/…)
// resolves its photo references relative to that folder, not the
// zip root; two backups zipped side by side are ambiguous and
// fail instead of silently restoring one of them.
function isDataJsonName(name: string): boolean {
  // Case-insensitive (2027-01-02 second residual review: a
  // backup re-zipped on a case-insensitive filesystem may
  // carry DATA.JSON).
  const lower = name.toLowerCase();
  return lower === "data.json" || lower.endsWith("/data.json");
}

function pickDataJsonName(names: string[]): { dataName: string; prefix: string } {
  const candidates = names
    .filter((name) => isDataJsonName(name))
    .sort(
      (a, b) =>
        a.split("/").length - b.split("/").length || a.length - b.length,
    );
  const dataName = candidates[0] ?? null;
  if (!dataName) {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  if (
    candidates.length > 1 &&
    (candidates[1]?.split("/").length ?? 0) === dataName.split("/").length
  ) {
    throw new Error(
      "備份檔內有多份 data.json，無法判定要還原哪一份，請分開匯入。",
    );
  }
  return {
    dataName,
    prefix: dataName.slice(0, dataName.length - "data.json".length),
  };
  // (prefix length uses the canonical name length; the
  // actual basename has the same length in any case.)
}

// Photo reference resolution (code review 2026-12-26): accept
// the forms re-zipping produces — ./images/…, the folder
// prefix already included (folder/images/…), a bare filename,
// or the photo folder renamed/moved — resolving exact paths
// first and falling back to a unique filename match under an
// images/ folder. An ambiguous filename match fails loudly.
// Returns the normalised entry name the reference resolves to.
function resolvePhotoName(
  names: ReadonlySet<string>,
  prefix: string,
  dataName: string,
  rawRef: string,
): string {
  let ref = normalizeZipName(rawRef.trim());
  if (prefix && ref.startsWith(prefix)) ref = ref.slice(prefix.length);
  if (
    !ref ||
    ref.split("/").includes("..") ||
    !(
      ref.startsWith("images/") ||
      ref.includes("/images/") ||
      !ref.includes("/")
    )
  ) {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  for (const candidate of [
    prefix + ref,
    ref,
    `${prefix}images/${ref}`,
    `images/${ref}`,
  ]) {
    if (names.has(candidate)) return candidate;
  }
  const base = ref.split("/").pop() ?? ref;
  let matches = [...names].filter(
    (name) => name !== dataName && name.split("/").pop() === base,
  );
  if (matches.length === 0) {
    // Case-insensitive filename fallback (re-zipped on a
    // case-insensitive filesystem), unique match only.
    const lowerBase = base.toLowerCase();
    matches = [...names].filter(
      (name) =>
        name !== dataName &&
        (name.split("/").pop() ?? "").toLowerCase() === lowerBase,
    );
  }
  if (matches.length === 1) return matches[0] as string;
  if (matches.length > 1) {
    throw new Error(
      `備份檔內有多張同名照片（${base}），無法判定正確檔案，請重新匯出備份。`,
    );
  }
  throw new Error(`備份檔缺少照片檔案（${rawRef}），檔案可能已損壞。`);
}

const PHOTO_REF_KEYS: [string, string][] = [
  ["originalImageFile", "originalImage"],
  ["displayImageFile", "image"],
  // Monthly server backups only; manual exports never
  // reference a thumbnail file.
  ["thumbnailImageFile", "thumbnailImage"],
];

export function resolveZipBackup(files: Map<string, Uint8Array>): unknown {
  // Normalise entry names first: tools on other systems may store
  // backslash separators, a leading ./ or doubled slashes — all
  // mean the same path. Two entries that normalise to one name
  // with different bytes are ambiguous and fail loudly
  // (code review 2026-12-26).
  const normalized = new Map<string, Uint8Array>();
  for (const [rawName, bytes] of files) {
    const name = normalizeZipName(rawName);
    if (isSidecarName(name)) continue;
    const existingEntry = normalized.get(name);
    if (existingEntry) {
      if (!sameBytes(existingEntry, bytes)) {
        throw new Error(
          `備份檔內有重複檔案（${name}）且內容不同，無法判定正確內容，請重新匯出備份。`,
        );
      }
      continue;
    }
    normalized.set(name, bytes);
  }
  const { dataName, prefix } = pickDataJsonName([...normalized.keys()]);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(normalized.get(dataName)));
  } catch {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  const root = asRecord(data);
  const rawCards = Array.isArray(root?.cards) ? root.cards : null;
  if (!rawCards) {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  const names = new Set(normalized.keys());
  for (const entry of rawCards) {
    const record = asRecord(entry);
    if (!record) continue;
    for (const [fileKey, targetKey] of PHOTO_REF_KEYS) {
      const ref = pickString(record, fileKey);
      if (!ref.trim()) continue;
      const bytes = normalized.get(
        resolvePhotoName(names, prefix, dataName, ref),
      ) as Uint8Array;
      record[targetKey] = {
        mimeType: ref.toLowerCase().endsWith(".png")
          ? "image/png"
          : "image/jpeg",
        dataBase64: bytesToBase64(bytes),
      };
    }
  }
  return data;
}

// A backup zip that was itself zipped again (outer zip holding the
// inner .zip, e.g. zipped on a computer for sending) unwraps one
// level at a time, up to a small depth, then resolves as above.
export async function resolveZipBackupDeep(
  files: Map<string, Uint8Array>,
  depth = 0,
  spentBytes = 0,
): Promise<unknown> {
  const hasData = [...files.keys()].some((name) =>
    isDataJsonName(name.replace(/\\/g, "/")),
  );
  if (hasData || depth >= 3) return resolveZipBackup(files);
  const innerName = [...files.keys()]
    .filter((name) => name.toLowerCase().endsWith(".zip"))
    .sort((a, b) => a.length - b.length)[0];
  const innerBytes = innerName ? files.get(innerName) : undefined;
  if (!innerBytes) return resolveZipBackup(files);
  // The uncompressed budget is cumulative across nesting levels
  // (code review 2026-12-26): each inner zip may only expand
  // into what remains of the total cap, so nested zips cannot
  // multiply the limit level by level.
  const levelBytes = [...files.values()].reduce(
    (sum, bytes) => sum + bytes.length,
    0,
  );
  const remaining = MAX_TOTAL_BYTES - spentBytes - levelBytes;
  if (remaining <= 0) {
    throw new Error("備份檔解壓後過大，無法匯入，請確認選擇的是先前匯出的備份檔案。");
  }
  const innerFiles = await readZip(
    new Blob([innerBytes as BlobPart], { type: "application/zip" }),
    remaining,
  );
  return resolveZipBackupDeep(
    innerFiles,
    depth + 1,
    spentBytes + levelBytes,
  );
}

// ---- Streaming backup reader (2026-12-28) -----------------------

/** One photo file a card entry references, resolved to its zip
 * entry. Bytes are read on demand, one batch at a time. */
export type ZipPhotoRef = {
  /** Reference as written in data.json. */
  ref: string;
  /** Normalised zip entry name it resolved to. */
  entryName: string;
  /** Declared uncompressed size, for batch byte budgeting. */
  size: number;
  mimeType: string;
};

export type ZipBackupCardPhotos = {
  original: ZipPhotoRef | null;
  display: ZipPhotoRef | null;
  thumbnail: ZipPhotoRef | null;
};

export type ZipBackupStream = {
  /** Raw data.json card entries, photo references not inlined. */
  cards: unknown[];
  /** Resolved photo entries, aligned with cards. Every
   * reference was validated up front: a missing or ambiguous
   * photo fails here, before any card is imported. */
  photos: ZipBackupCardPhotos[];
  /** Read one photo and return it base64-encoded, verifying
   * size + CRC-32 (a corrupt photo fails its batch loudly). */
  readPhotoBase64: (photo: ZipPhotoRef) => Promise<string>;
};

/** Open a backup zip for streaming batched import: index +
 * data.json only, photos read per batch via readPhotoBase64.
 * A backup zip zipped again unwraps level by level (the inner
 * zip stays a file slice, never loaded whole), with the
 * uncompressed budget cumulative across levels. */
export async function openZipBackup(
  blob: Blob,
  maxCards: number,
): Promise<ZipBackupStream> {
  return openZipBackupLevel(blob, maxCards, 0, 0);
}

async function openZipBackupLevel(
  blob: Blob,
  maxCards: number,
  depth: number,
  spentBytes: number,
): Promise<ZipBackupStream> {
  const index = await openZipIndex(blob, MAX_TOTAL_BYTES - spentBytes);
  // Normalised entry names, sidecars ignored; two entries that
  // normalise to one name with different size/CRC are ambiguous.
  const normalized = new Map<string, ZipEntryMeta>();
  for (const entry of index.entries) {
    const name = normalizeZipName(entry.name);
    if (isSidecarName(name)) continue;
    const existing = normalized.get(name);
    if (existing) {
      if (existing.size !== entry.size || existing.crc !== entry.crc) {
        throw new Error(
          `備份檔內有重複檔案（${name}）且內容不同，無法判定正確內容，請重新匯出備份。`,
        );
      }
      continue;
    }
    normalized.set(name, entry);
  }
  const names = [...normalized.keys()];
  const hasData = names.some((name) => isDataJsonName(name));
  if (!hasData && depth < 3) {
    const innerName = names
      .filter((name) => name.toLowerCase().endsWith(".zip"))
      .sort((a, b) => a.length - b.length)[0];
    const inner = innerName ? normalized.get(innerName) : undefined;
    if (inner) {
      const spent = spentBytes + index.totalDeclaredBytes;
      if (spent >= MAX_TOTAL_BYTES) {
        throw new Error(
          "備份檔解壓後過大，無法匯入，請確認選擇的是先前匯出的備份檔案。",
        );
      }
      const innerBlob = await index.readEntryBlob(inner);
      return openZipBackupLevel(innerBlob, maxCards, depth + 1, spent);
    }
  }
  const { dataName, prefix } = pickDataJsonName(names);
  const dataMeta = normalized.get(dataName) as ZipEntryMeta;
  let data: unknown;
  try {
    data = JSON.parse(
      new TextDecoder().decode(await index.readEntry(dataMeta)),
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("備份檔")) {
      throw error;
    }
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  const root = asRecord(data);
  const rawCards = Array.isArray(root?.cards) ? root.cards : null;
  if (!rawCards) {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  if (rawCards.length === 0) {
    throw new Error("檔案裡沒有名片資料。");
  }
  if (rawCards.length > maxCards) {
    throw new Error(`檔案裡的名片超過 ${maxCards} 張，請分批匯入。`);
  }
  const nameSet = new Set(names);
  const resolveRef = (ref: string): ZipPhotoRef => {
    const entryName = resolvePhotoName(nameSet, prefix, dataName, ref);
    const meta = normalized.get(entryName) as ZipEntryMeta;
    return {
      ref,
      entryName,
      size: meta.size,
      mimeType: ref.toLowerCase().endsWith(".png")
        ? "image/png"
        : "image/jpeg",
    };
  };
  const photos: ZipBackupCardPhotos[] = rawCards.map((entry) => {
    const record = asRecord(entry);
    const pick = (key: string): ZipPhotoRef | null => {
      if (!record) return null;
      const ref = pickString(record, key);
      return ref.trim() ? resolveRef(ref) : null;
    };
    return {
      original: pick("originalImageFile"),
      display: pick("displayImageFile"),
      thumbnail: pick("thumbnailImageFile"),
    };
  });
  return {
    cards: rawCards,
    photos,
    readPhotoBase64: async (photo) => {
      const meta = normalized.get(photo.entryName) as ZipEntryMeta;
      return bytesToBase64(await index.readEntry(meta));
    },
  };
}
