// 表單結構化欄位衍生與地址合成（原 App.tsx 拆分，行為不變）。
import {
  POSTAL_DISTRICTS,
  bracketExtendedAddress,
  composeFullAddress,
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
  separateBackgroundSections,
  toDisplayPhoneNumber,
  toStoredPhoneNumber,
} from "../../server/src/normalize";
import { type FormFields, type PhoneEntry, type View } from "./cardTypes";
import { deriveEnglishNameParts } from "./nameUtils";
import {
  BACKGROUND_LIMIT,
  EMAIL_BODY_LIMIT,
  EMAIL_SUBJECT_LIMIT,
  NOTES_LIMIT,
} from "../../server/src/cardLimits";


// 手動新增／確認名片資訊／編輯名片是同一張表單（CardForm.tsx），
// 只以 mode 區分（2026-12-27 使用者「手動新增頁和編輯名片頁的
// 多數功能，幾乎一樣。共通處務必共用，避免不一致」）：欄位、
// 照片區塊、加入照片與儲存列全部共用，mode 只決定抬頭文字、
// 儲存鈕文字，以及既有名片才有的刪除鈕。
//
// 導覽一致性（2026-12-27 使用者「依此一致性設計調整」）：
// 三大功能（名片夾／掃描／手動新增）底部圖示列常駐、抬頭無
// 返回鈕；子頁（詳情／編輯／設定／辨識確認）無底部列、抬頭有
// < 返回。手動新增不論從底部列或掃描頁「手動輸入」進入，都是
// 主功能（origin "bottom"）；辨識完成轉「確認名片資訊」即成
// 子頁，origin 只決定確認頁返回何處（掃描流程返回掃描、手動
// 新增加入照片辨識返回手動新增並保留內容）。編輯既有名片
// origin "detail"，返回詳情。
export type CardFormMode = "manual" | "confirm" | "edit";
export type CardFormOrigin = "bottom" | "scan" | "detail" | null;

export function cardFormMode(
  cardId: number | null,
  draftRecognized: boolean,
): CardFormMode {
  if (cardId !== null) return "edit";
  return draftRecognized ? "confirm" : "manual";
}

export function cardFormTitle(mode: CardFormMode): string {
  return mode === "edit"
    ? "編輯名片"
    : mode === "confirm"
      ? "確認名片資訊"
      : "手動新增";
}

export function cardFormSubtitle(mode: CardFormMode): string | null {
  return mode === "edit"
    ? "修改後按下方「儲存變更」"
    : mode === "confirm"
      ? "檢查 AI 辨識結果，修正後儲存"
      : null;
}

export function cardFormSaveLabel(mode: CardFormMode): string {
  return mode === "edit" ? "儲存變更" : "儲存名片";
}

// 返回鈕的去向；null = 不顯示返回鈕。手動新增是三大功能之一，
// 不論進入來源都不顯示；編輯返回詳情；辨識確認是子頁，一律
// 有返回——掃描流程返回掃描，手動新增加入照片辨識的返回手動
// 新增（同一份草稿，內容保留，僅 mode 回到 manual）。
export function cardFormBackTarget(
  mode: CardFormMode,
  origin: CardFormOrigin,
): "detail" | "scan" | "manual" | null {
  if (mode === "manual") return null;
  if (mode === "edit") return "detail";
  return origin === "scan" ? "scan" : "manual";
}

// 底部三大功能圖示列是否常駐：名片夾／掃描／手動新增顯示，
// 子頁（詳情／編輯／設定／辨識確認）不顯示。表單三種 mode
// 共用同一個 edit view，只有 manual 是主功能。
export function showsBottomNav(view: View, mode: CardFormMode): boolean {
  return (
    view === "list" ||
    view === "scan" ||
    (view === "edit" && mode === "manual")
  );
}

// 儲存／取消列是否固定在底部：確認／編輯子頁無底部圖示列，
// 固定底部方便隨時儲存；手動新增下方已有圖示列，兩列堆疊
// 太佔空間（2026-12-27 使用者），改排在表單末尾隨頁捲動，
// 不固定。儲存／取消鈕本身仍共用同一份（App.tsx）。
export function showsFixedSaveBar(view: View, mode: CardFormMode): boolean {
  return view === "edit" && mode !== "manual";
}

// 手動新增草稿是否已有未儲存內容（點底部列切換前先確認放棄）：
// 任一字串欄位、聯絡條目或照片有內容就算；全空白切換不打擾。
// 分類／備註也算——辨識不覆寫它們，但離開會遺失，須保護。
export function hasUnsavedDraft(
  fields: FormFields,
  hasPhoto: boolean,
): boolean {
  if (hasPhoto) return true;
  for (const value of Object.values(fields)) {
    if (typeof value === "string") {
      if (value.trim()) return true;
    } else if (
      value.some(
        (entry) =>
          entry.value.trim() || ("ext" in entry && entry.ext.trim()),
      )
    ) {
      return true;
    }
  }
  return false;
}

// 辨識會覆寫的欄位是否已有內容。分類、備註、背景與追蹤信
// 不算：辨識不碰分類／背景／追蹤信，備註只合併不覆寫。
const RECOGNIZABLE_STRING_KEYS = [
  "name", "surname", "givenName", "middleName", "namePrefix",
  "nameSuffix", "nameEn", "surnameEn", "givenNameEn",
  "company", "department", "title",
  "companyEn", "departmentEn", "titleEn", "taxId",
  "mobile", "phone", "fax", "email", "website",
  "address", "poBox", "extendedAddress", "streetAddress",
  "postalCode", "city", "district", "country",
] as const;

export function hasRecognizableFieldContent(fields: FormFields): boolean {
  if (RECOGNIZABLE_STRING_KEYS.some((key) => fields[key].trim())) return true;
  const entries = [
    ...fields.phones,
    ...fields.faxes,
    ...fields.emails,
    ...fields.urls,
  ];
  return entries.some(
    (entry) => entry.value.trim() || ("ext" in entry && entry.ext.trim()),
  );
}

// 「拍照加入／上傳加入／貼上／拖曳」共用同一條規則，不分新增
// 或編輯：已有照片時是換照片，照常辨識（與「重新拍照／換
// 一張」相同）；還沒有照片時，欄位空白才辨識填入，欄位已有
// 內容（手動已輸入、或既有名片的已儲存資料）只加入照片、不
// 覆寫，需要辨識時按照片區塊的「重新辨識」。
export function shouldRecognizeAddedPhoto(
  fields: FormFields,
  hasPhoto: boolean,
): boolean {
  return hasPhoto || !hasRecognizableFieldContent(fields);
}

export function fullAddress(input: FormFields): string {
  // ADR parts are authoritative; no fallback to the derived
  // address string, or clearing every part would resurrect it.
  const f = deriveStructured(input);
  // Shared rule: Taiwan country omitted from the composed
  // address, field retained; other countries close it.
  return composeFullAddress(f);
}

// tel: links dial the storage form (+886… for Taiwan numbers,
// 0800… for toll-free), grouping punctuation removed. An
// extension rides after pause commas (2026-12-26 user follow-up
// 分機撥號）: comma = ~2s pause on both iOS and Android, so two
// commas give the switchboard ~4s to answer before the extension
// digits go out as DTMF. The RFC 3966 ;ext= form is NOT used —
// Android dialers convert its letters to keypad digits and dial
// them, and iOS handles it awkwardly. Only the extension's
// digits are sent; the picker still displays the stored 分機
// text, and smsHref never carries an extension.
//
// The scheme is always tel:, on iOS too (2026-12-26 user
// iPhone tests「簡訊可以，但撥打不行」twice): telprompt:
// (call confirmation only, no system 致電／發訊息 menu) is
// dropped by the app container's protocol whitelist, and
// intercepting the click to retry via window.open /
// location.href was dropped as well — the container only
// forwards user-activated native links for whitelisted
// schemes, exactly how the working sms: link behaves. So
// dialing is a plain native tel: anchor (clicks only logged,
// never intercepted — see logNativeProtocolClick in
// externalLinks.ts), accepting iOS's extra system menu.
export function telHref(value: string, ext = ""): string {
  // Only a leading + and digits reach the href (2026-12-27
  // second review P2 href injection): letters, #, *, ; or ?
  // in a stored/imported number must not change dial semantics.
  const stored = toStoredPhoneNumber(value).replace(/[\s().-]/g, "");
  const digits = stored.replace(/\D/g, "");
  if (!digits) return "";
  const number = `${stored.startsWith("+") ? "+" : ""}${digits}`;
  const extension = ext.replace(/\D/g, "");
  return extension ? `tel:${number},,${extension}` : `tel:${number}`;
}

// sms: links use the same storage form as tel:. Only a phone
// explicitly typed as 手機 (cell) may offer 簡訊 (2026-12-26
// user「只有手機才能有簡訊的選項」): 公司／住家／客服專線
// never show it, whatever the number looks like.
export function smsHref(value: string): string {
  const stored = toStoredPhoneNumber(value).replace(/[\s().-]/g, "");
  const digits = stored.replace(/\D/g, "");
  if (!digits) return "";
  const number = `${stored.startsWith("+") ? "+" : ""}${digits}`;
  return `sms:${number}`;
}

export function canSendSms(phone: Pick<PhoneEntry, "type">): boolean {
  return phone.type === "cell";
}

export function displayPhoneEntries<T extends { value: string }>(entries: T[]): T[] {
  return entries.map((entry) => ({
    ...entry,
    value: toDisplayPhoneNumber(entry.value),
  }));
}
// The typed arrays are the source of truth; the flat copies
// (mobile/phone/fax/email/website) are derived from them. No
// fallback to the flat copies here — after the user clears every
// entry, a stale flat copy must not resurrect the old value.
export function firstPhone(f: FormFields): string {
  return (
    f.phones.find((p) => p.type === "cell" && p.value.trim())?.value ??
    f.phones.find((p) => p.value.trim())?.value ??
    ""
  );
}

export function phoneTypeLabel(type: string): string {
  return type === "cell"
    ? "手機"
    : type === "service"
      ? "客服專線"
      : type === "home"
        ? "住家電話"
        : "公司電話";
}

// Phones the 撥打 button may dial (2026-12-26 user「如何選擇那用
// 那個電話？」): typed phones only — faxes never enter the list —
// blanks dropped, exact duplicates (same type/number/extension,
// compared in storage form so +886… and 09xx… collapse) shown
// once, 客服專線 last like the detail info rows. 0800/0809 is
// re-typed 客服專線 here too, so a stale cell type on a toll-free
// number can never offer 簡訊. The picker opens for more than
// one phone, and also for a single 手機 so it can offer 撥打／
// 簡訊； a single non-cell phone still dials directly.
export function callablePhones(phones: PhoneEntry[]): PhoneEntry[] {
  const seen = new Set<string>();
  const out: PhoneEntry[] = [];
  for (const phone of phones) {
    const value = phone.value.trim();
    const ext = phone.ext.trim();
    if (!value || !telHref(value, ext)) continue;
    const type = isTollFreePhone(value) ? ("service" as const) : phone.type;
    const key = `${type}|${toStoredPhoneNumber(value)}|${ext}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...phone, type, value, ext });
  }
  return out.sort(
    (a, b) =>
      (a.type === "service" ? 1 : 0) - (b.type === "service" ? 1 : 0),
  );
}

export function needsPhonePicker(phones: PhoneEntry[]): boolean {
  if (phones.length > 1) return true;
  const only = phones[0];
  return only !== undefined && canSendSms(only);
}

export function firstEmail(f: FormFields): string {
  return f.emails.find((e) => e.value.trim())?.value ?? "";
}

export function firstUrl(f: FormFields): string {
  return f.urls.find((u) => u.value.trim())?.value ?? "";
}

// Typed arrays / ADR parts are authoritative by default: an empty
// array means cleared, and the flat derived copies are recomputed
// from the structure (never the reverse), so deleting every
// phone/Email/address cannot resurrect old values from stale flat
// copies. Legacy-shaped import data (flat mobile/email/address
// only) passes legacyDerived=true to rebuild the structure.
// The normalisation primitives come from the shared module
// (server/src/normalize.ts) both sides run.
export function deriveStructured(
  f: FormFields,
  legacyDerived = false,
): FormFields {
  const next = { ...f };
  // 「臺」→「台」 in every field except the person's name
  // (2026-12-26 user decision; shared rule, server re-applies
  // it on save/import).
  normalizeTaiCharFields(next);
  // 公司英文名稱／統一編號／英文職稱／英文部門 are fields now
  // (2026-12-26; shared rule).
  const noteFields = extractNoteFields(next.notes, next);
  next.notes = noteFields.text;
  next.companyEn = normalizeTaiChar(noteFields.values.companyEn);
  next.departmentEn = normalizeTaiChar(noteFields.values.departmentEn);
  next.titleEn = normalizeTaiChar(noteFields.values.titleEn);
  next.taxId = noteFields.values.taxId;
  // Split/compose the English name (legacy rows and old backups
  // carry only nameEn; the parts win when present).
  Object.assign(next, deriveEnglishNameParts(next));
  // 0800/0809 is always 客服專線， whatever type was sent/stored.
  next.phones = next.phones
    .filter((p) => p.value.trim())
    .map((p) =>
      isTollFreePhone(p.value) ? { ...p, type: "service" as const } : p,
    );
  next.faxes = next.faxes.filter((p) => p.value.trim());
  next.emails = next.emails.filter((p) => p.value.trim());
  next.urls = next.urls.filter((p) => p.value.trim());
  // Labelled 客服專線 notes lines lift into phones (shared rule).
  const serviceNotes = extractServicePhonesFromText(next.notes);
  if (serviceNotes.entries.length > 0) {
    next.notes = serviceNotes.text;
    for (const entry of serviceNotes.entries) {
      const existingIndex = next.phones.findIndex(
        (p) => phoneIdentityKey(p.value) === phoneIdentityKey(entry.value),
      );
      const existing = next.phones[existingIndex];
      if (!existing) {
        next.phones = [
          ...next.phones,
          { type: "service", value: entry.value, ext: entry.ext },
        ];
      } else {
        // The notes label wins over the typed entry's type; keep
        // any extension the notes line carried. Replace, never
        // mutate the caller's entry object.
        next.phones = next.phones.map((p, i) =>
          i === existingIndex
            ? {
                ...p,
                type: "service" as const,
                ext: p.ext.trim() ? p.ext : entry.ext,
              }
            : p,
        );
      }
    }
  }
  if (legacyDerived && next.phones.length === 0) {
    if (next.mobile.trim()) {
      next.phones = [
        {
          // A legacy mobile field holding 0800/0809 is 客服專線.
          type: isTollFreePhone(next.mobile) ? "service" : "cell",
          value: next.mobile.trim(),
          ext: "",
        },
      ];
    }
    if (next.phone.trim()) {
      next.phones = [
        ...next.phones,
        {
          // A legacy single phone field holding 0800/0809 is 客服專線.
          type: isTollFreePhone(next.phone) ? "service" : "work",
          value: next.phone.trim(),
          ext: "",
        },
      ];
    }
  }
  if (legacyDerived && next.faxes.length === 0 && next.fax.trim()) {
    next.faxes = [{ type: "work", value: next.fax.trim(), ext: "" }];
  }
  if (legacyDerived && next.emails.length === 0 && next.email.trim()) {
    next.emails = [{ type: "work", value: next.email.trim() }];
  }
  if (legacyDerived && next.urls.length === 0 && next.website.trim()) {
    next.urls = [{ type: "work", value: next.website.trim() }];
  }
  next.streetAddress = next.streetAddress.trim();
  for (const prefix of [next.postalCode.trim(), next.city.trim(), next.district.trim()]) {
    if (prefix && next.streetAddress.startsWith(prefix)) {
      next.streetAddress = next.streetAddress.slice(prefix.length).trim();
    }
  }
  if (legacyDerived && !next.streetAddress && next.address.trim()) {
    // Strip poBox/extendedAddress from the composed address before
    // parsing, or a PO-box-only card gets its poBox copied back
    // into streetAddress and duplicated (same as the server).
    let rest = next.address.trim();
    for (const part of [next.poBox.trim(), bracketExtendedAddress(next.extendedAddress), next.extendedAddress.trim()]) {
      if (part) rest = rest.split(part).join(" ");
    }
    rest = rest.trim();
    // An older composed address ends with the country; strip
    // that trailing token before parsing (same as the server;
    // trailing-only, so 台灣大道 is untouched).
    const countryTail = rest.match(
      /\s+(台灣|臺灣|Taiwan(?:\s*\(R\.O\.C\.\))?)$/i,
    );
    if (countryTail) {
      if (!next.country.trim()) {
        const tail = countryTail[1] ?? "";
        next.country = /^taiwan/i.test(tail) ? tail : "台灣";
      }
      rest = rest.slice(0, rest.length - countryTail[0].length).trim();
    } else if (next.country.trim()) {
      const tail = ` ${next.country.trim()}`;
      if (rest.endsWith(tail)) rest = rest.slice(0, -tail.length).trim();
    }
    const parsed = parseTaiwanAddress(rest);
    if (!next.postalCode.trim()) next.postalCode = parsed.postalCode;
    if (!next.city.trim()) next.city = parsed.city;
    if (!next.district.trim()) next.district = parsed.district;
    next.streetAddress = parsed.streetAddress;
  }
  // Street carries house number + floor/room, extendedAddress only
  // the building/hall/park name (2026-12-26 user decision;
  // shared rule, server re-applies it on save/import).
  const normalizedAddress = normalizeAddressParts(
    next.streetAddress,
    next.extendedAddress,
  );
  next.streetAddress = normalizedAddress.streetAddress;
  next.extendedAddress = normalizedAddress.extendedAddress;
  // A PO box is not a street (2026-12-26 user decision; same as
  // the server): a streetAddress that is exactly 「郵政…號信箱」 moves
  // to poBox and the street clears, never duplicating in the
  // composed address.
  if (
    /^(?:郵政\s*\d+\s*號\s*信箱|\d+\s*號\s*郵政信箱|郵政信箱\s*\d+\s*號)$/.test(
      next.streetAddress,
    )
  ) {
    if (!next.poBox.trim()) {
      next.poBox = next.streetAddress.replace(/\s+/g, "");
    }
    if (next.poBox.trim() === next.streetAddress.replace(/\s+/g, "")) {
      next.streetAddress = "";
    }
  }
  // City name 臺→台 (already applied to every field above),
  // missing 鄉鎮市區 from the postal code, and a missing postal
  // code (three digits
  // only) from city + district — each only when uniquely
  // determined (2026-12-26 user decisions; shared rules, and
  // the server also fills from a unanimous same-address card).
  normalizeCityName(next);
  fillDistrictFromPostal(next);
  normalizeCityName(next);
  fillPostalCodeFromCityDistrict(next);
  // Flat derived copies follow the structure, and the composed
  // address follows the ADR parts (cleared parts = cleared
  // address, no resurrection from the previous string).
  next.mobile = next.phones.find((p) => p.type === "cell")?.value ?? "";
  next.phone = next.phones.find((p) => p.type === "work")?.value ?? "";
  next.fax = next.faxes[0]?.value ?? "";
  next.email = next.emails[0]?.value ?? "";
  next.website = next.urls[0]?.value ?? "";
  if (
    !next.country.trim() &&
    Object.values(POSTAL_DISTRICTS).some(([city]) => city === next.city.trim())
  ) {
    next.country = "台灣";
  }
  next.address = composeFullAddress(next);
  // Prose fields truncate to the server storage limits on every
  // path (mirrors deriveCardFields), so an overlong imported or
  // inference-written value cannot fail the next save.
  next.notes = next.notes.slice(0, NOTES_LIMIT);
  next.background = separateBackgroundSections(next.background).slice(
    0,
    BACKGROUND_LIMIT,
  );
  next.emailSubject = next.emailSubject.slice(0, EMAIL_SUBJECT_LIMIT);
  next.emailBody = next.emailBody.slice(0, EMAIL_BODY_LIMIT);
  return next;
}

