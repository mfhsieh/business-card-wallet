// 詳情先顯示快取、背景補齊（2027-01-02 使用者「點開名片
// 的速度有點慢？能利用剛才在前端的快取來加快嗎？就這樣
// 改：先顯示快取、背景補齊」）：點開／滑到一張名片時，
// 若前端已有完整資料快取（看過或鄰近預載）直接顯示完整
// 版；只有列表摘要時先以摘要畫出詳情（姓名／英文名／
// 公司／部門／職稱／電話／Email／標籤＋縮圖，皆為摘要
// 既有欄位、值與完整版一致），完整欄位（地址／備註／
// 背景／追蹤信／大圖等）由 getCard 在背景補齊後就地換上。
// 補齊完成（或失敗待重試）前，detailHydration 標記該張
// 名片仍是摘要版：需要完整欄位的操作（編輯／儲存／背景
// 查詢／草擬／分享 QR 與 vCard）一律擋下，避免以摘要版
// 覆寫或分享不完整資料；刪除雖不依賴完整欄位，2027-01-02
// 使用者「補齊前也擋刪除」，同一守衛一併擋下，完整資料
// 到齊前不做不可逆操作；撥打／Email／複製已顯示欄位
// 用的是摘要的正確值，不受影響。
import { isTollFreePhone, toDisplayPhoneNumber } from "../../server/src/normalize";
import { EMPTY, type CardSummary, type FormFields } from "./cardTypes";
import { deriveStructured, displayPhoneEntries } from "./deriveForm";
import { splitName } from "./nameUtils";

// 摘要版詳情的補齊狀態：loading＝完整資料背景載入中；
// failed＝載入失敗、畫面仍是摘要版，可重試。null＝畫面
// 已是完整版（或不在詳情頁）。
export type DetailHydration = {
  id: number;
  status: "loading" | "failed";
} | null;

// 該張名片是否仍是摘要版（補齊中或補齊失敗）：完整欄位
// 操作的守衛判定，loading 與 failed 都擋。
export function detailHydrationBlocks(
  hydration: DetailHydration,
  cardId: number | null,
): boolean {
  return hydration !== null && cardId !== null && hydration.id === cardId;
}

// 摘要 → 詳情預覽欄位：與 loadCard 完整版同一套衍生
// （deriveStructured、電話台灣顯示形式、姓名拆分），
// 差別只在摘要沒有的欄位留空、待補齊換上。電話用摘要的
// typed 清單（傳真不含，補齊後才出現傳真列）；Email 用
// 摘要的 flat 值組一筆 work entry，deriveStructured 才
// 不會把 flat email 清掉（typed 陣列是權威來源）。
export function summaryPreviewFields(summary: CardSummary): FormFields {
  const phones =
    summary.phones.length > 0
      ? displayPhoneEntries(summary.phones)
      : summary.mobile.trim()
        ? [
            {
              type: isTollFreePhone(summary.mobile)
                ? ("service" as const)
                : ("cell" as const),
              value: toDisplayPhoneNumber(summary.mobile),
              ext: "",
            },
          ]
        : [];
  const loaded = deriveStructured({
    ...EMPTY,
    name: summary.name,
    surname: summary.surname,
    givenName: summary.givenName,
    nameEn: summary.nameEn,
    surnameEn: summary.surnameEn,
    givenNameEn: summary.givenNameEn,
    company: summary.company,
    department: summary.department,
    title: summary.title,
    mobile: toDisplayPhoneNumber(summary.mobile),
    phones,
    email: summary.email,
    emails: summary.email.trim()
      ? [{ type: "work" as const, value: summary.email.trim() }]
      : [],
    category: summary.category,
  });
  if (!loaded.surname.trim() && !loaded.givenName.trim() && loaded.name.trim()) {
    const parts = splitName(loaded.name);
    loaded.surname = parts.surname;
    loaded.givenName = parts.givenName;
  }
  return loaded;
}

// 摘要版先露出的照片：縮圖優先（列表多半已載入、快取
// 命中即刻顯示），缺縮圖才用摘要帶的顯示圖；補齊後
// loadCard 換上顯示圖，同一張縮圖墊底淡入（DetailPhoto）。
export function summaryPreviewPhotoUrl(
  summary: CardSummary,
): string | null {
  return summary.thumbUrl ?? summary.imageUrl;
}
