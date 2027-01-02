// Unit tests for the monthly backup helpers
// (server/src/monthlyBackup.ts): Asia/Taipei month-end judgement,
// three-backup retention, and that the server-written zip is
// readable by the existing import path (client readZip +
// resolveZipBackup). Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  assertBackupWithinImportLimits,
  assertMonthlyBackupCardCount,
  BACKUP_MAX_CARDS,
  buildBackupEntry,
  buildBackupVCard,
  createStoredZip,
  decideMonthlyBackupSchedule,
  isMonthEndTaipei,
  lastDayOfMonth,
  monthKeyOf,
  monthlyBackupFilename,
  monthlyBackupPeriodSatisfied,
  monthlyBackupVolumeFilename,
  BackupVolumePlanner,
  previousMonthParts,
  selectBackupVolumesToDelete,
  selectOrphanBackupBlobKeys,
  shouldReplaceMonthlyBackup,
  taipeiDateParts,
  type BackupCardFields,
} from "../server/src/monthlyBackup";
import { readZip, resolveZipBackup } from "../client/src/backupZip";
import {
  buildMonthlyBackupBlobKey,
  isMonthlyBackupBlobKey,
  monthlyBackupBlobKeyStoredAt,
} from "../server/src/monthlyBackupKey";

describe("Asia/Taipei month-end judgement", () => {
  test("Dec 31 23:00 Taipei is month-end", () => {
    const now = new Date("2026-12-31T15:00:00Z"); // 23:00 Taipei
    expect(taipeiDateParts(now)).toEqual({ year: 2026, month: 12, day: 31 });
    expect(monthKeyOf(taipeiDateParts(now))).toBe("2026-12");
    expect(isMonthEndTaipei(now)).toBe(true);
  });

  test("Dec 30 23:00 Taipei is not month-end", () => {
    expect(isMonthEndTaipei(new Date("2026-12-30T15:00:00Z"))).toBe(false);
  });

  test("UTC Jan 31 afternoon is already Feb 1 in Taipei", () => {
    const now = new Date("2027-01-31T16:30:00Z"); // Feb 1 00:30 Taipei
    expect(taipeiDateParts(now)).toEqual({ year: 2027, month: 2, day: 1 });
    expect(isMonthEndTaipei(now)).toBe(false);
  });

  test("February last day follows leap years", () => {
    expect(lastDayOfMonth(2027, 2)).toBe(28);
    expect(lastDayOfMonth(2028, 2)).toBe(29);
    expect(isMonthEndTaipei(new Date("2027-02-28T15:00:00Z"))).toBe(true);
    expect(isMonthEndTaipei(new Date("2028-02-28T15:00:00Z"))).toBe(false);
    expect(isMonthEndTaipei(new Date("2028-02-29T15:00:00Z"))).toBe(true);
  });

  test("filename matches the manual export shape", () => {
    expect(monthlyBackupFilename({ year: 2026, month: 12, day: 31 })).toBe(
      "名片快手備份-20261231.zip",
    );
  });
});

describe("monthly backup catch-up judgement", () => {
  // All instants are 23:00 Taipei (15:00Z), the daily schedule.
  const at = (iso: string) => new Date(`${iso}T15:00:00Z`);

  test("previous month parts cross the year boundary", () => {
    expect(previousMonthParts({ year: 2027, month: 1, day: 1 })).toEqual({
      year: 2026,
      month: 12,
      day: 31,
    });
    expect(previousMonthParts({ year: 2027, month: 3, day: 1 })).toEqual({
      year: 2027,
      month: 2,
      day: 28,
    });
    expect(previousMonthParts({ year: 2028, month: 3, day: 1 })).toEqual({
      year: 2028,
      month: 2,
      day: 29,
    });
  });

  test("a period is satisfied only by a month-end or later creation", () => {
    const december = { year: 2026, month: 12, day: 31 };
    expect(monthlyBackupPeriodSatisfied(december, null)).toBe(false);
    // Forced earlier in the month: not the month-end snapshot.
    expect(monthlyBackupPeriodSatisfied(december, at("2026-12-28"))).toBe(
      false,
    );
    expect(monthlyBackupPeriodSatisfied(december, at("2026-12-31"))).toBe(
      true,
    );
    // A completed catch-up on Jan 1 satisfies December.
    expect(monthlyBackupPeriodSatisfied(december, at("2027-01-01"))).toBe(
      true,
    );
  });

  test("month-end day always rebuilds the current period", () => {
    // 2027-01-01 user「改成月底23時一律重建」: the Dec 31
    // 23:00 run had skipped because December's backup was
    // manually rebuilt earlier that day (13:41), so that
    // evening's changes would have missed the snapshot. The
    // judgement therefore does not take the current period's
    // existing backup into account at all on the month-end
    // day — earlier-that-day and repeat runs rebuild alike.
    expect(
      decideMonthlyBackupSchedule({
        now: at("2026-12-31"),
        previousBackupCreatedAt: at("2026-11-30"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "create", monthKey: "2026-12", caughtUp: false });
    // Short month-end rebuilds too; the day before a leap
    // February's last day does not.
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-02-28"),
        previousBackupCreatedAt: at("2027-01-31"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "create", monthKey: "2027-02", caughtUp: false });
    expect(
      decideMonthlyBackupSchedule({
        now: at("2028-02-28"),
        previousBackupCreatedAt: at("2028-01-31"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "not-month-end", monthKey: "2028-02", caughtUp: false });
  });

  test("Jan 1 catches up December when it was not month-end-created", () => {
    // The reported case: December backup stuck at the Dec 28
    // forced copy because the Dec 31 run never happened.
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-01-01"),
        previousBackupCreatedAt: at("2026-12-28"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "create", monthKey: "2026-12", caughtUp: true });
    // December backup missing entirely, but December had cards.
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-01-01"),
        previousBackupCreatedAt: null,
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "create", monthKey: "2026-12", caughtUp: true });
  });

  test("no catch-up when December was month-end-created or already caught up", () => {
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-01-01"),
        previousBackupCreatedAt: at("2026-12-31"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "not-month-end", monthKey: "2027-01", caughtUp: false });
    // Jan 2 after a Jan 1 catch-up: December is satisfied, the
    // daily run goes back to skipping until Jan 31.
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-01-02"),
        previousBackupCreatedAt: at("2027-01-01"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "not-month-end", monthKey: "2027-01", caughtUp: false });
  });

  test("a missed 1st still catches up on following days", () => {
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-01-15"),
        previousBackupCreatedAt: at("2026-12-28"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "create", monthKey: "2026-12", caughtUp: true });
  });

  test("no invented previous period for a Space first used this month", () => {
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-01-10"),
        previousBackupCreatedAt: null,
        previousPeriodHasCards: false,
      }),
    ).toEqual({ action: "not-month-end", monthKey: "2027-01", caughtUp: false });
  });

  test("short months: Mar 1 catches up a February not created on Feb 28", () => {
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-03-01"),
        previousBackupCreatedAt: at("2027-02-27"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "create", monthKey: "2027-02", caughtUp: true });
    expect(
      decideMonthlyBackupSchedule({
        now: at("2027-03-01"),
        previousBackupCreatedAt: at("2027-02-28"),
        previousPeriodHasCards: true,
      }),
    ).toEqual({ action: "not-month-end", monthKey: "2027-03", caughtUp: false });
  });
});

describe("monthly backup blob key format (download regression)", () => {
  test("keys the builder writes pass the download validation", () => {
    // 2026-12-27 regression: the builder gained a random suffix
    // but the privileged download check kept the old pattern, so
    // the next new backup would not download. Builder and check
    // now share monthlyBackupKey.ts; this pins them together.
    const key = buildMonthlyBackupBlobKey("2026-12", 1798253933254, "ab12cd34");
    expect(key).toBe("backups/monthly-2026-12-1798253933254-ab12cd34.zip");
    expect(isMonthlyBackupBlobKey(key)).toBe(true);
    expect(monthlyBackupBlobKeyStoredAt(key)).toBe(1798253933254);
    // Short/odd random suffixes still produce a valid key.
    expect(
      isMonthlyBackupBlobKey(buildMonthlyBackupBlobKey("2027-01", 1, "")),
    ).toBe(true);
    expect(
      isMonthlyBackupBlobKey(
        buildMonthlyBackupBlobKey("2027-01", 1, "X-Y_Z!"),
      ),
    ).toBe(true);
  });

  test("pre-suffix keys still download; foreign keys rejected", () => {
    expect(
      isMonthlyBackupBlobKey("backups/monthly-2026-12-1798253933254.zip"),
    ).toBe(true);
    expect(isMonthlyBackupBlobKey("cards/card-1.jpg")).toBe(false);
    expect(isMonthlyBackupBlobKey("backups/other.zip")).toBe(false);
    expect(
      isMonthlyBackupBlobKey("backups/monthly-2026-12-123-../secret.zip"),
    ).toBe(false);
    expect(
      isMonthlyBackupBlobKey("backups/monthly-2026-12-123.zip/extra"),
    ).toBe(false);
  });
});

describe("orphan blob cleanup", () => {
  test("only unreferenced monthly-backup zips are orphans", () => {
    const stored = [
      "backups/monthly-2026-12-1798253933254.zip",
      "backups/monthly-2026-12-1798254000000.zip",
      "cards/card-1.jpg",
      "backups/other.zip",
    ];
    expect(
      selectOrphanBackupBlobKeys(stored, [
        "backups/monthly-2026-12-1798254000000.zip",
      ]),
    ).toEqual(["backups/monthly-2026-12-1798253933254.zip"]);
    expect(selectOrphanBackupBlobKeys(stored, stored)).toEqual([]);
  });
});

const sampleCard: BackupCardFields = {
  name: "王小明",
  surname: "王",
  givenName: "小明",
  middleName: "",
  namePrefix: "",
  nameSuffix: "",
  nameEn: "Hsiao-Ming Wang",
  surnameEn: "Wang",
  givenNameEn: "Hsiao-Ming",
  company: "範例科技",
  department: "業務部",
  title: "經理",
  companyEn: "Example Tech",
  departmentEn: "",
  titleEn: "Manager",
  taxId: "12345678",
  poBox: "",
  extendedAddress: "範例大樓",
  streetAddress: "民生東路四段133號5樓",
  district: "松山區",
  city: "台北市",
  postalCode: "105",
  country: "台灣",
  phones: [
    { type: "cell", value: "+886-912-345-678", ext: "" },
    { type: "service", value: "0800-123-456", ext: "" },
  ],
  faxes: [],
  emails: [{ type: "work", value: "ming@example.com" }],
  urls: [],
  notes: "備註一行",
  category: "客戶",
  background: "",
  emailSubject: "",
  emailBody: "",
};

describe("backup zip is importable by the existing reader", () => {
  test("data.json + contacts.vcf + images round-trip", async () => {
    const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const entry = buildBackupEntry(sampleCard, {
      backgroundSources: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      originalImageFile: "images/card-0001.jpg",
      displayImageFile: "images/card-0001-display.jpg",
      // Monthly server backup carries the thumbnail cache
      // (manual export never does); import restores it.
      thumbnailImageFile: "images/card-0001-thumb.jpg",
      cropQuad: [
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.1, y: 0.9 },
      ],
      displayIsOriginal: false,
      photoEnhanced: true,
    });
    const payload = {
      app: "名片快手",
      version: 4,
      exportedAt: "2026-12-31T15:00:00.000Z",
      cards: [entry],
    };
    const encoder = new TextEncoder();
    const zip = createStoredZip(
      [
        {
          name: "data.json",
          data: encoder.encode(JSON.stringify(payload, null, 2)),
        },
        {
          name: "contacts.vcf",
          data: encoder.encode(
            buildBackupVCard(sampleCard, "2026-12-20T00:00:00.000Z"),
          ),
        },
        { name: "images/card-0001.jpg", data: photoBytes },
        { name: "images/card-0001-display.jpg", data: photoBytes },
        { name: "images/card-0001-thumb.jpg", data: photoBytes },
      ],
      new Date("2026-12-31T15:00:00Z"),
    );

    const files = await readZip(
      new Blob([zip as BlobPart], { type: "application/zip" }),
    );
    expect([...files.keys()].sort()).toEqual([
      "contacts.vcf",
      "data.json",
      "images/card-0001-display.jpg",
      "images/card-0001-thumb.jpg",
      "images/card-0001.jpg",
    ]);
    const vcf = new TextDecoder().decode(files.get("contacts.vcf"));
    expect(vcf).toContain("FN;CHARSET=UTF-8:王小明");
    expect(vcf).toContain("EMAIL;TYPE=INTERNET,WORK:ming@example.com");
    expect(vcf).toContain("item1.X-ABLabel:客服專線");
    expect(vcf).toContain("X-TAX-ID;CHARSET=UTF-8:12345678");

    const resolved = resolveZipBackup(files) as {
      version: number;
      cards: Record<string, unknown>[];
    };
    expect(resolved.version).toBe(4);
    const card = resolved.cards[0] as Record<string, unknown>;
    expect(card.fn).toBe("王小明");
    expect(card.orgName).toBe("範例科技");
    expect(card.taxId).toBe("12345678");
    expect(card.photoEnhanced).toBe(true);
    const original = card.originalImage as { dataBase64: string };
    expect(original.dataBase64).toBe(
      Buffer.from(photoBytes).toString("base64"),
    );
    const display = card.image as { dataBase64: string };
    expect(display.dataBase64).toBe(
      Buffer.from(photoBytes).toString("base64"),
    );
    expect(card.thumbnailImageFile).toBe("images/card-0001-thumb.jpg");
    const thumb = card.thumbnailImage as { dataBase64: string };
    expect(thumb.dataBase64).toBe(
      Buffer.from(photoBytes).toString("base64"),
    );
  });
});

// Monthly-backup slimming (2026-12-28 user「先做串流分批匯入
// ＋月備份瘦身」): text entries deflate, and a display photo
// the original + cropQuad rebuild reproduces is not stored
// again. No photo is re-encoded.
import {
  createBackupZip,
  planSlimMonthlyPhotos,
} from "../server/src/monthlyBackup";
import { openZipIndex } from "../client/src/backupZip";
import {
  enhanceCardRgba,
  warpQuadRgba,
  type CardPoint,
  type RgbaImage,
} from "../server/src/cardPhoto";
import { encodeJpegPhoto } from "../server/src/enhanceExisting";

describe("createBackupZip", () => {
  test("deflates text entries, stores photos, round-trips", async () => {
    const encoder = new TextEncoder();
    const payload = JSON.stringify(
      { cards: Array.from({ length: 50 }, (_, i) => ({ fn: `名片${i}` })) },
      null,
      2,
    );
    const photo = new Uint8Array(4096).map((_, i) => i % 251);
    const makeEntries = () => [
      { name: "data.json", data: encoder.encode(payload), compress: true },
      { name: "images/card-0001.jpg", data: photo },
    ];
    const entries = makeEntries();
    const slim = await createBackupZip(entries);
    // 打包消耗 entries（逐筆釋放 bytes 參照壓低記憶體峰值），
    // 同一份不可再打包第二次。
    expect(entries.every((entry) => entry.data.length === 0)).toBe(true);
    const stored = createStoredZip(makeEntries());
    expect(slim.length).toBeLessThan(stored.length);
    const index = await openZipIndex(
      new Blob([slim as BlobPart], { type: "application/zip" }),
    );
    const byName = new Map(index.entries.map((e) => [e.name, e]));
    expect(byName.get("data.json")?.method).toBe(8);
    expect(byName.get("images/card-0001.jpg")?.method).toBe(0);
    const files = await readZip(
      new Blob([slim as BlobPart], { type: "application/zip" }),
    );
    expect(new TextDecoder().decode(files.get("data.json"))).toBe(payload);
    expect(files.get("images/card-0001.jpg")).toEqual(photo);
  });
});

function syntheticOriginal(): RgbaImage {
  const width = 800;
  const height = 533;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let r = 205;
      let g = 200;
      let b = 190;
      // Card body inside the crop quad.
      if (x > 70 && x < 730 && y > 50 && y < 480) {
        r = 246;
        g = 244;
        b = 238;
        // Text-like bars.
        if (y % 44 < 13 && x > 120 && x < 680 && x % 31 < 20) {
          r = 35;
          g = 38;
          b = 45;
        }
        // Coloured band.
        if (y < 105) {
          r = 170;
          g = 70;
          b = 45;
        }
      }
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

const QUAD: CardPoint[] = [
  { x: 0.09, y: 0.1 },
  { x: 0.91, y: 0.08 },
  { x: 0.92, y: 0.9 },
  { x: 0.08, y: 0.92 },
];

function warpedDisplay(
  original: RgbaImage,
  quad: CardPoint[],
  enhanced: boolean,
): Uint8Array {
  const warped = warpQuadRgba(
    original.data,
    original.width,
    original.height,
    quad.map((p) => ({ x: p.x * original.width, y: p.y * original.height })),
  );
  if (!warped) throw new Error("warp failed in test fixture");
  return encodeJpegPhoto(
    enhanced
      ? {
          data: enhanceCardRgba(warped.data, warped.width, warped.height),
          width: warped.width,
          height: warped.height,
        }
      : warped,
  );
}

describe("planSlimMonthlyPhotos", () => {
  const original = syntheticOriginal();
  const originalBytes = encodeJpegPhoto(original);

  test("enhanced rebuild reproduces display: original only", () => {
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: warpedDisplay(original, QUAD, true),
      cropQuad: QUAD,
      photoEnhanced: true,
    });
    expect(plan).toEqual({
      kind: "original-only",
      displayIsOriginal: false,
      photoEnhanced: true,
    });
  });

  test("plain rebuild reproduces unenhanced display", () => {
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: warpedDisplay(original, QUAD, false),
      cropQuad: QUAD,
      photoEnhanced: false,
    });
    expect(plan.kind).toBe("original-only");
  });

  test("display cropped differently keeps both photos", () => {
    const shifted: CardPoint[] = QUAD.map((p) => ({
      x: Math.min(0.98, p.x + 0.06),
      y: p.y,
    }));
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: warpedDisplay(original, shifted, true),
      cropQuad: QUAD,
      photoEnhanced: true,
    });
    expect(plan.kind).toBe("both");
  });

  test("identical bytes: original only, flag preserved", () => {
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: originalBytes.slice(),
      cropQuad: QUAD,
      photoEnhanced: true,
    });
    expect(plan).toEqual({
      kind: "original-only",
      displayIsOriginal: true,
      photoEnhanced: true,
    });
  });

  test("display already original framing: flag cleared", () => {
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      // Same framing, different bytes (slightly brighter
      // re-encode, so the identical-bytes branch cannot fire).
      displayBytes: encodeJpegPhoto({
        data: new Uint8ClampedArray(
          original.data.map((v, i) => (i % 4 === 3 ? v : v + 1)),
        ),
        width: original.width,
        height: original.height,
      }),
      cropQuad: null,
      photoEnhanced: true,
    });
    expect(plan).toEqual({
      kind: "original-only",
      displayIsOriginal: true,
      photoEnhanced: false,
    });
  });

  test("no quad and different framing keeps both", () => {
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: warpedDisplay(original, QUAD, true),
      cropQuad: null,
      photoEnhanced: true,
    });
    expect(plan.kind).toBe("both");
  });

  test("PNG photos keep both (no server decode)", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const plan = planSlimMonthlyPhotos({
      originalBytes: png,
      displayBytes: warpedDisplay(original, QUAD, true),
      cropQuad: QUAD,
      photoEnhanced: true,
    });
    expect(plan.kind).toBe("both");
  });
});

// Slim-plan cache + aspect pre-check (2026-12-28 user「請改進」:
// existing-card force backup timed out re-verifying every card).
import {
  parseSlimPlanCache,
  serializeSlimPlanCache,
  slimPlanCacheKey,
} from "../server/src/monthlyBackup";
import { rotateRgbaQuarterTurns } from "../server/src/cardPhoto";

describe("slim plan cache", () => {
  const key = slimPlanCacheKey({
    originalBlobKey: "cards/1-original-100-abc.jpg",
    displayBlobKey: "cards/1-100-abc.jpg",
    cropQuadJson: JSON.stringify(QUAD),
    photoEnhanced: true,
  });

  test("round-trips both plan kinds for the exact key", () => {
    expect(
      parseSlimPlanCache(serializeSlimPlanCache(key, { kind: "both" }), key),
    ).toEqual({ kind: "both" });
    const plan = {
      kind: "original-only",
      displayIsOriginal: false,
      photoEnhanced: true,
    } as const;
    expect(parseSlimPlanCache(serializeSlimPlanCache(key, plan), key)).toEqual(
      plan,
    );
  });

  test("any input change invalidates the cached plan", () => {
    const stored = serializeSlimPlanCache(key, { kind: "both" });
    const changed = [
      { originalBlobKey: "cards/1-original-200-def.jpg" },
      { displayBlobKey: "cards/1-200-def.jpg" },
      { cropQuadJson: null },
      { cropQuadJson: JSON.stringify(QUAD.map((p) => ({ ...p, x: p.x + 0.01 }))) },
      { photoEnhanced: false },
    ];
    for (const patch of changed) {
      const otherKey = slimPlanCacheKey({
        originalBlobKey: "cards/1-original-100-abc.jpg",
        displayBlobKey: "cards/1-100-abc.jpg",
        cropQuadJson: JSON.stringify(QUAD),
        photoEnhanced: true,
        ...patch,
      });
      expect(parseSlimPlanCache(stored, otherKey)).toBeNull();
    }
  });

  test("empty or corrupt cache is a miss, never a plan", () => {
    expect(parseSlimPlanCache("", key)).toBeNull();
    expect(parseSlimPlanCache("not json", key)).toBeNull();
    expect(parseSlimPlanCache('{"k":1}', key)).toBeNull();
    expect(
      parseSlimPlanCache(
        JSON.stringify({ k: key, kind: "original-only" }),
        key,
      ),
    ).toBeNull();
  });
});

describe("planSlimMonthlyPhotos aspect pre-check", () => {
  const original = syntheticOriginal();
  const originalBytes = encodeJpegPhoto(original);

  test("quarter-turned display keeps both", () => {
    const warped = warpQuadRgba(
      original.data,
      original.width,
      original.height,
      QUAD.map((p) => ({ x: p.x * original.width, y: p.y * original.height })),
    );
    if (!warped) throw new Error("warp failed in test fixture");
    const turned = rotateRgbaQuarterTurns(
      {
        data: enhanceCardRgba(warped.data, warped.width, warped.height),
        width: warped.width,
        height: warped.height,
      },
      90,
    );
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: encodeJpegPhoto(turned),
      cropQuad: QUAD,
      photoEnhanced: true,
    });
    expect(plan.kind).toBe("both");
  });

  test("restored-original display with a crop quad still slims", () => {
    // Display shows the whole original (aspect = original, not
    // the quad warp): the aspect pre-check must not force both.
    const plan = planSlimMonthlyPhotos({
      originalBytes,
      displayBytes: encodeJpegPhoto({
        data: new Uint8ClampedArray(
          original.data.map((v, i) => (i % 4 === 3 ? v : v + 1)),
        ),
        width: original.width,
        height: original.height,
      }),
      cropQuad: QUAD,
      photoEnhanced: true,
    });
    expect(plan).toEqual({
      kind: "original-only",
      displayIsOriginal: true,
      photoEnhanced: false,
    });
  });
});

describe("monthly backup import-limit pre-check (2026-12-28 review P1)", () => {
  test("card-count check allows the limit, refuses one over", () => {
    // createMonthlyBackup calls this before reading any photo;
    // the zip-level limits alone cannot catch a slim 5,001-card
    // backup (entries/total stay under their caps).
    expect(() => assertMonthlyBackupCardCount(0)).not.toThrow();
    expect(() => assertMonthlyBackupCardCount(BACKUP_MAX_CARDS)).not.toThrow();
    expect(() => assertMonthlyBackupCardCount(BACKUP_MAX_CARDS + 1)).toThrow(
      "超過備份匯入上限 5000 張",
    );
  });


  test("createStoredZip refuses a backup import would reject", () => {
    const many = Array.from({ length: 16001 }, (_, i) => ({
      name: `images/card-${i}.jpg`,
      data: new Uint8Array(1),
    }));
    expect(() => createStoredZip(many)).toThrow("匯入上限");
    expect(() =>
      assertBackupWithinImportLimits([
        { name: "images/big.jpg", data: new Uint8Array(64 * 1024 * 1024 + 1) },
      ]),
    ).toThrow("64MB");
  });
});

describe("backup volumes (940-card cap strategy)", () => {
  // Streaming planner (2027-01-02 取代全量 planBackupVolumes）：
  // beginCard 回報「加入本張前先打包目前卷」，等價於舊分組
  // [60,60,60,10]/100 → [[0],[1],[2,3]]。
  const flushFlags = (sizes: number[], target: number) => {
    const planner = new BackupVolumePlanner(target);
    const flags = sizes.map((size) => planner.beginCard(size));
    return { flags, finalFlush: planner.needsFinalFlush() };
  };
  test("groups cards into consecutive volumes within target", () => {
    expect(flushFlags([60, 60, 60, 10], 100)).toEqual({
      flags: [false, true, true, false],
      finalFlush: true,
    });
    // Empty collection still owes one (empty) volume.
    expect(flushFlags([], 100)).toEqual({ flags: [], finalFlush: true });
    // A single oversized card travels alone.
    expect(flushFlags([500, 10], 100)).toEqual({
      flags: [false, true],
      finalFlush: true,
    });
    // Exactly at target does not flush early.
    expect(flushFlags([50, 50], 100)).toEqual({
      flags: [false, false],
      finalFlush: true,
    });
  });
  test("volume filenames name the part; single volume unchanged", () => {
    const parts = { year: 2027, month: 1, day: 31 };
    expect(monthlyBackupVolumeFilename(parts, 1, 1)).toBe("名片快手備份-20270131.zip");
    expect(monthlyBackupVolumeFilename(parts, 2, 3)).toBe(
      "名片快手備份-20270131-第2卷-共3卷.zip",
    );
  });
  test("retention keeps all volumes of newest three months", () => {
    const rows = [
      { id: 1, monthKey: "2026-09", createdAt: new Date("2026-09-30T15:00:00Z") },
      { id: 2, monthKey: "2026-10", createdAt: new Date("2026-10-31T15:00:00Z") },
      { id: 3, monthKey: "2026-10", createdAt: new Date("2026-10-31T15:00:00Z") },
      { id: 4, monthKey: "2026-11", createdAt: new Date("2026-11-30T15:00:00Z") },
      { id: 5, monthKey: "2026-12", createdAt: new Date("2026-12-31T15:00:00Z") },
      { id: 6, monthKey: "2026-12", createdAt: new Date("2026-12-31T15:00:00Z") },
    ];
    expect(selectBackupVolumesToDelete(rows).map((r) => r.id)).toEqual([1]);
  });
});

describe("shouldReplaceMonthlyBackup (H2)", () => {
  test("first backup for a period is always stored", () => {
    expect(shouldReplaceMonthlyBackup([], 0)).toBe(true);
    expect(shouldReplaceMonthlyBackup([], 5)).toBe(true);
  });
  test("a worse copy never replaces a better stored backup", () => {
    expect(shouldReplaceMonthlyBackup([0], 1)).toBe(false);
    expect(shouldReplaceMonthlyBackup([1, 1], 3)).toBe(false);
  });
  test("equal or better copies replace (month-end rebuild)", () => {
    expect(shouldReplaceMonthlyBackup([0], 0)).toBe(true);
    expect(shouldReplaceMonthlyBackup([1, 2], 3)).toBe(true);
    expect(shouldReplaceMonthlyBackup([1, 2], 1)).toBe(true);
  });
  test("slim plan cache key carries the algorithm version", () => {
    expect(
      slimPlanCacheKey({
        originalBlobKey: "cards/1-original.jpg",
        displayBlobKey: "cards/1.jpg",
        cropQuadJson: null,
        photoEnhanced: false,
      }),
    ).toContain("slim-v2");
  });
});
