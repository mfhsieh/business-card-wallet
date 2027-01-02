// Unit tests for the 撥打選號 list (client/src/deriveForm.ts
// callablePhones / phoneTypeLabel / canSendSms / needsPhonePicker /
// telHref / smsHref, 2026-12-26 user「如何選擇那用
// 那個電話？」+「只有手機才能有簡訊的選項」+ 分機撥號 +
// 「有第一個畫面，應該就不用第二個了」iOS telprompt:).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  callablePhones,
  canSendSms,
  needsPhonePicker,
  phoneTypeLabel,
  smsHref,
  telHref,
} from "../client/src/deriveForm";

describe("callablePhones", () => {
  test("keeps every phone so the picker can offer a choice", () => {
    expect(
      callablePhones([
        { type: "cell", value: "+886-912-345-678", ext: "" },
        { type: "work", value: "+886-2-2380-0000", ext: "123" },
      ]),
    ).toEqual([
      { type: "cell", value: "+886-912-345-678", ext: "" },
      { type: "work", value: "+886-2-2380-0000", ext: "123" },
    ]);
  });

  test("客服專線 sorts last, other phones keep their order", () => {
    const phones = callablePhones([
      { type: "service", value: "0800-123-456", ext: "" },
      { type: "work", value: "02-2380-0000", ext: "" },
      { type: "cell", value: "0912-345-678", ext: "" },
    ]);
    expect(phones.map((p) => p.type)).toEqual(["work", "cell", "service"]);
  });

  test("blanks drop and exact duplicates collapse across written forms", () => {
    expect(
      callablePhones([
        { type: "cell", value: "  ", ext: "" },
        { type: "cell", value: "0912-345-678", ext: "" },
        { type: "cell", value: "+886-912-345-678", ext: "" },
        // Same number under another type, or with an extension,
        // is a distinct choice and stays.
        { type: "work", value: "+886-912-345-678", ext: "" },
        { type: "cell", value: "+886-912-345-678", ext: "9" },
      ]),
    ).toHaveLength(3);
  });

  test("no phones means no call button", () => {
    expect(callablePhones([])).toEqual([]);
  });

  test("a toll-free number mistyped as cell becomes 客服專線 (no 簡訊)", () => {
    const phones = callablePhones([
      { type: "cell", value: "0800-123-456", ext: "" },
      { type: "cell", value: "0912-345-678", ext: "" },
    ]);
    expect(phones.map((p) => p.type)).toEqual(["cell", "service"]);
    expect(phones.map((p) => canSendSms(p))).toEqual([true, false]);
  });
});

describe("canSendSms", () => {
  test("only the 手機 (cell) type may offer 簡訊", () => {
    expect(canSendSms({ type: "cell" })).toBe(true);
    expect(canSendSms({ type: "work" })).toBe(false);
    expect(canSendSms({ type: "home" })).toBe(false);
    expect(canSendSms({ type: "service" })).toBe(false);
  });
});

describe("needsPhonePicker", () => {
  test("a single 手機 opens the picker for 撥打／簡訊", () => {
    expect(
      needsPhonePicker([{ type: "cell", value: "0912-345-678", ext: "" }]),
    ).toBe(true);
  });

  test("a single non-cell phone dials directly", () => {
    expect(
      needsPhonePicker([{ type: "work", value: "02-2380-0000", ext: "123" }]),
    ).toBe(false);
    expect(
      needsPhonePicker([{ type: "home", value: "02-2380-0000", ext: "" }]),
    ).toBe(false);
    expect(
      needsPhonePicker([{ type: "service", value: "0800-123-456", ext: "" }]),
    ).toBe(false);
  });

  test("multiple phones always open the picker; none never does", () => {
    expect(
      needsPhonePicker([
        { type: "work", value: "02-2380-0000", ext: "" },
        { type: "home", value: "02-2380-0001", ext: "" },
      ]),
    ).toBe(true);
    expect(needsPhonePicker([])).toBe(false);
  });
});

describe("telHref / smsHref", () => {
  test("tel: dials the storage form without grouping punctuation", () => {
    expect(telHref("+886-2-2380-0000")).toBe("tel:+886223800000");
    expect(telHref("0912-345-678")).toBe("tel:+886912345678");
    expect(telHref("0800-123-456")).toBe("tel:0800123456");
  });

  test("an extension rides after pause commas, never ;ext=", () => {
    expect(telHref("+886-2-2380-0000", "123")).toBe(
      "tel:+886223800000,,123",
    );
    // Only the extension's digits are sent.
    expect(telHref("02-2380-0000", "分機 123")).toBe(
      "tel:+886223800000,,123",
    );
    expect(telHref("02-2380-0000", "")).toBe("tel:+886223800000");
    expect(telHref("02-2380-0000", "  ")).toBe("tel:+886223800000");
  });

  test("sms: carries the number only, no extension", () => {
    expect(smsHref("+886-912-345-678")).toBe("sms:+886912345678");
    expect(smsHref("0912-345-678")).toBe("sms:+886912345678");
  });

  test("scheme is always tel:, iOS included (telprompt: is dropped by the container)", () => {
    expect(telHref("0912-345-678")).toBe("tel:+886912345678");
    expect(telHref("0800-123-456")).toBe("tel:0800123456");
    expect(telHref("02-2380-0000", "112")).toBe("tel:+886223800000,,112");
  });
});

describe("phoneTypeLabel", () => {
  test("labels every phone type", () => {
    expect(phoneTypeLabel("cell")).toBe("手機");
    expect(phoneTypeLabel("work")).toBe("公司電話");
    expect(phoneTypeLabel("home")).toBe("住家電話");
    expect(phoneTypeLabel("service")).toBe("客服專線");
  });
});
