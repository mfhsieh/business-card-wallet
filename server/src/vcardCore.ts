// Shared vCard 3.0 writer (2027-01-02 code review 剩餘項：
// client/src/vcard.ts 與 server monthlyBackup 各有一份幾乎
// 相同的實作，改一邊漏一邊的風險）。Client derives form
// fields first (deriveStructured) and passes them here; the
// server passes deriveCardFields output. Both derivations are
// idempotent on stored cards, so manual export, QR/.vcf and
// the monthly backup contacts.vcf are byte-identical for the
// same card. Pure module: importable from client and server.
import { toStoredPhoneNumber } from "./normalize";
import { parseTags } from "./tags";

export type VCardFields = {
  name: string;
  surname: string;
  givenName: string;
  middleName: string;
  namePrefix: string;
  nameSuffix: string;
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
  company: string;
  department: string;
  title: string;
  companyEn: string;
  departmentEn: string;
  titleEn: string;
  taxId: string;
  poBox: string;
  extendedAddress: string;
  streetAddress: string;
  district: string;
  city: string;
  postalCode: string;
  country: string;
  phones: { type: string; value: string; ext: string }[];
  faxes: { type: string; value: string; ext: string }[];
  emails: { type: string; value: string }[];
  urls: { type: string; value: string }[];
  notes: string;
  category: string;
};

export function vcardEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\n|\r/g, "\\n");
}

// RFC 2426 line folding: lines longer than 75 octets are folded
// with CRLF + a single space, never splitting a UTF-8 character.
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (currentBytes + bytes > limit) {
      chunks.push(current);
      current = ch;
      currentBytes = bytes;
      limit = 74; // continuation lines start with a space
    } else {
      current += ch;
      currentBytes += bytes;
    }
  }
  if (current) chunks.push(current);
  return chunks.join("\r\n ");
}

function sanitizeVcardType(raw: string, fallback: string): string {
  const upper = raw.trim().toUpperCase();
  return /^[A-Z0-9-]+$/.test(upper) ? upper : fallback;
}

function sanitizeVcardUri(raw: string): string {
  // RFC 2426 §3.6.8: URL is a URI value (not TEXT), so commas/semicolons
  // must stay intact. A value containing whitespace or control
  // characters anywhere (after trimming the ends) is not a valid
  // URI — reject it (empty = caller skips the URL line) instead
  // of stripping characters and exporting a mangled address
  // (2027-01-02 code review 殘餘項：含空白的 URL 原樣匯出，
  // 部分匯入端解析失敗或截斷；資料本身仍完整保留在名片與
  // data.json 備份，只是不進 vCard/QR）。Percent-encoded
  // forms (%20) contain no literal whitespace and pass.
  const trimmed = raw.trim();
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return "";
  return trimmed;
}

export function buildVCardFromFields(
  f: VCardFields,
  revIso?: string | null,
): string {
  const surnameTrimmed = f.surname.trim();
  const givenTrimmed = f.givenName.trim();
  const fullName =
    surnameTrimmed || givenTrimmed
      ? surnameTrimmed && givenTrimmed && /^[A-Za-z]/.test(surnameTrimmed)
        ? `${givenTrimmed} ${surnameTrimmed}`
        : `${surnameTrimmed}${givenTrimmed}`
      : f.name.trim();
  const fn =
    fullName ||
    f.nameEn.trim() ||
    [f.givenNameEn.trim(), f.surnameEn.trim()].filter(Boolean).join(" ") ||
    f.company;
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN;CHARSET=UTF-8:${vcardEscape(fn)}`,
  ];

  let surname = surnameTrimmed;
  let givenName = givenTrimmed;
  // English-only card: N carries the split English surname/given.
  if (!surname && !givenName) {
    surname = f.surnameEn.trim();
    givenName = f.givenNameEn.trim();
  }
  if (
    surname ||
    givenName ||
    f.middleName.trim() ||
    f.namePrefix.trim() ||
    f.nameSuffix.trim()
  ) {
    lines.push(
      `N;CHARSET=UTF-8:${[
        surname,
        givenName,
        f.middleName.trim(),
        f.namePrefix.trim(),
        f.nameSuffix.trim(),
      ]
        .map(vcardEscape)
        .join(";")}`,
    );
  }
  if (f.company.trim() || f.department.trim()) {
    lines.push(
      `ORG;CHARSET=UTF-8:${vcardEscape(f.company.trim())}${f.department.trim() ? `;${vcardEscape(f.department.trim())}` : ""}`,
    );
  }
  if (f.title.trim()) {
    lines.push(`TITLE;CHARSET=UTF-8:${vcardEscape(f.title.trim())}`);
  }
  // No standard vCard 3.0 property: X- custom properties, restored
  // by our own .vcf import (same as the client export).
  if (f.companyEn.trim()) {
    lines.push(
      `X-COMPANY-ENGLISH-NAME;CHARSET=UTF-8:${vcardEscape(f.companyEn.trim())}`,
    );
  }
  if (f.departmentEn.trim()) {
    lines.push(
      `X-DEPARTMENT-ENGLISH;CHARSET=UTF-8:${vcardEscape(f.departmentEn.trim())}`,
    );
  }
  if (f.titleEn.trim()) {
    lines.push(
      `X-TITLE-ENGLISH;CHARSET=UTF-8:${vcardEscape(f.titleEn.trim())}`,
    );
  }
  if (f.taxId.trim()) {
    lines.push(`X-TAX-ID;CHARSET=UTF-8:${vcardEscape(f.taxId.trim())}`);
  }
  // +886 storage form; 客服專線 (service) exports as TYPE=WORK
  // grouped with X-ABLabel:客服專線 (Apple convention).
  let itemIndex = 1;
  for (const phone of f.phones) {
    if (!phone.value.trim()) continue;
    const value = `${vcardEscape(toStoredPhoneNumber(phone.value))}${phone.ext.trim() ? `;ext=${vcardEscape(phone.ext.trim())}` : ""}`;
    if (phone.type === "service") {
      const item = `item${itemIndex++}`;
      lines.push(`${item}.TEL;TYPE=WORK:${value}`);
      lines.push(`${item}.X-ABLabel:客服專線`);
    } else {
      lines.push(`TEL;TYPE=${sanitizeVcardType(phone.type, "WORK")}:${value}`);
    }
  }
  for (const fax of f.faxes) {
    if (!fax.value.trim()) continue;
    lines.push(
      `TEL;TYPE=${sanitizeVcardType(fax.type, "WORK")},FAX:${vcardEscape(toStoredPhoneNumber(fax.value))}${fax.ext.trim() ? `;ext=${vcardEscape(fax.ext.trim())}` : ""}`,
    );
  }
  for (const email of f.emails) {
    if (!email.value.trim()) continue;
    // EMAIL;TYPE=INTERNET,WORK (home: INTERNET,HOME) — RFC 2426
    // standard type plus the work/home extension, mirroring the
    // client buildVCard (2026-12-27 user request).
    lines.push(
      `EMAIL;TYPE=INTERNET,${sanitizeVcardType(email.type, "WORK")}:${vcardEscape(email.value.trim())}`,
    );
  }
  for (const url of f.urls) {
    const clean = sanitizeVcardUri(url.value);
    if (!clean) continue;
    // 只匯出 http/https（與 externalLinks.webHref 同規則，
    // 2027-01-02 code review 殘餘項）：無 scheme 補
    // https://、// 補 https:；ftp:/javascript: 等其他
    // scheme 原先被前置成 https://ftp://… 的壞網址，
    // 改為整行不進 vCard/QR（資料仍保留在名片與
    // data.json 備份）。
    let href: string;
    if (/^https?:\/\//i.test(clean)) {
      href = clean;
    } else if (clean.startsWith("//")) {
      href = `https:${clean}`;
    } else if (
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) &&
      // example.com:8080／localhost:8080 是無 scheme 的
      // host:port，不是 scheme，照常補 https://。
      !/^[^/:?#]+:\d+(?:[/?#]|$)/.test(clean)
    ) {
      continue;
    } else {
      href = `https://${clean}`;
    }
    lines.push(
      `URL;TYPE=${sanitizeVcardType(url.type, "WORK")}:${href}`,
    );
  }
  // ADR seven parts in RFC 2426 order; street carries house
  // number + floor/room, extended only the building name.
  const adr = [
    f.poBox.trim(),
    f.extendedAddress.trim(),
    f.streetAddress.trim(),
    f.district.trim(),
    f.city.trim(),
    f.postalCode.trim(),
    f.country.trim(),
  ];
  if (adr.some(Boolean)) {
    lines.push(
      `ADR;TYPE=WORK;CHARSET=UTF-8:${adr.map(vcardEscape).join(";")}`,
    );
  }
  if (f.notes.trim()) {
    lines.push(`NOTE;CHARSET=UTF-8:${vcardEscape(f.notes.trim())}`);
  }
  const categories = [...new Set([...parseTags(f.category), "名片快手"])];
  lines.push(
    `CATEGORIES;CHARSET=UTF-8:${categories.map(vcardEscape).join(",")}`,
  );
  const rev = revIso ? new Date(revIso) : new Date();
  const revText = (Number.isNaN(rev.getTime()) ? new Date() : rev)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  lines.push(`REV:${revText}`);
  lines.push("END:VCARD");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
