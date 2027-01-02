// 匯入重複判定身分鍵（原 actions.ts importCards 內聯，
// 2027-01-02 code review 殘餘項漸進拆分：純函式抽出後可
// 單元測試，actions 只留 handler 流程）。
import type { CardFields } from "./cardSchema";
import { phoneIdentityKey } from "./normalize";

const norm = (s: string) => s.replace(/[\s-]/g, "").toLowerCase();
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
    sortedJoin(f.emails.map((entry) => norm(entry.value))),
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
    sortedJoin(f.urls.map((entry) => norm(entry.value))),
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
  return new Set(
    entries
      .filter((entry) => entry.value.trim())
      .map(
        (entry) =>
          `${entry.type}:${phoneLike ? phoneIdentityKey(entry.value) : norm(entry.value)}:${norm(entry.ext ?? "")}`,
      ),
  );
}

function contactsCompatible(
  a: readonly { type: string; value: string; ext?: string }[],
  b: readonly { type: string; value: string; ext?: string }[],
  phoneLike: boolean,
): boolean {
  const left = contactKeys(a, phoneLike);
  const right = contactKeys(b, phoneLike);
  if (left.size === 0 || right.size === 0) return true;
  return [...left].some((key) => right.has(key));
}

function hasStrongContactAnchor(a: CardFields, b: CardFields): boolean {
  const intersects = (left: Set<string>, right: Set<string>) =>
    [...left].some((key) => right.has(key));
  return (
    intersects(contactKeys(a.emails, false), contactKeys(b.emails, false)) ||
    intersects(
      new Set(
        a.phones
          .filter((entry) => entry.type === "cell")
          .map((entry) => phoneIdentityKey(entry.value)),
      ),
      new Set(
        b.phones
          .filter((entry) => entry.type === "cell")
          .map((entry) => phoneIdentityKey(entry.value)),
      ),
    ) ||
    (a.taxId.trim() !== "" && norm(a.taxId) === norm(b.taxId))
  );
}

/** Whether an import record can be the same physical card as an
 * existing one despite missing fields on either side. Every
 * printed identity field present on both sides must agree, and
 * contact arrays present on both sides must overlap. A name
 * anchor is always required; when company is missing on one
 * side, an exact email/mobile/tax-id anchor is also required.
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
  return companyAnchor || hasStrongContactAnchor(existing, incoming);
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
): { merged: CardFields; filled: boolean } {
  const merged: CardFields = { ...existing };
  let filled = false;
  for (const key of MERGE_SCALAR_KEYS) {
    if (!merged[key].trim() && incoming[key].trim()) {
      merged[key] = incoming[key];
      filled = true;
    }
  }
  const phones = mergeContactEntries(existing.phones, incoming.phones, true);
  const faxes = mergeContactEntries(existing.faxes, incoming.faxes, true);
  const emails = mergeContactEntries(existing.emails, incoming.emails, false);
  const urls = mergeContactEntries(existing.urls, incoming.urls, false);
  if (phones.length !== existing.phones.length) filled = true;
  if (faxes.length !== existing.faxes.length) filled = true;
  if (emails.length !== existing.emails.length) filled = true;
  if (urls.length !== existing.urls.length) filled = true;
  merged.phones = phones;
  merged.faxes = faxes;
  merged.emails = emails;
  merged.urls = urls;

  const tags = [
    ...new Set([
      ...existing.category.split(/[、,，]/).map((tag) => tag.trim()),
      ...incoming.category.split(/[、,，]/).map((tag) => tag.trim()),
    ].filter(Boolean)),
  ];
  const category = tags.join("、");
  if (category !== existing.category) {
    merged.category = category;
    filled = true;
  }
  return { merged, filled };
}
