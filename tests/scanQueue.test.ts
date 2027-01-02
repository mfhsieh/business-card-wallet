// 連拍佇列純邏輯（client/src/scanQueue.ts）：狀態計數、依序
// 取下一張、存檔門檻，以及辨識結果→欄位映射（與單張確認
// 流程共用，佇列直接存檔的欄位必須與確認後存檔一致）。
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  nextQueuedScan,
  recognizedIsSaveable,
  recognizedToFormFields,
  scanQueueActiveCount,
  scanQueueCounts,
  planScanQueueAcceptance,
  scanQueueCapacity,
  scanQueueLabel,
  trimScanQueueDone,
  withScanTimeout,
  MAX_SCAN_QUEUE_DONE_RETAINED,
  MAX_SCAN_QUEUE_PENDING,
  MAX_SCAN_QUEUE_PENDING_BYTES,
  type RecognizedFields,
} from "../client/src/scanQueue";

const RECOGNIZED: RecognizedFields = {
  isBusinessCard: true,
  name: "王小明",
  surname: "王",
  givenName: "小明",
  middleName: "",
  namePrefix: "",
  nameSuffix: "",
  nameEn: "Hsiao-Ming Wang",
  surnameEn: "Wang",
  givenNameEn: "Hsiao-Ming",
  company: "範例科技股份有限公司",
  department: "研發部",
  title: "經理",
  companyEn: "Example Tech Inc.",
  departmentEn: "",
  titleEn: "Manager",
  taxId: "12345678",
  phones: [
    { type: "cell", value: "+886-912-345-678", ext: "" },
    { type: "work", value: "+886-2-2345-6789", ext: "123" },
  ],
  faxes: [{ type: "work", value: "+886-2-2345-6790", ext: "" }],
  emails: [{ type: "work", value: "ming@example.com" }],
  urls: [{ type: "work", value: "www.example.com" }],
  poBox: "",
  extendedAddress: "",
  streetAddress: "信義路五段7號37樓",
  district: "信義區",
  city: "台北市",
  postalCode: "110",
  country: "台灣",
  extraInfo: "LINE ID：ming123",
  note: "",
};

describe("scan queue state helpers", () => {
  const items = [
    { id: 1, status: "done" as const },
    { id: 2, status: "processing" as const },
    { id: 3, status: "queued" as const },
    { id: 4, status: "queued" as const },
    { id: 5, status: "failed" as const },
  ];

  test("counts by status and active total", () => {
    expect(scanQueueCounts(items)).toEqual({
      queued: 2,
      processing: 1,
      done: 1,
      failed: 1,
    });
    expect(scanQueueActiveCount(items)).toBe(3);
    expect(scanQueueActiveCount([])).toBe(0);
  });

  test("next queued is the earliest enqueued", () => {
    expect(nextQueuedScan(items)?.id).toBe(3);
    expect(nextQueuedScan([{ status: "done" as const }])).toBeNull();
  });

  test("label falls back name → nameEn → company", () => {
    expect(scanQueueLabel({ name: "王小明", nameEn: "Ming", company: "範例" })).toBe("王小明");
    expect(scanQueueLabel({ name: "", nameEn: "Ming Wang", company: "範例" })).toBe("Ming Wang");
    expect(scanQueueLabel({ name: "", nameEn: "", company: "範例科技" })).toBe("範例科技");
    expect(scanQueueLabel({ name: " ", nameEn: "", company: "" })).toBe("（未辨識出姓名）");
  });

  test("saveable needs name, English name, or company", () => {
    expect(recognizedIsSaveable({ name: "王小明", nameEn: "", company: "" })).toBe(true);
    expect(recognizedIsSaveable({ name: "", nameEn: "", company: "範例" })).toBe(true);
    expect(recognizedIsSaveable({ name: "", nameEn: " ", company: "" })).toBe(false);
  });
});

describe("queue capacity and timeout (2026-12-28 review P1)", () => {
  test("capacity counts only unfinished items", () => {
    expect(scanQueueCapacity([])).toBe(MAX_SCAN_QUEUE_PENDING);
    const done = Array.from({ length: 500 }, () => ({ status: "done" as const }));
    expect(scanQueueCapacity(done)).toBe(MAX_SCAN_QUEUE_PENDING);
    const pending = Array.from({ length: MAX_SCAN_QUEUE_PENDING }, () => ({
      status: "queued" as const,
    }));
    expect(scanQueueCapacity(pending)).toBe(0);
    expect(scanQueueCapacity([...pending, ...done])).toBe(0);
  });

  test("acceptance is limited by pending bytes as well as count", () => {
    const MB = 1024 * 1024;
    // 既有未完成 200 MB，新增每張 30 MB：只收得下 1 張。
    const existing = [
      { status: "queued" as const, fileSize: 200 * MB },
      { status: "done" as const, fileSize: 500 * MB },
    ];
    expect(planScanQueueAcceptance(existing, [30 * MB, 30 * MB])).toEqual({
      accepted: 1,
      limitedBy: "bytes",
    });
    // 剛好等於上限可接受；超過才擋。
    expect(
      planScanQueueAcceptance([], [MAX_SCAN_QUEUE_PENDING_BYTES]),
    ).toEqual({ accepted: 1, limitedBy: null });
    // 佇列空著時單張超過上限仍接受（處理時縮圖），第二張擋下。
    expect(
      planScanQueueAcceptance([], [MAX_SCAN_QUEUE_PENDING_BYTES + 1, 1]),
    ).toEqual({ accepted: 1, limitedBy: "bytes" });
    // 張數上限先到時回報 count。
    const full = Array.from({ length: MAX_SCAN_QUEUE_PENDING }, () => ({
      status: "queued" as const,
      fileSize: 1,
    }));
    expect(planScanQueueAcceptance(full, [1])).toEqual({
      accepted: 0,
      limitedBy: "count",
    });
    expect(planScanQueueAcceptance([], [1, 2, 3])).toEqual({
      accepted: 3,
      limitedBy: null,
    });
  });

  test("done retention keeps newest plain done, never drops flagged or unfinished", () => {
    const done = (id: number, extra: object = {}) => ({
      id,
      status: "done" as const,
      duplicates: [] as string[],
      note: "",
      ...extra,
    });
    const items = [
      done(1),
      { id: 2, status: "failed" as const, duplicates: [] as string[], note: "" },
      done(3, { duplicates: ["王小明"] }),
      done(4),
      done(5, { note: "影像模糊" }),
      done(6),
      { id: 7, status: "queued" as const, duplicates: [] as string[], note: "" },
      done(8),
    ];
    // Plain done are 1,4,6,8; limit 2 keeps newest two (6,8).
    // Flagged done (3 duplicates, 5 note) and unfinished stay.
    expect(trimScanQueueDone(items, 2).map((item) => item.id)).toEqual([
      2, 3, 5, 6, 7, 8,
    ]);
    // At or under the limit nothing is removed, order intact.
    expect(trimScanQueueDone(items, 4).map((item) => item.id)).toEqual(
      items.map((item) => item.id),
    );
    expect(MAX_SCAN_QUEUE_DONE_RETAINED).toBe(50);
    const many = Array.from({ length: 120 }, (_, i) => done(i + 1));
    const trimmed = trimScanQueueDone(many);
    expect(trimmed.length).toBe(MAX_SCAN_QUEUE_DONE_RETAINED);
    expect(trimmed[0]?.id).toBe(71);
    expect(trimmed[trimmed.length - 1]?.id).toBe(120);
  });

  test("timeout rejects a hung step, passes through fast results", async () => {
    await expect(
      withScanTimeout(new Promise(() => undefined), 10, "逾時"),
    ).rejects.toThrow("逾時");
    await expect(withScanTimeout(Promise.resolve(42), 1000, "逾時")).resolves.toBe(42);
    await expect(
      withScanTimeout(Promise.reject(new Error("失敗")), 1000, "逾時"),
    ).rejects.toThrow("失敗");
  });
});

describe("recognizedToFormFields", () => {
  test("maps a full recognition for direct save", () => {
    const { fields, liftedText } = recognizedToFormFields(RECOGNIZED);
    expect(fields.name).toBe("王小明");
    expect(fields.surname).toBe("王");
    expect(fields.givenName).toBe("小明");
    expect(fields.nameEn).toBe("Hsiao-Ming Wang");
    expect(fields.companyEn).toBe("Example Tech Inc.");
    expect(fields.taxId).toBe("12345678");
    // Phones convert to Taiwan display form; server stores +886.
    expect(fields.phones[0]?.value).toBe("0912-345-678");
    expect(fields.mobile).toBe("0912-345-678");
    expect(fields.phone).toBe("02-2345-6789");
    expect(fields.email).toBe("ming@example.com");
    expect(fields.notes).toContain("LINE ID：ming123");
    expect(liftedText).toContain("LINE ID");
    // Queue saves start clean: no category/background/draft.
    expect(fields.category).toBe("");
    expect(fields.background).toBe("");
  });

  test("splits name when surname/givenName are blank", () => {
    const { fields } = recognizedToFormFields({
      ...RECOGNIZED,
      surname: "",
      givenName: "",
    });
    expect(fields.surname).toBe("王");
    expect(fields.givenName).toBe("小明");
  });

  test("extraInfo merges into existing notes without overwriting", () => {
    const { fields } = recognizedToFormFields(RECOGNIZED, "展場認識");
    expect(fields.notes).toContain("展場認識");
    expect(fields.notes).toContain("LINE ID：ming123");
  });
});
