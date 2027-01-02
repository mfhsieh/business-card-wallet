// 匯入重複判定身分鍵（原 actions.ts importCards 內聯，
// 2027-01-02 code review 殘餘項漸進拆分：純函式抽出後可
// 單元測試，actions 只留 handler 流程）。
import type { CardFields } from "./cardSchema";
import { normalizeTaiChar, phoneIdentityKey } from "./normalize";
import { joinTags, parseTags } from "./tags";

// Identity normalisation: whitespace/hyphens out, case folded,
// full-width folded to half-width (NFKC), and 臺/台 unified —
// the same card re-imported with 台北市 vs 臺北市 or full-width
// Latin/digits is the same card, not a duplicate insert
// (2027-01-02 review residual M2).
const norm = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/臺/g, "台")
    .replace(/[\s-]/g, "")
    .toLowerCase();
// Email/URL identity keeps hyphens (2027-01-02 second residual
// review): a-b@example.com and ab@example.com are different
// mailboxes, and hyphenated domains/paths differ too. Only
// whitespace and case fold for contact values.
const normContact = (s: string) =>
  s.normalize("NFKC").replace(/\s/g, "").toLowerCase();
const sortedJoin = (values: string[]) => [...values].sort().join(",");

/** Duplicate = the same CARD, not the same person: 名片以張
 * 為單位，同人第二張（不同公司／部門／職稱／聯絡方式）是
 * 另一張名片，必須匯入。The identity key therefore covers
 * the whole card identity — name + English name + company +
 * department + title + every Email/phone/fax/URL (sorted, so
 * entry order does not matter) + the full address parts;
 * only a card matching on all of it counts as the same card.
 * Re-importing the same backup produces the same key and is
 * skipped; a different card of the same person (different
 * company/title, or same company but different contact
 * details) does not. The printed identity includes the name
 * split, English name/company/department/title and tax id
 * (2026-12-27 code review P1: cards differing only there
 * were misjudged duplicates). Notes/background/category/
 * email draft stay out of the key — annotations that may
 * differ between a backup and a .vcf of the same card — but
 * a duplicate import fills them where the existing card is
 * missing them instead of silently dropping them. */
export function cardIdentityKey(f: CardFields): string {
  return [
    norm(f.name),
    norm(f.surname),
    norm(f.givenName),
    norm(f.middleName),
    norm(f.namePrefix),
    norm(f.nameSuffix),
    norm(f.nameEn),
    norm(f.surnameEn),
    norm(f.givenNameEn),
    norm(f.company),
    norm(f.companyEn),
    norm(f.department),
    norm(f.departmentEn),
    norm(f.title),
    norm(f.titleEn),
    norm(f.taxId),
    sortedJoin(f.emails.map((entry) => normContact(entry.value))),
    sortedJoin(
      f.phones.map(
        (entry) =>
          `${entry.type}:${phoneIdentityKey(entry.value)}:${norm(entry.ext)}`,
      ),
    ),
    sortedJoin(
      f.faxes.map(
        (entry) => `${phoneIdentityKey(entry.value)}:${norm(entry.ext)}`,
      ),
    ),
    sortedJoin(f.urls.map((entry) => normContact(entry.value))),
    norm(f.poBox),
    norm(f.extendedAddress),
    norm(f.streetAddress),
    norm(f.district),
    norm(f.city),
    norm(f.postalCode),
    norm(f.country),
  ].join("|");
}

const SCALAR_IDENTITY_KEYS = [
  "name",
  "surname",
  "givenName",
  "middleName",
  "namePrefix",
  "nameSuffix",
  "nameEn",
  "surnameEn",
  "givenNameEn",
  "company",
  "department",
  "title",
  "companyEn",
  "departmentEn",
  "titleEn",
  "taxId",
  "poBox",
  "extendedAddress",
  "streetAddress",
  "district",
  "city",
  "postalCode",
  "country",
] as const;

function contactKeys(
  entries: readonly { type: string; value: string; ext?: string }[],
  phoneLike: boolean,
): Set<string> {
  const keys = new Set<string>();
  for (const entry of entries) {
    if (!entry.value.trim()) continue;
    const normalized = phoneLike
      ? phoneIdentityKey(entry.value)
      : normContact(entry.value);
    if (!normalized) continue;
    keys.add(`${entry.type}:${normalized}:${norm(entry.ext ?? "")}`);
  }
  return keys;
}

function contactsCompatible(
  a: readonly { type: string; value: string; ext?: string }[],
  b: readonly { type: string; value: string; ext?: string }[],
  phoneLike: boolean,
): boolean {
  const left = contactKeys(a, phoneLike);
  const right = contactKeys(b, phoneLike);
  if (left.size === 0 || right.size === 0) return true;
  // Subset, not mere intersection (M2 residual): a second card
  // sharing only the company switchboard but carrying a
  // different mobile/email is a different card. One side may
  // hold extra entries the other lacks (filled on merge), but
  // neither side may hold an entry the other contradicts.
  const [smaller, larger] =
    left.size <= right.size ? [left, right] : [right, left];
  return [...smaller].every((key) => larger.has(key));
}

function hasStrongContactAnchor(a: CardFields, b: CardFields): boolean {
  const intersects = (left: Set<string>, right: Set<string>) =>
    [...left].some((key) => right.has(key));
  // taxId deliberately excluded (2027-01-02 second residual
  // review): it identifies the company, not this card — every
  // colleague's card shares it, so it cannot anchor a merge.
  return (
    intersects(contactKeys(a.emails, false), contactKeys(b.emails, false)) ||
    intersects(
      new Set(
        a.phones
          .filter((entry) => entry.type === "cell")
          .map((entry) => phoneIdentityKey(entry.value))
          .filter(Boolean),
      ),
      new Set(
        b.phones
          .filter((entry) => entry.type === "cell")
          .map((entry) => phoneIdentityKey(entry.value))
          .filter(Boolean),
      ),
    )
  );
}

/** Whether an import record can be the same physical card as an
 * existing one despite missing fields on either side. Every
 * printed identity field present on both sides must agree, and
 * contact arrays present on both sides must overlap. A name
 * anchor is always required; when company is missing on one
 * side, an exact email/mobile anchor is also required.
 * This lets duplicate import fill missing fields without
 * merging a same person's genuinely different card. */
export function isCompatibleCardIdentity(
  existing: CardFields,
  incoming: CardFields,
): boolean {
  const sameName =
    (norm(existing.name) !== "" &&
      norm(existing.name) === norm(incoming.name)) ||
    (norm(existing.surname) !== "" &&
      norm(existing.surname) === norm(incoming.surname) &&
      norm(existing.givenName) !== "" &&
      norm(existing.givenName) === norm(incoming.givenName)) ||
    (norm(existing.nameEn) !== "" &&
      norm(existing.nameEn) === norm(incoming.nameEn)) ||
    (norm(existing.surnameEn) !== "" &&
      norm(existing.surnameEn) === norm(incoming.surnameEn) &&
      norm(existing.givenNameEn) !== "" &&
      norm(existing.givenNameEn) === norm(incoming.givenNameEn));
  if (!sameName) return false;

  for (const key of SCALAR_IDENTITY_KEYS) {
    const left = norm(existing[key]);
    const right = norm(incoming[key]);
    if (left && right && left !== right) return false;
  }
  if (
    !contactsCompatible(existing.phones, incoming.phones, true) ||
    !contactsCompatible(existing.faxes, incoming.faxes, true) ||
    !contactsCompatible(existing.emails, incoming.emails, false) ||
    !contactsCompatible(existing.urls, incoming.urls, false)
  ) {
    return false;
  }
  const companyAnchor =
    norm(existing.company) !== "" &&
    norm(existing.company) === norm(incoming.company);
  if (hasStrongContactAnchor(existing, incoming)) return true;
  if (!companyAnchor) return false;
  // Company + name alone is not enough (M2 residual): a
  // same-name colleague card, or the same person's second
  // card at the same company with fields missing, must not
  // merge silently. Require one more agreeing printed field
  // present on both sides (department/title/address part).
  const corroborating = [
    "department",
    "title",
    "departmentEn",
    "titleEn",
    "streetAddress",
  ] as const;
  // city/district/postalCode deliberately excluded: same-name
  // colleagues in the same city are common, so a shared city
  // or postal code is not corroboration (second residual
  // review). Street address (with house number) stays.
  return corroborating.some(
    (key) =>
      norm(existing[key]) !== "" &&
      norm(existing[key]) === norm(incoming[key]),
  );
}

/** The one compatible candidate, or null when there is none or
 * the match is ambiguous. Ambiguity inserts a separate card:
 * per-card identity wins over a guessed merge. */
export function findUniqueCompatibleCard<T extends { fields: CardFields }>(
  candidates: readonly T[],
  incoming: CardFields,
): T | null {
  const matches = candidates.filter((candidate) =>
    isCompatibleCardIdentity(candidate.fields, incoming),
  );
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

const MERGE_SCALAR_KEYS = [
  ...SCALAR_IDENTITY_KEYS,
  "notes",
  "emailSubject",
  "emailBody",
] as const;

function mergeContactEntries<
  T extends { type: string; value: string; ext?: string },
>(existing: readonly T[], incoming: readonly T[], phoneLike: boolean): T[] {
  const seen = contactKeys(existing, phoneLike);
  const out = [...existing];
  for (const entry of incoming) {
    const key = [...contactKeys([entry], phoneLike)][0];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= 20) break;
  }
  return out.slice(0, 20);
}

/** Fill only what the existing card lacks (tags and contact
 * entries union). Existing non-empty values always win. */
export function mergeMissingCardFields(
  existing: CardFields,
  incoming: CardFields,
): { merged: CardFields; filled: boolean; filledFields: string[] } {
  const merged: CardFields = { ...existing };
  const filledFields: string[] = [];
  for (const key of MERGE_SCALAR_KEYS) {
    if (!merged[key].trim() && incoming[key].trim()) {
      merged[key] = incoming[key];
      filledFields.push(key);
    }
  }
  const phones = mergeContactEntries(existing.phones, incoming.phones, true);
  const faxes = mergeContactEntries(existing.faxes, incoming.faxes, true);
  const emails = mergeContactEntries(existing.emails, incoming.emails, false);
  const urls = mergeContactEntries(existing.urls, incoming.urls, false);
  if (phones.length !== existing.phones.length) filledFields.push("phones");
  if (faxes.length !== existing.faxes.length) filledFields.push("faxes");
  if (emails.length !== existing.emails.length) filledFields.push("emails");
  if (urls.length !== existing.urls.length) filledFields.push("urls");
  merged.phones = phones;
  merged.faxes = faxes;
  merged.emails = emails;
  merged.urls = urls;

  const existingCategory = joinTags(
    parseTags(normalizeTaiChar(existing.category)),
  );
  const category = joinTags([
    ...parseTags(normalizeTaiChar(existing.category)),
    ...parseTags(normalizeTaiChar(incoming.category)),
  ]);
  if (category !== existingCategory) {
    merged.category = category;
    filledFields.push("category");
  }
  return { merged, filled: filledFields.length > 0, filledFields };
}
