import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Data model follows vCard 3.0 (RFC 2426), mirroring the original
// business-card-express: FN = name, N = surname/givenName/middleName/
// namePrefix/nameSuffix, ORG = company/department (orgName/orgUnit),
// ADR = poBox/extendedAddress/streetAddress/district(locality)/
// city(region)/postalCode/country — with the 2026-12-26 address rule
// that streetAddress carries house number + floor/room and
// extendedAddress only the building/hall/park name (empty for a
// plain floor), TEL/FAX/EMAIL/URL as typed arrays
// (phones/faxes/emails/urls, JSON), NOTE = notes, CATEGORIES = category.
// mobile/phone/fax/email/website/address are derived convenience copies
// kept in sync server-side for list display, search and dedupe.
export const cards = sqliteTable("cards", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().default(""),
  surname: text("surname").notNull().default(""),
  givenName: text("given_name").notNull().default(""),
  middleName: text("middle_name").notNull().default(""),
  namePrefix: text("name_prefix").notNull().default(""),
  nameSuffix: text("name_suffix").notNull().default(""),
  nameEn: text("name_en").notNull().default(""),
  // English name split into surname/given name (2026-12-26 user
  // report「英文姓名沒有拆出姓和名」). nameEn stays as the composed
  // display/search form (given + surname) kept in sync server-side,
  // so old backups and readers that only know nameEn still work.
  surnameEn: text("surname_en").notNull().default(""),
  givenNameEn: text("given_name_en").notNull().default(""),
  company: text("company").notNull().default(""),
  department: text("department").notNull().default(""),
  title: text("title").notNull().default(""),
  // Promoted from notes 2026-12-26 (user「請進行前三項」after a notes
  // audit: 公司英文名稱、統一編號、英文職稱多張，plus
  // 英文部門 alongside): companyEn = 公司英文名稱， taxId =
  // 統一編號， titleEn = 英文職稱， departmentEn = 英文部門. No
  // standard vCard 3.0 property exists, so .vcf/QR export carries
  // them as X-COMPANY-ENGLISH-NAME / X-TAX-ID / X-TITLE-ENGLISH /
  // X-DEPARTMENT-ENGLISH and import restores them; labelled notes
  // lines in old backups still migrate into these fields.
  companyEn: text("company_en").notNull().default(""),
  departmentEn: text("department_en").notNull().default(""),
  titleEn: text("title_en").notNull().default(""),
  taxId: text("tax_id").notNull().default(""),
  mobile: text("mobile").notNull().default(""),
  phone: text("phone").notNull().default(""),
  fax: text("fax").notNull().default(""),
  email: text("email").notNull().default(""),
  website: text("website").notNull().default(""),
  phones: text("phones").notNull().default("[]"),
  faxes: text("faxes").notNull().default("[]"),
  emails: text("emails").notNull().default("[]"),
  urls: text("urls").notNull().default("[]"),
  address: text("address").notNull().default(""),
  poBox: text("po_box").notNull().default(""),
  extendedAddress: text("extended_address").notNull().default(""),
  streetAddress: text("street_address").notNull().default(""),
  postalCode: text("postal_code").notNull().default(""),
  city: text("city").notNull().default(""),
  district: text("district").notNull().default(""),
  country: text("country").notNull().default(""),
  // 標籤（同一組、可複選，2026-12-31）：以「、」串接
  // 存於本欄（見 tags.ts），既有單一值即單一標籤。
  category: text("category").notNull().default(""),
  notes: text("notes").notNull().default(""),
  background: text("background").notNull().default(""),
  backgroundSources: text("background_sources").notNull().default("[]"),
  // Deep background-research lifecycle (2026-12-26 user「等很久？
  // 沒看到結果」: the pending state lived only in page memory, so a
  // task that never wrote back left no trace — reopening the card
  // showed the old 查無 text with no status, and the fixed per-card
  // spawn dedupeKey could swallow the retry). "" = idle/done,
  // "searching" = inline quick search running (marked at query
  // start so a page rebuild resumes tracking it, and so the same
  // card dedupes while different cards query concurrently),
  // "pending" = deep task spawned at backgroundResearchStartedAt,
  // "failed" = spawn itself failed, "kept" = the query completed
  // but found no person data, so the existing substantive
  // background was kept instead of overwritten (2026-12-26
  // 兩張名片 re-queries both read as 錯誤： this outcome was
  // stored as "failed", indistinguishable from a real failure).
  // An in-flight status older than its window (searching
  // 10 min, pending 60 min — a burst of deep tasks queues
  // behind each other, 2026-12-27 batch of 15) is swept to
  // "failed" by the actions instead of saying pending forever,
  // and may respawn. backgroundResearchStartedAt is the
  // last-attempt marker and is kept after the attempt settles
  // (only the status clears): re-triggering while "pending"
  // supersedes the old attempt with a strictly newer start
  // (2026-12-27 user「pending 中重新觸發應取代舊 attempt」), and
  // the retained marker is what lets saveBackgroundResearch
  // ignore the old task's late write-back even after the newer
  // attempt already stored its result. Windows and the
  // superseded check live in researchLifecycle.ts.
  backgroundResearchStatus: text("background_research_status")
    .notNull()
    .default(""),
  backgroundResearchStartedAt: integer("background_research_started_at", {
    mode: "timestamp_ms",
  }),
  emailSubject: text("email_subject").notNull().default(""),
  emailBody: text("email_body").notNull().default(""),
  imageBlobKey: text("image_blob_key"),
  // Pre-crop original photo, kept so 還原原圖 still works after the
  // card is saved and reopened (null for cards saved before this
  // column existed, or whose photo was never cropped/corrected).
  originalImageBlobKey: text("original_image_blob_key"),
  // Last applied crop corners as JSON [{x,y}×4], normalized 0–1
  // against the original photo, so 調整裁切 reopens on the saved
  // range instead of starting over. Null for cards saved before
  // this column existed (editor falls back to detection/default).
  cropQuad: text("crop_quad"),
  // 1 when the display photo already went through the card-photo
  // enhancement (white balance / percentile contrast / unsharp,
  // 2026-12-26) after cropping. The original photo is never
  // enhanced. The flag stops re-recognition enhancing twice, tells
  // backup export which variant (plain warp vs warp+enhance) must
  // reproduce the display before the cropped copy can be dropped,
  // and tells import rebuilds whether to enhance. Cards saved
  // before enhancement existed default to 0 until re-cropped,
  // re-recognized, or batch-enhanced by enhanceExistingCardPhotos
  // (2026-12-26 user「可以套用在現有名片嗎？」).
  photoEnhanced: integer("photo_enhanced").notNull().default(0),
  // 列表縮圖快取 (2026-12-26 user「增加縮圖快取，伺服器備份納入
  // 備份，但不用放入匯出資料中」): server-generated ≤192px JPEG
  // of the display photo, regenerated whenever the display photo
  // changes (save/crop/import/batch enhance), deleted with the
  // photo/card, backfilled by backfillCardThumbnails. Null =
  // no thumbnail (pre-cache card, PNG/EXIF display the server
  // cannot thumbnail); the list falls back to the display photo.
  // Monthly server backups carry the thumbnail file so a restore
  // brings the cache back; manual export never includes it.
  thumbBlobKey: text("thumb_blob_key"),
  // 照片延後匯入 (2026-12-28 user「照片延後：先匯資料、照片
  // 背景補」): 1 = the text phase of a deferred import landed
  // this card and the backup still holds a display/original
  // photo the card lacks, so the list/detail show a「照片補齊
  // 中」placeholder instead of the photoless initial tile, and
  // re-importing the same file knows to fill it. Cleared when
  // the photo phase fills what was expected (or the photo turns
  // out definitively unusable — oversized/unsupported — which
  // the import report already names), and when the user removes
  // the photo by hand. An interrupted photo phase leaves it set:
  // that is the resume marker.
  photoPending: integer("photo_pending").notNull().default(0),
  // Optimistic-concurrency version (2026-12-27 code review
  // 「依優先序分批修復」P1: saveCard 整卡覆寫無版本，編輯期間
  // 背景查詢／草稿／另一裝置的更新可能被舊 snapshot 覆蓋).
  // Bumped on every fields/photo/background/email write (not on
  // research lifecycle stamps); saveCard checks the client's
  // expectedVersion conditionally and rejects a stale save
  // instead of overwriting. saveRequestId is the client-generated
  // idempotency key for a new-card save (scan queue / manual
  // draft): a retry after a lost response returns the card the
  // first attempt created instead of inserting a duplicate.
  // Unique (migration 0016); null for cards created before it or
  // by import/agent paths that send no key.
  version: integer("version").notNull().default(1),
  saveRequestId: text("save_request_id"),
  // Monthly-backup slimming verification cache (2026-12-28
  // user「請改進」: createMonthlyBackup force on 302 cards timed
  // out at the 120s action limit because every card re-ran the
  // warp verification — two full JPEG decodes + warp + enhance
  // per card). JSON {k, kind, displayIsOriginal, photoEnhanced}
  // where k pins the exact inputs the plan was verified for
  // (original blob key + display blob key + cropQuad JSON +
  // photoEnhanced flag; blob keys carry a timestamp+random stamp
  // per write, so a changed photo/quad/flag never matches a
  // stale plan). "" = not verified yet. Derived cache only:
  // written without bumping version/updatedAt (like the research
  // lifecycle stamps), never exported, and a mismatch simply
  // re-verifies within the backup's time budget.
  slimPlanCache: text("slim_plan_cache").notNull().default(""),
  // 預先準備的本機搜尋索引 (2027-01-02 user「預先準備索引：
  // 存成欄位，異動時更新」, after load timing on 440 cards
  // showed server-side index assembly at 946 ms summed across
  // pages / 271 ms slowest page on every open): searchText is
  // the field text and backgroundText the background summary,
  // both lowercased with 臺→台, built by buildSearchTexts in
  // cardQuery.ts and written in the SAME update/insert as any
  // change to a searchable field (saveCard, import, batch
  // tags, background research write-backs), so opening the
  // wallet just reads the stored text instead of rebuilding
  // it per card. searchIndexVersion stamps which builder
  // version produced the stored text (0 = never built, e.g.
  // rows predating migration 0004); a stale version is
  // rebuilt and persisted on the next summary/search read
  // (ensureSearchIndex, conditional on the row version so a
  // concurrent edit's fresher index is never overwritten),
  // which is also how a future builder change rolls out.
  // Derived cache only, like slimPlanCache: backfill writes
  // do not bump version/updatedAt, and the columns are never
  // exported or backed up (import rebuilds them).
  searchText: text("search_text").notNull().default(""),
  backgroundText: text("background_text").notNull().default(""),
  searchIndexVersion: integer("search_index_version").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // 與 baseline migration 的 unique index 同名同欄
  // （2027-01-02 code review 小項：schema 未宣告 unique，
  // 模型與資料庫不一致，未來產生 migration 時會誤判）：
  // saveRequestId 冪等鍵唯一，null 不受限。
  uniqueIndex("cards_save_request_id_unique").on(table.saveRequestId),
  // DESC 與 migration 0005 一致（2027-01-02 第二次殘餘
  // 審查：schema 宣告 ASC 與實際索引漂移，未來產
  // migration 會誤判）。
  index("cards_created_at_id_idx").on(
    sql`${table.createdAt} desc`,
    sql`${table.id} desc`,
  ),
  index("cards_bg_research_status_idx").on(table.backgroundResearchStatus),
  index("cards_category_idx").on(table.category),
  index("cards_search_index_version_idx").on(table.searchIndexVersion),
]);

// Monthly backups (user 2026-12-26「把名片資料用匯出功能，每月月底
// 最後一日23時，備份下來。最多保留近三個月的備份，逾期刪除」):
// one row per volume (month_key "YYYY-MM" in Asia/Taipei +
// volume_index/volume_count, unique together so the month-end
// run is idempotent; 2026-12-28 分卷：約 940 張撞 600MB 單檔
// 匯入上限，一期備份切成多卷各自可獨立匯入還原的 zip，不縮
// 原圖), the zip itself in blob storage under blob_key, plus
// the per-volume card count / byte size / missing-photo count
// shown in 設定. Only the newest three months (all volumes and
// their blobs) are kept; createMonthlyBackup deletes the rest.
export const monthlyBackups = sqliteTable("monthly_backups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  monthKey: text("month_key").notNull(),
  volumeIndex: integer("volume_index").notNull().default(1),
  volumeCount: integer("volume_count").notNull().default(1),
  blobKey: text("blob_key").notNull(),
  fileName: text("file_name").notNull(),
  cardCount: integer("card_count").notNull().default(0),
  sizeBytes: integer("size_bytes").notNull().default(0),
  photosMissing: integer("photos_missing").notNull().default(0),
  // Missing-photo identities for this volume, JSON array of
  // "cardId:kind:blobKey" (2027-01-02 review residual H2:
  // comparing counts alone let an equal-count rebuild missing
  // different photos replace the stored period). Every missing
  // file is identified (original/display; thumbnails are
  // derived cache and never block replacement).
  // missingPhotosKnown distinguishes "recorded, none
  // missing" from legacy rows whose identity was never
  // recorded (migration 0008 backfills known=1 where
  // photos_missing=0, i.e. provably complete; migration
  // 0009 resets known=0 where the stored identity JSON is
  // corrupt, which 0008 had marked known by non-'[]' alone).
  // See monthlyBackup.ts shouldReplaceMonthlyBackupByIdentity.
  missingPhotos: text("missing_photos").notNull().default("[]"),
  missingPhotosKnown: integer("missing_photos_known")
    .notNull()
    .default(0),
  // SHA-256 (hex) of the stored zip, recorded at create time so
  // the client can verify the assembled download is exactly the
  // recorded snapshot (2026-12-27 code review P1: chunked
  // download only checked total size, chunks could in principle
  // come from a replaced zip). "" for backups made before
  // migration 0016 — those verify by pinned blob key + size.
  sha256: text("sha256").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // 與 migration 0003 的表級 UNIQUE (month_key,
  // volume_index) 約束一致：同一期同一卷只有一列，月底
  // 重跑／補跑以取代而非新增處理。宣告為 unique 約束
  // 而非 uniqueIndex——實際資料庫只有約束的 autoindex，
  // migration 0005 另建的同欄 named unique index 是重複
  // 索引，migration 0008 已刪除（2027-01-02 第二次殘餘
  // 審查 schema 索引漂移）。
  unique().on(table.monthKey, table.volumeIndex),
]);

// Server-side navigation state (2026-12-26): where the user left
// the app (view/card/tab/order/scroll + when), so returning after
// a long background research restores that page instead of the
// card list. Client storage proved not to survive the phone
// recreating the webview (diagnostic log: boot restore-read
// local=[missing] session=[missing]), and the URL hash proved to
// be stripped by the host on reload (hash=[missing] after a
// probe reload), so the server copy is the reliable channel;
// hash/storage remain instant-paint fallbacks. Singleton row
// (id = 1), navigation only, never card fields.
export const navState = sqliteTable("nav_state", {
  id: integer("id").primaryKey(),
  view: text("view").notNull().default("list"),
  cardId: integer("card_id"),
  detailTab: text("detail_tab").notNull().default("info"),
  detailOrderSource: text("detail_order_source"),
  scrollY: integer("scroll_y").notNull().default(0),
  // 診斷紀錄開關 (2026-12-26 user「診斷紀錄預設關閉，設定頁開關
  // 開啟後才開始記錄；開關狀態需跨重載保留」): 0 = off (default,
  // nothing recorded), 1 = on. Lives on this singleton row because
  // client storage does not survive the phone host; saveNavState
  // never writes it, setDiagLogEnabled never touches the nav
  // fields or updatedAt (the restore freshness clock).
  diagLogEnabled: integer("diag_log_enabled").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Follow-up email sender signature (2026-12-26 user「改存伺服器，
// 跨裝置保留署名」plus per-field history with deletable items):
// singleton row (id = 1) holding the current 姓名／公司／職稱 and,
// per field, a JSON array of previously used values (newest first,
// deduplicated, capped at 10 — see senderHistory.ts). This is the
// user's own signature only: it is never written onto a card row
// and never included in backup export/import or monthly backups.
// The row's existence is also the legacy-migration marker: once it
// exists, a device's old localStorage values no longer seed it, so
// a deleted history item cannot resurrect from stale local data.
export const senderProfile = sqliteTable("sender_profile", {
  id: integer("id").primaryKey(),
  name: text("name").notNull().default(""),
  company: text("company").notNull().default(""),
  title: text("title").notNull().default(""),
  nameHistory: text("name_history").notNull().default("[]"),
  companyHistory: text("company_history").notNull().default("[]"),
  titleHistory: text("title_history").notNull().default("[]"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
