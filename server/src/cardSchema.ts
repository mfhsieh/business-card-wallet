// 卡片欄位 schema、儲存上限與共用小工具（原 actions.ts 拆分，行為不變）。
import { z, type Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";
import { CATEGORY_LIMIT } from "./tags";
import {
  BACKGROUND_LIMIT,
  EMAIL_BODY_LIMIT,
  EMAIL_SUBJECT_LIMIT,
  NOTES_LIMIT,
} from "./cardLimits";

export {
  BACKGROUND_LIMIT,
  EMAIL_BODY_LIMIT,
  EMAIL_SUBJECT_LIMIT,
  NOTES_LIMIT,
} from "./cardLimits";

export function assertOwner(ctx: Ctx) {
  if (ctx.viewer && !ctx.viewer.isOwner) {
    throw new Error("名片資料僅限空間擁有者存取。");
  }
}

export const shortText = z.string().max(200);

// Storage limits, one set for every path (code review 2026-12-26:
// 長度上限全路徑統一）. Derived/composed fields get limits that
// cover their parts, so a value the server itself composes can
// never fail the next save or read-back validation: name/nameEn
// are surname+given (200+200+separator), flat email/website copy
// the first typed entry (500), and the composed address joins
// postal+city+district+street+extended+poBox+country. Inference
// writes (background summary, email draft, recognition) truncate
// to these same limits before storing/returning; the client
// EntryList maxLength mirrors the entry limits below (phone/fax
// value 200, email/url value 500, ext 50).
export const NAME_LIMIT = 401;
export const ADDRESS_LIMIT = 1600;

// vCard 3.0 (RFC 2426) typed entries, mirroring business-card-express:
// TEL phones[{type: work|cell|home|service, value, ext}],
// FAX faxes[{work|home}], EMAIL emails[{work|home}], URL urls[{work|home}].
// "service" is 客服專線 (2026-12-25 user decision「統一改客服專線類型」):
// vCard has no standard TYPE for it, so export writes TEL;TYPE=WORK
// grouped with X-ABLabel:客服專線 (Apple convention) and import
// recognises that label back into this type.
export const phoneEntry = z.object({
  type: z.enum(["work", "cell", "home", "service"]),
  value: shortText,
  ext: z.string().max(50).default(""),
});
export const faxEntry = z.object({
  type: z.enum(["work", "home"]),
  value: shortText,
  ext: z.string().max(50).default(""),
});
export const contactEntry = z.object({
  type: z.enum(["work", "home"]),
  value: z.string().max(500),
});

export const cardFields = z.object({
  // FN + N (surname;givenName;middleName;namePrefix;nameSuffix)
  name: z.string().max(NAME_LIMIT).default(""),
  surname: shortText.default(""),
  givenName: shortText.default(""),
  middleName: shortText.default(""),
  namePrefix: shortText.default(""),
  nameSuffix: shortText.default(""),
  // English name: surnameEn/givenNameEn are the split parts the
  // user edits; nameEn is the composed form (given + surname)
  // derived from them, retained for search, background queries,
  // old backups and readers that only know the whole string.
  nameEn: z.string().max(NAME_LIMIT).default(""),
  surnameEn: shortText.default(""),
  givenNameEn: shortText.default(""),
  // ORG (company;department) + TITLE
  company: shortText.default(""),
  department: shortText.default(""),
  title: shortText.default(""),
  // Promoted from labelled notes lines 2026-12-26 (user「請進行前三項」:
  // 公司英文名稱／統一編號／英文職稱， plus 英文部門 alongside).
  // extractNoteFields below lifts those lines out of the notes on
  // every path (recognition, save, import, read-back), so old
  // backups and pre-migration rows land in the same shape.
  companyEn: shortText.default(""),
  departmentEn: shortText.default(""),
  titleEn: shortText.default(""),
  taxId: z.string().max(50).default(""),
  // Derived convenience copies of the typed arrays below (kept in sync
  // by deriveCardFields; also the old-format import path).
  mobile: shortText.default(""),
  phone: shortText.default(""),
  fax: shortText.default(""),
  email: z.string().max(500).default(""),
  website: z.string().max(500).default(""),
  phones: z.array(phoneEntry).max(20).default([]),
  faxes: z.array(faxEntry).max(20).default([]),
  emails: z.array(contactEntry).max(20).default([]),
  urls: z.array(contactEntry).max(20).default([]),
  // ADR (poBox;extendedAddress;streetAddress;district=locality;
  // city=region;postalCode;country); address is the derived full string.
  address: z.string().max(ADDRESS_LIMIT).default(""),
  poBox: shortText.default(""),
  extendedAddress: shortText.default(""),
  streetAddress: z.string().max(500).default(""),
  postalCode: z.string().max(20).default(""),
  city: shortText.default(""),
  district: shortText.default(""),
  country: shortText.default(""),
  // CATEGORIES + NOTE（category 存「、」串接的多個標籤，見 tags.ts）
  category: z.string().max(CATEGORY_LIMIT).default(""),
  notes: z.string().max(NOTES_LIMIT).default(""),
  background: z.string().max(BACKGROUND_LIMIT).default(""),
  emailSubject: z.string().max(EMAIL_SUBJECT_LIMIT).default(""),
  emailBody: z.string().max(EMAIL_BODY_LIMIT).default(""),
});

export type CardFields = z.infer<typeof cardFields>;

// Bounded like every other stored field (2026-12-27 code review
// P2: sources 每筆 title/url 無上限）; fitBackground already
// truncates titles to 500 and drops URLs over 2000 on write, so
// these caps only reject pathological wire input.
export const sourceSchema = z.object({
  title: z.string().max(1000),
  url: z.string().max(4000),
});

// Applied crop corners, normalized 0–1 against the original photo
// (TL, TR, BR, BL), persisted so 調整裁切 reopens on the saved range.
type CropPoint = { x: number; y: number };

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

/** A usable crop quad: four distinct ordered corners enclosing
 * a non-degenerate area, with no bow-tie self-intersection.
 * Concave manual adjustments remain allowed. */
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
  const twiceArea = Math.abs(
    a.x * b.y - b.x * a.y +
      b.x * c.y - c.x * b.y +
      c.x * d.y - d.x * c.y +
      d.x * a.y - a.x * d.y,
  );
  if (twiceArea < 0.001) return false;
  return !segmentsIntersect(a, b, c, d) && !segmentsIntersect(b, c, d, a);
}

export const cropQuadSchema = z
  .array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }))
  .length(4)
  .refine(isValidCropQuad, "裁切範圍不正確。");

const generousText = z.string().max(100_000);
// Read-back entry schemas: over-limit stored values load
// whole instead of being dropped by parseJsonArray salvage.
export const storedPhoneEntry = phoneEntry.extend({
  value: generousText,
  ext: z.string().max(10_000).default(""),
});
export const storedFaxEntry = faxEntry.extend({
  value: generousText,
  ext: z.string().max(10_000).default(""),
});
export const storedContactEntry = contactEntry.extend({
  value: generousText,
});
export const cardOut = cardFields.extend({
  // Read-back caps are generous for EVERY field (not the
  // storage limits): a legacy row longer than today's limits
  // — prose or short fields alike — must still load whole so
  // the user can see and trim it; saveCard's request schema
  // keeps the storage limits and the client blocks saving
  // over-limit fields (2027-01-02 residuals).
  name: generousText, surname: generousText, givenName: generousText,
  middleName: generousText, namePrefix: generousText,
  nameSuffix: generousText, nameEn: generousText,
  surnameEn: generousText, givenNameEn: generousText,
  company: generousText, department: generousText,
  title: generousText, companyEn: generousText,
  departmentEn: generousText, titleEn: generousText,
  taxId: generousText, mobile: generousText, phone: generousText,
  fax: generousText, email: generousText, website: generousText,
  address: generousText, poBox: generousText,
  extendedAddress: generousText, streetAddress: generousText,
  postalCode: generousText, city: generousText,
  district: generousText, country: generousText,
  category: generousText,
  phones: z.array(storedPhoneEntry).max(100),
  faxes: z.array(storedFaxEntry).max(100),
  emails: z.array(storedContactEntry).max(100),
  urls: z.array(storedContactEntry).max(100),
  notes: z.string().max(1_000_000),
  background: z.string().max(1_000_000),
  emailSubject: z.string().max(100_000),
  emailBody: z.string().max(1_000_000),
  id: z.number(),
  backgroundSources: z.array(sourceSchema),
  // Deep-research lifecycle so reopening a card resumes polling a
  // fresh pending task and surfaces a stale/failed one instead of
  // silently showing the old background (see schema.ts).
  backgroundResearchStatus: z.string(),
  backgroundResearchStartedAt: z.string().nullable(),
  cropQuad: cropQuadSchema.nullable(),
  // Display photo already enhanced after cropping (see schema.ts);
  // the client uses it to avoid enhancing twice on re-recognition
  // and backup export uses it to verify the right rebuild variant.
  photoEnhanced: z.boolean(),
  // Deferred-photo import still owes this card a photo (see
  // schema.ts photoPending); the detail view shows a placeholder
  // while it is set and no display photo has landed yet.
  photoPending: z.boolean(),
  imageUrl: z.string().nullable(),
  // ≤192px list thumbnail cache (see schema.ts thumbBlobKey);
  // null when absent — the list falls back to imageUrl.
  thumbUrl: z.string().nullable(),
  originalImageUrl: z.string().nullable(),
  // Optimistic-concurrency version (see schema.ts): the client
  // sends it back as saveCard expectedVersion when editing.
  version: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CardRow = typeof schema.cards.$inferSelect;

export function parseJsonArray<T>(
  text: string,
  schema: z.ZodArray<z.ZodType<T>>,
): T[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    // Salvage valid entries individually: one malformed stored
    // contact must not erase every other phone/email/URL.
    const out: T[] = [];
    for (const entry of parsed.slice(0, 100)) {
      const check = schema.element.safeParse(entry);
      if (check.success) out.push(check.data);
    }
    return out;
  } catch {
    return [];
  }
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}


// Stored sources read-back: rows written before the caps above
// could hold a longer title/URL; truncating here keeps one such
// row from failing the whole list response validation.
export function parseStoredSources(
  text: string,
): { title: string; url: string }[] {
  return parseJsonArray(
    text,
    z.array(z.object({ title: z.string(), url: z.string() })),
  )
    .slice(0, 100)
    .map((src) => ({
      title: src.title.slice(0, 1000),
      url: src.url.slice(0, 4000),
    }));
}
