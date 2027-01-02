// 月備份（2026-12-26 使用者「把名片資料用匯出功能，每月月底最後
// 一日23時，備份下來。最多保留近三個月的備份，逾期刪除」）：
// 伺服器端產生與手動匯出相同格式的 zip（data.json version 4 +
// contacts.vcf + images/ 照片），可被現有匯入直接還原。本檔是
// 純函式（台北時區月底／補跑判斷、保留份數挑選、zip 寫入、vCard 與
// data.json 條目組裝），供 actions 的 createMonthlyBackup 使用
// 並可單元測試；讀照片／寫 blob／寫 DB 在 actions.ts。
//
// 與用戶端匯出的差異（格式相同、內容等價）：
// - 照片不做匯出時壓縮（伺服器端無 canvas），直接存 Space 裡的
//   原始 bytes；儲存時已是 ≤1600px JPEG，大小接近。不犧牲畫質
//   是瘦身的前提：不重新編碼任何照片。
// - 月備份瘦身（2026-12-28 使用者「先做串流分批匯入＋月備份
//   瘦身」，數百張月備份 230 MB）：伺服器端比照用戶端匯出的
//   planExportPhoto 做 warp 比對（planSlimMonthlyPhotos，
//   jpeg-js 解碼＋cardPhoto 共用像素數學）——原圖＋裁切範圍
//   （含強化旗標）能重建顯示圖時只存原圖，匯入時重建；比對
//   不過（手動旋轉／去歪／PNG／EXIF／無裁切範圍且構圖不同）
//   仍雙照片都存，還原與備份當下完全一致。彩色全圖平均
//   與最差局部區塊都須通過嚴格門檻；月備份是安全副本，
//   寧可多存一張顯示圖，也不冒還原構圖微差的風險。
// - 比對逾時改進（2026-12-28 使用者「請改進」：數百張 force
//   超過 120 秒呼叫上限）：每張比對是兩次全尺寸 JPEG 解碼＋
//   warp＋強化（約 0.3 秒），全量重跑必然逾時。改法三層：
//   (1) 比對結果快取在 cards.slim_plan_cache（鍵綁原圖／顯示
//   圖 blob key＋裁切範圍＋強化旗標，任一變更自動失效），
//   已驗證的名片不再重跑、連顯示圖 bytes 都不用讀；存檔帶
//   新照片時順手預先驗證寫入快取，新名片不累積未驗證量。
//   (2) 單次備份只在時間預算內驗證未快取的名片，逾預算的
//   先雙照片都存（備份仍完整正確、只是較大），並由背景
//   任務續跑 force 重建直到全部驗證完、瘦身完成。
//   (3) 比對本身加速：檔頭長寬比先行判斷（旋轉／PNG／EXIF
//   不解碼直接雙存）、warp 直接由原圖輸出 800px（省去原圖
//   box 縮小全掃描）、800px 比對明顯不過時不做全尺寸重試。
// - 縮圖快取納入月備份（thumbnailImageFile + images/*-thumb.*，
//   匯入還原為 thumb_blob_key）；手動匯出不含縮圖，匯入時由
//   顯示圖重新產生。
// - data.json／contacts.vcf deflate 壓縮（createBackupZip，
//   與手動匯出相同；照片 JPEG 仍 store）。執行環境無
//   CompressionStream 時自動退回 store，格式不變。

import {
  enhanceCardRgba,
  framingMetricsRgba,
  isFullFrameQuad,
  quadSideLengths,
  warpQuadRgba,
  type CardPoint,
  type RgbaImage,
} from "./cardPhoto";
import { decodeJpegPhoto, jpegExifOrientation } from "./enhanceExisting";
import { toStoredPhoneNumber } from "./normalize";
import { monthlyBackupBlobKeyStoredAt } from "./monthlyBackupKey";
import { validatePhotoBytes } from "./photoValidate";
import { buildVCardFromFields } from "./vcardCore";
import {
  FRAMING_BLOCK_THRESHOLD,
  FRAMING_MEAN_THRESHOLD,
  framingMetricsPass,
} from "./framingThresholds";

export const MONTHLY_BACKUP_KEEP = 3;
export const MONTHLY_BACKUP_TIME_ZONE = "Asia/Taipei";

// ---- Asia/Taipei calendar (month-end judgement) ----

export type TaipeiDateParts = { year: number; month: number; day: number };

export function taipeiDateParts(now: Date): TaipeiDateParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MONTHLY_BACKUP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day") };
}

export function monthKeyOf(parts: TaipeiDateParts): string {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}`;
}

// Last calendar day of the given month (28–31, leap years included).
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isMonthEndTaipei(now: Date): boolean {
  const parts = taipeiDateParts(now);
  return parts.day === lastDayOfMonth(parts.year, parts.month);
}

// Previous calendar month, dated on its last day (the period a
// catch-up run rebuilds, and the day its backup was due).
export function previousMonthParts(parts: TaipeiDateParts): TaipeiDateParts {
  const year = parts.month === 1 ? parts.year - 1 : parts.year;
  const month = parts.month === 1 ? 12 : parts.month - 1;
  return { year, month, day: lastDayOfMonth(year, month) };
}

/** Whether a period's recorded backup already is that period's
 * month-end snapshot (or a completed catch-up of it): created
 * on the period's last day in Taipei, or any time after it.
 * A backup forced earlier in the period (e.g. 12/28 for the
 * December period) does not satisfy it — the month-end run, or
 * the catch-up after a missed month-end, replaces it so the
 * retained copy holds the latest data. A catch-up created on
 * 1/1 satisfies December, so the next day's run does not
 * rebuild it again. This only governs the catch-up judgement:
 * the month-end day's own 23:00 run rebuilds unconditionally
 * (see decideMonthlyBackupSchedule), even over a backup made
 * earlier that same day. */
function taipeiHour(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: MONTHLY_BACKUP_TIME_ZONE,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  return Number(parts.find((part) => part.type === "hour")?.value ?? "0");
}

export function monthlyBackupPeriodSatisfied(
  period: TaipeiDateParts,
  createdAt: Date | null | undefined,
): boolean {
  if (!createdAt) return false;
  const created = taipeiDateParts(createdAt);
  const lastDay = lastDayOfMonth(period.year, period.month);
  if (created.year !== period.year) return created.year > period.year;
  if (created.month !== period.month) return created.month > period.month;
  if (created.day > lastDay) return true;
  if (created.day < lastDay) return false;
  // Month-end day: only a snapshot taken at or after the 23:00
  // scheduled window satisfies the period; an earlier manual run
  // (e.g. 13:41) still needs catch-up if the 23:00 run failed.
  return taipeiHour(createdAt) >= 23;
}

export type MonthlyBackupScheduleDecision =
  | { action: "create"; monthKey: string; caughtUp: boolean }
  | { action: "not-month-end"; monthKey: string; caughtUp: false };

/** Scheduled-run judgement (daily 23:00 Taipei, force=false;
 * 2026-12-29 user「加上補跑判斷」: if the month-end run never
 * happened, the period used to stay at whatever earlier forced
 * backup existed, forever).
 *
 * - Month-end day: always create/rebuild the current period
 *   (2027-01-01 user「改成月底23時一律重建」: on 2026-12-31 a
 *   backup manually rebuilt at 13:41 made the 23:00 run skip
 *   as already-created, so any card changes that evening would
 *   have missed the December snapshot). A backup already made
 *   earlier that day — or by an earlier run that evening — is
 *   replaced, never a reason to skip; the replacement path
 *   stores the new zip before swapping rows, so rebuilding is
 *   safe even when nothing changed.
 * - Any later day: if the previous period's backup is missing
 *   or was created before its month-end, catch up by creating
 *   that previous period now. This fires first on the 1st of
 *   the next month, and keeps firing on following days until
 *   it succeeds, so a missed 1st does not lose the period
 *   either; once created, monthlyBackupPeriodSatisfied stops
 *   repeats. The one exception is a previous period with no
 *   backup and no cards from that period (a Space first used
 *   this month): there is no month-end snapshot to catch up,
 *   so no previous-period backup is invented from current
 *   data. */
export function decideMonthlyBackupSchedule(args: {
  now: Date;
  previousBackupCreatedAt: Date | null | undefined;
  previousPeriodHasCards: boolean;
}): MonthlyBackupScheduleDecision {
  const parts = taipeiDateParts(args.now);
  const currentMonthKey = monthKeyOf(parts);
  if (parts.day === lastDayOfMonth(parts.year, parts.month)) {
    return { action: "create", monthKey: currentMonthKey, caughtUp: false };
  }
  const previous = previousMonthParts(parts);
  const previousMissing = !args.previousBackupCreatedAt;
  if (
    !monthlyBackupPeriodSatisfied(previous, args.previousBackupCreatedAt) &&
    !(previousMissing && !args.previousPeriodHasCards)
  ) {
    return {
      action: "create",
      monthKey: monthKeyOf(previous),
      caughtUp: true,
    };
  }
  return { action: "not-month-end", monthKey: currentMonthKey, caughtUp: false };
}

// Same filename shape as the manual export (名片快手備份-YYYYMMDD.zip,
// Taipei date), so a downloaded monthly backup is indistinguishable
// from a hand-exported one and imports the same way.
export function monthlyBackupFilename(parts: TaipeiDateParts): string {
  const stamp = `${parts.year}${String(parts.month).padStart(2, "0")}${String(parts.day).padStart(2, "0")}`;
  return `名片快手備份-${stamp}.zip`;
}

// 分卷（2026-12-28 code review 剩餘 P1：約 940 張撞 600MB
// 單檔匯入上限）：不縮原圖（不犧牲畫質）、不靠串流（串流只
// 省記憶體，突破不了匯入端單檔總量上限），改把一個月的備份
// 切成多個各自可獨立匯入還原的 zip 卷，每卷目標不超過
// BACKUP_VOLUME_TARGET_BYTES（遠低於 600MB 匯入上限，也把
// 打包時 entries＋zip 的記憶體峰值壓在約兩倍卷大小）。
// 保留政策改以「期」計：最近 3 個月份的全部卷保留。
export const BACKUP_VOLUME_TARGET_BYTES = 256 * 1024 * 1024;

/** Streaming volume planner for createMonthlyBackup: cards are
 * processed in batches and each volume is packed + stored as
 * soon as it fills, so peak memory stays near one volume
 * instead of the whole collection — the grouping rule therefore
 * lives here as incremental state, not as a precomputed plan
 * over every card's size (2027-01-02 code review 殘餘項：舊
 * planBackupVolumes 全量分組函式無正式呼叫端，與 actions
 * 內聯的串流分卷邏輯重複，改以本規劃器為唯一分卷規則）。
 * A single card larger than the target gets its own volume
 * (the import limit assert still guards the hard cap). */
// Per-entry import cap is 64 MiB (zipWriter BACKUP_MAX_ENTRY_BYTES):
// a volume's data.json / contacts.vcf must each stay under it, not
// just the volume total. Long notes/background/email fields made a
// text entry able to pass the 256 MB volume target yet fail packing
// (2027-01-02 review residual). Keep a safety margin for JSON
// framing/escaping growth between estimate and packed bytes.
export const BACKUP_TEXT_ENTRY_TARGET_BYTES = 60 * 1024 * 1024;

export class BackupVolumePlanner {
  private currentCount = 0;
  private currentBytes = 0;
  private currentJsonBytes = 0;
  private currentVcfBytes = 0;
  private flushedVolumes = 0;

  constructor(
    private readonly targetBytes: number = BACKUP_VOLUME_TARGET_BYTES,
    private readonly textEntryTargetBytes: number = BACKUP_TEXT_ENTRY_TARGET_BYTES,
  ) {}

  /** Register the next card's payload size (photo entries +
   * text estimate, with the data.json / contacts.vcf shares
   * tracked separately). Returns true when the caller must
   * flush (pack + store) the current volume BEFORE adding
   * this card: the current volume is non-empty and this card
   * would push the volume, or either text entry, past its
   * target. The card is counted into the new volume either
   * way; a single card whose text alone passes the entry cap
   * cannot be split further and packing reports it. */
  beginCard(cardBytes: number, jsonBytes = 0, vcfBytes = 0): boolean {
    const flushFirst =
      this.currentCount > 0 &&
      (this.currentBytes + cardBytes > this.targetBytes ||
        this.currentJsonBytes + jsonBytes > this.textEntryTargetBytes ||
        this.currentVcfBytes + vcfBytes > this.textEntryTargetBytes);
    if (flushFirst) {
      this.flushedVolumes++;
      this.currentCount = 0;
      this.currentBytes = 0;
      this.currentJsonBytes = 0;
      this.currentVcfBytes = 0;
    }
    this.currentCount++;
    this.currentBytes += cardBytes;
    this.currentJsonBytes += jsonBytes;
    this.currentVcfBytes += vcfBytes;
    return flushFirst;
  }

  /** Whether a final flush is still owed after the last card:
   * cards remain in the current volume, or no volume was ever
   * flushed (empty collection still produces one empty volume,
   * so the backup exists and imports as zero cards). */
  needsFinalFlush(): boolean {
    return this.currentCount > 0 || this.flushedVolumes === 0;
  }
}

export function monthlyBackupVolumeFilename(
  parts: TaipeiDateParts,
  volumeIndex: number,
  volumeCount: number,
): string {
  const base = monthlyBackupFilename(parts).replace(/\.zip$/, "");
  return volumeCount <= 1
    ? `${base}.zip`
    : `${base}-第${volumeIndex}卷-共${volumeCount}卷.zip`;
}

/** Retention by month: keep every volume of the newest
 * `keepMonths` monthKeys (ranked by each month's newest row),
 * return the rest for blob + row deletion. */
export function selectBackupVolumesToDelete<
  T extends { id: number; monthKey: string; createdAt: Date },
>(rows: T[], keepMonths: number = MONTHLY_BACKUP_KEEP): T[] {
  const newestByMonth = new Map<string, number>();
  for (const row of rows) {
    const at = row.createdAt.getTime();
    if (at > (newestByMonth.get(row.monthKey) ?? -Infinity)) {
      newestByMonth.set(row.monthKey, at);
    }
  }
  const keep = new Set(
    [...newestByMonth.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]) || b[1] - a[1])
      .slice(0, keepMonths)
      .map(([monthKey]) => monthKey),
  );
  return rows.filter((row) => !keep.has(row.monthKey));
}

// （2027-01-02 code review 殘餘項刪除：舊 selectBackupsToDelete
// 以「份數」保留已被上方 selectBackupVolumesToDelete 的
// 「期數」保留取代；nextMonthlyBackupId 明確指定 id 的寫法
// 已不用，卷列 insert 以 returning() 取回資料庫指派的 id。）

// Monthly-backup zip blobs no row references any more (e.g. left
// behind by a create that failed after the zip was stored).
// Only keys in this action's own backups/monthly-*.zip shape are
// ever returned, so cleanup can never touch card photos.
export function selectOrphanBackupBlobKeys(
  storedKeys: string[],
  referencedKeys: string[],
  now: number = Date.now(),
): string[] {
  const referenced = new Set(referencedKeys);
  return storedKeys.filter((key) => {
    // Key 格式判定共用 monthlyBackupKey.ts（建立／下載／清理
    // 同一份格式，見該檔 2026-12-27 回歸說明）。
    const storedAt = monthlyBackupBlobKeyStoredAt(key);
    if (storedAt === null || referenced.has(key)) return false;
    // Never clean up a recent zip (2026-12-27 code review P1):
    // a concurrent create may have stored its zip but not yet
    // registered the row, and deleting it here would leave that
    // row pointing at a missing file. An hour-old unreferenced
    // zip is a genuine orphan from a failed create; a future
    // timestamp (clock skew) is also left alone.
    return now - storedAt >= 60 * 60 * 1000;
  });
}

// Run an async job over items with a few in flight at once,
// results in input order (photo reads during backup packing).
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await fn(item, index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

// ---- ZIP writer: shared core in zipWriter.ts (client manual
// export uses the same writer via buildZipParts) ----
export {
  assertBackupWithinImportLimits,
  crc32,
  createBackupZip,
  createStoredZip,
  BACKUP_MAX_CARDS,
  BACKUP_MAX_ENTRIES,
  BACKUP_MAX_ENTRY_BYTES,
  BACKUP_MAX_TOTAL_BYTES,
  type ZipEntryInput,
} from "./zipWriter";
import { BACKUP_MAX_CARDS } from "./zipWriter";

export function assertMonthlyBackupCardCount(cardCount: number): void {
  if (cardCount > BACKUP_MAX_CARDS) {
    throw new Error(
      `名片 ${cardCount} 張，超過備份匯入上限 ${BACKUP_MAX_CARDS} 張，無法建立可還原的月備份。`,
    );
  }
}

/** Whether a newly packed period may replace the stored one.
 * A transient blob failure must not replace a more complete
 * backup with a less complete one (2027-01-02 review H2).
 * With no existing period, even an incomplete first backup is
 * kept; with one, the new copy must miss no more photos.
 * Kept for count-only callers/tests; the action uses the
 * identity-aware check below. */
export function shouldReplaceMonthlyBackup(
  existingPhotosMissing: readonly number[],
  newPhotosMissing: number,
): boolean {
  if (existingPhotosMissing.length === 0) return true;
  const existingMissing = existingPhotosMissing.reduce(
    (sum, count) => sum + Math.max(0, count),
    0,
  );
  return newPhotosMissing <= existingMissing;
}

/** Identity-aware H2 check (residual: equal counts missing
 * DIFFERENT photos still replaced, losing the old backup's
 * unique photos). Missing photos are identified per card +
 * kind + blob key (`missingPhotos` on each volume row). The
 * new period may replace only when every photo it misses was
 * already missing from the stored period — no newly-missing
 * photo, whatever the counts.
 *
 * Legacy rows (pre-0007, or rows whose identity was never
 * recorded / no longer parses: `existingIdentityKnown=false`)
 * recorded only a count, in a different caliber (files,
 * thumbnails included) from today's card count. Comparing
 * the two calibers let an incomplete new period replace a
 * legacy one while missing different photos — losing the
 * old copy's unique photos (2027-01-03 evaluation). So an
 * incomplete new period NEVER replaces an identity-unknown
 * stored period on count alone: only a complete new period
 * replaces it, or an explicit replaceIncomplete request
 * from the user (createMonthlyBackup arg, never set by the
 * schedule/continuation). The kept-existing retry still
 * runs, so a transient read failure unfreezes as soon as a
 * rebuild reads every photo. Thumbnail identities never
 * block: the thumbnail is a derived cache regenerated from
 * the display photo on import. */
export function shouldReplaceMonthlyBackupByIdentity(args: {
  existingMissing: readonly string[];
  existingMissingCount: number;
  existingIdentityKnown?: boolean;
  hasExisting: boolean;
  newMissing: readonly string[];
}): boolean {
  if (!args.hasExisting) return true;
  const blocking = (list: readonly string[]) =>
    list.filter((key) => !key.includes(":thumbnail:"));
  const newBlocking = blocking(args.newMissing);
  if (newBlocking.length === 0) return true;
  const known =
    args.existingIdentityKnown ??
    (args.existingMissing.length > 0 || args.existingMissingCount === 0);
  if (!known) return false;
  const existing = new Set(blocking(args.existingMissing));
  return newBlocking.every((key) => existing.has(key));
}

/** Distinct cards missing an original/display photo — the
 * photosMissing caliber (cards, not files; thumbnails
 * excluded as derived cache). */
export function countMissingPhotoCards(
  missing: readonly string[],
): number {
  const cards = new Set<string>();
  for (const key of missing) {
    if (key.includes(":thumbnail:")) continue;
    cards.add(key.split(":")[0] ?? key);
  }
  return cards.size;
}

/** Parse a volume row's stored missing-photo identity list;
 * corrupt/legacy values read as empty — pair with
 * isMissingPhotosRecordValid so corrupt reads as identity
 * UNKNOWN, not as "recorded, none missing". */
export function parseMissingPhotos(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === "string" && item !== "",
    );
  } catch {
    return [];
  }
}

/** Whether a stored missing-photo identity list is intact:
 * a JSON array of non-empty strings. Migration 0008 marked
 * rows known by `missing_photos <> '[]'` alone, so a corrupt
 * JSON value was marked known=1 and then parsed as an empty
 * set — every incomplete rebuild was blocked forever
 * (2027-01-03 evaluation). Migration 0009 repairs the flag;
 * this check is the runtime guard for any later corruption. */
export function isMissingPhotosRecordValid(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return (
      Array.isArray(parsed) &&
      parsed.every((item) => typeof item === "string" && item !== "")
    );
  } catch {
    return false;
  }
}

// ---- Monthly-backup slimming: drop a derivable display photo ----

// The monthly backup is the safety copy, so a display photo is
// dropped only when the rebuild is near-identical in colour
// overall AND in every local block (2027-01-02 review H1: a
// whole-image grayscale mean can hide a small logo/number or
// colour-only difference). Anything else keeps both photos.
export const MONTHLY_SLIM_FRAMING_THRESHOLD = FRAMING_MEAN_THRESHOLD;
export const MONTHLY_SLIM_BLOCK_THRESHOLD = FRAMING_BLOCK_THRESHOLD;
export const SLIM_PLAN_ALGORITHM_VERSION = 2;

function slimMetricsPass(
  metrics: ReturnType<typeof framingMetricsRgba>,
): boolean {
  return framingMetricsPass(metrics);
}

// Per-run verification budget (2026-12-28 timeout fix): one
// uncached verification costs ~0.3s of CPU (two full JPEG
// decodes + warp + enhance), so verifying a whole collection
// inside one action call blows the 120s limit once it passes
// a few hundred cards. createMonthlyBackup verifies uncached
// cards only until this budget (from handler start) runs out;
// the rest keep both photos this run — the backup stays exact,
// just larger — and a background continuation rebuilds until
// every card is verified and cached. Reading ~300 originals,
// packing and storing the zip measured well inside the
// remaining headroom; the budget is deliberately conservative
// so a slow blob store cannot push the call over the limit.
export const MONTHLY_SLIM_VERIFY_BUDGET_MS = 35_000;

// Budget for primeSlimPlanCache, the verify-only continuation
// step: it packs no zip and stores no backup, so it can spend
// most of the call verifying (reads + CPU) and still finish
// well inside the limit. Rebuilding the whole zip on every
// continuation round would re-read and re-pack ~200 MB just to
// verify the next batch — priming first, then one final
// create, is several times less work.
export const MONTHLY_SLIM_PRIME_BUDGET_MS = 70_000;

export type MonthlyPhotoPlan =
  | {
      kind: "original-only";
      displayIsOriginal: boolean;
      photoEnhanced: boolean;
    }
  | { kind: "both" };

function samePhotoBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

// Aspect the warp of `quad` (normalised against a width×height
// original) produces: mean top/bottom side over mean left/right
// side, in original pixels — the same output shape warpQuadRgba
// computes. Null for a degenerate quad.
function quadAspect(
  quad: CardPoint[],
  width: number,
  height: number,
): number | null {
  const sides = quadSideLengths(
    quad.map((p) => ({ x: p.x * width, y: p.y * height })),
  );
  const outWidth = ((sides[0] ?? 0) + (sides[2] ?? 0)) / 2;
  const outHeight = ((sides[1] ?? 0) + (sides[3] ?? 0)) / 2;
  if (outWidth < 40 || outHeight < 40) return null;
  return outWidth / outHeight;
}

/** Decide whether the display photo can be omitted from the
 * monthly backup because import rebuilds it from the original
 * + cropQuad (plus enhancement when the flag says the display
 * had it) — the server mirror of the client export's
 * planExportPhoto, minus crop re-detection (no detector
 * server-side; a missing quad keeps both unless the display
 * already is the original's framing). PNG / EXIF / undecodable
 * photos always keep both. No photo is ever re-encoded: the
 * stored original bytes go into the zip untouched either way.
 *
 * Speed (2026-12-28): header aspect checks run before any
 * decode — a display whose aspect matches neither the quad
 * warp nor the original framing (quarter-turned, deskewed,
 * differently cropped) keeps both without decoding either
 * photo, and PNG/EXIF (which decodeJpegPhoto refuses) likewise.
 * The warp verification outputs 800px directly from the full
 * original instead of box-resizing the original first, and the
 * full-resolution retry runs only for borderline diffs: a
 * clearly different framing cannot pass at full resolution
 * either, so retrying it only burned the time budget. */
export function planSlimMonthlyPhotos(args: {
  originalBytes: Uint8Array;
  displayBytes: Uint8Array;
  cropQuad: CardPoint[] | null;
  photoEnhanced: boolean;
}): MonthlyPhotoPlan {
  const { originalBytes, displayBytes, cropQuad, photoEnhanced } = args;
  if (samePhotoBytes(originalBytes, displayBytes)) {
    // The display file IS the original file's bytes (possibly
    // the enhanced display stored as its own original): keep
    // the flag exactly as stored.
    return { kind: "original-only", displayIsOriginal: true, photoEnhanced };
  }
  // Header pre-checks: exactly the cases decodeJpegPhoto would
  // refuse (PNG, EXIF orientation, structurally invalid), plus
  // aspect impossibility, all keep both — no decode needed.
  const originalType = validatePhotoBytes(originalBytes);
  const displayType = validatePhotoBytes(displayBytes);
  if (
    !originalType ||
    !displayType ||
    originalType.ext !== "jpg" ||
    displayType.ext !== "jpg" ||
    jpegExifOrientation(originalBytes) !== 1 ||
    jpegExifOrientation(displayBytes) !== 1
  ) {
    return { kind: "both" };
  }
  const displayAspect = displayType.width / displayType.height;
  const originalAspect = originalType.width / originalType.height;
  const warpAspect =
    cropQuad && !isFullFrameQuad(cropQuad)
      ? quadAspect(cropQuad, originalType.width, originalType.height)
      : null;
  // framingMetricsRgba's aspect tolerance; outside it the
  // metrics are null (different framing by shape alone).
  const aspectClose = (aspect: number | null): boolean =>
    aspect !== null && Math.abs(aspect - displayAspect) <= 0.03;
  if (!aspectClose(warpAspect) && !aspectClose(originalAspect)) {
    return { kind: "both" };
  }
  let original: RgbaImage;
  let display: RgbaImage;
  try {
    original = decodeJpegPhoto(originalBytes);
    display = decodeJpegPhoto(displayBytes);
  } catch {
    return { kind: "both" };
  }
  const rebuild = (quad: CardPoint[], maxEdge: number): RgbaImage | null => {
    const warped = warpQuadRgba(
      original.data,
      original.width,
      original.height,
      quad.map((p) => ({ x: p.x * original.width, y: p.y * original.height })),
      maxEdge,
    );
    if (!warped) return null;
    if (!photoEnhanced) return warped;
    return {
      data: enhanceCardRgba(warped.data, warped.width, warped.height),
      width: warped.width,
      height: warped.height,
    };
  };
  const reproduces = (quad: CardPoint[]): boolean => {
    // Verify at 800px first (the quad is normalised, so import
    // rebuilds at full resolution); the 800px warp aliases
    // text-heavy cards past the threshold even when the framing
    // is identical, so a borderline diff retries at full
    // resolution before keeping both photos — same two-step as
    // the client, except a diff far past the threshold (a
    // genuinely different crop/tone) skips the retry it cannot
    // pass.
    const warpedSmall = rebuild(quad, 800);
    const metricsSmall = warpedSmall
      ? framingMetricsRgba(warpedSmall, display)
      : null;
    if (slimMetricsPass(metricsSmall)) return true;
    if (
      metricsSmall === null ||
      (metricsSmall.mean > MONTHLY_SLIM_FRAMING_THRESHOLD * 3 &&
        metricsSmall.blockMax > MONTHLY_SLIM_BLOCK_THRESHOLD * 3)
    ) {
      return false;
    }
    const warpedFull = rebuild(quad, 1600);
    return (
      warpedFull !== null &&
      slimMetricsPass(framingMetricsRgba(warpedFull, display))
    );
  };
  if (cropQuad && aspectClose(warpAspect) && reproduces(cropQuad)) {
    return { kind: "original-only", displayIsOriginal: false, photoEnhanced };
  }
  // Display already shows the original's framing (restored
  // original, full-frame crop, or no crop): import shows the
  // original itself, which is never enhanced — clear the flag
  // so it does not claim otherwise (client export parity).
  if (
    aspectClose(originalAspect) &&
    slimMetricsPass(framingMetricsRgba(original, display))
  ) {
    return {
      kind: "original-only",
      displayIsOriginal: true,
      photoEnhanced: false,
    };
  }
  return { kind: "both" };
}

// ---- Slim-plan cache (cards.slim_plan_cache) ----

/** Cache key pinning the exact inputs a slim plan was verified
 * for. Blob keys carry a timestamp+random stamp per write, so
 * any photo replacement changes the key; the cropQuad JSON and
 * enhancement flag are the other two inputs. A stored plan is
 * honoured only when its key equals the current inputs' key.
 * The algorithm version is part of the key: tightening the
 * verification automatically invalidates plans approved by an
 * older, weaker comparison instead of trusting them forever. */
export function slimPlanCacheKey(args: {
  originalBlobKey: string;
  displayBlobKey: string;
  cropQuadJson: string | null;
  photoEnhanced: boolean;
}): string {
  return [
    `slim-v${SLIM_PLAN_ALGORITHM_VERSION}`,
    args.originalBlobKey,
    args.displayBlobKey,
    args.cropQuadJson ?? "",
    args.photoEnhanced ? "1" : "0",
  ].join("|");
}

export function serializeSlimPlanCache(
  key: string,
  plan: MonthlyPhotoPlan,
): string {
  return JSON.stringify(
    plan.kind === "both"
      ? { k: key, kind: "both" }
      : {
          k: key,
          kind: "original-only",
          displayIsOriginal: plan.displayIsOriginal,
          photoEnhanced: plan.photoEnhanced,
        },
  );
}

/** The cached plan for exactly these inputs, or null when the
 * card was never verified for them (empty/corrupt cache, or a
 * photo/quad/flag change since verification). */
export function parseSlimPlanCache(
  stored: string,
  key: string,
): MonthlyPhotoPlan | null {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as {
      k?: unknown;
      kind?: unknown;
      displayIsOriginal?: unknown;
      photoEnhanced?: unknown;
    };
    if (parsed.k !== key) return null;
    if (parsed.kind === "both") return { kind: "both" };
    if (
      parsed.kind === "original-only" &&
      typeof parsed.displayIsOriginal === "boolean" &&
      typeof parsed.photoEnhanced === "boolean"
    ) {
      return {
        kind: "original-only",
        displayIsOriginal: parsed.displayIsOriginal,
        photoEnhanced: parsed.photoEnhanced,
      };
    }
    return null;
  } catch {
    return null;
  }
}

// ---- Backup entry + contacts.vcf (same shape as client export) ----

// Structural subset of the derived card fields (deriveCardFields
// output) the backup entry and vCard read. Kept structural so this
// module stays importable from unit tests without the SDK.
export type BackupCardFields = {
  name: string;
  surname: string;
  givenName: string;
  middleName: string;
  namePrefix: string;
  nameSuffix: string;
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
  company: string;
  department: string;
  title: string;
  companyEn: string;
  departmentEn: string;
  titleEn: string;
  taxId: string;
  poBox: string;
  extendedAddress: string;
  streetAddress: string;
  district: string;
  city: string;
  postalCode: string;
  country: string;
  phones: { type: string; value: string; ext: string }[];
  faxes: { type: string; value: string; ext: string }[];
  emails: { type: string; value: string }[];
  urls: { type: string; value: string }[];
  notes: string;
  category: string;
  background: string;
  emailSubject: string;
  emailBody: string;
};

export type BackupEntryExtras = {
  backgroundSources: { title: string; url: string }[];
  createdAt: string;
  updatedAt: string;
  originalImageFile: string | null;
  displayImageFile: string | null;
  // List thumbnail cache file (monthly server backup only,
  // 2026-12-26 user「伺服器備份納入備份，但不用放入匯出資料
  // 中」): restored on import as thumb_blob_key. The manual
  // export entry (client backupPackage) never carries this key.
  thumbnailImageFile: string | null;
  cropQuad: { x: number; y: number }[] | null;
  displayIsOriginal: boolean;
  // Display photo already enhanced after cropping; import rebuilds
  // (original + cropQuad, no display file) enhance only when true,
  // so pre-enhancement cards restore byte-identical framing/tone.
  photoEnhanced: boolean;
};

// One data.json card entry, identical keys to the client export
// (client/src/backupPackage.ts buildBackupPackage).
export function buildBackupEntry(
  card: BackupCardFields,
  extras: BackupEntryExtras,
) {
  return {
    fn: card.name,
    lastName: card.surname,
    firstName: card.givenName,
    middleName: card.middleName,
    prefix: card.namePrefix,
    suffix: card.nameSuffix,
    nameEn: card.nameEn,
    surnameEn: card.surnameEn,
    givenNameEn: card.givenNameEn,
    orgName: card.company,
    orgUnit: card.department,
    title: card.title,
    companyEn: card.companyEn,
    departmentEn: card.departmentEn,
    titleEn: card.titleEn,
    taxId: card.taxId,
    poBox: card.poBox,
    extendedAddress: card.extendedAddress,
    streetAddress: card.streetAddress,
    locality: card.district,
    region: card.city,
    postalCode: card.postalCode,
    country: card.country,
    // Backup data.json carries the +886 storage form.
    phones: card.phones.map((p) => ({
      ...p,
      value: toStoredPhoneNumber(p.value),
    })),
    faxes: card.faxes.map((p) => ({
      ...p,
      value: toStoredPhoneNumber(p.value),
    })),
    emails: card.emails,
    urls: card.urls,
    note: card.notes,
    categories: card.category,
    background: card.background,
    backgroundSources: extras.backgroundSources,
    emailSubject: card.emailSubject,
    emailBody: card.emailBody,
    createdAt: extras.createdAt,
    updatedAt: extras.updatedAt,
    originalImageFile: extras.originalImageFile,
    displayImageFile: extras.displayImageFile,
    thumbnailImageFile: extras.thumbnailImageFile,
    cropQuad: extras.cropQuad,
    displayIsOriginal: extras.displayIsOriginal,
    photoEnhanced: extras.photoEnhanced,
  };
}

// contacts.vcf entry: shared writer in vcardCore.ts (client
// manual export/QR use the same code — no second copy to drift).
export function buildBackupVCard(
  f: BackupCardFields,
  revIso?: string | null,
): string {
  return buildVCardFromFields(f, revIso);
}
