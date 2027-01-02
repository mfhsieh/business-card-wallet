// 批次貼標規劃與併發安全套用（batchTagCards action 的純邏輯）：
// 依公司名稱完全比對（臺→台正規化後）或名片 id，把一組標籤併入
// 既有標籤——只加不移除，重跑結果不變。對照表由呼叫端傳入，
// 不寫死在程式碼裡。套用時每張以 id＋version 條件式寫入
// （applyBatchTags）：讀取與寫入之間被編輯／背景寫回／匯入推進
// version（或被刪除）的名片不以舊 snapshot 覆寫，改重讀最新列、
// 把標籤併入最新 category 並以最新列重組搜尋索引後再試
// （2027-01-02 code review P2：原無條件更新會以舊資料覆寫同時
// 發生的編輯所改的標籤，並把搜尋索引退回舊欄位組出的版本）。
import { normalizeTaiChar } from "./normalize";
import { joinTags, parseTags, sortTags } from "./tags";

export type TagGroup = {
  tags: string[];
  companies: string[];
  ids: number[];
};

export type TagRow = { id: number; company: string; category: string };

export type TagPlan = {
  updates: { id: number; category: string }[];
  total: number;
  taggedCards: number;
  untaggedIds: number[];
  tagCounts: { tag: string; count: number }[];
  unmatchedCompanies: string[];
  unmatchedIds: number[];
};

export function planTagAssignments(
  rows: readonly TagRow[],
  groups: readonly TagGroup[],
): TagPlan {
  const byCompany = new Map<string, TagRow[]>();
  const byId = new Map<number, TagRow>();
  for (const row of rows) {
    byId.set(row.id, row);
    const key = normalizeTaiChar(row.company.trim());
    if (!key) continue;
    const list = byCompany.get(key);
    if (list) list.push(row);
    else byCompany.set(key, [row]);
  }

  // 每張名片要併入的標籤（多組命中同一張時依序合併）。
  const additions = new Map<number, string[]>();
  const unmatchedCompanies: string[] = [];
  const unmatchedIds: number[] = [];
  const add = (id: number, tags: readonly string[]) => {
    const list = additions.get(id);
    if (list) list.push(...tags);
    else additions.set(id, [...tags]);
  };
  for (const group of groups) {
    for (const company of group.companies) {
      const matched = byCompany.get(normalizeTaiChar(company.trim()));
      if (!matched || matched.length === 0) {
        unmatchedCompanies.push(company);
        continue;
      }
      for (const row of matched) add(row.id, group.tags);
    }
    for (const id of group.ids) {
      if (!byId.has(id)) {
        unmatchedIds.push(id);
        continue;
      }
      add(id, group.tags);
    }
  }

  const updates: { id: number; category: string }[] = [];
  const finalTags = new Map<number, string[]>();
  for (const row of rows) {
    const added = additions.get(row.id);
    const merged = joinTags([
      ...parseTags(normalizeTaiChar(row.category)),
      ...(added ?? []).flatMap((t) =>
        parseTags(normalizeTaiChar(t)),
      ),
    ]);
    finalTags.set(row.id, parseTags(merged));
    if (added && added.length > 0 && merged !== normalizeTaiChar(row.category)) {
      updates.push({ id: row.id, category: merged });
    }
  }

  const counts = new Map<string, number>();
  const untaggedIds: number[] = [];
  for (const row of rows) {
    const tags = finalTags.get(row.id) ?? [];
    if (tags.length === 0) untaggedIds.push(row.id);
    for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }

  return {
    updates,
    total: rows.length,
    taggedCards: rows.length - untaggedIds.length,
    untaggedIds,
    tagCounts: sortTags([...counts.keys()]).map((tag) => ({
      tag,
      count: counts.get(tag) ?? 0,
    })),
    unmatchedCompanies,
    unmatchedIds,
  };
}

// 條件式寫入所需的列形狀：規劃欄位＋樂觀併發 version。所有會改
// category 或可搜尋欄位的寫入（saveCard／匯入／背景寫回／批次
// 貼標本身）都在同一 UPDATE 推進 version，所以 id＋version 相符
// 即保證 category 與搜尋索引來源欄位仍是讀到的那一版；不推進
// version 的寫入（縮圖／slim 快取／研究狀態／索引回填）不碰
// 這些欄位。
export type VersionedTagRow = TagRow & { version: number };

export type TagUpdate<R extends VersionedTagRow> = {
  id: number;
  category: string;
  // 規劃當下的整列：呼叫端以它（category 換成合併後）重組搜尋
  // 索引，並以 row.version 做條件式寫入。
  row: R;
};

// 重試上限：衝突代表同一張名片在貼標期間被寫入，個人使用下
// 一兩次重讀即解；持續被寫入（例如另一批貼標同時跑）也不無限
// 迴圈，超過就回報已貼／未貼張數，請呼叫端稍後重跑同一批
// （只加不移除，重跑不變）。
export const BATCH_TAG_MAX_ATTEMPTS = 5;

export class BatchTagConflictError extends Error {
  readonly updatedIds: ReadonlySet<number>;
  readonly conflictIds: readonly number[];
  constructor(updatedIds: ReadonlySet<number>, conflictIds: readonly number[]) {
    super(
      `批次貼標籤期間名片持續被修改，尚有 ${conflictIds.length} 張未貼上` +
        `（已貼 ${updatedIds.size} 張，未覆寫任何較新的修改）；` +
        `請稍後重跑同一批，只加不移除、重跑不變。`,
    );
    this.name = "BatchTagConflictError";
    this.updatedIds = updatedIds;
    this.conflictIds = conflictIds;
  }
}

// 讀取→規劃→條件式寫入，衝突時重讀重規劃：
// - writeUpdates 只寫 id＋row.version 仍相符的列，回傳實際寫入
//   的 id 集合；未寫入者即衝突（version 已推進或列已刪除）。
// - 衝突後整批重讀：已寫入者新 category 已含標籤，規劃不再列入
//   更新（除非期間被移除標籤——貼標操作進行中以「確保標籤在」
//   為準，會再併回）；被編輯者以最新 category 合併、最新列重組
//   索引，同時發生的編輯不被覆寫；被刪除者自規劃消失，不復活、
//   也不計入回報總數。
// - 回報 plan 為最後一次讀取的規劃（其 updates 已全數寫入，
//   tagCounts 等即寫入後的狀態）；updatedIds 為本次呼叫實際
//   寫入過的名片（跨重試去重），不是規劃張數。
export async function applyBatchTags<R extends VersionedTagRow>(args: {
  groups: readonly TagGroup[];
  maxAttempts?: number;
  readRows: () => Promise<readonly R[]>;
  writeUpdates: (
    updates: readonly TagUpdate<R>[],
  ) => Promise<ReadonlySet<number>>;
}): Promise<{ plan: TagPlan; updatedIds: ReadonlySet<number> }> {
  const maxAttempts = args.maxAttempts ?? BATCH_TAG_MAX_ATTEMPTS;
  const updatedIds = new Set<number>();
  let conflictIds: number[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rows = await args.readRows();
    const plan = planTagAssignments(rows, args.groups);
    if (plan.updates.length === 0) return { plan, updatedIds };
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const updates: TagUpdate<R>[] = [];
    for (const update of plan.updates) {
      const row = rowById.get(update.id);
      if (row) updates.push({ ...update, row });
    }
    const written = await args.writeUpdates(updates);
    conflictIds = [];
    for (const update of updates) {
      if (written.has(update.id)) updatedIds.add(update.id);
      else conflictIds.push(update.id);
    }
    if (conflictIds.length === 0) return { plan, updatedIds };
  }
  throw new BatchTagConflictError(updatedIds, conflictIds);
}
