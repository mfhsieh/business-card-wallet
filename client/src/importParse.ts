// 備份／.vcf 匯入解析（原 App.tsx 拆分，行為不變）。
import { type CardPoint } from "./imageCorrection";
import { type Source, type PhoneEntry, type FaxEntry, type ContactEntry, type FormFields, EMPTY } from "./cardTypes";
import { splitName } from "./nameUtils";
import { deriveStructured } from "./deriveForm";
import { joinTags } from "../../server/src/tags";
import { isValidCropQuad } from "../../server/src/cropQuad";
import { jsonByteLength } from "../../server/src/textBytes";
import {
  BACKGROUND_LIMIT,
  EMAIL_BODY_LIMIT,
  EMAIL_SUBJECT_LIMIT,
  NOTES_LIMIT,
} from "../../server/src/cardLimits";

export type ImportCardPayload = {
  fields: FormFields;
  // Client-normalised structure is authoritative (legacy flat
  // fields were already rebuilt into arrays/ADR parts here).
  structuredAuthoritative: boolean;
  backgroundSources: Source[];
  imageBase64: string | null;
  imageMimeType: string;
  originalImageBase64: string | null;
  cropQuad: CardPoint[] | null;
  // Display photo already enhanced after cropping. Old backups
  // without the flag import as unenhanced and their display
  // rebuild stays a plain warp, exactly as exported.
  photoEnhanced: boolean;
  // Thumbnail from a monthly server backup (thumbnailImageFile),
  // restored as the list cache; manual exports never carry one
  // and the server regenerates it from the display photo.
  thumbImageBase64: string | null;
  createdAt: string | null;
  // Photos dropped client-side before sending (oversized), so the
  // server can report them instead of importing photoless silently.
  photoIssues: { kind: "display" | "original"; reason: string }[];
  // Deferred-photo import declaration (2026-12-28「照片延後」):
  // which photo kinds the file holds for this card. Sent in both
  // phases; the text phase carries no photo bytes, so this tells
  // the server a photo is still owed (photoPending placeholder +
  // photoNeeds), and the photo phase sends it again so the
  // server can clear the marker once everything expected landed.
  photoExpect?: PhotoExpect | null;
};

export type PhotoExpect = {
  display: boolean;
  original: boolean;
  thumbnail: boolean;
};

/** What the file holds for one card, from its normalised photo
 * presence. A display photo can be rebuilt from the original
 * (prepareImportImages), and the thumbnail cache can always be
 * regenerated from a display photo, so an original alone
 * expects all three. Extra presence (zip photo references not
 * yet read) merges in via `also`. */
export function photoExpectOf(
  card: Pick<
    ImportCardPayload,
    "imageBase64" | "originalImageBase64" | "thumbImageBase64"
  >,
  also?: Partial<PhotoExpect>,
): PhotoExpect {
  const original = Boolean(card.originalImageBase64) || Boolean(also?.original);
  const display =
    Boolean(card.imageBase64) || original || Boolean(also?.display);
  return {
    display,
    original,
    thumbnail:
      Boolean(card.thumbImageBase64) || display || Boolean(also?.thumbnail),
  };
}

export function hasPhotoExpect(expect: PhotoExpect): boolean {
  return expect.display || expect.original;
}

/** Text-phase payload: every field, no photo bytes, no photo
 * issues (those belong to the photo phase report — a card whose
 * only photo was dropped oversized never reaches the photo
 * phase, and the caller counts its issues itself). cropQuad and
 * photoEnhanced stay: they describe the photo still to come. */
export function textPhasePayload(
  card: NormalizedImport,
  expect: PhotoExpect,
): ImportCardPayload {
  const {
    displayIsOriginal: _displayIsOriginal,
    truncatedFields: _truncatedFields,
    ...payload
  } = card;
  void _displayIsOriginal;
  void _truncatedFields;
  return {
    ...payload,
    imageBase64: null,
    originalImageBase64: null,
    thumbImageBase64: null,
    photoIssues: [],
    photoExpect: expect,
  };
}

// Backup v3 stores only the original photo + cropQuad per card; the
// cropped display photo is rebuilt on import (prepareImportImages).
// displayIsOriginal marks a card whose display photo IS the original
// (restored), so import must not warp it even though a crop range is
// kept for re-adjustment. Client-only flag, stripped before the
// importCards call.
export type NormalizedImport = ImportCardPayload & {
  displayIsOriginal: boolean;
  // Client-only: prose fields truncated to storage limits
  // during normalisation, so the import report can say so
  // instead of claiming a complete import (2027-01-02
  // residual). Stripped before the importCards call.
  truncatedFields?: string[];
};

// Restore ceiling (2026-12-27 second code review P1: the 500-card
// import cap meant the user's own monthly backup would stop
// restoring once the collection passed 500 cards — 302 already).
// The file may now hold up to 5000 cards; the client sends them
// to importCards in IMPORT_CHUNK_SIZE batches (server per-call
// cap stays 500) and aggregates the reports. A batch failure
// mid-restore is resumable: re-importing the same file skips
// what already landed (server dedupe) and continues the rest,
// so the non-atomic batching never silently loses cards.
export const MAX_IMPORT_CARDS = 5000;

// JSON／.vcf 檔案大小上限（2026-12-28 剩餘 P2：zip 路徑有
// 串流與總量上限，JSON/.vcf 卻整檔 file.text() 讀入記憶體
// 後才檢查張數，超大檔案先把頁面撐爆）。讀入前以 file.size
// 擋下；parse 函式內再以文字長度把關（直接呼叫者同樣受限）。
// JSON 舊備份內嵌 base64 照片，給 256MB；.vcf 是純文字
// （本空間匯出不含照片），32MB 已遠超 5,000 張所需。
export const MAX_IMPORT_JSON_BYTES = 256 * 1024 * 1024;
export const MAX_IMPORT_VCF_BYTES = 32 * 1024 * 1024;

export function assertImportTextFileSize(
  sizeBytes: number,
  kind: "json" | "vcf",
): void {
  const cap = kind === "vcf" ? MAX_IMPORT_VCF_BYTES : MAX_IMPORT_JSON_BYTES;
  if (sizeBytes > cap) {
    throw new Error(
      `檔案過大（超過 ${Math.round(cap / 1024 / 1024)}MB），無法匯入；請改用 zip 備份分卷匯入，或分批匯入。`,
    );
  }
}
export const IMPORT_CHUNK_SIZE = 50;

export function chunkImportCards<T>(
  cards: T[],
  size: number = IMPORT_CHUNK_SIZE,
): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < cards.length; i += size) {
    chunks.push(cards.slice(i, i + size));
  }
  return chunks;
}

// Byte-budgeted batches (2026-12-28 user「先做串流分批匯入＋
// 月備份瘦身」): count-only batches made one importCards request
// ~53 MB for the 230 MB monthly backup (50 cards x original +
// display + thumbnail as base64), which failed in practice even
// though every program cap allowed it. Batches now close on
// whichever bound hits first — estimated request bytes or card
// count — so a request stays near IMPORT_BATCH_MAX_BYTES however
// large the photos are. A single card over budget travels alone
// (its photos are capped per card below, so it still fits).
export const IMPORT_BATCH_MAX_BYTES = 8 * 1024 * 1024;

// Per-photo base64 ceilings enforced in normalizeImportCard: an
// oversized photo is dropped (and reported), never sent. The
// photo ceiling matches the storage ceiling (saveCard
// imageBase64/originalImageBase64 max 9_000_000, server
// importSanitize same value): a photo this Space stored can
// always come back through export → import instead of being
// dropped on restore (2027-01-02 code review 小項：匯入上限
// 3M 與儲存上限 9M 不一致，大照片匯出後匯不回來). Batches
// stay byte-budgeted (planImportBatches), so a card with two
// near-ceiling photos simply travels alone, same payload size
// saveCard already sends.
export const MAX_IMPORT_PHOTO_BASE64 = 9_000_000;
export const MAX_IMPORT_THUMB_BASE64 = 1_400_000;

/** Whether a zip photo entry's declared size already exceeds
 * the base64 ceiling, so the caller can report and skip it
 * WITHOUT loading the whole entry into memory first
 * (2027-01-02 second residual review). */
export function isOversizedZipPhoto(
  sizeBytes: number,
  thumbnail = false,
): boolean {
  const cap = thumbnail
    ? MAX_IMPORT_THUMB_BASE64
    : MAX_IMPORT_PHOTO_BASE64;
  return 4 * Math.ceil(sizeBytes / 3) > cap;
}

/** Plan import batches as index groups: accumulate cards in
 * order until adding the next would pass the byte budget or the
 * count cap. Estimates are per-card request-payload bytes. */
export function planImportBatches(
  estimates: number[],
  maxBytes: number = IMPORT_BATCH_MAX_BYTES,
  maxCount: number = IMPORT_CHUNK_SIZE,
): number[][] {
  const batches: number[][] = [];
  let current: number[] = [];
  let currentBytes = 0;
  for (let i = 0; i < estimates.length; i++) {
    const estimate = Math.max(0, estimates[i] ?? 0);
    if (
      current.length > 0 &&
      (current.length >= maxCount || currentBytes + estimate > maxBytes)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(i);
    currentBytes += estimate;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function cappedBase64Length(
  binaryBytes: number | null,
  cap: number,
): number {
  if (!binaryBytes || binaryBytes <= 0) return 0;
  return Math.min(cap, 4 * Math.ceil(binaryBytes / 3));
}

/** Estimated importCards payload bytes for one zip-backup card,
 * from its photo entry sizes before any photo is read. Mirrors
 * what the payload will actually carry: original and display
 * base64 (each capped), the thumbnail, and — when the display
 * photo must be rebuilt from original + cropQuad, or the
 * original itself becomes the display — a second copy of the
 * original's base64 as the display photo. */
export function estimateZipCardBytes(args: {
  fieldsBytes: number;
  originalBytes: number | null;
  displayBytes: number | null;
  thumbnailBytes: number | null;
  rebuildsDisplay: boolean;
}): number {
  const original = cappedBase64Length(
    args.originalBytes,
    MAX_IMPORT_PHOTO_BASE64,
  );
  const display = cappedBase64Length(
    args.displayBytes,
    MAX_IMPORT_PHOTO_BASE64,
  );
  const thumbnail = cappedBase64Length(
    args.thumbnailBytes,
    MAX_IMPORT_THUMB_BASE64,
  );
  return (
    args.fieldsBytes +
    original +
    display +
    thumbnail +
    (args.rebuildsDisplay && !display ? original : 0)
  );
}

/** Estimated importCards payload bytes for one already-parsed
 * card (JSON / .vcf path), same accounting as above. */
export function estimateNormalizedCardBytes(
  card: NormalizedImport,
): number {
  // UTF-8 bytes, not UTF-16 code units: Chinese fields are
  // 3 bytes/char on the wire (2027-01-02 分卷／批次估算修正).
  const fieldsBytes =
    jsonByteLength(card.fields) + jsonByteLength(card.backgroundSources);
  const original = card.originalImageBase64?.length ?? 0;
  const display = card.imageBase64?.length ?? 0;
  const thumbnail = card.thumbImageBase64?.length ?? 0;
  // prepareImportImages fills imageBase64 from the original
  // (rebuilt crop or the original itself) when no display photo
  // is carried, so the original's base64 travels twice.
  const rebuilds = !display && original > 0;
  return fieldsBytes + original + display + thumbnail + (rebuilds ? original : 0);
}

// A backup's saved crop range: exactly four normalized corners, or
// nothing (old backups / hand-edited files fall back to detection).
export function pickCropQuad(value: unknown): CardPoint[] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const points: CardPoint[] = [];
  for (const entry of value) {
    const point = asRecord(entry);
    const x = point?.x;
    const y = point?.y;
    if (
      typeof x !== "number" || typeof y !== "number" ||
      !Number.isFinite(x) || !Number.isFinite(y) ||
      x < 0 || x > 1 || y < 0 || y > 1
    ) {
      return null;
    }
    points.push({ x, y });
  }
  // Same order/shape rule as the server (TL->TR->BR->BL):
  // a rotated/reversed quad would warp the rebuilt display
  // rotated/flipped, so it falls back to detection instead
  // of being trusted (2027-01-03 evaluation).
  return isValidCropQuad(points) ? points : null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function pickString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  return typeof value === "string" ? value : "";
}

// Accepts this app's backup file ({ cards: [...] } with vCard-structured
// entries: fn/lastName/firstName/.../phones/faxes/emails/urls), the
// previous flat format, and the original business-card-express export
// (entries wrapping the same vCard keys in `cardData`). Anything that
// doesn't look like a backup is rejected before it reaches the server,
// which re-validates every field and skips duplicates.
export function pickEntries(
  value: unknown,
  allowedTypes: string[],
  fallbackType: string,
  withExt: boolean,
  valueLimit = 500,
): { type: string; value: string; ext: string }[] {
  if (!Array.isArray(value)) return [];
  // Collect the first 20 VALID entries, scanning past
  // malformed/blank ones (mirror of the server sanitize;
  // mapping the whole array first both wasted work on a
  // pathological array and, with any pre-slice, could drop
  // valid contacts behind malformed ones). Scan capped at
  // 100k cheap shape checks.
  const kept: { type: string; value: string; ext: string }[] = [];
  const scanLimit = Math.min(value.length, 100_000);
  for (let i = 0; i < scanLimit && kept.length < 20; i++) {
    const entry = asRecord(value[i]);
    if (!entry) continue;
    // Phone/fax values cap at 200 on the server, Email/URL at
    // 500: truncate per kind so one overlong entry cannot fail
    // the whole import batch.
    const entryValue = pickString(entry, "value").slice(0, valueLimit);
    if (!entryValue.trim()) continue;
    kept.push({
      type: allowedTypes.includes(pickString(entry, "type"))
        ? pickString(entry, "type")
        : fallbackType,
      value: entryValue,
      ext: withExt ? pickString(entry, "ext").slice(0, 50) : "",
    });
  }
  return kept;
}

// ---- .vcf import --------------------------------------------------
// A .vcf exported by this app (single card or the backup zip's
// contacts.vcf saved separately) — or by iPhone Contacts — imports
// back through the same importCards path as a backup. The grouped
// Apple label is recognised: itemN.TEL;TYPE=WORK paired with
// itemN.X-ABLabel:客服專線 restores the "service" phone type instead
// of collapsing it to 公司電話. Photos (PHOTO) are not imported.

export function vcardUnescape(value: string): string {
  // Single pass: sequential replaces would turn an escaped
  // backslash followed by n/,/; ("\\n" in the file, a literal
  // backslash + n) into a newline/comma/semicolon.
  return value.replace(/\\([nN,;\\])/g, (_match, ch: string) =>
    ch === "n" || ch === "N" ? "\n" : ch,
  );
}

// Split a structured value (N/ORG/ADR on ";", CATEGORIES on ",")
// on unescaped delimiters only, unescaping each part.
export function splitVCardParts(value: string, delimiter = ";"): string[] {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    if (ch === "\\" && i + 1 < value.length) {
      current += ch + (value[i + 1] ?? "");
      i++;
    } else if (ch === delimiter) {
      parts.push(vcardUnescape(current).trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(vcardUnescape(current).trim());
  return parts;
}

// Split a TEL value into number + extension on the first UNESCAPED
// ";ext=" — an escaped "\;ext=" inside the number, or an escaped
// "\;" inside the extension, must not split (buildVCard escapes
// ; , \ and newlines in both parts).
export function splitTelExt(value: string): { number: string; ext: string } {
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === ";" && /^ext=/i.test(value.slice(i + 1, i + 5))) {
      return {
        number: vcardUnescape(value.slice(0, i)).trim(),
        ext: vcardUnescape(value.slice(i + 5)).trim(),
      };
    }
  }
  return { number: vcardUnescape(value).trim(), ext: "" };
}

export function decodeQuotedPrintable(
  value: string,
  charset = "utf-8",
): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const hex = value.slice(i + 1, i + 3);
    if (value[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(value.charCodeAt(i) & 0xff);
    }
  }
  return decodeWithCharset(new Uint8Array(bytes), charset);
}

// Charset-aware decoding (2027-01-02 second residual review:
// a Big5 .vcf was decoded as UTF-8 and imported as mojibake
// instead of erroring or decoding correctly). Unknown or
// unsupported charsets fail loudly with a readable message.
export function decodeWithCharset(
  bytes: Uint8Array,
  charset: string,
): string {
  const label = charset.trim().toLowerCase().replace(/_/g, "-");
  const normalized =
    label === "big-5" || label === "big5-hkscs" ? "big5" : label;
  try {
    return new TextDecoder(normalized).decode(bytes);
  } catch {
    throw new Error(
      `檔案編碼（${charset}）不支援，無法匯入，請改以 UTF-8 匯出後再試。`,
    );
  }
}

/** Decode .vcf file bytes honouring declared CHARSETs.
 * Decoding is per line, not whole-file (2027-01-03
 * evaluation: a mixed file — raw Big5 lines beside
 * quoted-printable or raw UTF-8 lines — was garbled by
 * decoding everything with the first declared charset).
 * Each physical line: a QUOTED-PRINTABLE line stays ASCII
 * here and is decoded per line in parseVCardImport with its
 * own CHARSET; any other line's value bytes decode with the
 * line's CHARSET, else the file's first declared CHARSET,
 * else UTF-8. Line heads (names/params) are ASCII by spec. */
export function decodeVCardBytes(bytes: Uint8Array): string {
  const asciiAll = new TextDecoder("ascii").decode(bytes);
  const fileCharset =
    asciiAll.match(/CHARSET=([A-Za-z0-9._-]+)/i)?.[1] ?? "utf-8";
  // Fast path: only decode whole-file as UTF-8 when the entire file
  // declares no non-UTF-8 CHARSET (mixed UTF-8 + Big5 files must use
  // the per-line decoder below).
  const hasNonUtf8Charset =
    /CHARSET=(?!utf-?8(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+/i.test(asciiAll);
  if (/^utf-?8$/i.test(fileCharset) && !hasNonUtf8Charset) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  const lines: string[] = [];
  let start = 0;
  const decodeLine = (lineBytes: Uint8Array): string => {
    const ascii = new TextDecoder("ascii").decode(lineBytes);
    const colon = ascii.indexOf(":");
    if (colon < 0) return decodeWithCharset(lineBytes, fileCharset);
    const params = ascii.slice(0, colon);
    if (/ENCODING=QUOTED-PRINTABLE/i.test(params)) {
      // QP payload is ASCII (=XX escapes); any raw high bytes
      // ride through as latin1 code points, which
      // decodeQuotedPrintable maps back to bytes.
      return Array.from(lineBytes, (byte) => String.fromCharCode(byte)).join("");
    }
    const lineCharset = params.match(/CHARSET=([A-Za-z0-9._-]+)/i)?.[1];
    if (lineCharset) {
      if (/^utf-?8$/i.test(lineCharset)) {
        return new TextDecoder("utf-8").decode(lineBytes);
      }
      return decodeWithCharset(lineBytes, lineCharset);
    }
    // No line charset: a raw UTF-8 line in a file whose first
    // declared charset is Big5 (mixed exporters) must not be
    // Big5-decoded. Strict UTF-8 success wins; raw Big5
    // bytes almost never form valid UTF-8, so they fall
    // through to the file charset.
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(lineBytes);
    } catch {
      return decodeWithCharset(lineBytes, fileCharset);
    }
  };
  for (let i = 0; i <= bytes.length; i++) {
    if (i === bytes.length || bytes[i] === 0x0a) {
      let lineBytes = bytes.slice(start, i);
      if (lineBytes[lineBytes.length - 1] === 0x0d) {
        lineBytes = lineBytes.slice(0, -1);
      }
      lines.push(decodeLine(lineBytes));
      start = i + 1;
    }
  }
  return lines.join("\r\n");
}

export type VCardLine = {
  group: string;
  name: string;
  types: string[];
  value: string;
};

export function parseVCardImport(text: string): NormalizedImport[] {
  assertImportTextFileSize(text.length, "vcf");
  // Unfold continuation lines (CRLF/LF + space or tab).
  const unfolded = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const blocks = unfolded.match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi) ?? [];
  if (blocks.length === 0) {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份或 .vcf 檔案。");
  }
  if (blocks.length > MAX_IMPORT_CARDS) {
    throw new Error(
      `檔案裡的名片超過 ${MAX_IMPORT_CARDS} 張，請分批匯入。`,
    );
  }
  return blocks.map((block) => {
    const lines: VCardLine[] = [];
    const labels = new Map<string, string>();
    for (const rawLine of block.split(/\r\n|\n|\r/)) {
      const colon = rawLine.indexOf(":");
      if (colon < 0) continue;
      const head = rawLine.slice(0, colon);
      let value = rawLine.slice(colon + 1);
      const segments = head.split(";");
      let name = (segments[0] ?? "").trim();
      let group = "";
      const groupMatch = name.match(/^([A-Za-z0-9-]+)\.(.+)$/);
      if (groupMatch) {
        group = (groupMatch[1] ?? "").toLowerCase();
        name = groupMatch[2] ?? "";
      }
      name = name.toUpperCase();
      const types: string[] = [];
      let quotedPrintable = false;
      let charset = "utf-8";
      for (const segment of segments.slice(1)) {
        const eq = segment.indexOf("=");
        if (eq >= 0) {
          const key = segment.slice(0, eq).trim().toUpperCase();
          const paramValue = segment.slice(eq + 1).trim();
          if (key === "TYPE") {
            types.push(
              ...paramValue.split(",").map((t) => t.trim().toUpperCase()),
            );
          } else if (
            key === "ENCODING" &&
            paramValue.toUpperCase() === "QUOTED-PRINTABLE"
          ) {
            quotedPrintable = true;
          } else if (key === "CHARSET") {
            charset = paramValue;
          }
        } else if (segment.trim()) {
          // vCard 2.1 bare type tokens: TEL;WORK;VOICE:…
          types.push(segment.trim().toUpperCase());
        }
      }
      if (quotedPrintable) value = decodeQuotedPrintable(value, charset);
      if (name === "X-ABLABEL" && group) {
        // Apple wraps standard labels as _$!<label>!$_; custom
        // labels (客服專線） are plain.
        labels.set(
          group,
          vcardUnescape(value).trim().replace(/^_\$!<(.+)>!\$_$/, "$1"),
        );
        continue;
      }
      lines.push({ group, name, types, value });
    }

    const fields: FormFields = { ...EMPTY, phones: [], faxes: [], emails: [], urls: [] };
    // Single-valued properties (FN/N/ORG/TITLE/ADR/NOTE/CATEGORIES
    // and the X- fields) consistently keep the FIRST occurrence; a
    // second ADR/NOTE/etc. must not silently overwrite the first
    // (code review low-priority 2026-12-26). TEL/EMAIL/URL stay
    // multi-valued.
    const seenSingle = new Set<string>();
    const SINGLE_VALUED = new Set([
      "FN", "N", "ORG", "TITLE", "ADR", "NOTE", "CATEGORIES",
      "X-COMPANY-ENGLISH-NAME", "X-COMPANY-EN", "X-ORG-ENGLISH-NAME",
      "X-DEPARTMENT-ENGLISH", "X-DEPARTMENT-ENGLISH-NAME",
      "X-DEPARTMENT-EN", "X-TITLE-ENGLISH", "X-TITLE-EN",
      "X-TAX-ID", "X-TAXID",
    ]);
    for (const line of lines) {
      const value = line.value.trim();
      if (!value) continue;
      if (SINGLE_VALUED.has(line.name)) {
        if (seenSingle.has(line.name)) continue;
        seenSingle.add(line.name);
      }
      switch (line.name) {
        case "FN":
          // FN cap is the name limit (401 = surname+given+separator),
          // not the 200 short-field cap: an FN-only external card
          // with a long name was silently truncated at 200
          // (2027-01-03 evaluation).
          if (!fields.name) fields.name = vcardUnescape(value).slice(0, 401);
          break;
        case "N": {
          const [surname = "", givenName = "", middleName = "", prefix = "", suffix = ""] =
            splitVCardParts(value);
          fields.surname = surname.slice(0, 200);
          fields.givenName = givenName.slice(0, 200);
          fields.middleName = middleName.slice(0, 200);
          fields.namePrefix = prefix.slice(0, 200);
          fields.nameSuffix = suffix.slice(0, 200);
          break;
        }
        case "ORG": {
          // ORG:company;unit;sub-unit… — extra units are kept,
          // joined into department instead of dropped.
          const [company = "", ...units] = splitVCardParts(value);
          fields.company = company.slice(0, 200);
          fields.department = units.filter(Boolean).join("；").slice(0, 200);
          break;
        }
        case "TITLE":
          fields.title = vcardUnescape(value).slice(0, 200);
          break;
        // X- custom properties this app writes for the fields
        // promoted from notes 2026-12-26 (see buildVCard).
        case "X-COMPANY-ENGLISH-NAME":
        case "X-COMPANY-EN":
        case "X-ORG-ENGLISH-NAME":
          fields.companyEn = vcardUnescape(value).slice(0, 200);
          break;
        case "X-DEPARTMENT-ENGLISH":
        case "X-DEPARTMENT-ENGLISH-NAME":
        case "X-DEPARTMENT-EN":
          fields.departmentEn = vcardUnescape(value).slice(0, 200);
          break;
        case "X-TITLE-ENGLISH":
        case "X-TITLE-EN":
          fields.titleEn = vcardUnescape(value).slice(0, 200);
          break;
        case "X-TAX-ID":
        case "X-TAXID":
          fields.taxId = vcardUnescape(value).slice(0, 50);
          break;
        case "TEL": {
          const tel = splitTelExt(value);
          const number = tel.number.slice(0, 200);
          const ext = tel.ext.slice(0, 50);
          if (!number) break;
          if (line.types.includes("FAX")) {
            fields.faxes.push({
              type: line.types.includes("HOME") ? "home" : "work",
              value: number,
              ext,
            });
          } else {
            const label = line.group ? (labels.get(line.group) ?? "") : "";
            const type: PhoneEntry["type"] =
              label === "客服專線" || label === "服務專線"
                ? "service"
                : line.types.includes("CELL") || line.types.includes("MOBILE")
                  ? "cell"
                  : line.types.includes("HOME")
                    ? "home"
                    : "work";
            fields.phones.push({ type, value: number, ext });
          }
          break;
        }
        case "EMAIL":
          fields.emails.push({
            type: line.types.includes("HOME") ? "home" : "work",
            value: vcardUnescape(value).slice(0, 500),
          });
          break;
        case "URL":
          fields.urls.push({
            type: line.types.includes("HOME") ? "home" : "work",
            value: vcardUnescape(value).slice(0, 500),
          });
          break;
        case "ADR": {
          const [
            poBox = "", extendedAddress = "", streetAddress = "",
            district = "", city = "", postalCode = "", country = "",
          ] = splitVCardParts(value);
          fields.poBox = poBox.slice(0, 200);
          fields.extendedAddress = extendedAddress.slice(0, 200);
          fields.streetAddress = streetAddress.slice(0, 500);
          fields.district = district.slice(0, 200);
          fields.city = city.slice(0, 200);
          fields.postalCode = postalCode.slice(0, 20);
          fields.country = country.slice(0, 200);
          break;
        }
        case "NOTE":
          fields.notes = vcardUnescape(value).slice(0, NOTES_LIMIT);
          break;
        case "CATEGORIES":
          // Split on unescaped commas first, so a category that
          // itself contains an escaped comma survives round-trip.
          fields.category = joinTags(
            splitVCardParts(value, ",")
              .flatMap((c) => c.split(/[，、]/))
              .map((c) => c.trim())
              .filter((c) => c && c !== "名片快手"),
          );
          break;
        default:
          break;
      }
    }
    fields.phones = fields.phones.slice(0, 20);
    fields.faxes = fields.faxes.slice(0, 20);
    fields.emails = fields.emails.slice(0, 20);
    fields.urls = fields.urls.slice(0, 20);
    fields.mobile = fields.phones.find((p) => p.type === "cell")?.value ?? "";
    fields.phone = fields.phones.find((p) => p.type === "work")?.value ?? "";
    fields.fax = fields.faxes[0]?.value ?? "";
    fields.email = fields.emails[0]?.value ?? "";
    fields.website = fields.urls[0]?.value ?? "";
    // FN-only card (no N): split a Chinese full name into 姓/名 so
    // grouping/search work the same as scanned cards.
    if (
      !fields.surname && !fields.givenName &&
      /^[\u3400-\u9fff]{2,}$/.test(fields.name.trim())
    ) {
      const parts = splitName(fields.name);
      fields.surname = parts.surname;
      fields.givenName = parts.givenName;
    }
    return {
      fields: deriveStructured(fields, true),
      backgroundSources: [],
      imageBase64: null,
      imageMimeType: "image/jpeg",
      originalImageBase64: null,
      cropQuad: null,
      photoEnhanced: false,
      thumbImageBase64: null,
      createdAt: null,
      photoIssues: [],
      displayIsOriginal: false,
      structuredAuthoritative: true,
    };
  });
}

// One backup entry -> the payload shape importCards accepts.
// Split out of normalizeImport so the streaming zip import can
// normalise one batch at a time (photos inlined per batch)
// instead of materialising every card's base64 at once.
export function normalizeImportCard(entry: unknown): NormalizedImport {
  const record = asRecord(entry) ?? {};
  const inner =
    asRecord(record.fields) ?? asRecord(record.cardData) ?? record;
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = pickString(inner, key);
      if (value) return value;
    }
    return "";
  };
  // Truncate to the server's per-field limits so one overlong
  // field imports (truncated) instead of failing the batch.
  const pickLim = (limit: number, ...keys: string[]) =>
    pick(...keys).slice(0, limit);
  // categories 是「、」串接字串（本 app 備份）或標籤陣列（其他來源）。
  const rawCategories = Array.isArray(inner.categories)
    ? inner.categories.filter((c): c is string => typeof c === "string").join("、")
    : pick("categories", "category");
  const categories = joinTags(
    rawCategories
      .split(/[,，、]/)
      .map((c) => c.trim())
      .filter((c) => c && c !== "名片快手"),
  );
  const summaries = [pick("companySummary"), pick("personalSummary")]
    .filter(Boolean)
    .join("\n\n");
  const fields: FormFields = {
    ...EMPTY,
    name: pickLim(401, "fn", "name"),
    surname: pickLim(200, "lastName", "surname"),
    givenName: pickLim(200, "firstName", "givenName"),
    middleName: pickLim(200, "middleName"),
    namePrefix: pickLim(200, "prefix", "namePrefix"),
    nameSuffix: pickLim(200, "suffix", "nameSuffix"),
    nameEn: pickLim(401, "nameEn"),
    // New backups carry the split parts; old backups only
    // nameEn, which deriveStructured splits below.
    surnameEn: pickLim(200, "surnameEn", "lastNameEn"),
    givenNameEn: pickLim(200, "givenNameEn", "firstNameEn"),
    company: pickLim(200, "orgName", "company"),
    department: pickLim(200, "orgUnit", "department"),
    title: pickLim(200, "title"),
    // Fields promoted from notes 2026-12-26; old backups carry
    // them as labelled notes lines, which deriveStructured below
    // lifts into these fields.
    companyEn: pickLim(200, "companyEn", "orgNameEn", "companyEnglishName"),
    departmentEn: pickLim(200, "departmentEn", "orgUnitEn", "departmentEnglish"),
    titleEn: pickLim(200, "titleEn", "titleEnglish"),
    taxId: pickLim(50, "taxId", "taxID", "tax_id"),
    mobile: pickLim(200, "mobile"),
    phone: pickLim(200, "phone"),
    fax: pickLim(200, "fax"),
    email: pickLim(500, "email"),
    website: pickLim(500, "website"),
    phones: pickEntries(inner.phones, ["work", "cell", "home", "service"], "work", true, 200) as PhoneEntry[],
    faxes: pickEntries(inner.faxes, ["work", "home"], "work", true, 200) as FaxEntry[],
    emails: pickEntries(inner.emails, ["work", "home"], "work", false) as ContactEntry[],
    urls: pickEntries(inner.urls, ["work", "home"], "work", false) as ContactEntry[],
    address: pickLim(1600, "address"),
    poBox: pickLim(200, "poBox"),
    extendedAddress: pickLim(200, "extendedAddress"),
    streetAddress: pickLim(500, "streetAddress"),
    postalCode: pickLim(20, "postalCode"),
    city: pickLim(200, "region", "city"),
    district: pickLim(200, "locality", "district"),
    country: pickLim(200, "country"),
    category: categories,
    notes: pickLim(NOTES_LIMIT, "note", "notes"),
    background: (pick("background") || summaries).slice(0, BACKGROUND_LIMIT),
    emailSubject: pickLim(EMAIL_SUBJECT_LIMIT, "emailSubject"),
    emailBody: pickLim(EMAIL_BODY_LIMIT, "emailBody"),
  };
  const rawSources = Array.isArray(record.backgroundSources)
    ? record.backgroundSources
    : Array.isArray(inner.backgroundSources)
      ? inner.backgroundSources
      : [];
  // Keep every source in position, malformed/non-https included
  // as placeholders: background [n] markers index into this
  // list, and the server renumbers by actual citation before
  // storing — filtering here would shift markers.
  const backgroundSources = rawSources.slice(0, 100).map((item) => {
    const record = asRecord(item);
    return {
      title: record ? pickString(record, "title").slice(0, 500) : "",
      url: record ? pickString(record, "url").slice(0, 2000) : "",
    };
  });
  const image = asRecord(record.image);
  let imageBase64 =
    (image && pickString(image, "dataBase64")) ||
    pickString(record, "imageBase64") ||
    null;
  let imageMimeType =
    (image && pickString(image, "mimeType")) ||
    pickString(record, "imageMimeType") ||
    "image/jpeg";
  if (!imageBase64) {
    const dataUrl = pick("image", "imageData", "thumbnail");
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png));base64,(.+)$/);
    if (match) {
      imageMimeType = match[1] ?? "image/jpeg";
      imageBase64 = match[2] ?? null;
    }
  }
  const thumbnailImage = asRecord(record.thumbnailImage);
  const thumbImageBase64 =
    (thumbnailImage && pickString(thumbnailImage, "dataBase64")) ||
    pickString(record, "thumbImageBase64") ||
    null;
  const originalImage = asRecord(record.originalImage);
  const originalImageBase64 =
    (originalImage && pickString(originalImage, "dataBase64")) ||
    pickString(record, "originalImageBase64") ||
    null;
  let createdAt = pickString(record, "createdAt") || pick("createdAt") || null;
  if (createdAt && Number.isNaN(Date.parse(createdAt))) createdAt = null;
  if (!createdAt && typeof record.timestamp === "number") {
    // One malformed/huge timestamp must not fail the whole
    // import; that card simply falls back to import time.
    const parsed = new Date(record.timestamp);
    createdAt = Number.isFinite(parsed.getTime())
      ? parsed.toISOString()
      : null;
  }
  const cropQuad = pickCropQuad(record.cropQuad ?? inner.cropQuad);
  // An oversized photo is dropped, not the whole card/batch —
  // but reported via photoIssues, never silently (2026-12-26).
  // An oversized display photo with a usable original is rebuilt
  // from the original in prepareImportImages, so only report it
  // when no original covers it.
  const photoIssues: ImportCardPayload["photoIssues"] = [];
  const originalImageBase64Capped =
    originalImageBase64 && originalImageBase64.length > MAX_IMPORT_PHOTO_BASE64
      ? null
      : originalImageBase64;
  if (originalImageBase64 && !originalImageBase64Capped) {
    photoIssues.push({ kind: "original", reason: "原圖過大未匯入" });
  }
  if (imageBase64 && imageBase64.length > MAX_IMPORT_PHOTO_BASE64) {
    imageBase64 = null;
    if (!originalImageBase64Capped) {
      photoIssues.push({ kind: "display", reason: "顯示照片過大未匯入" });
    }
  }
  return {
    fields: deriveStructured(fields, true),
    backgroundSources,
    imageBase64,
    imageMimeType,
    originalImageBase64: originalImageBase64Capped,
    // A crop range is only meaningful against its original photo;
    // without one (cropped-only entries) it would warp the wrong
    // image when the crop editor reopened, so drop it.
    cropQuad: originalImageBase64Capped ? cropQuad : null,
    photoEnhanced: record.photoEnhanced === true,
    thumbImageBase64:
      thumbImageBase64 && thumbImageBase64.length <= MAX_IMPORT_THUMB_BASE64
        ? thumbImageBase64
        : null,
    createdAt,
    photoIssues,
    displayIsOriginal: record.displayIsOriginal === true,
    truncatedFields: [
      ...(pick("note", "notes").length > NOTES_LIMIT ? ["備註"] : []),
      ...((pick("background") || summaries).length > BACKGROUND_LIMIT
        ? ["背景資訊"]
        : []),
      ...(pick("emailSubject").length > EMAIL_SUBJECT_LIMIT
        ? ["信件主旨"]
        : []),
      ...(pick("emailBody").length > EMAIL_BODY_LIMIT ? ["信件內文"] : []),
    ],
    structuredAuthoritative: true,
  };
}

export function normalizeImport(data: unknown): NormalizedImport[] {
  const root = asRecord(data);
  const rawCards = Array.isArray(data)
    ? data
    : Array.isArray(root?.cards)
      ? root.cards
      : null;
  if (!rawCards) {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }
  if (rawCards.length === 0) {
    throw new Error("檔案裡沒有名片資料。");
  }
  if (rawCards.length > MAX_IMPORT_CARDS) {
    throw new Error(
      `檔案裡的名片超過 ${MAX_IMPORT_CARDS} 張，請分批匯入。`,
    );
  }
  return rawCards.map((entry) => normalizeImportCard(entry));
}

export async function imageUrlToBase64(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("read failed"));
      reader.readAsDataURL(blob);
    });
    return dataUrl.split(",")[1] ?? null;
  } catch {
    return null;
  }
}


// ---- Streaming JSON backup import (2027-01-02 code review
// 剩餘項：JSON 路徑整檔 file.text() + JSON.parse，256MB 上限
// 的舊備份會同時持有原文、解析樹與正規化結果三份記憶體）。
// Incremental scanner over text chunks: finds the top-level
// cards array (root array, or root object's "cards" key — the
// two shapes normalizeImport accepts), then parses one card
// element at a time and normalises it immediately, so peak
// extra memory is one card's raw text plus the normalised
// list the deferred import already holds. Malformed input
// throws the same 檔案格式不正確 error as the whole-file path.
export class BackupJsonStreamParser {
  private phase: "seek-root" | "seek-cards" | "in-cards" | "done" =
    "seek-root";
  // seek-cards state: depth inside root object, current key
  // string being read, whether "cards" key awaits its value.
  private depth = 0;
  private inString = false;
  private escaped = false;
  private expectingKey = true;
  private bufferingKey = false;
  private stringBuf = "";
  private lastKey: string | null = null;
  private awaitingCardsValue = false;
  // in-cards element accumulation
  private elementParts: string[] = [];
  private elementDepth = 0;
  private elementStarted = false;
  readonly cards: NormalizedImport[] = [];

  private fail(): never {
    throw new Error("檔案格式不正確，請選擇先前匯出的備份檔案。");
  }

  private finishElement(): void {
    const raw = this.elementParts.join("").trim();
    this.elementParts = [];
    this.elementStarted = false;
    this.elementDepth = 0;
    if (!raw) return;
    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      this.fail();
    }
    this.cards.push(normalizeImportCard(entry));
    if (this.cards.length > MAX_IMPORT_CARDS) {
      throw new Error(
        `檔案裡的名片超過 ${MAX_IMPORT_CARDS} 張，請分批匯入。`,
      );
    }
  }

  feed(chunk: string): void {
    let segmentStart = 0;
    const flushSegment = (end: number) => {
      if (this.phase === "in-cards" && this.elementStarted && end > segmentStart) {
        this.elementParts.push(chunk.slice(segmentStart, end));
      }
    };
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i] as string;
      if (this.phase === "done") return;
      if (this.inString) {
        if (this.bufferingKey) {
          this.stringBuf += ch;
        }
        if (this.escaped) {
          this.escaped = false;
        } else if (ch === "\\") {
          this.escaped = true;
        } else if (ch === '"') {
          this.inString = false;
          if (this.bufferingKey) {
            try {
              this.lastKey = JSON.parse(this.stringBuf) as string;
            } catch {
              this.lastKey = null;
            }
            this.stringBuf = "";
            this.bufferingKey = false;
          }
        }
        continue;
      }
      if (ch === '"') {
        this.inString = true;
        this.escaped = false;
        if (this.phase === "seek-cards" && this.depth === 1) {
          if (this.expectingKey) {
            this.bufferingKey = true;
            this.stringBuf = '"';
          } else {
            this.bufferingKey = false;
            this.awaitingCardsValue = false;
            this.stringBuf = "";
          }
        }
        if (this.phase === "in-cards" && !this.elementStarted) {
          flushSegment(i);
          this.elementStarted = true;
          segmentStart = i;
        }
        continue;
      }
      if (this.phase === "seek-root") {
        if (ch === "[") {
          this.phase = "in-cards";
          segmentStart = i + 1;
        } else if (ch === "{") {
          this.phase = "seek-cards";
          this.depth = 1;
          this.expectingKey = true;
        } else if (!/\s/.test(ch)) {
          this.fail();
        }
        continue;
      }
      if (this.phase === "seek-cards") {
        if (ch === "{" || ch === "[") {
          if (ch === "[" && this.depth === 1 && this.awaitingCardsValue) {
            this.phase = "in-cards";
            this.awaitingCardsValue = false;
            segmentStart = i + 1;
            continue;
          }
          this.depth++;
          this.awaitingCardsValue = false;
        } else if (ch === "}" || ch === "]") {
          this.depth--;
          if (this.depth === 0) this.fail(); // root ended, no cards
        } else if (ch === ":" && this.depth === 1) {
          this.awaitingCardsValue = this.lastKey === "cards";
          this.lastKey = null;
          this.expectingKey = false;
        } else if (ch === "," && this.depth === 1) {
          this.awaitingCardsValue = false;
          this.expectingKey = true;
        }
        continue;
      }
      // in-cards
      if (!this.elementStarted) {
        if (ch === "]") {
          this.phase = "done";
          return;
        }
        if (ch === "," || /\s/.test(ch)) continue;
        flushSegment(i);
        this.elementStarted = true;
        this.elementDepth = 0;
        segmentStart = i;
        // fall through to depth handling for this char
      }
      if (ch === "{" || ch === "[") {
        this.elementDepth++;
      } else if (ch === "}" || ch === "]") {
        if (this.elementDepth === 0) {
          if (ch !== "]") this.fail();
          flushSegment(i);
          this.finishElement();
          this.phase = "done";
          return;
        }
        this.elementDepth--;
      } else if (ch === "," && this.elementDepth === 0) {
        flushSegment(i);
        this.finishElement();
        segmentStart = i + 1;
      }
    }
    flushSegment(chunk.length);
  }

  finish(): NormalizedImport[] {
    if (this.phase !== "done") this.fail();
    if (this.cards.length === 0) {
      throw new Error("檔案裡沒有名片資料。");
    }
    return this.cards;
  }
}

export function parseBackupJsonChunks(
  chunks: Iterable<string>,
): NormalizedImport[] {
  const parser = new BackupJsonStreamParser();
  for (const chunk of chunks) parser.feed(chunk);
  return parser.finish();
}
