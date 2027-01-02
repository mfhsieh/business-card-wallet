// 追蹤信署名歷史清單純邏輯（server/src/senderHistory.ts）：
// 去重、最近優先、上限 10、刪除單一項目、舊本機值遷移種子。
import { describe, expect, test } from "bun:test";
import {
  SENDER_HISTORY_LIMIT,
  mergeSenderHistory,
  normalizeSenderValue,
  parseSenderHistory,
  removeSenderHistory,
  senderProfileFromLegacy,
} from "../server/src/senderHistory";

describe("mergeSenderHistory", () => {
  test("newest first, blank never enters", () => {
    expect(mergeSenderHistory("name", ["王小明"], "林小華")).toEqual([
      "林小華",
      "王小明",
    ]);
    expect(mergeSenderHistory("name", ["王小明"], "  ")).toEqual(["王小明"]);
    expect(mergeSenderHistory("name", [], "")).toEqual([]);
  });

  test("re-using a value moves it to the front without duplicating", () => {
    expect(
      mergeSenderHistory("company", ["甲公司", "乙公司", "丙公司"], "乙公司"),
    ).toEqual(["乙公司", "甲公司", "丙公司"]);
  });

  test("values are trimmed before dedupe", () => {
    expect(mergeSenderHistory("title", ["經理"], "  經理  ")).toEqual(["經理"]);
  });

  test("history is capped, oldest dropped", () => {
    const full = Array.from(
      { length: SENDER_HISTORY_LIMIT },
      (_, i) => `值${i}`,
    );
    const merged = mergeSenderHistory("name", full, "最新");
    expect(merged).toHaveLength(SENDER_HISTORY_LIMIT);
    expect(merged[0]).toBe("最新");
    expect(merged).not.toContain(`值${SENDER_HISTORY_LIMIT - 1}`);
  });
});

describe("removeSenderHistory", () => {
  test("removes only the named item", () => {
    expect(
      removeSenderHistory("name", ["林小華", "王小明", "陳大文"], "王小明"),
    ).toEqual(["林小華", "陳大文"]);
  });

  test("removing an absent item is a no-op", () => {
    expect(removeSenderHistory("name", ["林小華"], "不存在")).toEqual([
      "林小華",
    ]);
  });
});

describe("normalizeSenderValue / parseSenderHistory", () => {
  test("trims and truncates to the field limit", () => {
    expect(normalizeSenderValue("name", "  林小華  ")).toBe("林小華");
    expect(normalizeSenderValue("name", "x".repeat(150))).toHaveLength(100);
    expect(normalizeSenderValue("company", "x".repeat(250))).toHaveLength(200);
  });

  test("stored JSON is validated, deduped and capped on read", () => {
    expect(parseSenderHistory("name", '["林小華","林小華","",42,"王小明"]')).toEqual([
      "林小華",
      "王小明",
    ]);
    expect(parseSenderHistory("name", "not json")).toEqual([]);
    expect(parseSenderHistory("name", '{"a":1}')).toEqual([]);
  });
});

describe("senderProfileFromLegacy", () => {
  test("legacy values become current values and first history items", () => {
    expect(
      senderProfileFromLegacy({
        name: "王小明",
        company: "想想公司",
        title: "經理",
      }),
    ).toEqual({
      current: { name: "王小明", company: "想想公司", title: "經理" },
      history: {
        name: ["王小明"],
        company: ["想想公司"],
        title: ["經理"],
      },
    });
  });

  test("blank legacy fields seed empty current and history", () => {
    expect(
      senderProfileFromLegacy({ name: "林小華", company: "", title: " " }),
    ).toEqual({
      current: { name: "林小華", company: "", title: "" },
      history: { name: ["林小華"], company: [], title: [] },
    });
  });
});
