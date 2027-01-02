// 詳情先顯示快取、背景補齊（2027-01-02 使用者「先顯示
// 快取、背景補齊」）：摘要轉預覽欄位必須與完整版同一套
// 衍生（電話台灣顯示、Email 不被清掉、客服專線判定），
// 且補齊狀態（loading／failed）都擋完整欄位操作與刪除
// （2027-01-02 使用者「補齊前也擋刪除」）、只擋該張名片。
// 測試資料為通用假資料（2027-01-02 使用者「改成通用假資料」）。
import { describe, expect, test } from "bun:test";
import {
  detailHydrationBlocks,
  summaryPreviewFields,
  summaryPreviewPhotoUrl,
} from "../client/src/detailPreview";
import type { CardSummary } from "../client/src/cardTypes";

function summary(partial: Partial<CardSummary>): CardSummary {
  return {
    id: 1,
    name: "林小華",
    surname: "林",
    givenName: "小華",
    nameEn: "Hsiao-Hua Lin",
    surnameEn: "Lin",
    givenNameEn: "Hsiao-Hua",
    company: "台灣範例銀行",
    department: "資訊處",
    title: "處長",
    mobile: "+886-912-345-678",
    phones: [
      { type: "cell", value: "+886-912-345-678", ext: "" },
      { type: "work", value: "+886-2-2345-6789", ext: "123" },
      { type: "service", value: "0800-123-456", ext: "" },
    ],
    email: "hsiao-hua.lin@example.com",
    category: "常用、客戶",
    imageUrl: null,
    thumbUrl: "https://example.com/thumb.jpg",
    photoPending: false,
    createdAt: "2026-12-24T00:00:00.000Z",
    version: 3,
    searchText: "",
    backgroundText: "",
    ...partial,
  };
}

describe("summaryPreviewFields", () => {
  test("摘要欄位原樣帶入，電話轉台灣顯示形式", () => {
    const fields = summaryPreviewFields(summary({}));
    expect(fields.name).toBe("林小華");
    expect(fields.company).toBe("台灣範例銀行");
    expect(fields.department).toBe("資訊處");
    expect(fields.title).toBe("處長");
    expect(fields.category).toBe("常用、客戶");
    expect(fields.phones).toEqual([
      { type: "cell", value: "0912-345-678", ext: "" },
      { type: "work", value: "02-2345-6789", ext: "123" },
      { type: "service", value: "0800-123-456", ext: "" },
    ]);
    expect(fields.mobile).toBe("0912-345-678");
  });

  test("Email 以 typed entry 帶入，不被 deriveStructured 清掉", () => {
    const fields = summaryPreviewFields(summary({}));
    expect(fields.email).toBe("hsiao-hua.lin@example.com");
    expect(fields.emails).toEqual([
      { type: "work", value: "hsiao-hua.lin@example.com" },
    ]);
  });

  test("摘要沒有的欄位留空，待完整資料補齊", () => {
    const fields = summaryPreviewFields(summary({}));
    expect(fields.address).toBe("");
    expect(fields.notes).toBe("");
    expect(fields.background).toBe("");
    expect(fields.emailBody).toBe("");
    expect(fields.faxes).toEqual([]);
    expect(fields.urls).toEqual([]);
  });

  test("phones 空但有 mobile 時補一筆，0800 判客服專線", () => {
    const cell = summaryPreviewFields(
      summary({ phones: [], mobile: "+886-912-345-678" }),
    );
    expect(cell.phones).toEqual([
      { type: "cell", value: "0912-345-678", ext: "" },
    ]);
    const service = summaryPreviewFields(
      summary({ phones: [], mobile: "0800-123-456" }),
    );
    expect(service.phones[0]?.type).toBe("service");
  });

  test("姓／名空白時由全名拆分（同完整版 loadCard）", () => {
    const fields = summaryPreviewFields(
      summary({ surname: "", givenName: "" }),
    );
    expect(fields.surname).toBe("林");
    expect(fields.givenName).toBe("小華");
  });
});

describe("summaryPreviewPhotoUrl", () => {
  test("縮圖優先，缺縮圖用顯示圖，都沒有回 null", () => {
    expect(summaryPreviewPhotoUrl(summary({}))).toBe(
      "https://example.com/thumb.jpg",
    );
    expect(
      summaryPreviewPhotoUrl(
        summary({ thumbUrl: null, imageUrl: "https://example.com/full.jpg" }),
      ),
    ).toBe("https://example.com/full.jpg");
    expect(
      summaryPreviewPhotoUrl(summary({ thumbUrl: null, imageUrl: null })),
    ).toBeNull();
  });
});

describe("detailHydrationBlocks", () => {
  test("loading 與 failed 都擋該張名片", () => {
    expect(detailHydrationBlocks({ id: 1, status: "loading" }, 1)).toBe(true);
    expect(detailHydrationBlocks({ id: 1, status: "failed" }, 1)).toBe(true);
  });

  test("不擋其他名片、完整版與無名片狀態", () => {
    expect(detailHydrationBlocks({ id: 1, status: "loading" }, 2)).toBe(false);
    expect(detailHydrationBlocks(null, 1)).toBe(false);
    expect(detailHydrationBlocks({ id: 1, status: "loading" }, null)).toBe(
      false,
    );
  });
});
