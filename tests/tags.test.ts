// 標籤測試（server/src/tags.ts、tagging.ts）：同一組可複選、
// category 以「、」串接儲存，備份／vCard 多標籤往返。預設例示
// 是「常用」加六個關係標籤；產業標籤不在預設中，已用者保留顯示。
import { describe, expect, test } from "bun:test";
import {
  CATEGORY_LIMIT,
  INDUSTRY_TAGS,
  TAG_PRESETS,
  joinTags,
  normalizeCategory,
  parseTags,
  sortTags,
  splitFilterTags,
  toggleTag,
} from "../server/src/tags";
import {
  applyBatchTags,
  BatchTagConflictError,
  planTagAssignments,
  type TagUpdate,
  type VersionedTagRow,
} from "../server/src/tagging";
import { buildVCard } from "../client/src/vcard";
import { normalizeImport, parseVCardImport } from "../client/src/importParse";
import { EMPTY } from "../client/src/cardTypes";

describe("tag presets", () => {
  test("presets start with 常用, then the six relation examples", () => {
    expect(TAG_PRESETS).toEqual([
      "常用",
      "客戶",
      "廠商",
      "夥伴",
      "同事",
      "朋友",
      "其他",
    ]);
    expect(new Set(TAG_PRESETS).size).toBe(7);
    expect(INDUSTRY_TAGS).toHaveLength(15);
    for (const industry of INDUSTRY_TAGS) {
      expect(TAG_PRESETS).not.toContain(industry);
    }
  });

  test("all presets together fit the storage limit", () => {
    expect(joinTags(TAG_PRESETS).length).toBeLessThan(CATEGORY_LIMIT);
    expect(parseTags(joinTags(TAG_PRESETS))).toEqual([...TAG_PRESETS]);
  });
});

describe("parse/join/toggle", () => {
  test("legacy single value parses as one tag", () => {
    expect(parseTags("客戶")).toEqual(["客戶"]);
    expect(parseTags("")).toEqual([]);
  });

  test("mixed separators, blanks and duplicates normalise", () => {
    expect(parseTags("客戶, 資訊科技、客戶，朋友")).toEqual([
      "客戶",
      "資訊科技",
      "朋友",
    ]);
    expect(normalizeCategory("客戶,資訊科技")).toBe("客戶、資訊科技");
  });

  test("toggle adds and removes without touching other tags", () => {
    expect(toggleTag("客戶", "資訊科技")).toBe("客戶、資訊科技");
    expect(toggleTag("客戶、資訊科技", "客戶")).toBe("資訊科技");
    expect(toggleTag("", "政府機關")).toBe("政府機關");
  });

  test("join drops whole tags past the limit, never truncates one", () => {
    const long = "標".repeat(CATEGORY_LIMIT);
    expect(joinTags([long, "客戶"])).toBe(long);
    expect(joinTags(["客戶", long])).toBe("客戶");
  });

  test("sort: presets first, used industry tags next, custom last", () => {
    // 已用產業標籤保留顯示且維持產業順序，排在預設例示之後、
    // 自訂標籤之前。
    expect(sortTags(["自訂", "資訊科技", "客戶", "常用", "政府機關"])).toEqual([
      "常用",
      "客戶",
      "政府機關",
      "資訊科技",
      "自訂",
    ]);
    expect(sortTags(["建設工程", "政府機關", "製造業"])).toEqual([
      "政府機關",
      "製造業",
      "建設工程",
    ]);
  });

  test("filter row split: 常用 pulled ahead of 新增, rest keep order", () => {
    // 篩選列順序全部、常用、新增、其餘標籤（2027-01-02
    // 使用者要求）：「常用」不論原位置都單獨提前，其餘標籤
    // 維持 sortTags 順序；無「常用」時不列它，「新增」遞補
    // 緊接「全部」。
    expect(splitFilterTags(["常用", "政府機關", "資訊科技"])).toEqual({
      favoriteTag: "常用",
      otherTags: ["政府機關", "資訊科技"],
    });
    expect(splitFilterTags(["客戶", "常用", "政府機關"])).toEqual({
      favoriteTag: "常用",
      otherTags: ["客戶", "政府機關"],
    });
    expect(splitFilterTags(["政府機關", "資訊科技"])).toEqual({
      favoriteTag: null,
      otherTags: ["政府機關", "資訊科技"],
    });
    expect(splitFilterTags([])).toEqual({ favoriteTag: null, otherTags: [] });
    expect(splitFilterTags(["常用", "常用", "客戶", "客戶"])).toEqual({
      favoriteTag: "常用",
      otherTags: ["客戶"],
    });
  });
});

describe("planTagAssignments", () => {
  const rows = [
    { id: 1, company: "甲公司", category: "" },
    { id: 2, company: "甲公司", category: "客戶" },
    { id: 3, company: "乙公司", category: "" },
    { id: 4, company: "", category: "" },
    { id: 5, company: "丙公司", category: "" },
  ];

  test("company match merges with existing tags, id match works", () => {
    const plan = planTagAssignments(rows, [
      { tags: ["資訊科技"], companies: ["甲公司"], ids: [4] },
      { tags: ["建設工程", "文化協會"], companies: ["乙公司"], ids: [] },
    ]);
    expect(plan.total).toBe(5);
    expect(plan.taggedCards).toBe(4);
    expect(plan.untaggedIds).toEqual([5]);
    expect(plan.updates).toEqual([
      { id: 1, category: "資訊科技" },
      { id: 2, category: "客戶、資訊科技" },
      { id: 3, category: "建設工程、文化協會" },
      { id: 4, category: "資訊科技" },
    ]);
    expect(plan.tagCounts).toEqual([
      { tag: "客戶", count: 1 },
      { tag: "資訊科技", count: 3 },
      { tag: "文化協會", count: 1 },
      { tag: "建設工程", count: 1 },
    ]);
    expect(plan.unmatchedCompanies).toEqual([]);
    expect(plan.unmatchedIds).toEqual([]);
  });

  test("unmatched companies and ids are reported, nothing guessed", () => {
    const plan = planTagAssignments(rows, [
      { tags: ["資訊科技"], companies: ["不存在公司"], ids: [999] },
    ]);
    expect(plan.updates).toEqual([]);
    expect(plan.unmatchedCompanies).toEqual(["不存在公司"]);
    expect(plan.unmatchedIds).toEqual([999]);
    expect(plan.untaggedIds).toEqual([1, 3, 4, 5]);
  });

  test("re-running the same groups changes nothing", () => {
    const groups = [
      { tags: ["資訊科技"], companies: ["甲公司"], ids: [] },
    ];
    const once = planTagAssignments(rows, groups);
    const after = rows.map((row) => ({
      ...row,
      category:
        once.updates.find((u) => u.id === row.id)?.category ?? row.category,
    }));
    expect(planTagAssignments(after, groups).updates).toEqual([]);
  });
});

// 併發寫入（2027-01-02 code review P2）：以假 store 模擬
// id＋version 條件式寫入，寫入前注入同時發生的編輯／刪除，
// 驗證貼標重讀重併、不以舊 snapshot 覆寫。
describe("applyBatchTags concurrency", () => {
  type FakeRow = VersionedTagRow & { notes: string };
  const makeStore = (rows: FakeRow[]) =>
    new Map(rows.map((row) => [row.id, { ...row }]));
  // 條件式寫入替身：version 相符才落地並推進 version；
  // beforeWrite 可在每次寫入前注入併發修改。
  const conditionalWriter = (
    store: Map<number, FakeRow>,
    beforeWrite?: (attempt: number) => void,
  ) => {
    let attempt = 0;
    return async (updates: readonly TagUpdate<FakeRow>[]) => {
      beforeWrite?.(attempt++);
      const written = new Set<number>();
      for (const update of updates) {
        const current = store.get(update.id);
        if (!current || current.version !== update.row.version) continue;
        current.category = update.category;
        current.version++;
        written.add(update.id);
      }
      return written;
    };
  };
  const readRowsOf = (store: Map<number, FakeRow>) => async () =>
    [...store.values()].map((row) => ({ ...row }));
  const groups = [{ tags: ["資訊科技"], companies: ["甲公司"], ids: [] }];

  test("concurrent edit is merged into, never overwritten", async () => {
    const store = makeStore([
      { id: 1, company: "甲公司", category: "", version: 1, notes: "" },
      { id: 2, company: "甲公司", category: "客戶", version: 3, notes: "" },
    ]);
    const { plan, updatedIds } = await applyBatchTags({
      groups,
      readRows: readRowsOf(store),
      writeUpdates: conditionalWriter(store, (attempt) => {
        if (attempt !== 0) return;
        // 貼標讀取後、寫入前：使用者編輯名片 2，加了「朋友」
        // 標籤與備註，version 推進。
        const row = store.get(2);
        if (row) {
          row.category = "客戶、朋友";
          row.notes = "展場認識";
          row.version++;
        }
      }),
    });
    expect(store.get(1)?.category).toBe("資訊科技");
    // 新標籤併入最新 category，同時的編輯（朋友／備註）保留。
    expect(store.get(2)?.category).toBe("客戶、朋友、資訊科技");
    expect(store.get(2)?.notes).toBe("展場認識");
    expect(updatedIds).toEqual(new Set([1, 2]));
    expect(plan.tagCounts).toContainEqual({ tag: "朋友", count: 1 });
    expect(plan.tagCounts).toContainEqual({ tag: "資訊科技", count: 2 });
  });

  test("card deleted mid-batch is not resurrected or counted", async () => {
    const store = makeStore([
      { id: 1, company: "甲公司", category: "", version: 1, notes: "" },
      { id: 2, company: "甲公司", category: "", version: 1, notes: "" },
    ]);
    const { plan, updatedIds } = await applyBatchTags({
      groups,
      readRows: readRowsOf(store),
      writeUpdates: conditionalWriter(store, (attempt) => {
        if (attempt === 0) store.delete(2);
      }),
    });
    expect(store.has(2)).toBe(false);
    expect(plan.total).toBe(1);
    expect(updatedIds).toEqual(new Set([1]));
  });

  test("concurrent writer already added the tag: no rewrite", async () => {
    const store = makeStore([
      { id: 1, company: "甲公司", category: "", version: 1, notes: "" },
    ]);
    const { plan, updatedIds } = await applyBatchTags({
      groups,
      readRows: readRowsOf(store),
      writeUpdates: conditionalWriter(store, (attempt) => {
        if (attempt !== 0) return;
        const row = store.get(1);
        if (row) {
          row.category = "資訊科技";
          row.version++;
        }
      }),
    });
    expect(store.get(1)?.version).toBe(2);
    expect(updatedIds.size).toBe(0);
    expect(plan.tagCounts).toEqual([{ tag: "資訊科技", count: 1 }]);
  });

  test("persistent conflict reports partial progress, writes nothing stale", async () => {
    const store = makeStore([
      { id: 1, company: "甲公司", category: "", version: 1, notes: "" },
      { id: 2, company: "甲公司", category: "", version: 1, notes: "" },
    ]);
    const error = await applyBatchTags({
      groups,
      maxAttempts: 3,
      readRows: readRowsOf(store),
      writeUpdates: conditionalWriter(store, () => {
        // 名片 2 每次都在寫入前被推進 version。
        const row = store.get(2);
        if (row) row.version++;
      }),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BatchTagConflictError);
    const conflict = error as BatchTagConflictError;
    expect(conflict.updatedIds).toEqual(new Set([1]));
    expect(conflict.conflictIds).toEqual([2]);
    expect(conflict.message).toContain("尚有 1 張未貼上");
    expect(store.get(1)?.category).toBe("資訊科技");
    expect(store.get(2)?.category).toBe("");
  });

  test("nothing to update: writer is never called", async () => {
    const store = makeStore([
      { id: 1, company: "甲公司", category: "資訊科技", version: 1, notes: "" },
    ]);
    const { plan, updatedIds } = await applyBatchTags({
      groups,
      readRows: readRowsOf(store),
      writeUpdates: async () => {
        throw new Error("must not be called");
      },
    });
    expect(plan.updates).toEqual([]);
    expect(updatedIds.size).toBe(0);
  });
});

describe("multi-tag round trips", () => {
  test("vCard CATEGORIES carries every tag plus 名片快手, import restores", () => {
    const fields = {
      ...EMPTY,
      surname: "王",
      givenName: "小明",
      category: "客戶、資訊科技、建設工程",
    };
    const vcard = buildVCard(fields);
    expect(vcard).toContain(
      "CATEGORIES;CHARSET=UTF-8:客戶,資訊科技,建設工程,名片快手",
    );
    const [imported] = parseVCardImport(vcard);
    expect(imported?.fields.category).toBe("客戶、資訊科技、建設工程");
  });

  test("backup categories string and array both import as multi-tag", () => {
    const [fromString] = normalizeImport({
      cards: [{ fn: "王小明", categories: "客戶、資訊科技" }],
    });
    expect(fromString?.fields.category).toBe("客戶、資訊科技");
    const [fromArray] = normalizeImport({
      cards: [{ fn: "王小明", categories: ["客戶", "資訊科技", "名片快手"] }],
    });
    expect(fromArray?.fields.category).toBe("客戶、資訊科技");
  });

  test("many tags survive import past the old 50-char cap", () => {
    const all = joinTags(INDUSTRY_TAGS);
    expect(all.length).toBeGreaterThan(50);
    const [imported] = normalizeImport({
      cards: [{ fn: "王小明", categories: all }],
    });
    expect(imported?.fields.category).toBe(all);
  });
});
