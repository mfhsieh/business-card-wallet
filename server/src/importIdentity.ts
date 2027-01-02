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
