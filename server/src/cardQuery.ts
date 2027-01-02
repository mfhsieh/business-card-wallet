// 列表搜尋／篩選與分頁參數（原 actions.ts 拆分）。
import { z, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, inArray, lte, ne, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  normalizeTaiChar,
  phoneSearchVariants,
} from "./normalize";
import { contactEntry, phoneEntry, faxEntry, parseJsonArray } from "./cardSchema";
import { deriveEnglishNameParts } from "./deriveCard";
import { LIST_PAGE_DEFAULT, LIST_PAGE_MAX, paginate } from "./pagination";
import { parseTags, sortTags } from "./tags";

// 本機搜尋索引（2027-01-02 使用者「用本機索引，搜尋即時
// 反應」）：每張名片的可搜尋文字隨摘要一次載入，用戶端
// 打字即時篩選，不再每次輸入往返伺服器全欄位比對。
// 欄位文字（searchText）與背景摘要（backgroundText）
// 分開回傳：背景查詢完成時用戶端只換掉該張的
// backgroundText，不必重抓列表（2026-12-26 使用者不要
// 背景查詢完成觸發頁面 refresh）。兩者皆已小寫、臺→台；
// 比對規則（多關鍵字 AND、台/臺等同）與下方
// loadFilteredPage 的伺服器搜尋共用同一份組字與比對，
// 兩邊結果一致。
//
// 預先準備、存成欄位（2027-01-02 使用者「預先準備索引：
// 存成欄位，異動時更新」，載入計時實測 數百張每次開啟
// 伺服器組裝索引合計 946 ms、最慢一頁 271 ms）：索引文字
// 存 cards.search_text／background_text，名片異動時
// （儲存／匯入／批次貼標籤／背景寫回）與欄位同一次寫入
// 更新（searchIndexColumns），開啟時直接讀取、不再逐張
// 組裝。search_index_version 標記組字版本：舊列（欄位
// 新增前）或組字規則改版後版本不符的列，讀取時由
// ensureSearchIndex 重組並回填存回，之後開啟直接讀取；
// 回填寫入帶 id＋version＋版本不符條件，併發編輯寫入的
// 較新索引不會被舊 snapshot 覆寫，也不推進名片
// version／updatedAt（衍生快取，見 schema.ts）。
export type SearchableRow = {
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
  mobile: string;
  phone: string;
  fax: string;
  email: string;
  website: string;
  phones: string;
  faxes: string;
  emails: string;
  urls: string;
  address: string;
  streetAddress: string;
  extendedAddress: string;
  poBox: string;
  postalCode: string;
  city: string;
  district: string;
  country: string;
  category: string;
  notes: string;
  background: string;
};

// Stored-index builder version (cards.search_index_version):
// bump when buildSearchTexts changes what it emits, and every
// row rebuilds + re-stores its index on the next read
// (ensureSearchIndex) instead of serving stale text forever.
// v2 (2027-01-02 code review 擴展性：數百張索引文字
// 索引文字隨摘要全量傳輸，1,000 張時約 2.3 MB）：組字
// 瘦身——不再放入 phones/faxes/emails/urls 原始 JSON
// （值已由電話寫法變體與 Email/URL 值涵蓋，JSON 的
// type/ext 鍵名與重複值純屬膨脹），且完全相同的片段
// 只留一份（姓名與姓＋名、mobile 與 phones 陣列重複等）。
// 搜尋語意不變：任一關鍵字命中任一片段即可，去重複
// 不移除任何子字串；唯獨搜尋 JSON 型別字（work/cell）
// 不再命中，本就非設計行為。舊列讀取時自動重組回填。
export const SEARCH_INDEX_VERSION = 2;

// 背景摘要的索引形式（小寫、臺→台）：buildSearchTexts 與
// 只改背景的寫入（背景查詢寫回）共用，用戶端
// searchIndex.ts backgroundIndexText 是同一組法的鏡像。
export function backgroundIndexText(background: string): string {
  return background.toLowerCase().replace(/臺/g, "台");
}

export function buildSearchTexts(r: SearchableRow): {
  searchText: string;
  backgroundText: string;
} {
  // Phone numbers are stored as +886… but searched as 02…/09xx…
  // (or bare digits): index every written form of each number.
  const parsedPhones = parseJsonArray(r.phones, z.array(phoneEntry));
  const parsedFaxes = parseJsonArray(r.faxes, z.array(faxEntry));
  const parsedEmails = parseJsonArray(r.emails, z.array(contactEntry));
  const parsedUrls = parseJsonArray(r.urls, z.array(contactEntry));
  const phoneVariants = [
    r.mobile, r.phone, r.fax,
    ...parsedPhones.map((p) => p.value),
    ...parsedFaxes.map((p) => p.value),
  ].flatMap(phoneSearchVariants);
  const english = deriveEnglishNameParts(r);
  const parts = [
    r.name, r.surname, r.givenName, r.middleName,
    r.namePrefix, r.nameSuffix,
    // English name in every written form: composed, split parts,
    // and the comma form ("Wang, Hsiao-Ming") as printed.
    english.nameEn, english.surnameEn, english.givenNameEn,
    english.surnameEn && english.givenNameEn
      ? `${english.surnameEn}, ${english.givenNameEn}`
      : "",
    r.company,
    r.department, r.title,
    // Promoted notes fields (2026-12-26); pre-migration rows are
    // still found via r.notes below.
    r.companyEn, r.departmentEn, r.titleEn, r.taxId,
    r.taxId.trim() ? "統一編號 統編" : "",
    ...phoneVariants, r.email, r.website,
    // The stored type is "service"; searching 客服專線 finds it too.
    parsedPhones.some((p) => p.type === "service") ? "客服專線" : "",
    // Every Email/URL value (not only the primary copies);
    // phone/fax values are covered by phoneVariants above.
    ...parsedEmails.map((e) => e.value),
    ...parsedUrls.map((u) => u.value),
    r.address, r.streetAddress,
    r.extendedAddress, r.poBox,
    r.postalCode, r.city, r.district, r.country, r.category,
    parseTags(r.category).join(" "), r.notes,
    // Extensions by their 分機 label as well as bare digits.
    ...parsedPhones
      .filter((p) => p.ext.trim())
      .map((p) => `分機 ${p.ext.trim()}`),
    ...parsedFaxes
      .filter((p) => p.ext.trim())
      .map((p) => `分機 ${p.ext.trim()}`),
    ...parsedPhones.map((p) => p.ext.trim()),
    ...parsedFaxes.map((p) => p.ext.trim()),
  ];
  // Dedupe exact parts (v2 slimming above): a repeated part
  // adds bytes, never a new substring match.
  const searchText = [...new Set(parts.filter((part) => part.trim()))]
    .join(" ")
    .toLowerCase()
    .replace(/臺/g, "台");
  // Background summary is searchable too.
  return { searchText, backgroundText: backgroundIndexText(r.background) };
}

// 寫入路徑共用：名片欄位異動時把索引三欄併入同一次
// insert/update（saveCard／匯入／批次貼標籤），索引永遠
// 與欄位同版，不必事後補寫。
export function searchIndexColumns(r: SearchableRow): {
  searchText: string;
  backgroundText: string;
  searchIndexVersion: number;
} {
  return { ...buildSearchTexts(r), searchIndexVersion: SEARCH_INDEX_VERSION };
}

// 多關鍵字 AND 比對：每個以空白分隔的關鍵字都要出現在
// searchText 或 backgroundText（等同舊版單一 haystack 以
// 空白串接兩者後逐字比對——關鍵字本身不含空白，不可能
// 跨越串接邊界）。台/臺 are the same place name in search
// （臺北市 finds 台北市 after the 臺→台 normalisation, and
// vice versa). 用戶端 client/src/searchIndex.ts 是同一
// 規則的鏡像，改這裡要同步改那裡（tests/searchIndex.test.ts
// 鎖住兩邊一致）。
/** 查詢字串拆成正規化關鍵字（去空白、小寫、臺→台）；
 * JS 精確比對與 SQL instr 預篩共用同一拆法。 */
export function searchQueryParts(query: string): string[] {
  const q = query.trim().toLowerCase().replace(/臺/g, "台");
  return q ? q.split(/\s+/) : [];
}

export function matchesSearchTexts(
  texts: { searchText: string; backgroundText: string },
  query: string,
): boolean {
  return searchQueryParts(query).every(
    (part) =>
      texts.searchText.includes(part) ||
      texts.backgroundText.includes(part),
  );
}

// 可搜尋欄位全集（SearchableRow 的 select 形狀）：索引
// 版本不符需重組回填的列、與批次貼標籤（重組索引＋
// 公司比對）只讀這些欄位，不讀照片鍵／背景來源等無關
// 欄位（2027-01-02 code review 擴展性：全表讀取窄欄位）；
// 常態開啟摘要只讀已存的索引文字（見 summaryColumns）。
export const searchableColumns = {
  id: schema.cards.id,
  name: schema.cards.name,
  surname: schema.cards.surname,
  givenName: schema.cards.givenName,
  middleName: schema.cards.middleName,
  namePrefix: schema.cards.namePrefix,
  nameSuffix: schema.cards.nameSuffix,
  nameEn: schema.cards.nameEn,
  surnameEn: schema.cards.surnameEn,
  givenNameEn: schema.cards.givenNameEn,
  company: schema.cards.company,
  department: schema.cards.department,
  title: schema.cards.title,
  companyEn: schema.cards.companyEn,
  departmentEn: schema.cards.departmentEn,
  titleEn: schema.cards.titleEn,
  taxId: schema.cards.taxId,
  mobile: schema.cards.mobile,
  phone: schema.cards.phone,
  fax: schema.cards.fax,
  email: schema.cards.email,
  website: schema.cards.website,
  phones: schema.cards.phones,
  faxes: schema.cards.faxes,
  emails: schema.cards.emails,
  urls: schema.cards.urls,
  address: schema.cards.address,
  streetAddress: schema.cards.streetAddress,
  extendedAddress: schema.cards.extendedAddress,
  poBox: schema.cards.poBox,
  postalCode: schema.cards.postalCode,
  city: schema.cards.city,
  district: schema.cards.district,
  country: schema.cards.country,
  category: schema.cards.category,
  notes: schema.cards.notes,
  background: schema.cards.background,
};

export type StoredIndexRow = {
  id: number;
  version: number;
  searchText: string;
  backgroundText: string;
  searchIndexVersion: number;
};

// 索引版本不符的列（欄位新增前的舊列、組字改版後）就地
// 重組：回填進傳入的 row 物件供本次回應使用，並存回資料
// 庫，之後開啟直接讀取。存回帶 id＋名片 version＋索引
// 版本不符三重條件：重組期間若有編輯／背景寫回落地
// （version 已推進、且該寫入已帶自己的新索引），本次
// 回填不覆寫它；照片等不改可搜尋欄位的寫入推進 version
// 時回填落空，下次讀取再補。回填不推進 version／
// updatedAt（衍生快取）；存回失敗不擋讀取（本次回應的
// 索引仍正確，下次開啟再試）。
export async function ensureSearchIndex(
  ctx: Ctx,
  rows: StoredIndexRow[],
  options: { persist?: boolean } = {},
): Promise<void> {
  const stale = rows.filter(
    (r) => r.searchIndexVersion !== SEARCH_INDEX_VERSION,
  );
  if (stale.length === 0) return;
  const db = ctx.db<typeof schema>();
  const byId = new Map<number, SearchableRow>();
  // Batch inArray to stay well under SQLite's SQLITE_MAX_VARIABLE_NUMBER (999).
  for (let i = 0; i < stale.length; i += 200) {
    const chunk = stale.slice(i, i + 200).map((row) => row.id);
    const fresh = await db
      .select(searchableColumns)
      .from(schema.cards)
      .where(inArray(schema.cards.id, chunk));
    for (const r of fresh) byId.set(r.id, r);
  }
  const rebuilt: StoredIndexRow[] = [];
  for (const row of stale) {
    const source = byId.get(row.id);
    // 列已刪除：本次頁面組裝核對會因總數不符重抓，不在此
    // 捏造索引。
    if (!source) continue;
    const texts = buildSearchTexts(source);
    row.searchText = texts.searchText;
    row.backgroundText = texts.backgroundText;
    row.searchIndexVersion = SEARCH_INDEX_VERSION;
    rebuilt.push(row);
  }
  // persist=false: rebuild in memory only. The JS-filter
  // fallback after rebuildStaleSearchIndex's circuit breaker
  // already proved write-back is failing; retrying the same
  // writes there only adds latency (2027-01-03 evaluation).
  if (options.persist === false) return;
  try {
    for (let i = 0; i < rebuilt.length; i += 100) {
      const statements = rebuilt.slice(i, i + 100).map((row) =>
        db
          .update(schema.cards)
          .set({
            searchText: row.searchText,
            backgroundText: row.backgroundText,
            searchIndexVersion: SEARCH_INDEX_VERSION,
          })
          .where(
            and(
              eq(schema.cards.id, row.id),
              eq(schema.cards.version, row.version),
              ne(schema.cards.searchIndexVersion, SEARCH_INDEX_VERSION),
            ),
          ),
      );
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest] as never);
    }
  } catch {
    // Derived cache only; the next read rebuilds again.
  }
}

// Shared search/filter for the full list (export) and the lightweight
// summaries. The list view only needs a handful of fields plus the
// display-photo URL; returning every field and both photo URLs for
// every card made opening the space slow once the wallet grew, so
// summaries skip email drafts and the original-photo URL, and the
// full card is fetched on open. (Summaries do carry the stored
// searchText/backgroundText local index — see above.)
// Server-side keyword search matches the same stored index text, so
// agent search and the client's local filter agree.
//
// SQL 預篩＋分頁（2027-01-02 code review 殘餘項擴展性再修：
// 原 loadFilteredCards 每次把全表窄欄位——含每張約 2KB 的
// 索引文字——讀進 JS 篩選，1,000 張以上匯出逐頁重掃、
// agent 搜尋都愈來愈慢）：
// - 無關鍵字無標籤（匯出逐頁取全部的常態）：SQL 直接
//   ORDER BY＋LIMIT/OFFSET 取該頁 id，total 以 count(*)。
// - 有篩選：SQL instr() 子字串預篩候選列（關鍵字逐一
//   AND、標籤子字串），只把候選列的窄欄位讀進 JS 做
//   精確複核（標籤須為完整元素、關鍵字語意同
//   matchesSearchTexts）；預篩是超集、永不漏掉真命中
//   （標籤元素必為 category 子字串；索引文字已小寫、
//   臺→台，與關鍵字正規化一致），複核剔除子字串誤中。
//   候選通常遠少於全表；關鍵字命中全表時退化為舊行為，
//   結果不變。
// - 索引版本不符的列存在且有關鍵字時：已存索引可能為
//   空／過期，SQL 預篩會漏，改走舊全表窄欄位路徑並
//   ensureSearchIndex 回填（組字改版後的一次性成本，
//   之後回到預篩）。只篩標籤不需索引，不受影響。
// 標籤清單與 total 以 groupBy category＋count(*) 取得
// （同摘要快速路徑），不再逐張 parseTags 全表。
async function resolveSnapshotMaxId(
  ctx: Ctx,
  snapshotMaxId: number | null | undefined,
): Promise<number> {
  if (snapshotMaxId) return snapshotMaxId;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({ maxId: sql<number>`coalesce(max(${schema.cards.id}), 0)` })
    .from(schema.cards);
  return rows[0]?.maxId ?? 0;
}

// Pagination snapshot stamp (2027-01-02 second residual
// review): snapshotMaxId alone only excludes inserts — a
// delete or edit mid-assembly still shifts offset pages
// into duplicates/gaps that total checks can miss when a
// delete and an edit cancel out. The stamp aggregates the
// snapshot's row count, id sum, version sum and newest
// updatedAt; any delete/edit inside the snapshot changes
// it, the client assembly compares stamps across pages and
// refetches on mismatch (pagedCards.ts).
export async function snapshotStamp(
  ctx: Ctx,
  snapshotMaxId: number,
): Promise<string> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({
      n: sql<number>`count(*)`,
      idSum: sql<number>`coalesce(sum(${schema.cards.id}), 0)`,
      versionSum: sql<number>`coalesce(sum(${schema.cards.version}), 0)`,
      maxUpdated: sql<number>`coalesce(max(${schema.cards.updatedAt}), 0)`,
    })
    .from(schema.cards)
    .where(lte(schema.cards.id, snapshotMaxId));
  const row = rows[0];
  return row
    ? `${row.n}:${row.idSum}:${row.versionSum}:${row.maxUpdated}`
    : "0:0:0:0";
}

async function loadCategoriesAndTotal(
  ctx: Ctx,
  snapshotMaxId: number,
): Promise<{ categories: string[]; total: number }> {
  const db = ctx.db<typeof schema>();
  const withinSnapshot = lte(schema.cards.id, snapshotMaxId);
  const [countRows, categoryRows] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.cards)
      .where(withinSnapshot),
    // 以 groupBy 取相異 category 值：本空間 runtime 的
    // SpaceDb 無 selectDistinct，repo 版亦同此寫法
    // （2027-01-02 使用者「那為何 repo 不直接改成
    // groupBy 就好？請改正」），live 與 repo 完全
    // 一致，打包推送不再需要部署適配還原。
    db
      .select({ category: schema.cards.category })
      .from(schema.cards)
      .where(withinSnapshot)
      .groupBy(schema.cards.category),
  ]);
  return {
    // 標籤清單：拆出全部已用標籤（category 以「、」串接，
    // 見 tags.ts），預設例示在前、已用產業標籤次之、
    // 自訂在後；未用到的預設例示不進列表篩選。
    categories: sortTags(
      categoryRows.flatMap((r) => parseTags(normalizeTaiChar(r.category))),
    ),
    total: countRows[0]?.n ?? 0,
  };
}

// Rebuild every stale-index row in batches (instead of the old
// one-shot full-table JS fallback when any row was stale):
// each batch reads only stale rows' narrow columns, rebuilds
// and persists via ensureSearchIndex, then re-queries — a
// concurrent edit that already refreshed a row drops it from
// the stale set naturally. Returns false when stale rows
// remain after the batch cap (write failures), so the caller
// can fall back to exact JS filtering for that one read.
export async function rebuildStaleSearchIndex(ctx: Ctx): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  // Circuit breaker (2027-01-02 second residual review): if
  // the write-back keeps failing, the same stale batch is
  // re-read every round — the old loop spun up to 100 rounds
  // (>=200 stale rows) and could time the search out. No
  // progress (same id set twice) or a 10s budget ends the
  // rebuild and the caller falls back to exact JS filtering.
  const deadline = Date.now() + 10_000;
  let previousSignature = "";
  for (let round = 0; round < 100; round++) {
    if (Date.now() > deadline) return false;
    const stale = await db
      .select({
        id: schema.cards.id,
        category: schema.cards.category,
        searchText: schema.cards.searchText,
        backgroundText: schema.cards.backgroundText,
        searchIndexVersion: schema.cards.searchIndexVersion,
        version: schema.cards.version,
      })
      .from(schema.cards)
      .where(ne(schema.cards.searchIndexVersion, SEARCH_INDEX_VERSION))
      .limit(200);
    if (stale.length === 0) return true;
    const signature = stale.map((row) => row.id).join(",");
    if (signature === previousSignature) return false;
    previousSignature = signature;
    await ensureSearchIndex(ctx, stale);
    // ensureSearchIndex swallows write failures (derived
    // cache); if the same rows are still stale next round the
    // loop cap ends and the caller falls back — never spin.
    if (stale.length < 200) {
      const remaining = await db
        .select({ id: schema.cards.id })
        .from(schema.cards)
        .where(ne(schema.cards.searchIndexVersion, SEARCH_INDEX_VERSION))
        .limit(1);
      return remaining.length === 0;
    }
  }
  return false;
}

export async function loadFilteredPage(
  ctx: Ctx,
  args: {
    query: string;
    category: string;
    limit: number;
    offset: number;
    snapshotMaxId?: number | null;
    snapshotStamp?: string | null;
  },
): Promise<{
  pageIds: number[];
  categories: string[];
  total: number;
  filteredTotal: number;
  hasMore: boolean;
  nextOffset: number;
  snapshotMaxId: number;
  snapshotStamp: string;
}> {
  const db = ctx.db<typeof schema>();
  const parts = searchQueryParts(args.query);
  const tag = normalizeTaiChar(args.category.trim());
  const snapshotMaxId = await resolveSnapshotMaxId(ctx, args.snapshotMaxId);
  const stamp = await snapshotStamp(ctx, snapshotMaxId);
  const { categories, total } = await loadCategoriesAndTotal(
    ctx,
    snapshotMaxId,
  );
  const withinSnapshot = lte(schema.cards.id, snapshotMaxId);

  // Exact SQL filtering + pagination (2027-01-02 review
  // residual M6: the filtered path loaded every candidate's
  // index text into JS and paginated there). Keyword instr()
  // on the stored index is already the exact semantics of
  // matchesSearchTexts (each part in searchText or
  // backgroundText); the tag check is made exact in SQL by
  // delimiter-wrapping the normalised category, so 常用 does
  // not match 常用品. instr() has no B-tree index — at this
  // collection scale the scan is over narrow stored text and
  // only the page's ids cross into JS; an FTS table would be
  // the next step past tens of thousands of cards.
  const conditions = [withinSnapshot];
  if (tag) {
    // Legacy rows may carry spaces around separators
    // ("常用 、 客戶"): parseTags trims each part, so the SQL
    // exact-element check must too, or those rows vanish
    // from tag filtering (2027-01-02 second residual
    // review). Strip space/tab/full-width-space adjacent to
    // separators (repeated for runs) and trim the ends;
    // spaces inside a tag itself are preserved.
    let categoryExpr = sql`replace(replace(replace(${schema.cards.category}, '臺', '台'), ',', '、'), '，', '、')`;
    // Each pass strips one whitespace char adjacent to a
    // separator; 16 passes cover long runs and mixed
    // space/tab/full-width/newline/CR padding (the old 3
    // passes missed 4+ spaces and newlines entirely,
    // 2027-01-03 evaluation). Category is capped at 500
    // chars, so the expression stays bounded.
    for (let i = 0; i < 16; i++) {
      categoryExpr = sql`replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(${categoryExpr}, ' 、', '、'), '、 ', '、'), char(9) || '、', '、'), '、' || char(9), '、'), '　、', '、'), '、　', '、'), char(10) || '、', '、'), '、' || char(10), '、'), char(13) || '、', '、'), '、' || char(13), '、')`;
    }
    conditions.push(
      sql`instr('、' || trim(${categoryExpr}, ' ' || char(9) || char(10) || char(13) || '　') || '、', ${`、${tag}、`}) > 0`,
    );
  }
  for (const part of parts) {
    conditions.push(
      sql`(instr(${schema.cards.searchText}, ${part}) > 0 or instr(${schema.cards.backgroundText}, ${part}) > 0)`,
    );
  }

  if (parts.length > 0) {
    // Stored index may be empty/stale on pre-migration rows:
    // rebuild stale rows in batches first, then filter in
    // SQL. Only if rebuilding cannot complete (write
    // failures) fall back to exact JS filtering over narrow
    // columns for this one read.
    const rebuilt = await rebuildStaleSearchIndex(ctx);
    if (!rebuilt) {
      const rows = await db
        .select({
          id: schema.cards.id,
          category: schema.cards.category,
          searchText: schema.cards.searchText,
          backgroundText: schema.cards.backgroundText,
          searchIndexVersion: schema.cards.searchIndexVersion,
          version: schema.cards.version,
        })
        .from(schema.cards)
        .where(withinSnapshot)
        .orderBy(desc(schema.cards.createdAt), desc(schema.cards.id));
      await ensureSearchIndex(ctx, rows, { persist: false });
      const filtered = rows.filter(
        (r) =>
          (!tag ||
            parseTags(normalizeTaiChar(r.category)).includes(tag)) &&
          matchesSearchTexts(r, args.query),
      );
      const { page, filteredTotal, hasMore, nextOffset } = paginate(
        filtered.map((r) => r.id),
        args.limit,
        args.offset,
      );
      return {
        pageIds: page,
        categories,
        total,
        filteredTotal,
        hasMore,
        nextOffset,
        snapshotMaxId,
        snapshotStamp: stamp,
      };
    }
  }

  const where = and(...conditions);
  const [countRows, pageRows] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.cards)
      .where(where),
    db
      .select({ id: schema.cards.id })
      .from(schema.cards)
      .where(where)
      .orderBy(desc(schema.cards.createdAt), desc(schema.cards.id))
      .limit(args.limit)
      .offset(args.offset),
  ]);
  const filteredTotal = countRows[0]?.n ?? 0;
  const nextOffset = args.offset + pageRows.length;
  return {
    pageIds: pageRows.map((r) => r.id),
    categories,
    total,
    filteredTotal,
    hasMore: nextOffset < filteredTotal,
    nextOffset,
    snapshotMaxId,
    snapshotStamp: stamp,
  };
}

// 依 id 清單取列並還原輸入順序（篩選後分頁的那一頁）。
// inArray 分批避開 SQLite 變數上限；篩選與取列之間被刪的
// 名片直接缺席（該頁少一張，total/filteredTotal 以篩選
// 當下為準，下次載入即一致），不捏造列。
async function fetchRowsByIds<T extends { id: number }>(
  ids: number[],
  fetchChunk: (chunk: number[]) => Promise<T[]>,
): Promise<T[]> {
  if (ids.length === 0) return [];
  const byId = new Map<number, T>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    for (const row of await fetchChunk(chunk)) byId.set(row.id, row);
  }
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

export async function fetchFullCardsByIds(
  ctx: Ctx,
  ids: number[],
): Promise<(typeof schema.cards.$inferSelect)[]> {
  const db = ctx.db<typeof schema>();
  return fetchRowsByIds(ids, (chunk) =>
    db.select().from(schema.cards).where(inArray(schema.cards.id, chunk)),
  );
}

export async function fetchSummaryCardsByIds(
  ctx: Ctx,
  ids: number[],
): Promise<SummaryRow[]> {
  const db = ctx.db<typeof schema>();
  return fetchRowsByIds(ids, (chunk) =>
    db
      .select(summaryColumns)
      .from(schema.cards)
      .where(inArray(schema.cards.id, chunk)),
  );
}

// 匯入既有名片判定欄位集（2027-01-02 擴展性）：身分鍵與
// 缺欄補齊需要 CardFields 全欄位（searchableColumns 已涵蓋
// 大半，再補 Email 草稿），加上背景來源、照片鍵與
// version（條件式寫入）／photoPending。不讀搜尋索引文字
// （與備註／背景重複的大欄位）、裁切範圍、瘦身快取、
// 背景查詢狀態與時間戳。
export const importExistingColumns = {
  ...searchableColumns,
  emailSubject: schema.cards.emailSubject,
  emailBody: schema.cards.emailBody,
  backgroundSources: schema.cards.backgroundSources,
  version: schema.cards.version,
  imageBlobKey: schema.cards.imageBlobKey,
  originalImageBlobKey: schema.cards.originalImageBlobKey,
  thumbBlobKey: schema.cards.thumbBlobKey,
  photoPending: schema.cards.photoPending,
  backgroundResearchStatus: schema.cards.backgroundResearchStatus,
  backgroundResearchStartedAt: schema.cards.backgroundResearchStartedAt,
};

// 分頁參數：不帶 limit/offset 時回第一頁（預設 100 張，上限
// 500 張）；hasMore 為 true 時以回應的 nextOffset 取下一頁。
// total 仍是全部名片數（未篩選），filteredTotal 是篩選後總數。
export const listRequest = z.object({
  query: z.string().max(200).default(""),
  category: z.string().max(200).default(""),
  limit: z.number().int().min(1).max(LIST_PAGE_MAX).default(LIST_PAGE_DEFAULT),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  // Pagination snapshot (review low item): the first page
  // returns snapshotMaxId; later pages pass it back so cards
  // inserted mid-load (higher ids, newest-first) cannot shift
  // page boundaries into duplicates/gaps. Deletions/edits of
  // existing rows can still move totals — assemblePagedCards
  // on the client detects that and refetches.
  snapshotMaxId: z.number().int().positive().nullable().default(null),
  // Echo of the first page's snapshotStamp; the server
  // recomputes it per page and the client refetches the
  // assembly when pages disagree (delete/edit mid-load).
  snapshotStamp: z.string().max(100).nullable().default(null),
});

export const pageMetaOut = {
  filteredTotal: z.number(),
  hasMore: z.boolean(),
  nextOffset: z.number(),
  snapshotMaxId: z.number(),
  snapshotStamp: z.string(),
};

export const cardSummaryOut = z.object({
  id: z.number(),
  name: z.string(),
  surname: z.string(),
  givenName: z.string(),
  nameEn: z.string(),
  surnameEn: z.string(),
  givenNameEn: z.string(),
  company: z.string(),
  // 部門供詳情摘要版先顯示（2027-01-02「先顯示快取、
  // 背景補齊」）：詳情標題行是公司·部門·職稱，摘要帶
  // 部門才不會補齊時標題文字變動。
  department: z.string(),
  title: z.string(),
  mobile: z.string(),
  // Every dialable phone (typed entries, storage form, faxes
  // excluded) so the list call button can offer a choice when a
  // card has more than one number (2026-12-26 user「如何選擇那用
  // 那個電話？」); mobile above stays as the first-choice copy.
  phones: z.array(phoneEntry),
  email: z.string(),
  category: z.string(),
  imageUrl: z.string().nullable(),
  // ≤192px thumbnail cache URL; the list shows this and only
  // falls back to imageUrl when it is null or fails to load.
  thumbUrl: z.string().nullable(),
  // Deferred-photo import still owes this card a photo (see
  // schema.ts photoPending); the list shows a placeholder tile
  // while it is set and no photo has landed yet.
  photoPending: z.boolean(),
  // 建立時間供「最近新增」選項的新到舊排序（2026-12-25
  // 使用者要求，2026-12-31 改為捲動列選項、不限張數）；
  // 仍是輕量摘要，不含備註／背景／原圖。
  createdAt: z.string(),
  // Row version: the list thumbnail resets when it changes, so
  // a same-card photo replacement never keeps showing the old
  // thumbnail (2026-12-27 code review P2 CardThumb stale).
  version: z.number(),
  // 本機搜尋索引（2027-01-02 使用者「用本機索引，搜尋即時
  // 反應」；同日「預先準備索引：存成欄位，異動時更新」）：
  // 已存欄位的可搜尋文字（已小寫、臺→台），用戶端載入
  // 全部摘要後打字即時篩選。searchText 是欄位
  // 文字（姓名／公司／電話各種寫法／Email／地址／標籤／
  // 備註等），backgroundText 是背景摘要，兩者分開是為了
  // 背景查詢完成時只換該張的 backgroundText、不重抓列表。
  searchText: z.string(),
  backgroundText: z.string(),
});

// 摘要快速路徑（2026-12-28 使用者「請改善」載入速度）：無搜尋、
// 無分類篩選（開啟空間的常態，用戶端本機索引後恆為此路徑）
// 時，只 select 摘要顯示欄位與已存的搜尋索引文字並在 SQL
// 層 limit/offset，不讀備註／背景全文／Email 草稿／照片
// 原圖鍵等列表用不到的欄位（2027-01-02 索引存成欄位後，
// 組索引所需的欄位全集只在版本不符需回填時才讀，見
// ensureSearchIndex）；total 與分類清單以輕量查詢平行
// 取得。有搜尋／篩選參數時（agent 直接呼叫）仍走
// loadFilteredPage。
const summaryColumns = {
  id: schema.cards.id,
  name: schema.cards.name,
  surname: schema.cards.surname,
  givenName: schema.cards.givenName,
  nameEn: schema.cards.nameEn,
  surnameEn: schema.cards.surnameEn,
  givenNameEn: schema.cards.givenNameEn,
  company: schema.cards.company,
  department: schema.cards.department,
  title: schema.cards.title,
  mobile: schema.cards.mobile,
  phone: schema.cards.phone,
  phones: schema.cards.phones,
  email: schema.cards.email,
  category: schema.cards.category,
  imageBlobKey: schema.cards.imageBlobKey,
  thumbBlobKey: schema.cards.thumbBlobKey,
  photoPending: schema.cards.photoPending,
  createdAt: schema.cards.createdAt,
  version: schema.cards.version,
  searchText: schema.cards.searchText,
  backgroundText: schema.cards.backgroundText,
  searchIndexVersion: schema.cards.searchIndexVersion,
};

export type SummaryRow = {
  [K in keyof typeof summaryColumns]: (typeof schema.cards.$inferSelect)[K];
};

export async function loadSummaryPage(
  ctx: Ctx,
  args: {
    query: string;
    category: string;
    limit: number;
    offset: number;
    snapshotMaxId?: number | null;
    snapshotStamp?: string | null;
  },
): Promise<{
  page: SummaryRow[];
  categories: string[];
  total: number;
  filteredTotal: number;
  hasMore: boolean;
  nextOffset: number;
  snapshotMaxId: number;
  snapshotStamp: string;
} | null> {
  if (args.query.trim() || args.category.trim()) return null;
  const db = ctx.db<typeof schema>();
  const snapshotMaxId = await resolveSnapshotMaxId(ctx, args.snapshotMaxId);
  const stamp = await snapshotStamp(ctx, snapshotMaxId);
  const [page, { categories, total }] = await Promise.all([
    db
      .select(summaryColumns)
      .from(schema.cards)
      .where(lte(schema.cards.id, snapshotMaxId))
      .orderBy(desc(schema.cards.createdAt), desc(schema.cards.id))
      .limit(args.limit)
      .offset(args.offset),
    loadCategoriesAndTotal(ctx, snapshotMaxId),
  ]);
  // 舊列／組字改版後的列在此重組回填（常態無此類列，索引
  // 直接讀已存欄位）；各頁平行載入時每頁只補自己那頁。
  await ensureSearchIndex(ctx, page);
  const nextOffset = args.offset + page.length;
  return {
    page,
    categories,
    total,
    filteredTotal: total,
    hasMore: nextOffset < total,
    nextOffset,
    snapshotMaxId,
    snapshotStamp: stamp,
  };
}
