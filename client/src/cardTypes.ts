// 名片型別、表單欄位定義與分類常數（原 App.tsx 拆分，行為不變）。
import type { api, ApiResponse } from "./api";
import {
  BACKGROUND_LIMIT,
  EMAIL_BODY_LIMIT,
  EMAIL_SUBJECT_LIMIT,
  NOTES_LIMIT,
} from "../../server/src/cardLimits";
import { TAG_PRESETS } from "../../server/src/tags";

export { mergeTags, parseTags, splitFilterTags, toggleTag } from "../../server/src/tags";

export type Card = ApiResponse<typeof api, "getCard">["card"];
// Lightweight row for the list view; the full card loads on open.
export type CardSummary = ApiResponse<typeof api, "listCardSummaries">["cards"][number];
export type Source = Card["backgroundSources"][number];
export type View = "list" | "scan" | "edit" | "detail" | "settings";
export type DetailTab = "info" | "background" | "mail" | "share";

// Data model follows vCard 3.0 (RFC 2426), mirroring the original
// business-card-express: FN=name, N=surname/givenName/middleName/
// namePrefix/nameSuffix, ORG=company/department, ADR seven parts,
// TEL/FAX/EMAIL/URL typed arrays, NOTE=notes, CATEGORIES=category.
// mobile/phone/fax/email/website/address are derived convenience copies.
// "service" = 客服專線 (0800/0809 or a labelled service line); vCard
// export writes it as TEL;TYPE=WORK grouped with X-ABLabel:客服專線.
export type PhoneEntry = {
  type: "work" | "cell" | "home" | "service";
  value: string;
  ext: string;
};
export type FaxEntry = { type: "work" | "home"; value: string; ext: string };
export type ContactEntry = { type: "work" | "home"; value: string };

export type FormFields = {
  name: string; surname: string; givenName: string; middleName: string;
  namePrefix: string; nameSuffix: string; nameEn: string;
  surnameEn: string; givenNameEn: string;
  company: string; department: string; title: string;
  companyEn: string; departmentEn: string; titleEn: string; taxId: string;
  mobile: string; phone: string; fax: string; email: string; website: string;
  phones: PhoneEntry[]; faxes: FaxEntry[]; emails: ContactEntry[]; urls: ContactEntry[];
  address: string; poBox: string; extendedAddress: string;
  streetAddress: string; postalCode: string; city: string; district: string;
  country: string; category: string; notes: string;
  background: string; emailSubject: string; emailBody: string;
};

export type StringFieldKey = {
  [K in keyof FormFields]: FormFields[K] extends string ? K : never;
}[keyof FormFields];

export const EMPTY: FormFields = {
  name: "", surname: "", givenName: "", middleName: "", namePrefix: "",
  nameSuffix: "", nameEn: "", surnameEn: "", givenNameEn: "",
  company: "", department: "", title: "",
  companyEn: "", departmentEn: "", titleEn: "", taxId: "",
  mobile: "", phone: "", fax: "", email: "", website: "",
  phones: [], faxes: [], emails: [], urls: [],
  address: "", poBox: "", extendedAddress: "", streetAddress: "",
  postalCode: "", city: "", district: "", country: "",
  category: "", notes: "", background: "", emailSubject: "", emailBody: "",
};

// Deep copy for the edit-entry snapshot: the typed entry arrays
// (phones/faxes/emails/urls) must not share entry objects with the
// live form, or an in-place edit would rewrite the snapshot too.
export function cloneFormFields(fields: FormFields): FormFields {
  return {
    ...fields,
    phones: fields.phones.map((entry) => ({ ...entry })),
    faxes: fields.faxes.map((entry) => ({ ...entry })),
    emails: fields.emails.map((entry) => ({ ...entry })),
    urls: fields.urls.map((entry) => ({ ...entry })),
  };
}

// 標籤同一組、可複選（2026-12-31 使用者「直接把所有 tag 都放
// 一起就好」）；預設選項、順序與拆分規則見 server/src/tags.ts。
export const CATEGORY_PRESETS: readonly string[] = TAG_PRESETS;

// Merge recognized extra info （營業項目、LINE ID… one
// 「標籤：內容」 per line) into the notes: existing handwritten lines
// stay first and untouched, only lines not already present (compared
// ignoring whitespace and full/half-width colons) are appended, so
// re-recognizing never duplicates or overwrites the user's notes.
// Capped at the server's NOTES_LIMIT, whole lines only.
export function mergeExtraInfoIntoNotes(existing: string, extraInfo: string): string {
  const normalize = (line: string) =>
    line.trim().replace(/\s+/g, "").replace(/：/g, ":").toLowerCase();
  const seen = new Set(
    existing.split("\n").map(normalize).filter(Boolean),
  );
  const additions: string[] = [];
  for (const raw of extraInfo.split("\n")) {
    const line = raw.trim().replace(/^[-•·]\s*/, "");
    if (!line || seen.has(normalize(line))) continue;
    seen.add(normalize(line));
    additions.push(line);
  }
  if (additions.length === 0) return existing;
  let merged = existing.trimEnd();
  for (const line of additions) {
    const next = merged ? `${merged}\n${line}` : line;
    if (next.length > NOTES_LIMIT) break;
    merged = next;
  }
  return merged;
}

// Index-tab colours per category (muted, print-like); shown only as a
// thin tab strip on each list card and as the small category label
// on the detail page (same colour in both places), never as a large
// block. The actual values live in theme.css as --cat-1…6 so dark
// mode gets brightened variants (2026-12-27 配色修正：原先寫死
// 淺色色票，深色底上幾乎看不見）；--cat-1 follows --accent.
// Uncategorized cards use the neutral --cat-none at the call site.
export const CATEGORY_TAB_COLORS = [
  "var(--cat-1)",
  "var(--cat-2)",
  "var(--cat-3)",
  "var(--cat-4)",
  "var(--cat-5)",
  "var(--cat-6)",
];
export function categoryTabColor(category: string): string {
  let hash = 0;
  for (const ch of category) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 997;
  return CATEGORY_TAB_COLORS[hash % CATEGORY_TAB_COLORS.length] ?? "var(--cat-1)";
}

export type FieldDef = { key: StringFieldKey; label: string; type?: string; wide?: boolean; placeholder?: string };
export const FIELD_GROUPS: { title: string; fields: FieldDef[] }[] = [
  {
    title: "基本資料",
    fields: [
      { key: "surname", label: "姓", placeholder: "王／歐陽" },
      { key: "givenName", label: "名", placeholder: "小明" },
      { key: "middleName", label: "中間名" },
      { key: "namePrefix", label: "稱謂前綴", placeholder: "Dr." },
      { key: "nameSuffix", label: "後綴", placeholder: "PhD" },
      { key: "surnameEn", label: "英文姓", placeholder: "Wang" },
      { key: "givenNameEn", label: "英文名", placeholder: "Hsiao-Ming／Danny" },
      { key: "company", label: "公司／機構（ORG）", wide: true },
      { key: "companyEn", label: "公司英文名稱", wide: true },
      { key: "department", label: "部門（Unit）" },
      { key: "departmentEn", label: "英文部門" },
      { key: "title", label: "職稱（TITLE）" },
      { key: "titleEn", label: "英文職稱" },
      { key: "taxId", label: "統一編號", placeholder: "12345678" },
    ],
  },
  {
    title: "地址（ADR）",
    fields: [
      { key: "postalCode", label: "郵遞區號" },
      { key: "city", label: "縣市（Region）", placeholder: "台北市" },
      { key: "district", label: "鄉鎮市區（Locality）", placeholder: "中正區" },
      { key: "streetAddress", label: "街道地址（含樓層／室）", wide: true, placeholder: "信義路五段7號37樓" },
      { key: "extendedAddress", label: "延伸地址（棟名／館別）", placeholder: "台北101金融大樓" },
      { key: "poBox", label: "郵政信箱" },
      { key: "country", label: "國家", placeholder: "台灣" },
    ],
  },
];



/** Labels of fields over their storage limits, for blocking a
 * save with a clear message instead of silently truncating
 * (legacy over-limit rows load whole). Covers EVERY stored
 * field and entry count — the earlier hand list missed
 * middleName/namePrefix/nameSuffix, the English name parts,
 * poBox/extendedAddress/country, the derived copies and the
 * 20-entry caps, so those still reached the server and
 * failed there (2027-01-03 evaluation). Limits mirror
 * server cardSchema/cardLimits. Draft subject/body are
 * skipped when clearing the draft (they are being emptied). */
export function overLimitFieldLabels(
  fields: FormFields,
  options: { includeDraft?: boolean } = {},
): string[] {
  const over: string[] = [];
  const shortFields: [string, string, number][] = [
    ["姓名", fields.name, 401], ["姓", fields.surname, 200],
    ["名", fields.givenName, 200], ["中間名", fields.middleName, 200],
    ["稱謂前綴", fields.namePrefix, 200], ["後綴", fields.nameSuffix, 200],
    ["英文姓名", fields.nameEn, 401],
    ["英文姓", fields.surnameEn, 200], ["英文名", fields.givenNameEn, 200],
    ["公司", fields.company, 200], ["部門", fields.department, 200],
    ["職稱", fields.title, 200],
    ["公司英文名稱", fields.companyEn, 200],
    ["英文部門", fields.departmentEn, 200],
    ["英文職稱", fields.titleEn, 200], ["統一編號", fields.taxId, 50],
    ["手機", fields.mobile, 200], ["電話", fields.phone, 200],
    ["傳真", fields.fax, 200], ["Email", fields.email, 500],
    ["網站", fields.website, 500],
    ["地址", fields.address, 1600],
    ["郵政信箱", fields.poBox, 200],
    ["延伸地址", fields.extendedAddress, 200],
    ["街道地址", fields.streetAddress, 500],
    ["郵遞區號", fields.postalCode, 20],
    ["縣市", fields.city, 200], ["鄉鎮市區", fields.district, 200],
    ["國家", fields.country, 200],
    ["標籤", fields.category, 500],
  ];
  for (const [label, value, limit] of shortFields) {
    if (value.length > limit) over.push(label);
  }
  if (
    fields.phones.length > 20 || fields.faxes.length > 20 ||
    fields.phones.some((e) => e.value.length > 200 || e.ext.length > 50) ||
    fields.faxes.some((e) => e.value.length > 200 || e.ext.length > 50)
  ) {
    over.push("電話／傳真");
  }
  if (
    fields.emails.length > 20 || fields.urls.length > 20 ||
    fields.emails.some((e) => e.value.length > 500) ||
    fields.urls.some((e) => e.value.length > 500)
  ) {
    over.push("Email／網站");
  }
  if (fields.notes.length > NOTES_LIMIT) over.push("備註");
  if (fields.background.length > BACKGROUND_LIMIT) over.push("背景資訊");
  if (options.includeDraft !== false) {
    if (fields.emailSubject.length > EMAIL_SUBJECT_LIMIT) over.push("信件主旨");
    if (fields.emailBody.length > EMAIL_BODY_LIMIT) over.push("信件內文");
  }
  return over;
}
