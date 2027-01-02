// 2027-01-02 殘餘意見補強（使用者「全部補強含低項」）：
// H2 身分比對、文字分卷上限、署名空白不覆寫、M2 誤併收緊、
// privileged spaceDir 驗證與 handler、搜尋索引回填、H1 共用
// 門檻、照片檔頭尺寸、zip 尾端 padding、背景 stale/預算、
// 長欄位讀回保留。
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import {
  BackupVolumePlanner,
  parseMissingPhotos,
  shouldReplaceMonthlyBackupByIdentity,
} from "../server/src/monthlyBackup";
import {
  emptySenderProfile,
  mergeSenderValues,
  senderProfileFromLegacy,
} from "../server/src/senderHistory";
import { cardFields, type CardFields } from "../server/src/cardSchema";
import {
  isCompatibleCardIdentity,
  mergeMissingCardFields,
} from "../server/src/importIdentity";
import {
  privilegedHandlers,
  validateSpaceDir,
} from "../server/src/privileged";
import {
  SEARCH_INDEX_VERSION,
  ensureSearchIndex,
} from "../server/src/cardQuery";
import { framingMetricsPass } from "../server/src/framingThresholds";
import { photoHeaderDimensions } from "../client/src/imageCorrection";
import { createZip, openZipIndex } from "../client/src/backupZip";
import {
  backgroundStaleAfterSave,
  withTimeout,
  type ResearchIdentityFields,
} from "../server/src/researchLifecycle";
import { deriveCardFields } from "../server/src/deriveCard";
import { normalizeCategory } from "../server/src/tags";
import { isValidCropQuad } from "../server/src/cardSchema";

describe("H2 monthly backup missing-photo identity", () => {
  test("equal count but different missing photos keeps existing", () => {
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: ["1:display:cards/a.jpg"],
        existingMissingCount: 1,
        hasExisting: true,
        newMissing: ["2:display:cards/b.jpg"],
      }),
    ).toBe(false);
  });
  test("same or subset missing identities may replace", () => {
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: ["1:display:cards/a.jpg", "2:thumbnail:cards/t.jpg"],
        existingMissingCount: 2,
        hasExisting: true,
        newMissing: ["1:display:cards/a.jpg"],
      }),
    ).toBe(true);
  });
  test("complete new backup always replaces; first backup may be incomplete", () => {
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: ["1:display:cards/a.jpg"],
        existingMissingCount: 1,
        hasExisting: true,
        newMissing: [],
      }),
    ).toBe(true);
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 0,
        hasExisting: false,
        newMissing: ["1:original:cards/o.jpg"],
      }),
    ).toBe(true);
  });
  test("legacy count-only: incomplete never replaces, complete does", () => {
    // 2027-01-03 evaluation supersedes the strictly-smaller
    // rule: the legacy count is files incl. thumbnails, the
    // new count is cards excl. thumbnails — comparing them
    // let an incomplete new period missing DIFFERENT photos
    // replace the legacy one. Only a complete new period
    // replaces an identity-unknown stored period (or an
    // explicit replaceIncomplete request at the action).
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 2,
        existingIdentityKnown: false,
        hasExisting: true,
        newMissing: ["1:display:cards/a.jpg"],
      }),
    ).toBe(false);
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 1,
        existingIdentityKnown: false,
        hasExisting: true,
        newMissing: ["1:display:cards/a.jpg"],
      }),
    ).toBe(false);
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 2,
        existingIdentityKnown: false,
        hasExisting: true,
        newMissing: [],
      }),
    ).toBe(true);
  });
  test("parseMissingPhotos tolerates legacy/corrupt values", () => {
    expect(parseMissingPhotos("[]")).toEqual([]);
    expect(parseMissingPhotos("not json")).toEqual([]);
    expect(parseMissingPhotos('["1:display:cards/a.jpg", 3]')).toEqual([
      "1:display:cards/a.jpg",
    ]);
  });
});

describe("backup volume text-entry cap", () => {
  test("data.json estimate over the text cap flushes a volume", () => {
    const planner = new BackupVolumePlanner(1_000_000, 100);
    expect(planner.beginCard(10, 60, 0)).toBe(false);
    expect(planner.beginCard(10, 60, 0)).toBe(true);
  });
  test("contacts.vcf estimate over the text cap flushes a volume", () => {
    const planner = new BackupVolumePlanner(1_000_000, 100);
    expect(planner.beginCard(10, 0, 80)).toBe(false);
    expect(planner.beginCard(10, 0, 80)).toBe(true);
  });
});

describe("sender signature blank preservation", () => {
  test("blank fields keep stored current and add no history", () => {
    const profile = senderProfileFromLegacy({
      name: "王小明",
      company: "範例公司",
      title: "經理",
    });
    const merged = mergeSenderValues(profile, {
      name: "",
      company: "  ",
      title: "協理",
    });
    expect(merged.current).toEqual({
      name: "王小明",
      company: "範例公司",
      title: "協理",
    });
    expect(merged.history.name).toEqual(["王小明"]);
    expect(merged.history.title[0]).toBe("協理");
  });
  test("all-blank draft leaves an empty profile empty", () => {
    const merged = mergeSenderValues(emptySenderProfile(), {
      name: "",
      company: "",
      title: "",
    });
    expect(merged.current).toEqual({ name: "", company: "", title: "" });
  });
});

const baseCard = (): CardFields =>
  cardFields.parse({
    name: "王小明",
    surname: "王",
    givenName: "小明",
    company: "範例公司",
    department: "資訊部",
    title: "經理",
    phones: [
      { type: "cell", value: "+886912345678", ext: "" },
      { type: "work", value: "+886223456789", ext: "123" },
    ],
    emails: [{ type: "work", value: "ming@example.com" }],
    city: "台北市",
    district: "中正區",
    streetAddress: "中山路1號",
  });

describe("M2 import identity tightening", () => {
  test("臺/台 and full-width differences still match", () => {
    const existing = baseCard();
    const incoming = baseCard();
    incoming.city = "臺北市";
    incoming.company = "範例公司";
    incoming.emails = [{ type: "work", value: "ＭＩＮＧ＠example.com" }];
    // Email local part full-width folds via NFKC in norm().
    expect(isCompatibleCardIdentity(existing, incoming)).toBe(true);
  });
  test("shared switchboard but different mobile/email does not merge", () => {
    const existing = baseCard();
    const incoming = baseCard();
    incoming.phones = [
      { type: "cell", value: "+886987654321", ext: "" },
      { type: "work", value: "+886223456789", ext: "123" },
    ];
    incoming.emails = [{ type: "work", value: "other@example.com" }];
    expect(isCompatibleCardIdentity(existing, incoming)).toBe(false);
  });
  test("same name+company with no corroborating field does not merge", () => {
    const existing = baseCard();
    existing.department = "";
    existing.title = "";
    existing.city = "";
    existing.district = "";
    existing.streetAddress = "";
    existing.phones = [];
    existing.emails = [];
    const incoming = { ...existing, phones: [], emails: [] };
    expect(isCompatibleCardIdentity(existing, incoming)).toBe(false);
  });
  test("subset contacts (missing fields) still merge and report fills", () => {
    const existing = baseCard();
    existing.titleEn = "";
    existing.companyEn = "";
    const incoming = baseCard();
    incoming.titleEn = "Manager";
    incoming.companyEn = "Example Co.";
    incoming.phones = [{ type: "cell", value: "+886912345678", ext: "" }];
    expect(isCompatibleCardIdentity(existing, incoming)).toBe(true);
    const { filled, filledFields } = mergeMissingCardFields(
      existing,
      incoming,
    );
    expect(filled).toBe(true);
    expect(filledFields).toContain("titleEn");
    expect(filledFields).toContain("companyEn");
  });
});

type PrivilegedHandler = (args: Record<string, unknown>) => Promise<{
  dataBase64: string;
  totalBytes: number;
  keys: string[];
}>;
function handlerOf(name: string): PrivilegedHandler {
  const entry = privilegedHandlers.entries.find(
    (e) => e.contract.name === name,
  );
  if (!entry) throw new Error(`missing handler ${name}`);
  return entry.handler as PrivilegedHandler;
}

describe("privileged spaceDir validation + handlers", () => {
  function makeSpace() {
    const dir = mkdtempSync(join(tmpdir(), "bcw-space-"));
    mkdirSync(join(dir, "blobs", "objects"), { recursive: true });
    writeFileSync(
      join(dir, "space.json"),
      JSON.stringify({ runtime: "typescript", slug: "test-space" }),
    );
    writeFileSync(join(dir, "app.db"), "");
    const key = "cards/photo-1.jpg";
    const objectId = createHash("sha256").update(key, "utf8").digest("hex");
    mkdirSync(join(dir, "blobs", "objects", objectId.slice(0, 2)), {
      recursive: true,
    });
    writeFileSync(
      join(dir, "blobs", "objects", objectId.slice(0, 2), objectId),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    );
    const backupKey = "backups/monthly-2026-12-1798765432100-abcd1234.zip";
    const backupId = createHash("sha256")
      .update(backupKey, "utf8")
      .digest("hex");
    mkdirSync(join(dir, "blobs", "objects", backupId.slice(0, 2)), {
      recursive: true,
    });
    writeFileSync(
      join(dir, "blobs", "objects", backupId.slice(0, 2), backupId),
      Buffer.from("zip-bytes-here"),
    );
    const index = new Database(join(dir, "blobs", "index.sqlite"));
    index.exec(
      "CREATE TABLE blobs (key TEXT, object_id TEXT, content_type TEXT)",
    );
    index
      .query("INSERT INTO blobs VALUES (?, ?, ?)")
      .run(backupKey, backupId, "application/zip");
    index.close();
    return { dir, key, backupKey };
  }

  test("validateSpaceDir accepts a space-shaped dir, rejects others", () => {
    const { dir } = makeSpace();
    try {
      expect(validateSpaceDir(dir)).toContain("bcw-space-");
      expect(() => validateSpaceDir(tmpdir())).toThrow();
      expect(() => validateSpaceDir(join(dir, "blobs"))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handlers read photo/backup bytes and list backup keys", async () => {
    const { dir, key, backupKey } = makeSpace();
    try {
      const photo = await handlerOf("readCardPhotoBytes")({
        spaceDir: dir,
        blobKey: key,
      });
      expect(Buffer.from(photo.dataBase64, "base64")).toEqual(
        Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      );
      const chunk = await handlerOf("readMonthlyBackupChunk")({
        spaceDir: dir,
        blobKey: backupKey,
        offset: 4,
        length: 5,
      });
      expect(Buffer.from(chunk.dataBase64, "base64").toString()).toBe(
        "bytes",
      );
      expect(chunk.totalBytes).toBe(14);
      const listed = await handlerOf("listMonthlyBackupBlobKeys")({
        spaceDir: dir,
      });
      expect(listed.keys).toContain(backupKey);
      expect(() =>
        handlerOf("readCardPhotoBytes")({
          spaceDir: dir,
          blobKey: "../secret.jpg",
        }),
      ).toThrow();
      expect(() =>
        handlerOf("readCardPhotoBytes")({
          spaceDir: tmpdir(),
          blobKey: key,
        }),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ensureSearchIndex backfill", () => {
  test("stale rows rebuild in place and persist conditionally", async () => {
    const updates: { set: Record<string, unknown> }[] = [];
    const freshRow = {
      id: 7,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      middleName: "",
      namePrefix: "",
      nameSuffix: "",
      nameEn: "",
      surnameEn: "",
      givenNameEn: "",
      company: "範例公司",
      department: "",
      title: "",
      companyEn: "",
      departmentEn: "",
      titleEn: "",
      taxId: "",
      mobile: "",
      phone: "",
      fax: "",
      email: "",
      website: "",
      phones: "[]",
      faxes: "[]",
      emails: "[]",
      urls: "[]",
      address: "",
      extendedAddress: "",
      poBox: "",
      postalCode: "",
      country: "",
      city: "",
      district: "",
      streetAddress: "",
      category: "常用",
      notes: "",
      background: "人物背景",
    };
    const db = {
      select: () => ({
        from: () => ({
          where: async () => [freshRow],
        }),
      }),
      update: () => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ set });
          return { where: () => ({}) };
        },
      }),
      batch: async () => [],
    };
    const ctx = { db: () => db } as never;
    const row = {
      id: 7,
      searchText: "",
      backgroundText: "",
      searchIndexVersion: 0,
      version: 3,
    };
    await ensureSearchIndex(ctx, [row]);
    expect(row.searchIndexVersion).toBe(SEARCH_INDEX_VERSION);
    expect(row.searchText).toContain("王小明");
    expect(row.backgroundText).toContain("人物背景");
    // Derived cache only: no version/updatedAt in the write set.
    for (const u of updates) {
      expect(u.set).not.toHaveProperty("version");
      expect(u.set).not.toHaveProperty("updatedAt");
    }
  });
  test("current rows are untouched", async () => {
    const ctx = {
      db: () => {
        throw new Error("must not query");
      },
    } as never;
    await ensureSearchIndex(ctx, [
      {
        id: 1,
        searchText: "x",
        backgroundText: "",
        searchIndexVersion: SEARCH_INDEX_VERSION,
        version: 1,
      },
    ]);
  });
});

describe("H1 shared framing thresholds", () => {
  test("mean and block both bounded at the shared strict values", () => {
    expect(framingMetricsPass({ mean: 5, blockMax: 12 })).toBe(true);
    expect(framingMetricsPass({ mean: 5, blockMax: 13 })).toBe(false);
    expect(framingMetricsPass({ mean: 5.1, blockMax: 0 })).toBe(false);
  });
});

describe("photo header dimensions", () => {
  test("PNG IHDR and JPEG SOF parse without decode", () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer);
    view.setUint32(16, 8000);
    view.setUint32(20, 6000);
    expect(photoHeaderDimensions(png)).toEqual({ width: 8000, height: 6000 });

    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 len 4
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x0b, 0xb8, 0x0f, 0xa0, 0x01, 0x01, 0x11,
      0x00, // SOF0: height 3000, width 4000
    ]);
    expect(photoHeaderDimensions(jpeg)).toEqual({ width: 4000, height: 3000 });
    expect(photoHeaderDimensions(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("zip trailing zero padding", () => {
  test("padded zip opens; non-zero trailing bytes still fail", async () => {
    const zip = new Uint8Array(
      await (
        await createZip([
          { name: "data.json", data: new TextEncoder().encode("{}") },
        ])
      ).arrayBuffer(),
    );
    const padded = new Uint8Array(zip.length + 4096);
    padded.set(zip);
    const index = await openZipIndex(new Blob([padded]));
    expect(index.entries.map((e) => e.name)).toEqual(["data.json"]);

    const dirty = new Uint8Array(zip.length + 16);
    dirty.set(zip);
    dirty[zip.length + 3] = 1;
    await expect(openZipIndex(new Blob([dirty]))).rejects.toThrow();
  });
});

describe("background stale + research budget", () => {
  const identity = (
    patch: Partial<ResearchIdentityFields> = {},
  ): ResearchIdentityFields => ({
    background: "人物段。\n\n公司段。",
    name: "王小明",
    surname: "王",
    givenName: "小明",
    middleName: "",
    namePrefix: "",
    nameSuffix: "",
    nameEn: "",
    surnameEn: "",
    givenNameEn: "",
    company: "範例公司",
    department: "資訊部",
    title: "經理",
    companyEn: "",
    departmentEn: "",
    titleEn: "",
    taxId: "",
    emails: [{ value: "ming@example.com" }],
    urls: [],
    ...patch,
  });
  test("identity change with untouched substantive background is stale", () => {
    expect(
      backgroundStaleAfterSave({
        before: identity(),
        after: identity({ company: "新公司" }),
        status: "",
        hasSubstantiveBackground: true,
      }),
    ).toBe(true);
  });
  test("hand-edited background or in-flight status is not stale", () => {
    expect(
      backgroundStaleAfterSave({
        before: identity(),
        after: identity({ company: "新公司", background: "手改背景" }),
        status: "stale",
        hasSubstantiveBackground: true,
      }),
    ).toBe(false);
    expect(
      backgroundStaleAfterSave({
        before: identity(),
        after: identity({ company: "新公司" }),
        status: "pending",
        hasSubstantiveBackground: true,
      }),
    ).toBe(false);
  });
  test("withTimeout falls back instead of waiting", async () => {
    const slow = new Promise<string>((resolve) =>
      setTimeout(() => resolve("late"), 50),
    );
    expect(await withTimeout(slow, 5, "fallback")).toBe("fallback");
    expect(await withTimeout(Promise.resolve("fast"), 50, "x")).toBe("fast");
  });
});

describe("long prose read-back + misc low items", () => {
  test("preserveProse keeps legacy over-limit text whole", () => {
    const fields = baseCard();
    fields.notes = "備".repeat(25_000);
    fields.background = "背".repeat(60_000);
    const kept = deriveCardFields(fields, { preserveProse: true });
    expect(kept.notes.length).toBe(25_000);
    expect(kept.background.length).toBe(60_000);
    const written = deriveCardFields(fields);
    expect(written.notes.length).toBeLessThanOrEqual(20_000);
    expect(written.background.length).toBeLessThanOrEqual(50_000);
  });
  test("blank category normalises to empty; boundary quad valid", () => {
    expect(normalizeCategory(" ")).toBe("");
    expect(
      isValidCropQuad([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ]),
    ).toBe(true);
    expect(
      isValidCropQuad([
        { x: 0.5, y: 0.5 },
        { x: 0.51, y: 0.5 },
        { x: 0.51, y: 0.51 },
        { x: 0.5, y: 0.51 },
      ]),
    ).toBe(false);
  });
});
