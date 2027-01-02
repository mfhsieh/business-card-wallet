// Unit tests for the shared 手動新增／確認名片資訊／編輯名片
// form rules (client/src/deriveForm.ts cardForm* /
// shouldRecognizeAddedPhoto, 2026-12-27 user「手動新增頁和
// 編輯名片頁的多數功能，幾乎一樣。共通處務必共用，避免
// 不一致」). Run with `bun test`.
import { describe, expect, test } from "bun:test";
import { EMPTY, type FormFields } from "../client/src/cardTypes";
import {
  cardFormBackTarget,
  cardFormMode,
  cardFormSaveLabel,
  cardFormSubtitle,
  cardFormTitle,
  hasRecognizableFieldContent,
  hasUnsavedDraft,
  shouldRecognizeAddedPhoto,
  showsBottomNav,
  showsFixedSaveBar,
} from "../client/src/deriveForm";

const blank: FormFields = {
  ...EMPTY,
  phones: [],
  faxes: [],
  emails: [],
  urls: [],
};

describe("cardFormMode", () => {
  test("existing card is always edit, even after re-recognition", () => {
    expect(cardFormMode(68, false)).toBe("edit");
    expect(cardFormMode(68, true)).toBe("edit");
  });

  test("new draft is manual until recognition completes", () => {
    expect(cardFormMode(null, false)).toBe("manual");
    expect(cardFormMode(null, true)).toBe("confirm");
  });

  test("titles, subtitles and save labels follow the mode only", () => {
    expect(cardFormTitle("manual")).toBe("手動新增");
    expect(cardFormTitle("confirm")).toBe("確認名片資訊");
    expect(cardFormTitle("edit")).toBe("編輯名片");
    expect(cardFormSubtitle("manual")).toBeNull();
    expect(cardFormSubtitle("confirm")).toContain("AI 辨識");
    expect(cardFormSubtitle("edit")).toContain("儲存變更");
    expect(cardFormSaveLabel("manual")).toBe("儲存名片");
    expect(cardFormSaveLabel("confirm")).toBe("儲存名片");
    expect(cardFormSaveLabel("edit")).toBe("儲存變更");
  });

  // 導覽一致性（2026-12-27）：三大功能底部列常駐、抬頭無返回；
  // 子頁無底部列、抬頭有 < 返回。
  test("manual is a main function: no back button from any origin", () => {
    expect(cardFormBackTarget("manual", "bottom")).toBeNull();
    expect(cardFormBackTarget("manual", "scan")).toBeNull();
    expect(cardFormBackTarget("manual", null)).toBeNull();
  });

  test("confirm is a subpage: back follows where recognition started", () => {
    expect(cardFormBackTarget("confirm", "scan")).toBe("scan");
    expect(cardFormBackTarget("confirm", "bottom")).toBe("manual");
    expect(cardFormBackTarget("confirm", null)).toBe("manual");
  });

  test("edit is a subpage: back to detail", () => {
    expect(cardFormBackTarget("edit", "detail")).toBe("detail");
  });

  test("bottom nav stays on the three main functions only", () => {
    expect(showsBottomNav("list", "manual")).toBe(true);
    expect(showsBottomNav("scan", "manual")).toBe(true);
    expect(showsBottomNav("edit", "manual")).toBe(true);
    expect(showsBottomNav("edit", "confirm")).toBe(false);
    expect(showsBottomNav("edit", "edit")).toBe(false);
    expect(showsBottomNav("detail", "edit")).toBe(false);
    expect(showsBottomNav("settings", "manual")).toBe(false);
  });

  // 手動新增下方已有圖示列，儲存／取消列不固定底部（排表單
  // 末尾）；確認／編輯子頁無圖示列，維持固定（2026-12-27）。
  test("fixed save bar only on confirm/edit subpages, not manual", () => {
    expect(showsFixedSaveBar("edit", "manual")).toBe(false);
    expect(showsFixedSaveBar("edit", "confirm")).toBe(true);
    expect(showsFixedSaveBar("edit", "edit")).toBe(true);
    expect(showsFixedSaveBar("list", "manual")).toBe(false);
    expect(showsFixedSaveBar("scan", "manual")).toBe(false);
    expect(showsFixedSaveBar("detail", "edit")).toBe(false);
    expect(showsFixedSaveBar("settings", "manual")).toBe(false);
  });

  test("unsaved manual draft detection covers fields, entries, photo", () => {
    expect(hasUnsavedDraft(blank, false)).toBe(false);
    expect(hasUnsavedDraft(blank, true)).toBe(true);
    expect(hasUnsavedDraft({ ...blank, surname: "王" }, false)).toBe(true);
    expect(hasUnsavedDraft({ ...blank, notes: "展場認識" }, false)).toBe(true);
    expect(hasUnsavedDraft({ ...blank, category: "客戶" }, false)).toBe(true);
    expect(
      hasUnsavedDraft(
        {
          ...blank,
          phones: [{ type: "cell", value: "0912-345-678", ext: "" }],
        },
        false,
      ),
    ).toBe(true);
    expect(
      hasUnsavedDraft(
        { ...blank, phones: [{ type: "cell", value: " ", ext: "" }] },
        false,
      ),
    ).toBe(false);
  });
});

describe("shouldRecognizeAddedPhoto", () => {
  test("blank form: adding a photo recognizes and fills fields", () => {
    expect(shouldRecognizeAddedPhoto(blank, false)).toBe(true);
  });

  test("typed manual fields are never overwritten by adding a photo", () => {
    expect(
      shouldRecognizeAddedPhoto({ ...blank, surname: "王" }, false),
    ).toBe(false);
    expect(
      shouldRecognizeAddedPhoto(
        {
          ...blank,
          phones: [{ type: "cell", value: "0912-345-678", ext: "" }],
        },
        false,
      ),
    ).toBe(false);
  });

  test("saved card fields are never overwritten by adding a photo", () => {
    expect(
      shouldRecognizeAddedPhoto({ ...blank, company: "範例公司" }, false),
    ).toBe(false);
  });

  test("notes/category alone do not block recognition (never overwritten)", () => {
    const fields = { ...blank, notes: "展場認識", category: "客戶" };
    expect(hasRecognizableFieldContent(fields)).toBe(false);
    expect(shouldRecognizeAddedPhoto(fields, false)).toBe(true);
  });

  test("replacing an existing photo always recognizes", () => {
    expect(
      shouldRecognizeAddedPhoto({ ...blank, surname: "王" }, true),
    ).toBe(true);
  });
});
