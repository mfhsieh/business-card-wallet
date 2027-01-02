// 姓名／英文名拆分、結構化欄位衍生、地址合成與列值轉換（原 actions.ts 拆分，行為不變）。
import { z, type Ctx } from "@hatch/space-sdk";
import {
  bracketExtendedAddress,
  composeFullAddress,
  type AddressParts,
  extractFloorRoom,
  extractNoteFields,
  extractServicePhonesFromText,
  fillDistrictFromPostal,
  fillPostalCodeFromCityDistrict,
  isTollFreePhone,
  normalizeAddressParts,
  normalizeCityName,
  normalizeTaiChar,
  normalizeTaiCharFields,
  parseTaiwanAddress,
  phoneIdentityKey,
  postalDistrict,
  samePlaceName,
  separateBackgroundSections,
  toStoredPhoneNumber,
} from "./normalize";
import { normalizeCategory } from "./tags";
import { ADDRESS_LIMIT, NAME_LIMIT, NOTES_LIMIT, BACKGROUND_LIMIT, EMAIL_SUBJECT_LIMIT, EMAIL_BODY_LIMIT, storedPhoneEntry, storedFaxEntry, storedContactEntry, cardFields, type CardFields, cropQuadSchema, cardOut, type CardRow, parseJsonArray, parseStoredSources, safeJson } from "./cardSchema";

/** Stored row → derived card fields, without photo URLs.
 * toCardOut adds the blob URLs for the client; the monthly
 * backup uses this directly — it needs the fields, cropQuad,
 * enhancement flag and timestamps, and resolving three blob
 * URLs per card (~900 calls at 302 cards) only slowed packing
 * toward the action time limit (2026-12-28 timeout fix). */
export function deriveStoredCard(row: CardRow) {
  // deriveCardFields canonicalises phone/fax values to the +886
  // storage form (and fills the typed arrays from legacy derived
  // fields), so exports read the storage form even before the
  // a later save rewrites a legacy row.
  const fields = deriveCardFields(
    {
      ...row,
      phones: parseJsonArray(row.phones, z.array(storedPhoneEntry)),
      faxes: parseJsonArray(row.faxes, z.array(storedFaxEntry)),
      emails: parseJsonArray(row.emails, z.array(storedContactEntry)),
      urls: parseJsonArray(row.urls, z.array(storedContactEntry)),
    },
    // Stored rows may predate the typed arrays; rebuild those from
    // the derived copies. Rows saved after the clear-fields fix
    // have both empty, so nothing resurrects.
    // Read-back preserves prose verbatim (preserveProse): a
    // legacy row longer than today's limits must load whole
    // so the user sees and can trim it, instead of loading
    // truncated and writing the truncation back on save
    // (2027-01-02 review residual).
    { legacyDerived: true, preserveProse: true },
  );
  return {
    ...fields,
    id: row.id,
    backgroundSources: parseStoredSources(row.backgroundSources).map(
      (src) => ({ ...src, title: normalizeTaiChar(src.title) }),
    ),
    backgroundResearchStatus: row.backgroundResearchStatus,
    backgroundResearchStartedAt:
      row.backgroundResearchStartedAt?.toISOString() ?? null,
    cropQuad: row.cropQuad
      ? (cropQuadSchema.safeParse(safeJson(row.cropQuad)).data ?? null)
      : null,
    photoEnhanced: row.photoEnhanced === 1,
    photoPending: row.photoPending === 1,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function toCardOut(ctx: Ctx, row: CardRow): Promise<z.infer<typeof cardOut>> {
  return {
    ...deriveStoredCard(row),
    // A missing blob (e.g. deleted out from under the row) must not
    // take down the whole list: show the card without its photo.
    imageUrl: row.imageBlobKey
      ? await ctx.blobs.getUrl(row.imageBlobKey).catch(() => null)
      : null,
    thumbUrl: row.thumbBlobKey
      ? await ctx.blobs.getUrl(row.thumbBlobKey).catch(() => null)
      : null,
    originalImageUrl: row.originalImageBlobKey
      ? await ctx.blobs.getUrl(row.originalImageBlobKey).catch(() => null)
      : null,
  };
}

// Compound surnames (複姓) recognised when splitting a full Chinese name
// into 姓 + 名. Keep in sync with the client list (client/src/nameUtils.ts) and migration 0003.
export const COMPOUND_SURNAMES = [
  "歐陽", "司馬", "上官", "諸葛", "夏侯", "東方", "皇甫", "尉遲",
  "公孫", "慕容", "長孫", "宇文", "司徒", "司空", "令狐", "鍾離",
  "子車", "亓官", "司寇", "巫馬", "公西", "穀梁", "拓跋", "軒轅",
  "段干", "百里", "呼延", "東郭", "南門", "梁丘", "左丘", "東門",
  "西門", "南宮", "第五", "范姜", "張簡",
];

export function splitName(full: string): { surname: string; givenName: string } {
  const name = full.trim();
  if (!name) return { surname: "", givenName: "" };
  if (/\s/.test(name)) {
    // Western order ("John Smith"): last word is the surname.
    const parts = name.split(/\s+/);
    const compact = name.replace(/\s+/g, "");
    if (/^[A-Za-z'’-]+$/.test(compact) && parts.length > 1) {
      return {
        surname: parts[parts.length - 1] ?? "",
        givenName: parts.slice(0, -1).join(" "),
      };
    }
    // Space-separated CJK names printed across wide tracking (e.g. "王 小 明").
    if (/^[\u4e00-\u9fff]+$/.test(compact) && compact.length >= 2) {
      const compound = COMPOUND_SURNAMES.find(
        (s) => compact.startsWith(s) && compact.length > s.length,
      );
      if (compound) {
        return { surname: compound, givenName: compact.slice(compound.length) };
      }
      return { surname: compact.slice(0, 1), givenName: compact.slice(1) };
    }
    return { surname: "", givenName: "" };
  }
  const compound = COMPOUND_SURNAMES.find(
    (s) => name.startsWith(s) && name.length > s.length,
  );
  if (compound) {
    return { surname: compound, givenName: name.slice(compound.length) };
  }
  return { surname: name.slice(0, 1), givenName: name.slice(1) };
}

// name (full) and surname/givenName are kept consistent: parts win when
// present, otherwise the full name is split (old-format imports, AI
// results without parts). The user can always correct the split in the
// edit form.
export function deriveNameParts(f: z.infer<typeof cardFields>) {
  const surname = f.surname.trim();
  const givenName = f.givenName.trim();
  if (surname || givenName) {
    const joined =
      surname && givenName && /^[A-Za-z]/.test(surname)
        ? `${givenName} ${surname}`
        : `${surname}${givenName}`;
    return { name: joined, surname, givenName };
  }
  const parts = splitName(f.name);
  return { name: f.name.trim(), ...parts };
}

// ---- English name split (2026-12-26 user report:「英文姓名沒有
// 拆出姓和名」, screenshot "Wang, Hsiao-Ming" in one field) ----
// surnameEn/givenNameEn are the editable parts; nameEn is kept as
// the composed display/search form (given + surname, e.g.
// "另一張名片", "Danny Chen") so search, background queries,
// dedupe and old backups that only carry nameEn keep working.
// splitEnglishName is the deterministic fallback for legacy rows,
// old backups and AI results that return only the whole string;
// the recognition prompt asks the model to split semantically
// (it can match the Chinese surname), and this parser only
// overrides a comma form, which is unambiguous. Mirrored in the
// client (client/src/nameUtils.ts) — keep the two copies in sync.
//
// Rules: "Surname, Given" (comma) → surname before the comma;
// "Given Surname" / nickname + surname ("Danny Chen", "Paul SL
// Peng") → last word is the surname; surname-first without a
// comma is recognised when the first word is a known romanised
// Chinese surname and the given name is hyphenated or the surname
// is printed in capitals ("Wang Hsiao-Ming", "CHUANG HSIAO-MING");
// a single word (nickname only, "Grace") and anything uncertain
// (digits, CJK, parentheses…) goes whole into givenNameEn for
// manual correction, surnameEn left empty.
export const ROMANIZED_SURNAMES = new Set(
  (
    "chen lin huang chang lee wang wu liu tsai yang hsu cheng hsieh " +
    "kuo hung chou chiu liao lai ho hsiao lo chiang su yeh tseng " +
    "chuang chao chu fan feng hsia hu kao li ma pan peng shen shih " +
    "sun tai tang tsao tu wei wen yao yen yu yuan chien chin chung " +
    "hsu hwang kao kuo kwok lam lau leung liang liao lin loh low " +
    "lui mok ng ong ou pang pei pu qiu ren shao shih siao soh soong " +
    "sung tan teh teng teo thong tiong tsang tsao tse tseng tsui " +
    "tung wong woo wu xie xu yang yao ye yeh yip yiu yu yuan yue " +
    "zhang zhao zheng zhou zhu zhuang zou"
  ).split(" "),
);

export function splitEnglishName(full: string): {
  surnameEn: string;
  givenNameEn: string;
} {
  const name = full.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!name) return { surnameEn: "", givenNameEn: "" };
  const commaParts = name.split(/[,，]/).map((part) => part.trim());
  if (commaParts.length > 1 && commaParts[0] && commaParts[1]) {
    return {
      surnameEn: commaParts[0],
      givenNameEn: commaParts.slice(1).filter(Boolean).join(", "),
    };
  }
  const tokens = name.split(" ");
  const wordLike = (token: string) => /^[A-Za-z][A-Za-z'’.-]*$/.test(token);
  if (!tokens.every(wordLike)) {
    return { surnameEn: "", givenNameEn: name };
  }
  if (tokens.length === 1) {
    return { surnameEn: "", givenNameEn: tokens[0] ?? "" };
  }
  const suffixes = new Set(["jr", "sr", "ii", "iii", "iv", "phd", "md", "esq"]);
  const lastKey = (tokens[tokens.length - 1] ?? "")
    .toLowerCase()
    .replace(/\./g, "");
  if (tokens.length >= 3 && suffixes.has(lastKey)) {
    return {
      surnameEn: tokens.slice(-2).join(" "),
      givenNameEn: tokens.slice(0, -2).join(" "),
    };
  }
  const first = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  const firstKey = first.toLowerCase().replace(/[-.]/g, "");
  const firstAllCaps = /^[A-Z][A-Z'’-]+$/.test(first);
  if (
    ROMANIZED_SURNAMES.has(firstKey) &&
    (second.includes("-") || firstAllCaps)
  ) {
    return { surnameEn: first, givenNameEn: tokens.slice(1).join(" ") };
  }
  return {
    surnameEn: tokens[tokens.length - 1] ?? "",
    givenNameEn: tokens.slice(0, -1).join(" "),
  };
}

export function composeEnglishName(surnameEn: string, givenNameEn: string): string {
  return [givenNameEn.trim(), surnameEn.trim()].filter(Boolean).join(" ");
}

// Parts win when present (the edit form sends both parts plus a
// nameEn composed from them, so clearing both really clears);
// otherwise the whole string is split (legacy rows, old backups,
// AI results without parts) and nameEn recomposed from the parts.
export function deriveEnglishNameParts(f: {
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
}): { nameEn: string; surnameEn: string; givenNameEn: string } {
  const surnameEn = f.surnameEn.trim();
  const givenNameEn = f.givenNameEn.trim();
  if (surnameEn || givenNameEn) {
    return {
      nameEn: composeEnglishName(surnameEn, givenNameEn),
      surnameEn,
      givenNameEn,
    };
  }
  const parts = splitEnglishName(f.nameEn);
  return {
    nameEn: composeEnglishName(parts.surnameEn, parts.givenNameEn),
    ...parts,
  };
}

export function englishNameOf(f: {
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
}): string {
  return deriveEnglishNameParts(f).nameEn;
}

// 台字形 (2026-12-26 user decision:「臺改用台」): city values are
// normalised to 台 before this set is consulted.
export const TAIWAN_REGIONS = new Set([
  "台北市", "新北市", "桃園市", "台中市", "台南市", "高雄市", "基隆市",
  "新竹市", "嘉義市", "新竹縣", "苗栗縣", "彰化縣", "南投縣", "雲林縣",
  "嘉義縣", "屏東縣", "宜蘭縣", "花蓮縣", "台東縣", "澎湖縣", "金門縣",
  "連江縣",
]);

// Keep the vCard structure and the derived convenience fields consistent.
// By default the typed arrays / ADR parts are authoritative: an empty
// array means the user cleared those entries, and the derived copies
// (mobile/email/address…) are recomputed from the structure, never the
// other way round — otherwise deleting every phone/Email/address in
// the edit form resurrected the old values from the stale derived
// copies on save (code review 2026-12-26). Only legacy-shaped input
// (old backups / pre-array rows carrying just mobile/email/address)
// passes { legacyDerived: true } to rebuild the structure from the
// derived copies. Phone/fax values are canonicalised to the storage
// form here, which covers save, import, AI recognition and read-back.
export function deriveCardFields(
  input: CardFields,
  options: { legacyDerived?: boolean; preserveProse?: boolean } = {},
): CardFields {
  const legacyDerived = options.legacyDerived ?? false;
  const f = {
    ...input,
    ...deriveNameParts(input),
    ...deriveEnglishNameParts(input),
  };
  // 「臺」→「台」 in every field except the person's name
  // (2026-12-26 user decision). Done first so the street-prefix
  // strip and address parsing below compare like with like.
  normalizeTaiCharFields(f);
  // 公司英文名稱／統一編號／英文職稱／英文部門 are fields now
  // (2026-12-26): lift any labelled notes line into its field and
  // remove it from the notes, on save, import, recognition and
  // read-back alike. A conflicting line stays in the notes.
  const noteFields = extractNoteFields(f.notes, f);
  f.notes = noteFields.text;
  f.companyEn = normalizeTaiChar(noteFields.values.companyEn);
  f.departmentEn = normalizeTaiChar(noteFields.values.departmentEn);
  f.titleEn = normalizeTaiChar(noteFields.values.titleEn);
  f.taxId = noteFields.values.taxId;

  f.phones = f.phones
    .filter((p) => p.value.trim())
    .map((p) => ({
      ...p,
      // 0800/0809 is always 客服專線， whatever type the caller
      // sent (save/import included, not just recognition).
      type: isTollFreePhone(p.value) ? ("service" as const) : p.type,
      value: toStoredPhoneNumber(p.value),
    }));
  f.faxes = f.faxes
    .filter((p) => p.value.trim())
    .map((p) => ({ ...p, value: toStoredPhoneNumber(p.value) }));
  f.emails = f.emails
    .filter((p) => p.value.trim())
    .map((p) => ({ ...p, value: p.value.trim() }));
  f.urls = f.urls
    .filter((p) => p.value.trim())
    .map((p) => ({ ...p, value: p.value.trim() }));
  // A labelled 客服專線 line left in the notes belongs in phones
  // as type "service" on every path (save/import included), same
  // as recognition.
  const serviceNotes = extractServicePhonesFromText(f.notes);
  if (serviceNotes.entries.length > 0) {
    f.notes = serviceNotes.text;
    for (const entry of serviceNotes.entries) {
      const existing = f.phones.find(
        (p) => phoneIdentityKey(p.value) === phoneIdentityKey(entry.value),
      );
      if (!existing) {
        f.phones.push({ type: "service", value: entry.value, ext: entry.ext });
      } else {
        // The notes label says this number is a service line even
        // when the typed entry called it work/cell/home; keep any
        // extension the notes line carried.
        existing.type = "service";
        if (!existing.ext.trim() && entry.ext) existing.ext = entry.ext;
      }
    }
  }
  if (legacyDerived && f.phones.length === 0) {
    if (f.mobile.trim()) {
      // A legacy mobile field holding an 0800/0809 number is a
      // 客服專線， not a 手機.
      f.phones.push({
        type: isTollFreePhone(f.mobile) ? "service" : "cell",
        value: toStoredPhoneNumber(f.mobile),
        ext: "",
      });
    }
    if (f.phone.trim()) {
      // A legacy single phone field holding an 0800/0809 number is a
      // 客服專線， not a 公司電話.
      f.phones.push({
        type: isTollFreePhone(f.phone) ? "service" : "work",
        value: toStoredPhoneNumber(f.phone),
        ext: "",
      });
    }
  }
  if (legacyDerived && f.faxes.length === 0 && f.fax.trim()) {
    f.faxes.push({ type: "work", value: toStoredPhoneNumber(f.fax), ext: "" });
  }
  if (legacyDerived && f.emails.length === 0 && f.email.trim()) {
    f.emails.push({ type: "work", value: f.email.trim() });
  }
  if (legacyDerived && f.urls.length === 0 && f.website.trim()) {
    f.urls.push({ type: "work", value: f.website.trim() });
  }
  f.mobile = f.phones.find((p) => p.type === "cell")?.value ?? "";
  f.phone = f.phones.find((p) => p.type === "work")?.value ?? "";
  f.fax = f.faxes[0]?.value ?? "";
  f.email = f.emails[0]?.value ?? "";
  f.website = f.urls[0]?.value ?? "";

  f.streetAddress = f.streetAddress.trim();
  for (const prefix of [f.postalCode.trim(), f.city.trim(), f.district.trim()]) {
    if (prefix && f.streetAddress.startsWith(prefix)) {
      f.streetAddress = f.streetAddress.slice(prefix.length).trim();
    }
  }
  if (legacyDerived && !f.streetAddress && f.address.trim()) {
    // The composed full address ends with the poBox (and carries the
    // extendedAddress building name); strip both before parsing, or
    // a PO-box-only card （某名片郵政12345號信箱， street empty) gets
    // its poBox copied back into streetAddress and the recomposed
    // address duplicates it.
    let addressSource = f.address;
    for (const part of [f.poBox.trim(), bracketExtendedAddress(f.extendedAddress), f.extendedAddress.trim()]) {
      if (part) addressSource = addressSource.split(part).join(" ");
    }
    // An older composed address ends with the country; strip
    // that trailing token before parsing or it lands in
    // streetAddress. Trailing-only, so 台灣大道 is untouched.
    const countryTail = addressSource
      .trim()
      .match(/\s+(台灣|臺灣|Taiwan(?:\s*\(R\.O\.C\.\))?)$/i);
    if (countryTail) {
      if (!f.country.trim()) {
        const tail = countryTail[1] ?? "";
        f.country = /^taiwan/i.test(tail) ? tail : "台灣";
      }
      addressSource = addressSource
        .trim()
        .slice(0, addressSource.trim().length - countryTail[0].length);
    } else if (f.country.trim()) {
      const tail = ` ${f.country.trim()}`;
      if (addressSource.trim().endsWith(tail)) {
        addressSource = addressSource.trim().slice(0, -tail.length);
      }
    }
    const parsed = parseTaiwanAddress(addressSource);
    if (!f.postalCode.trim()) f.postalCode = parsed.postalCode;
    if (!f.city.trim()) f.city = parsed.city;
    if (!f.district.trim()) f.district = parsed.district;
    f.streetAddress = parsed.streetAddress;
  }
  // Street carries house number + floor/room, extendedAddress only
  // the building/hall/park name (2026-12-26 user decision). This
  // covers save, import, AI recognition and read-back of rows saved
  // before the rule, so every surface shows the same structure.
  const normalizedAddress = normalizeAddressParts(
    f.streetAddress,
    f.extendedAddress,
  );
  f.streetAddress = normalizedAddress.streetAddress;
  f.extendedAddress = normalizedAddress.extendedAddress;
  // A PO box is not a street (2026-12-26 user decision: 郵政信箱
  // 地址一律放郵政信箱欄）: a streetAddress that is exactly
  // 「郵政…號信箱」 moves to poBox and the street clears, so the
  // composed address never duplicates it. Covers recognition,
  // save, import and read-back of rows saved before the rule
  // （某名片）. A street that merely mentions a PO box alongside a
  // real street address is left untouched.
  if (
    /^(?:郵政\s*\d+\s*號\s*信箱|\d+\s*號\s*郵政信箱|郵政信箱\s*\d+\s*號)$/.test(
      f.streetAddress,
    )
  ) {
    if (!f.poBox.trim()) f.poBox = f.streetAddress.replace(/\s+/g, "");
    if (f.poBox.trim() === f.streetAddress.replace(/\s+/g, "")) {
      f.streetAddress = "";
    }
  }
  // City name 臺→台 (already applied to every field above),
  // missing 鄉鎮市區 from the postal code, and a missing postal
  // code (three digits only) from city + district — each only
  // when uniquely determined (2026-12-26 user decisions;
  // contradictions, 300/600 districts and any ambiguity stay
  // blank, never guessed). Covers save, import, AI recognition
  // results and read-back of rows saved before the rules.
  normalizeCityName(f);
  fillDistrictFromPostal(f);
  normalizeCityName(f);
  fillPostalCodeFromCityDistrict(f);
  if (!f.country.trim() && TAIWAN_REGIONS.has(f.city.trim())) {
    f.country = "台灣";
  }
  composeAddress(f);
  // preserveProse (read-back) also preserves over-limit short
  // fields and entry values whole (2027-01-02 second residual
  // review: only prose was preserved, a legacy company/name
  // over 200 chars was truncated on load and written back on
  // the next save). The client blocks saving over-limit
  // fields; cardOut caps are generous for every field.
  enforceCardInvariants(f, options.preserveProse ?? false);
  // Prose fields truncate to the storage limits on write paths
  // (save/import/inference), so an overlong value can never
  // fail validation. Read-back (preserveProse) keeps the
  // stored text whole: truncating on load and writing the
  // truncation back on the next save silently destroyed the
  // tail of legacy rows (2027-01-02 review residual). The
  // client blocks saving an over-limit field with a clear
  // message, and cardOut's prose caps are generous so a
  // legacy row never fails the whole list read.
  if (options.preserveProse) {
    f.background = separateBackgroundSections(f.background);
  } else {
    f.notes = f.notes.slice(0, NOTES_LIMIT);
    // 人物／公司段間空一行（separateBackgroundSections），先分段
    // 再截斷，新增的換行不致超出儲存上限。
    f.background = separateBackgroundSections(f.background).slice(
      0,
      BACKGROUND_LIMIT,
    );
    f.emailSubject = f.emailSubject.slice(0, EMAIL_SUBJECT_LIMIT);
    f.emailBody = f.emailBody.slice(0, EMAIL_BODY_LIMIT);
  }
  return f;
}

// Called by deriveCardFields and again after a handler fills a
// missing district from a same-address card.
export function composeAddress(f: CardFields): void {
  // Shared rule (composeFullAddress): a Taiwan country is omitted
  // from the composed address, field retained (2026-12-26 user
  // decision); other countries close it. Every ADR part cleared
  // (or only a Taiwan country left) composes to "", instead of
  // resurrecting the previous composed string.
  f.address = composeFullAddress(f).slice(0, ADDRESS_LIMIT);
}

// Final invariant enforcement (2026-12-27 code review P1:
// derive 後可能突破 response schema — 20 筆 phones 時 notes
// 客服專線再加入第 21 筆、合成 address 超過 ADDRESS_LIMIT，
// 極端資料會讓 getCard/listCards 整批讀取驗證失敗). Every path
// (save/import/recognition/read-back) ends here, so the derived
// result always satisfies cardFields: typed arrays deduped and
// capped at 20, every scalar truncated to its storage limit.
// Dedupe keeps the first entry; a later duplicate that carries
// an extension (or the service type) the first lacks merges
// those in instead of being dropped silently. When the cap
// must drop entries, 客服專線 entries are kept ahead of the
// tail (they were lifted from labelled notes lines).
export const ENTRY_LIMIT = 20;

function dedupeEntries<T extends { type: string; value: string; ext?: string }>(
  entries: T[],
  keyOf: (entry: T) => string,
): T[] {
  const out: T[] = [];
  for (const entry of entries) {
    // Same value under two different types (a number printed as
    // both 公司電話 and 手機） is two entries, kept both; only an
    // exact type+value repeat collapses, and a 客服專線 repeat of
    // an existing number converts that entry instead of adding
    // a second copy of the same line.
    const existing = out.find(
      (candidate) =>
        keyOf(candidate) === keyOf(entry) &&
        (candidate.type === entry.type ||
          candidate.type === "service" ||
          entry.type === "service"),
    );
    if (!existing) {
      out.push(entry);
      continue;
    }
    if (entry.type === "service" && existing.type !== "service") {
      existing.type = "service";
    }
    if (!(existing.ext ?? "").trim() && (entry.ext ?? "").trim()) {
      existing.ext = entry.ext;
    }
  }
  return out;
}

function capEntries<T extends { type: string }>(entries: T[]): T[] {
  if (entries.length <= ENTRY_LIMIT) return entries;
  const service = entries.filter((entry) => entry.type === "service");
  const rest = entries.filter((entry) => entry.type !== "service");
  return [...rest.slice(0, Math.max(0, ENTRY_LIMIT - service.length)), ...service]
    .slice(0, ENTRY_LIMIT);
}

export function enforceCardInvariants(
  f: CardFields,
  preserveOverlong = false,
): void {
  const cap = <T extends { type: string }>(entries: T[]): T[] =>
    preserveOverlong ? entries : capEntries(entries);
  f.phones = cap(
    dedupeEntries(f.phones, (p) => `${phoneIdentityKey(p.value)}|${p.ext.trim()}`),
  );
  f.faxes = cap(
    dedupeEntries(f.faxes, (p) => `${phoneIdentityKey(p.value)}|${p.ext.trim()}`),
  );
  f.emails = cap(
    dedupeEntries(f.emails, (e) => e.value.trim().toLowerCase()),
  );
  f.urls = cap(
    dedupeEntries(f.urls, (u) => u.value.trim().toLowerCase().replace(/\/$/, "")),
  );
  // Derived copies follow the capped arrays, never a dropped entry.
  f.mobile = f.phones.find((p) => p.type === "cell")?.value ?? "";
  f.phone = f.phones.find((p) => p.type === "work")?.value ?? "";
  f.fax = f.faxes[0]?.value ?? "";
  f.email = f.emails[0]?.value ?? "";
  f.website = f.urls[0]?.value ?? "";
  if (preserveOverlong) {
    f.category = normalizeCategory(f.category);
    return;
  }
  const short = (value: string) => value.slice(0, 200);
  f.name = f.name.slice(0, NAME_LIMIT);
  f.surname = short(f.surname);
  f.givenName = short(f.givenName);
  f.middleName = short(f.middleName);
  f.namePrefix = short(f.namePrefix);
  f.nameSuffix = short(f.nameSuffix);
  f.nameEn = f.nameEn.slice(0, NAME_LIMIT);
  f.surnameEn = short(f.surnameEn);
  f.givenNameEn = short(f.givenNameEn);
  f.company = short(f.company);
  f.department = short(f.department);
  f.title = short(f.title);
  f.companyEn = short(f.companyEn);
  f.departmentEn = short(f.departmentEn);
  f.titleEn = short(f.titleEn);
  f.taxId = f.taxId.slice(0, 50);
  f.mobile = short(f.mobile);
  f.phone = short(f.phone);
  f.fax = short(f.fax);
  f.email = f.email.slice(0, 500);
  f.website = f.website.slice(0, 500);
  f.poBox = short(f.poBox);
  f.extendedAddress = short(f.extendedAddress);
  f.streetAddress = f.streetAddress.slice(0, 500);
  f.postalCode = f.postalCode.slice(0, 20);
  f.city = short(f.city);
  f.district = short(f.district);
  f.country = short(f.country);
  f.category = normalizeCategory(f.category);
  f.address = f.address.slice(0, ADDRESS_LIMIT);
  for (const entry of [...f.phones, ...f.faxes]) {
    entry.value = short(entry.value);
    entry.ext = entry.ext.slice(0, 50);
  }
  for (const entry of [...f.emails, ...f.urls]) {
    entry.value = entry.value.slice(0, 500);
  }
}

// Fill a missing district from other saved cards at the exact same
// street address (2026-12-26 user decision: 完整街道地址可明確唯一
// 判定才補）. The match is the full street including the house
// number, floor/room aside （民生東路四段133號5樓 matches …133號14樓）;
// a road name without a house number never matches, because roads
// cross district boundaries. Every matching card must agree on one
// district, and neither side may contradict its own postal code —
// any disagreement or contradiction leaves the district blank.
export function fillDistrictFromSameAddress(
  f: AddressParts & { streetAddress: string },
  candidates: (AddressParts & { streetAddress: string })[],
): void {
  if (f.district.trim()) return;
  // Require city or postalCode to be present so common Taiwanese street
  // names (e.g. 中正路100號) never cross-match into the wrong city.
  if (!f.city.trim() && !f.postalCode.trim()) return;
  const key = streetAddressKey(f.streetAddress);
  if (!key.includes("號")) return;
  const hit = postalDistrict(f.postalCode);
  // Group by district alone (code review 2026-12-26): the same
  // district name with a blank city on one card and 台北市 on
  // another is still unanimous about the district — keying by
  // city|district made those two entries and blocked the fill.
  // The city fills only when every non-blank candidate city
  // agrees; conflicting cities leave the city (and therefore the
  // postal code) blank, never guessed.
  const found = new Map<string, { cities: Set<string>; district: string }>();
  for (const c of candidates) {
    const district = c.district.trim();
    if (!district) continue;
    if (streetAddressKey(c.streetAddress) !== key) continue;
    if (c.city.trim() && f.city.trim() && !samePlaceName(c.city, f.city)) {
      continue;
    }
    if (hit) {
      if (c.city.trim() && !samePlaceName(c.city, hit[0])) continue;
      if (hit[1] && !samePlaceName(district, hit[1])) continue;
    }
    const candidateHit = postalDistrict(c.postalCode);
    if (candidateHit) {
      if (c.city.trim() && !samePlaceName(c.city, candidateHit[0])) continue;
      if (candidateHit[1] && !samePlaceName(district, candidateHit[1])) {
        continue;
      }
    }
    const districtKey = district.replace(/臺/g, "台");
    const entry = found.get(districtKey) ?? {
      cities: new Set<string>(),
      district,
    };
    if (c.city.trim()) {
      entry.cities.add(c.city.trim().replace(/臺/g, "台"));
    }
    found.set(districtKey, entry);
  }
  if (found.size !== 1) return;
  const only = [...found.values()][0];
  if (!only) return;
  f.district = only.district;
  if (!f.city.trim() && only.cities.size === 1) {
    f.city = [...only.cities][0] ?? "";
  }
  // The district just landed: normalise the city name （臺→台） and
  // fill a missing 3-digit postal code from city + district if
  // that is now
  // uniquely determined (same 2026-12-26 rules).
  normalizeCityName(f);
  fillPostalCodeFromCityDistrict(f);
}

export function streetAddressKey(street: string): string {
  const { rest } = extractFloorRoom(street.normalize("NFKC"));
  return rest.replace(/[\s,，、]/g, "");
}

export function toRowValues(f: CardFields) {
  return {
    ...f,
    phones: JSON.stringify(f.phones),
    faxes: JSON.stringify(f.faxes),
    emails: JSON.stringify(f.emails),
    urls: JSON.stringify(f.urls),
  };
}

export function base64ToBytes(dataBase64: string): Uint8Array {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

