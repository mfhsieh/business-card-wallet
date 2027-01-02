// Regression tests for the 2027-01-02 second residual review:
// H2 legacy freeze / photosMissing caliber, M2 weak
// corroboration, M7 byte budget, M11 generic dept+title,
// search-backfill circuit breaker, tag SQL spaces, pagination
// snapshot stamp, sender empty-row legacy seeding, short-field
// legacy preservation, vCard charset, DATA.JSON case, zip
// oversized-photo pre-check, and action-orchestration behaviour
// against an in-memory database (import merge trace, stale on
// supersede, tag filtering, snapshot stamp).
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "@hatch/space-sdk";
import { Actions } from "../server/src/actions";
import * as schema from "../server/src/schema";
import { cardFields, type CardFields } from "../server/src/cardSchema";
import { deriveCardFields } from "../server/src/deriveCard";
import {
  cardIdentityKey,
  isCompatibleCardIdentity,
} from "../server/src/importIdentity";
import {
  estimateImportPayloadBytes,
  sanitizeImportCard,
} from "../server/src/importSanitize";
import {
  countMissingPhotoCards,
  shouldReplaceMonthlyBackupByIdentity,
} from "../server/src/monthlyBackup";
import { rebuildStaleSearchIndex } from "../server/src/cardQuery";
import { backgroundStaleOnSupersede } from "../server/src/researchLifecycle";
import { recognizeCardImage, recognizeSchema } from "../server/src/recognize";
import {
  loadSenderProfile,
  recordSenderValues,
} from "../server/src/senderHistory";
import {
  decodeVCardBytes,
  isOversizedZipPhoto,
  parseVCardImport,
} from "../client/src/importParse";
import { createZip, openZipBackup } from "../client/src/backupZip";
import { assemblePagedCards } from "../client/src/pagedCards";
import { prepareImportImages } from "../client/src/backupPhoto";

function fields(partial: Partial<CardFields>): CardFields {
  return cardFields.parse(partial);
}

function makeCtx() {
  const sqlite = new Database(":memory:");
  const dir = join(import.meta.dir, "..", "drizzle");
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(join(dir, file), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }
  const db = drizzle(sqlite, { schema });
  const blobs = new Map<string, Uint8Array>();
  const ctx = {
    viewer: { isOwner: true },
    spaceDir: "/nonexistent-space",
    db: () => db,
    blobs: {
      put: async (key: string, bytes: Uint8Array) => {
        blobs.set(key, bytes);
      },
      delete: async (key: string) => {
        blobs.delete(key);
      },
      getUrl: async (key: string) => `blob:${key}`,
    },
    invalidateQueries: () => undefined,
    executePrivileged: async () => {
      throw new Error("找不到這張名片的照片檔案。");
    },
    agent: { spawnTask: async () => ({ ok: true }) },
    inference: {
      complete: async () => {
        throw new Error("no inference stub");
      },
    },
    tool: { web_search: async () => ({ results: [] }) },
  };
  return { ctx: ctx as unknown as Ctx, db, sqlite, blobs };
}

describe("M2 weak corroboration", () => {
  const base = fields({
    name: "王小明",
    surname: "王",
    givenName: "小明",
    company: "範例科技股份有限公司",
  });
  test("shared city/postal alone does not corroborate a merge", () => {
    const a = fields({ ...base, city: "台北市", postalCode: "110" });
    const b = fields({ ...base, city: "台北市", postalCode: "110" });
    expect(isCompatibleCardIdentity(a, b)).toBe(false);
  });
  test("shared taxId alone does not anchor a merge", () => {
    const a = fields({ ...base, company: "", taxId: "12345678" });
    const b = fields({ ...base, company: "", taxId: "12345678" });
    expect(isCompatibleCardIdentity(a, b)).toBe(false);
  });
  test("email hyphens are significant in identity", () => {
    const a = fields({
      ...base,
      emails: [{ type: "work", value: "a-b@example.com" }],
    });
    const b = fields({
      ...base,
      emails: [{ type: "work", value: "ab@example.com" }],
    });
    expect(cardIdentityKey(a)).not.toBe(cardIdentityKey(b));
    expect(isCompatibleCardIdentity(a, b)).toBe(false);
  });
  test("department corroboration still merges", () => {
    const a = fields({ ...base, department: "資訊部" });
    const b = fields({ ...base, department: "資訊部", title: "經理" });
    expect(isCompatibleCardIdentity(a, b)).toBe(true);
  });
});

describe("H2 legacy + photosMissing caliber", () => {
  test("thumbnail missing never blocks replacement", () => {
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 0,
        existingIdentityKnown: true,
        hasExisting: true,
        newMissing: ["1:thumbnail:cards/t.jpg"],
      }),
    ).toBe(true);
  });
  test("photosMissing counts cards, not files", () => {
    expect(
      countMissingPhotoCards([
        "1:original:cards/o.jpg",
        "1:display:cards/d.jpg",
        "2:display:cards/e.jpg",
        "2:thumbnail:cards/t.jpg",
      ]),
    ).toBe(2);
  });
  test("known-complete legacy period blocks any new missing photo", () => {
    expect(
      shouldReplaceMonthlyBackupByIdentity({
        existingMissing: [],
        existingMissingCount: 0,
        existingIdentityKnown: true,
        hasExisting: true,
        newMissing: ["1:display:cards/a.jpg"],
      }),
    ).toBe(false);
  });
});

describe("M7 import budget", () => {
  test("estimate counts UTF-8 bytes, not UTF-16 units", () => {
    const chinese = "名".repeat(100);
    expect(estimateImportPayloadBytes(chinese)).toBe(302);
    expect(estimateImportPayloadBytes("a".repeat(100))).toBe(102);
  });
  test("sanitize caps pathological contact arrays", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      type: "work",
      value: `02-0000-${i}`,
      ext: "",
    }));
    const result = sanitizeImportCard({
      fields: { name: "王小明", phones: many },
    });
    expect(result.card?.fields.phones.length).toBeLessThanOrEqual(20);
  });
});

describe("search backfill circuit breaker", () => {
  test("persistent write failure stops instead of spinning 100 rounds", async () => {
    let selects = 0;
    const blank = Object.fromEntries(
      Object.keys(fields({})).map((key) => [key, ""]),
    );
    const staleRows = Array.from({ length: 200 }, (_, i) => ({
      ...blank,
      phones: "[]",
      faxes: "[]",
      emails: "[]",
      urls: "[]",
      id: i + 1,
      category: "",
      searchText: "",
      backgroundText: "",
      searchIndexVersion: 0,
      version: 1,
    }));
    const chain = (rows: unknown[]) => {
      const promise = Promise.resolve(rows);
      const self: Record<string, unknown> = {
        from: () => self,
        where: () => self,
        limit: () => promise,
        then: promise.then.bind(promise),
      };
      return self;
    };
    const db = {
      select: () => {
        selects++;
        // Alternate stale-batch and searchable-source reads.
        return chain(staleRows);
      },
      update: () => ({
        set: () => ({ where: () => ({}) }),
      }),
      batch: async () => {
        throw new Error("write failed");
      },
    };
    const ctx = { db: () => db } as unknown as Ctx;
    const started = Date.now();
    expect(await rebuildStaleSearchIndex(ctx)).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(selects).toBeLessThan(20);
  });
});

describe("background stale on supersede", () => {
  test("identity edit during research marks substantive background stale", () => {
    const before = fields({
      name: "王小明",
      company: "甲公司",
      background: "人物：王小明任職甲公司，負責資訊業務多年，公開紀錄完整。",
    });
    const after = fields({ ...before, company: "乙公司" });
    expect(
      backgroundStaleOnSupersede({
        before,
        after,
        hasSubstantiveBackground: true,
      }),
    ).toBe(true);
    expect(
      backgroundStaleOnSupersede({
        before,
        after: fields({ ...after, background: "人物：手改背景。" }),
        hasSubstantiveBackground: true,
      }),
    ).toBe(false);
  });
});

describe("short-field legacy preservation", () => {
  test("preserveProse keeps over-limit short fields whole", () => {
    const longCompany = "範".repeat(300);
    const kept = deriveCardFields(
      { ...fields({ name: "王小明" }), company: longCompany },
      { preserveProse: true },
    );
    expect(kept.company).toBe(longCompany);
    const written = deriveCardFields({
      ...fields({ name: "王小明" }),
      company: longCompany,
    });
    expect(written.company.length).toBe(200);
  });
});

describe("vCard charset + zip case/oversize", () => {
  test("Big5 quoted-printable vCard decodes correctly", () => {
    // 王小明 in Big5: A4FD A470 A9FA
    const text = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "FN;CHARSET=BIG5;ENCODING=QUOTED-PRINTABLE:=A4=FD=A4=70=A9=FA",
      "ORG;CHARSET=BIG5;ENCODING=QUOTED-PRINTABLE:=BD=64=A8=D2=A4=BD=A5q",
      "END:VCARD",
    ].join("\r\n");
    const cards = parseVCardImport(text);
    expect(cards[0]?.fields.name).toBe("王小明");
  });
  test("raw Big5 bytes decode via declared charset", () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode(
        "BEGIN:VCARD\r\nVERSION:3.0\r\nFN;CHARSET=BIG5:",
      ),
      0xa4, 0xfd, 0xa4, 0x70, 0xa9, 0xfa,
      ...new TextEncoder().encode("\r\nEND:VCARD\r\n"),
    ]);
    const cards = parseVCardImport(decodeVCardBytes(bytes));
    expect(cards[0]?.fields.name).toBe("王小明");
  });
  test("unsupported charset fails loudly", () => {
    expect(() =>
      parseVCardImport(
        "BEGIN:VCARD\r\nFN;CHARSET=X-UNKNOWN-9;ENCODING=QUOTED-PRINTABLE:=41\r\nEND:VCARD",
      ),
    ).toThrow("不支援");
  });
  test("DATA.JSON uppercase entry opens as a backup", async () => {
    const zip = await createZip([
      {
        name: "DATA.JSON",
        data: new TextEncoder().encode(
          JSON.stringify({ app: "名片快手", version: 4, cards: [{ fn: "王小明" }] }),
        ),
        compress: true,
      },
    ]);
    const stream = await openZipBackup(zip, 5000);
    expect(stream.cards.length).toBe(1);
  });
  test("oversized zip photo is detectable from declared size", () => {
    expect(isOversizedZipPhoto(7_000_000)).toBe(true);
    expect(isOversizedZipPhoto(1_000_000)).toBe(false);
    expect(isOversizedZipPhoto(2_000_000, true)).toBe(true);
  });
});

describe("pagination snapshot stamp", () => {
  test("assemble rejects pages with differing stamps", () => {
    expect(
      assemblePagedCards([
        { cards: [{ id: 1 }], filteredTotal: 2, snapshotStamp: "a" },
        { cards: [{ id: 2 }], filteredTotal: 2, snapshotStamp: "b" },
      ]),
    ).toBeNull();
    expect(
      assemblePagedCards([
        { cards: [{ id: 1 }], filteredTotal: 2, snapshotStamp: "a" },
        { cards: [{ id: 2 }], filteredTotal: 2, snapshotStamp: "a" },
      ])?.length,
    ).toBe(2);
  });
});

describe("recognize behaviour with fake inference", () => {
  test("toll-free typing, 臺→台, postal contradiction backstops", async () => {
    const recognized = recognizeSchema.parse({
      middleName: "", namePrefix: "", nameSuffix: "",
      nameEn: "", surnameEn: "", givenNameEn: "",
      department: "", title: "", companyEn: "", departmentEn: "",
      titleEn: "", taxId: "", faxes: [], emails: [], urls: [],
      poBox: "", extendedAddress: "", streetAddress: "",
      isBusinessCard: true,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      company: "臺北範例股份有限公司",
      phones: [{ type: "work", value: "0800-123-456", ext: "" }],
      city: "臺北市",
      district: "板橋區",
      postalCode: "110",
      country: "",
      extraInfo: "",
      note: "",
    });
    const ctx = {
      inference: { complete: async () => recognized },
    } as unknown as Ctx;
    const result = await recognizeCardImage(ctx, "AAAA", "image/jpeg");
    expect(result.phones[0]?.type).toBe("service");
    expect(result.company).toBe("台北範例股份有限公司");
    expect(result.district).toBe("");
    expect(result.note).toContain("不一致");
  });
});

describe("backupPhoto prepareImportImages behaviour", () => {
  test("display photo passes through; original-only fills display", async () => {
    const tiny = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const base = {
      fields: fields({ name: "王小明" }),
      structuredAuthoritative: true,
      backgroundSources: [],
      imageMimeType: "image/jpeg",
      cropQuad: null,
      photoEnhanced: false,
      thumbImageBase64: null,
      createdAt: null,
      photoIssues: [],
      displayIsOriginal: false,
    };
    const [withDisplay] = await prepareImportImages([
      { ...base, imageBase64: tiny, originalImageBase64: null },
    ]);
    expect(withDisplay?.imageBase64).toBe(tiny);
    const [originalOnly] = await prepareImportImages([
      { ...base, imageBase64: null, originalImageBase64: tiny },
    ]);
    expect(originalOnly?.imageBase64).toBe(tiny);
    expect(originalOnly?.photoEnhanced).toBe(false);
  });
});

describe("action orchestration (in-memory DB)", () => {
  test("import merge trace recorded after successful fill; re-import skips", async () => {
    const { ctx } = makeCtx();
    const save = Actions.saveCard.handler as (
      c: Ctx,
      a: unknown,
    ) => Promise<{ id: number }>;
    await save(ctx, {
      id: null,
      fields: fields({
        name: "王小明",
        surname: "王",
        givenName: "小明",
        company: "範例科技股份有限公司",
        department: "資訊部",
      }),
      structuredAuthoritative: true,
    });
    const importCards = Actions.importCards.handler as (
      c: Ctx,
      a: unknown,
    ) => Promise<{
      imported: number;
      skipped: number;
      fieldsRestored: number;
      mergedDetails: { cardId: number; filledFields: string[] }[];
    }>;
    const payload = {
      cards: [
        {
          fields: fields({
            name: "王小明",
            surname: "王",
            givenName: "小明",
            company: "範例科技股份有限公司",
            department: "資訊部",
            title: "經理",
          }),
          structuredAuthoritative: true,
        },
      ],
      phase: "full",
    };
    const first = await importCards(ctx, payload);
    expect(first.fieldsRestored).toBe(1);
    expect(first.mergedDetails.length).toBe(1);
    expect(first.mergedDetails[0]?.filledFields).toContain("title");
    const second = await importCards(ctx, payload);
    expect(second.imported).toBe(0);
    expect(second.skipped).toBe(1);
    expect(second.mergedDetails.length).toBe(0);
  });

  test("tag filter matches legacy spaced category; stamp changes on edit", async () => {
    const { ctx, db } = makeCtx();
    await db.insert(schema.cards).values({
      name: "王小明",
      company: "範例公司",
      category: "常用 、 客戶",
      searchIndexVersion: 2,
    });
    const list = Actions.listCardSummaries.handler as (
      c: Ctx,
      a: unknown,
    ) => Promise<{
      cards: { id: number }[];
      filteredTotal: number;
      snapshotMaxId: number;
      snapshotStamp: string;
    }>;
    const page = await list(ctx, {
      query: "",
      category: "客戶",
      limit: 100,
      offset: 0,
      snapshotMaxId: null,
      snapshotStamp: null,
    });
    expect(page.filteredTotal).toBe(1);
    const before = page.snapshotStamp;
    await db
      .update(schema.cards)
      .set({ version: 2, updatedAt: new Date(Date.now() + 1000) });
    const after = await list(ctx, {
      query: "",
      category: "客戶",
      limit: 100,
      offset: 0,
      snapshotMaxId: page.snapshotMaxId,
      snapshotStamp: before,
    });
    expect(after.snapshotStamp).not.toBe(before);
  });

  test("identity save during pending research marks background stale", async () => {
    const { ctx, db } = makeCtx();
    const [row] = await db
      .insert(schema.cards)
      .values({
        name: "王小明",
        surname: "王",
        givenName: "小明",
        company: "甲公司",
        background:
          "人物：王小明任職甲公司，負責資訊業務多年，公開紀錄完整可查。",
        backgroundResearchStatus: "pending",
        backgroundResearchStartedAt: new Date(),
        searchIndexVersion: 2,
      })
      .returning();
    const save = Actions.saveCard.handler as (
      c: Ctx,
      a: unknown,
    ) => Promise<{ id: number }>;
    await save(ctx, {
      id: row?.id,
      fields: fields({
        name: "王小明",
        surname: "王",
        givenName: "小明",
        company: "乙公司",
        background:
          "人物：王小明任職甲公司，負責資訊業務多年，公開紀錄完整可查。",
      }),
      structuredAuthoritative: true,
      expectedVersion: null,
      idempotencyKey: null,
      imageBase64: null,
      originalImageBase64: null,
      removePhoto: false,
    });
    const [after] = await db.select().from(schema.cards);
    expect(after?.backgroundResearchStatus).toBe("stale");
  });

  test("sender: blank draft creates no row; empty row still migrates legacy", async () => {
    const { ctx, db } = makeCtx();
    await recordSenderValues(ctx, { name: "", company: "", title: "" });
    expect((await db.select().from(schema.senderProfile)).length).toBe(0);
    await db.insert(schema.senderProfile).values({ id: 1 });
    const profile = await loadSenderProfile(ctx, {
      name: "王小明",
      company: "範例公司",
      title: "經理",
    });
    expect(profile.current.name).toBe("王小明");
    expect(profile.current.company).toBe("範例公司");
  });
});
