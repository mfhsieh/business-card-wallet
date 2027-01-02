// 匯入資料逐筆清理（原 actions.ts 拆分，行為不變）。
import { z } from "@hatch/space-sdk";
import { CATEGORY_LIMIT } from "./tags";
import { NAME_LIMIT, ADDRESS_LIMIT, NOTES_LIMIT, BACKGROUND_LIMIT, EMAIL_SUBJECT_LIMIT, EMAIL_BODY_LIMIT, cardFields, type CardFields, cropQuadSchema } from "./cardSchema";

// ---- Import sanitising -------------------------------------------------
// importCards accepts each card as unknown and sanitises it here, per
// card: an overlong field is truncated to the storage limit and a
// malformed entry is dropped, instead of one bad record failing the
// whole batch at request-schema validation (code review 2026-12-26).
// The client truncates the same way before sending; this is the
// server-side guarantee for any caller.
export const CARD_FIELD_LIMITS: Record<string, number> = {
  name: NAME_LIMIT, surname: 200, givenName: 200, middleName: 200,
  namePrefix: 200, nameSuffix: 200, nameEn: NAME_LIMIT, surnameEn: 200,
  givenNameEn: 200, company: 200, department: 200, title: 200,
  companyEn: 200, departmentEn: 200, titleEn: 200, taxId: 50,
  mobile: 200, phone: 200, fax: 200, email: 500, website: 500,
  address: ADDRESS_LIMIT, poBox: 200, extendedAddress: 200,
  streetAddress: 500,
  postalCode: 20, city: 200, district: 200, country: 200,
  category: CATEGORY_LIMIT, notes: NOTES_LIMIT, background: BACKGROUND_LIMIT,
  emailSubject: EMAIL_SUBJECT_LIMIT, emailBody: EMAIL_BODY_LIMIT,
};

export function asRecordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function sanitizeImportFields(raw: unknown): CardFields | null {
  const record = asRecordValue(raw);
  if (!record) return null;
  const out: Record<string, unknown> = {};
  for (const [key, limit] of Object.entries(CARD_FIELD_LIMITS)) {
    const value = record[key];
    out[key] = typeof value === "string" ? value.slice(0, limit) : "";
  }
  const entries = (
    value: unknown,
    allowedTypes: string[],
    valueLimit: number,
    withExt: boolean,
  ) => {
    if (!Array.isArray(value)) return [];
    // Collect the first 20 VALID entries, scanning past
    // malformed/blank ones (2027-01-03 evaluation: slicing to
    // the first 100 before filtering silently dropped valid
    // contacts sitting behind 100 malformed entries, with no
    // report). The scan itself is capped so a pathological
    // array with millions of entries is not walked whole just
    // to keep 20 (M7 residual); 100k cheap shape checks are
    // far inside the batch time budget, and the payload byte
    // cap bounds the array long before that in practice.
    const kept: {
      type: string;
      value: string;
      ext?: string;
    }[] = [];
    const scanLimit = Math.min(value.length, 100_000);
    for (let i = 0; i < scanLimit && kept.length < 20; i++) {
      const entry = asRecordValue(value[i]);
      if (!entry) continue;
      const entryValue =
        typeof entry.value === "string"
          ? entry.value.slice(0, valueLimit)
          : "";
      if (!entryValue.trim()) continue;
      kept.push({
        type:
          typeof entry.type === "string" && allowedTypes.includes(entry.type)
            ? entry.type
            : "work",
        value: entryValue,
        ...(withExt
          ? {
              ext:
                typeof entry.ext === "string" ? entry.ext.slice(0, 50) : "",
            }
          : {}),
      });
    }
    return kept;
  };
  out.phones = entries(
    record.phones,
    ["work", "cell", "home", "service"],
    200,
    true,
  );
  out.faxes = entries(record.faxes, ["work", "home"], 200, true);
  out.emails = entries(record.emails, ["work", "home"], 500, false);
  out.urls = entries(record.urls, ["work", "home"], 500, false);
  const parsed = cardFields.safeParse(out);
  return parsed.success ? parsed.data : null;
}

export type ImportPhotoIssue = { kind: "display" | "original"; reason: string };

export type SanitizedImportCard = {
  fields: CardFields;
  structuredAuthoritative: boolean;
  backgroundSources: { title: string; url: string }[];
  imageBase64: string | null;
  imageMimeType: string;
  originalImageBase64: string | null;
  cropQuad: z.infer<typeof cropQuadSchema> | null;
  // Display photo already enhanced after cropping (backup entry
  // flag; old backups without it import as unenhanced, matching
  // their plain-warp rebuild).
  photoEnhanced: boolean;
  // Thumbnail restored from a monthly server backup
  // (thumbnailImageFile); manual exports never carry one.
  // Oversized/invalid values drop silently — the thumbnail is
  // regenerated from the display photo on import.
  thumbImageBase64: string | null;
  createdAt: string | null;
  // Photos that were present in the import but could not be taken
  // (oversized, unsupported type, or dropped client-side before
  // sending). Reported in the import result instead of silently
  // importing the card photoless (code review 2026-12-26).
  photoIssues: ImportPhotoIssue[];
  // Deferred-photo import (2026-12-28「照片延後」): which photo
  // kinds the backup file holds for this card, declared by the
  // client in both phases — the text phase sends no photo bytes,
  // so this is how the server knows a photo is still owed
  // (photoPending) and which cards the photo phase must revisit.
  // Null for legacy/full imports that carry the photos inline;
  // the handler then derives the expectation from the bytes
  // actually present.
  photoExpect: {
    display: boolean;
    original: boolean;
    thumbnail: boolean;
  } | null;
};

// Per-card result: a malformed record is skipped with a reason the
// import report can show, never thrown into the whole batch.
export type SanitizedImportResult =
  | { card: SanitizedImportCard; reason: null }
  | { card: null; reason: string };

export function sanitizeImportCard(raw: unknown): SanitizedImportResult {
  const record = asRecordValue(raw);
  if (!record) return { card: null, reason: "格式不正確" };
  const fields = sanitizeImportFields(record.fields);
  if (!fields) return { card: null, reason: "欄位格式不正確" };
  const photoIssues: ImportPhotoIssue[] = [];
  // Client-reported drops (e.g. an oversized photo the client did
  // not send at all) merge with the ones found here, so the import
  // report covers every photo that did not make it.
  if (Array.isArray(record.photoIssues)) {
    for (const rawIssue of record.photoIssues.slice(0, 4)) {
      const issue = asRecordValue(rawIssue);
      if (
        issue &&
        (issue.kind === "display" || issue.kind === "original") &&
        typeof issue.reason === "string" &&
        issue.reason.trim()
      ) {
        photoIssues.push({
          kind: issue.kind,
          reason: issue.reason.trim().slice(0, 50),
        });
      }
    }
  }
  const photo = (
    value: unknown,
    kind: ImportPhotoIssue["kind"],
    label: string,
  ): string | null => {
    if (typeof value !== "string" || !value) return null;
    // 與儲存上限一致（saveCard imageBase64 上限 9_000_000；
    // 用戶端 importParse MAX_IMPORT_PHOTO_BASE64 同值）：
    // 本空間存得進去的照片，匯出後一定匯得回來。
    if (value.length > 9_000_000) {
      photoIssues.push({ kind, reason: `${label}過大未匯入` });
      return null;
    }
    return value;
  };
  // Keep every entry in position (malformed/non-https ones as
  // placeholders): background [n] markers index into this list, so
  // filtering here would shift them onto the wrong source.
  // alignBackgroundCitations drops the placeholders and renumbers
  // by actual citation before anything is stored.
  const sources = Array.isArray(record.backgroundSources)
    ? record.backgroundSources.slice(0, 100).map((rawEntry) => {
        const entry = asRecordValue(rawEntry);
        // Caps match sourceSchema (title 1000 / url 4000) so a
        // source this Space stored and exported re-imports
        // whole instead of being silently truncated here
        // (2027-01-03 evaluation).
        return {
          title:
            typeof entry?.title === "string"
              ? entry.title.slice(0, 1000)
              : "",
          url:
            typeof entry?.url === "string" ? entry.url.slice(0, 4000) : "",
        };
      })
    : [];
  const rawExpect = asRecordValue(record.photoExpect);
  const photoExpect = rawExpect
    ? {
        display: rawExpect.display === true,
        original: rawExpect.original === true,
        thumbnail: rawExpect.thumbnail === true,
      }
    : null;
  const originalImageBase64 = photo(
    record.originalImageBase64,
    "original",
    "原圖",
  );
  let imageBase64 = photo(record.imageBase64, "display", "顯示照片");
  const imageMimeType =
    typeof record.imageMimeType === "string"
      ? record.imageMimeType.slice(0, 50)
      : "image/jpeg";
  if (
    imageBase64 &&
    imageMimeType !== "image/jpeg" &&
    imageMimeType !== "image/png"
  ) {
    imageBase64 = null;
    // With an original to fall back to, the display photo is
    // rebuilt from it and nothing is lost — only report the drop
    // when the card would end up photoless.
    if (!originalImageBase64) {
      photoIssues.push({ kind: "display", reason: "顯示照片格式不支援" });
    }
  }
  // Same fallback logic for an oversized display photo dropped
  // above (or client-side): an original covers it.
  const relevantPhotoIssues = originalImageBase64
    ? photoIssues.filter((issue) => issue.kind !== "display")
    : photoIssues;
  return {
    reason: null,
    card: {
      fields,
      structuredAuthoritative: record.structuredAuthoritative === true,
      backgroundSources: sources,
      imageBase64,
      imageMimeType,
      originalImageBase64,
      photoIssues: relevantPhotoIssues,
      // A crop range is only meaningful against its original photo.
      // Without one (e.g. the original could not be fetched at
      // export time and only the display photo was stored), keeping
      // the quad would warp the already-cropped display photo a
      // second time when the crop editor reopened — drop it, as the
      // client-side normalizeImport already does. The deferred
      // text phase is the exception: the original is declared in
      // photoExpect and lands in the photo phase, so the quad is
      // kept with the text and stored against it then.
      cropQuad:
        originalImageBase64 || photoExpect?.original
          ? (cropQuadSchema.safeParse(record.cropQuad).data ?? null)
          : null,
      photoExpect,
      photoEnhanced: record.photoEnhanced === true,
      thumbImageBase64:
        typeof record.thumbImageBase64 === "string" &&
        record.thumbImageBase64.length <= 1_400_000
          ? record.thumbImageBase64
          : null,
      createdAt:
        typeof record.createdAt === "string"
          ? record.createdAt.slice(0, 50)
          : null,
    },
  };
}

// Best-effort label for a skipped import record, so the report can
// name which card was skipped even when it never sanitised.
export function importCardLabel(raw: unknown, fields?: CardFields): string {
  if (fields) {
    const label =
      fields.name.trim() || fields.nameEn.trim() || fields.company.trim();
    if (label) return label.slice(0, 50);
  }
  const record = asRecordValue(raw);
  const rawFields = record ? asRecordValue(record.fields) : null;
  for (const key of ["name", "fn", "nameEn", "company", "orgName"]) {
    const value = rawFields?.[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim().slice(0, 50);
    }
  }
  return "";
}


export const IMPORT_BATCH_MAX_PAYLOAD_BYTES = 24_000_000;
// Back-compat alias (the cap is bytes now, see below).
export const IMPORT_BATCH_MAX_PAYLOAD_CHARS = IMPORT_BATCH_MAX_PAYLOAD_BYTES;
export const IMPORT_BATCH_TIME_BUDGET_MS = 90_000;

// UTF-8 byte length without allocating an encoded copy
// (M7 residual: counting UTF-16 code units under-counted
// Chinese text 3x against the wire/memory budget).
function utf8Length(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++; // low surrogate
    } else bytes += 3;
  }
  return bytes;
}

/** Approximate serialized payload size in UTF-8 bytes without
 * stringifying a potentially huge batch again. Traversal
 * stops once the cap is exceeded, so a pathological nested
 * record cannot make the estimator itself unbounded. Note
 * the framework has already parsed the request JSON before
 * this runs — the byte cap bounds handler memory/time, and
 * the client byte-budgets batches far below it; it cannot
 * retroactively bound parse-time memory. */
export function estimateImportPayloadBytes(
  value: unknown,
  cap = IMPORT_BATCH_MAX_PAYLOAD_BYTES,
): number {
  let total = 0;
  const stack: unknown[] = [value];
  let visited = 0;
  while (stack.length > 0) {
    if (++visited > 2_000_000) return cap + 1;
    const current = stack.pop();
    if (typeof current === "string") {
      total += utf8Length(current) + 2;
    } else if (Array.isArray(current)) {
      total += 2;
      for (const entry of current) stack.push(entry);
    } else if (current && typeof current === "object") {
      total += 2;
      for (const [key, entry] of Object.entries(current)) {
        total += utf8Length(key) + 3;
        stack.push(entry);
      }
    } else {
      total += 8;
    }
    if (total > cap) return total;
  }
  return total;
}

// Back-compat name; now byte-accurate (see above).
export const estimateImportPayloadChars = estimateImportPayloadBytes;
