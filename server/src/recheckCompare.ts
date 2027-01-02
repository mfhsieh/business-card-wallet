// 重新辨識稽核的欄位比對（原 actions.ts 拆分，行為不變）。
import { z } from "@hatch/space-sdk";
import {
  phoneIdentityKey,
  toDisplayPhoneNumber,
} from "./normalize";
import { storedPhoneEntry, storedFaxEntry, storedContactEntry, cardFields, type CardFields, parseJsonArray } from "./cardSchema";
import { deriveCardFields } from "./deriveCard";
import { type RecognizedFields } from "./recognize";

// ---- Read-only re-recognition audit (recheckCards) ----
// The user asked (2026-12-25) to re-recognize every saved card and be
// reminded about anything that may have been recognized wrong, for
// manual confirmation. recheckCards therefore NEVER writes: it reads
// the stored photo, re-runs the recognition above, and reports only
// substantive differences. Formatting-only differences (full/half
// width, whitespace, punctuation, phone hyphens / +886, Email case,
// URL scheme / www / trailing slash, 臺/台, address numeral style)
// are normalized away so the report stays short enough to check by
// hand.

export type RecheckDiff = { field: string; current: string; recognized: string };

export function normalizeLooseText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/臺/g, "台")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

// English names may be printed in either order ("Hsiao-Ming Wang" vs
// "Wang Hsiao-Ming"); compare the token multiset, not the order.
export function normalizeEnglishName(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

export const CHINESE_DIGITS: Record<string, string> = {
  零: "0", 一: "1", 二: "2", 三: "3", 四: "4",
  五: "5", 六: "6", 七: "7", 八: "8", 九: "9",
};

export function normalizeAddress(value: string): string {
  let text = value.normalize("NFKC").replace(/臺/g, "台").toLowerCase();
  // 「一段」/「1段」, 「十一樓」/「11樓」, 「二十一號」/「21號」 are the
  // same address written two ways.
  text = text
    .replace(
      /([二三四五六七八九])十([一二三四五六七八九])?(?=[段樓巷弄號室])/g,
      (_m, tens: string, ones: string | undefined) =>
        `${CHINESE_DIGITS[tens] ?? ""}${ones ? (CHINESE_DIGITS[ones] ?? "") : "0"}`,
    )
    .replace(
      /十([一二三四五六七八九])(?=[段樓巷弄號室])/g,
      (_m, ones: string) => `1${CHINESE_DIGITS[ones] ?? ""}`,
    )
    .replace(
      /([零一二三四五六七八九十])(?=[段樓巷弄號室])/g,
      (_m, digit: string) =>
        digit === "十" ? "10" : (CHINESE_DIGITS[digit] ?? digit),
    )
    // 「45號之1」 vs 「45號-1」.
    .replace(/之(?=\d)/g, "");
  return text.replace(/[\s\p{P}\p{S}]+/gu, "");
}

export function normalizeExtension(value: string): string {
  return value.normalize("NFKC").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
}

export const PHONE_TYPE_LABEL: Record<string, string> = {
  work: "公司",
  cell: "手機",
  home: "住家",
  service: "客服專線",
};
export const CONTACT_TYPE_LABEL: Record<string, string> = {
  work: "公司",
  home: "個人",
};

export type PhoneLike = { type: string; value: string; ext: string };

export function phoneKey(entry: PhoneLike): string {
  return [
    entry.type,
    phoneIdentityKey(entry.value),
    normalizeExtension(entry.ext),
  ].join("|");
}

export function phoneDisplay(entry: PhoneLike): string {
  const label = PHONE_TYPE_LABEL[entry.type] ?? entry.type;
  const ext = entry.ext.trim() ? ` 分機 ${entry.ext.trim()}` : "";
  // The audit report is read by the user: Taiwan display form.
  return `${label} ${toDisplayPhoneNumber(entry.value)}${ext}`;
}

export function normalizeEmail(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

export function normalizeUrl(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
}

// Extra-info lines （營業項目、LINE ID…) live in the notes.
// Compare the newly recognized lines against the stored notes, and
// stored lines whose label is a known card-extra label against the
// new recognition; free-form handwritten notes are not on the card
// and are never reported.
export const EXTRA_INFO_LABEL_SYNONYMS: Record<string, string> = {
  統編: "統一編號",
  公司統編: "統一編號",
  公司統一編號: "統一編號",
  營利事業統一編號: "統一編號",
  taxid: "統一編號",
  vat: "統一編號",
  line: "lineid",
  line帳號: "lineid",
};
// 公司英文名稱／統一編號／英文職稱／英文部門 are fields since
// 2026-12-26 and compared as scalars below, so their labels are
// deliberately absent here (no double report via the notes).
export const KNOWN_EXTRA_INFO_LABELS = new Set([
  "營業項目", "服務項目", "lineid", "社群帳號",
  "營業時間", "分公司", "分公司地址", "其他地址", "標語",
  "證照", "專長", "付款方式", "營業登記",
  "工廠登記", "許可證號", "客服專線", "服務專線",
]);

export function parseExtraInfoLines(text: string): {
  raw: string;
  label: string;
  canonical: string;
}[] {
  const lines: { raw: string; label: string; canonical: string }[] = [];
  for (const rawLine of text.split("\n")) {
    const raw = rawLine.trim().replace(/^[-•·]\s*/, "");
    if (!raw) continue;
    const normalized = raw.normalize("NFKC");
    const colon = normalized.indexOf(":");
    const rawLabel = colon >= 0 ? normalized.slice(0, colon) : "";
    const value = colon >= 0 ? normalized.slice(colon + 1) : normalized;
    let label = normalizeLooseText(rawLabel);
    label = EXTRA_INFO_LABEL_SYNONYMS[label] ?? label;
    lines.push({
      raw,
      label,
      canonical: `${label}:${normalizeLooseText(value)}`,
    });
  }
  return lines;
}

// 儲存列的欄位子集（2027-01-02 擴展性：匯入判定只讀
// importExistingColumns 窄欄位，不再需要整列型別）：
// CardFields 全欄位、typed entries 仍是儲存的 JSON 字串。
// 整列（CardRow）同樣符合此形狀，重新辨識路徑不變。
export type StoredCardFieldsRow = Omit<
  CardFields,
  "phones" | "faxes" | "emails" | "urls"
> & {
  phones: string;
  faxes: string;
  emails: string;
  urls: string;
};

export function storedCardFields(row: StoredCardFieldsRow): CardFields {
  return deriveCardFields(
    {
      ...row,
      phones: parseJsonArray(row.phones, z.array(storedPhoneEntry)),
      faxes: parseJsonArray(row.faxes, z.array(storedFaxEntry)),
      emails: parseJsonArray(row.emails, z.array(storedContactEntry)),
      urls: parseJsonArray(row.urls, z.array(storedContactEntry)),
    },
    { legacyDerived: true },
  );
}

export function recognizedCardFields(recognized: RecognizedFields): CardFields {
  return deriveCardFields(
    cardFields.parse({ ...recognized, notes: recognized.extraInfo }),
  );
}

export function compareCardFields(
  current: CardFields,
  recognized: RecognizedFields,
): RecheckDiff[] {
  const fresh = recognizedCardFields(recognized);
  const diffs: RecheckDiff[] = [];

  const scalar = (
    field: string,
    currentValue: string,
    recognizedValue: string,
    normalize: (value: string) => string = normalizeLooseText,
  ) => {
    if (normalize(currentValue) !== normalize(recognizedValue)) {
      diffs.push({
        field,
        current: currentValue.trim(),
        recognized: recognizedValue.trim(),
      });
    }
  };

  scalar("姓", current.surname, fresh.surname);
  scalar("名", current.givenName, fresh.givenName);
  scalar("中間名", current.middleName, fresh.middleName);
  scalar("稱謂前綴", current.namePrefix, fresh.namePrefix);
  scalar("後綴", current.nameSuffix, fresh.nameSuffix);
  scalar("英文姓", current.surnameEn, fresh.surnameEn, normalizeEnglishName);
  scalar("英文名", current.givenNameEn, fresh.givenNameEn, normalizeEnglishName);
  scalar("公司", current.company, fresh.company);
  scalar("部門", current.department, fresh.department);
  scalar("職稱", current.title, fresh.title);
  scalar("公司英文名稱", current.companyEn, fresh.companyEn);
  scalar("英文部門", current.departmentEn, fresh.departmentEn);
  scalar("英文職稱", current.titleEn, fresh.titleEn);
  scalar("統一編號", current.taxId, fresh.taxId);
  scalar("地址", current.address, fresh.address, normalizeAddress);

  const phoneList = (
    field: string,
    currentEntries: PhoneLike[],
    recognizedEntries: PhoneLike[],
  ) => {
    const currentKeys = currentEntries.map(phoneKey).sort();
    const recognizedKeys = recognizedEntries.map(phoneKey).sort();
    if (JSON.stringify(currentKeys) !== JSON.stringify(recognizedKeys)) {
      diffs.push({
        field,
        current: currentEntries.map(phoneDisplay).join("；"),
        recognized: recognizedEntries.map(phoneDisplay).join("；"),
      });
    }
  };
  phoneList("電話", current.phones, fresh.phones);
  phoneList("傳真", current.faxes, fresh.faxes);

  const contactList = (
    field: string,
    currentEntries: { type: string; value: string }[],
    recognizedEntries: { type: string; value: string }[],
    normalize: (value: string) => string,
  ) => {
    const keysOf = (entries: { type: string; value: string }[]) =>
      entries.map((e) => `${e.type}|${normalize(e.value)}`).sort();
    if (
      JSON.stringify(keysOf(currentEntries)) !==
      JSON.stringify(keysOf(recognizedEntries))
    ) {
      const display = (entries: { type: string; value: string }[]) =>
        entries
          .map(
            (e) =>
              `${CONTACT_TYPE_LABEL[e.type] ?? e.type} ${e.value.trim()}`,
          )
          .join("；");
      diffs.push({
        field,
        current: display(currentEntries),
        recognized: display(recognizedEntries),
      });
    }
  };
  contactList("Email", current.emails, fresh.emails, normalizeEmail);
  contactList("網站", current.urls, fresh.urls, normalizeUrl);

  const recognizedLines = parseExtraInfoLines(recognized.extraInfo);
  const storedLines = parseExtraInfoLines(current.notes);
  const storedCanonical = new Set(storedLines.map((l) => l.canonical));
  const recognizedCanonical = new Set(recognizedLines.map((l) => l.canonical));
  const missingFromNotes = recognizedLines.filter(
    (l) => !storedCanonical.has(l.canonical),
  );
  const staleInNotes = storedLines.filter(
    (l) =>
      KNOWN_EXTRA_INFO_LABELS.has(l.label) &&
      !recognizedCanonical.has(l.canonical),
  );
  if (missingFromNotes.length > 0 || staleInNotes.length > 0) {
    diffs.push({
      field: "備註（額外資訊）",
      current: staleInNotes.map((l) => l.raw).join("\n"),
      recognized: missingFromNotes.map((l) => l.raw).join("\n"),
    });
  }

  return diffs;
}

