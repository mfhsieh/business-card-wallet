// 2027-01-02 code review 剩餘項：批次時間預算、UTF-8 估算、
// JSON 串流匯入、vCard 共用 writer 等價。
import { describe, expect, test } from "bun:test";
import { batchBudgetExhausted } from "../server/src/batchBudget";
import { jsonByteLength, utf8ByteLength } from "../server/src/textBytes";
import {
  normalizeImport,
  parseBackupJsonChunks,
} from "../client/src/importParse";
import { buildBackupVCard } from "../server/src/monthlyBackup";
import { buildVCard } from "../client/src/vcard";
import { EMPTY } from "../client/src/cardTypes";

describe("batchBudgetExhausted", () => {
  test("never stops before the first card, stops after budget", () => {
    expect(batchBudgetExhausted(0, 999_999, 0, 90_000)).toBe(false);
    expect(batchBudgetExhausted(0, 90_000, 5, 90_000)).toBe(false);
    expect(batchBudgetExhausted(0, 90_001, 5, 90_000)).toBe(true);
  });
});

describe("utf8 estimates", () => {
  test("Chinese counts 3 bytes, not 1 code unit", () => {
    expect(utf8ByteLength("名片快手")).toBe(12);
    expect(jsonByteLength({ fn: "王小明" })).toBe(
      new TextEncoder().encode(JSON.stringify({ fn: "王小明" })).length,
    );
    expect(jsonByteLength(undefined)).toBe(0);
  });
});

describe("parseBackupJsonChunks", () => {
  const backup = {
    app: "名片快手",
    version: 4,
    cards: [
      { fn: "王小明", orgName: "測試公司", note: "含 } 與 \"引號\" 與 [括號]" },
      { fn: "李大華", orgName: "另一家", phones: [{ type: "cell", value: "0912", ext: "" }] },
    ],
    trailing: { nested: [1, 2, { x: "cards" }] },
  };
  test("matches whole-file normalizeImport, chunked at every size", () => {
    const text = JSON.stringify(backup);
    const expected = normalizeImport(JSON.parse(text));
    for (const size of [1, 2, 3, 7, 64, 100000]) {
      const chunks: string[] = [];
      for (let i = 0; i < text.length; i += size) {
        chunks.push(text.slice(i, i + size));
      }
      const got = parseBackupJsonChunks(chunks);
      expect(got.map((c) => c.fields.name)).toEqual(
        expected.map((c) => c.fields.name),
      );
      expect(got.map((c) => c.fields.company)).toEqual(
        expected.map((c) => c.fields.company),
      );
      expect(got[0]?.fields.notes).toBe(expected[0]?.fields.notes ?? "");
    }
  });
  test("root array shape", () => {
    const got = parseBackupJsonChunks([JSON.stringify(backup.cards)]);
    expect(got.length).toBe(2);
  });
  test("malformed and empty reject like the whole-file path", () => {
    expect(() => parseBackupJsonChunks(["{not json"])).toThrow("檔案格式不正確");
    expect(() => parseBackupJsonChunks(['{"cards":[]}'])).toThrow("沒有名片資料");
    expect(() => parseBackupJsonChunks(['{"app":"x"}'])).toThrow("檔案格式不正確");
    expect(() => parseBackupJsonChunks(['{"cards":[{"fn":"王"}'])).toThrow(
      "檔案格式不正確",
    );
  });
});

describe("shared vCard writer", () => {
  test("client buildVCard and server buildBackupVCard agree", () => {
    const fields = {
      ...EMPTY,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      company: "測試股份有限公司",
      department: "資訊處",
      title: "處長",
      phones: [{ type: "cell" as const, value: "0912345678", ext: "" }],
      emails: [{ type: "work" as const, value: "a@example.com" }],
      category: "常用",
    };
    const rev = "2027-01-02T00:00:00.000Z";
    const client = buildVCard(fields, rev);
    const server = buildBackupVCard(
      {
        ...fields,
        background: "",
        emailSubject: "",
        emailBody: "",
      },
      rev,
    );
    expect(server).toBe(client);
    expect(client).toContain("FN;CHARSET=UTF-8:王小明");
  });
});
