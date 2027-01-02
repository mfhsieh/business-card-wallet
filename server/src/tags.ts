// 標籤（原「分類」欄位 category）：同一組、可複選（2026-12-31
// 使用者「直接把所有 tag 都放一起就好」）。預設例示第一個是
// 「常用」（同日使用者「預設標籤第一個加入『常用』」，代替收藏
// 置頂），其後是關係標籤客戶／廠商／夥伴／同事／朋友／其他
// （同日使用者確認：全新、尚無名片時看到的就是這七項，
// 「合作夥伴」縮為兩字的「夥伴」）；
// 產業標籤不在預設例示中，只由「建議產業標籤」按鈕或批次貼標
// 加入，但已用到的產業標籤仍保留顯示（表單 chips 與列表篩選
// 都含全部已用標籤，排序見 sortTags）。
// 儲存沿用 category 文字欄，以「、」串接多個標籤——備份匯入與
// vCard CATEGORIES 本來就以 [,，、] 拆分、匯出時逐一列出，
// 既有單一值即單一標籤，無需遷移。Client 與 server 共用本檔
// （同 normalize.ts 的共用方式），避免兩邊拆法不一致。

// 產業標籤（「建議產業標籤」按鈕的判斷範圍，見 suggestTags.ts；
// 不是預設例示，已用者才出現在 chips／篩選列）。
export const INDUSTRY_TAGS = [
  "政府機關",
  "資訊科技",
  "金融保險",
  "會計稅務",
  "教育研究",
  "醫療健康",
  "電信通訊",
  "媒體出版",
  "製造業",
  "專業服務",
  "文化協會",
  "交通觀光",
  "能源環境",
  "食品消費",
  "建設工程",
] as const;

// 「常用」標籤（代替收藏置頂）：預設例示第一項，列表篩選列
// 亦單獨提前（見 splitFilterTags）。
export const FAVORITE_TAG = "常用";

// 預設例示標籤：表單 chips 永遠先顯示這七項（尚無任何名片時
// 就只有這七項，「常用」在第一個），已用標籤接在後面
// （見 CardForm chips 組法）；列表篩選列排序亦以此序為準，
// 「常用」一旦被使用就排在標籤最前（篩選列僅次於「全部」、
// 在「新增」之前，見 splitFilterTags）。
export const TAG_PRESETS: readonly string[] = [
  FAVORITE_TAG,
  "客戶",
  "廠商",
  "夥伴",
  "同事",
  "朋友",
  "其他",
];

// category 欄上限：預設例示與 15 個產業標籤全選約 91 字，
// 自訂標籤再留餘裕。
// 原單一分類上限 50 字，複選後不敷使用（全路徑統一引用本常數）。
export const CATEGORY_LIMIT = 500;

export const TAG_SEPARATOR = "、";

// 拆出標籤清單：以 ,，、 分隔、去空白、去重（保留首次出現順序）。
export function parseTags(category: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of category.split(/[,，、]/)) {
    const tag = part.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

// 串回儲存形式；超過上限時整顆標籤捨棄（不截斷出半個標籤）。
export function joinTags(tags: readonly string[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag || seen.has(tag)) continue;
    const next = length === 0 ? tag.length : length + 1 + tag.length;
    if (next > CATEGORY_LIMIT) continue;
    seen.add(tag);
    kept.push(tag);
    length = next;
  }
  return kept.join(TAG_SEPARATOR);
}

// 儲存前正規化：分隔符統一為「、」、去重、套上限。
export function normalizeCategory(category: string): string {
  return joinTags(parseTags(category));
}

// chips 點選切換：已選則移除、未選則加上（加在最後，順序即點選序）。
export function toggleTag(category: string, tag: string): string {
  const tags = parseTags(category);
  return tags.includes(tag)
    ? joinTags(tags.filter((t) => t !== tag))
    : joinTags([...tags, tag]);
}

// 把建議標籤併入既有標籤（產業標籤建議按鈕用）：只加不
// 移除，使用者已選／自訂者原樣保留；added 是實際新增者，
// 供畫面回報「已加入」或「已選、未新增」。
export function mergeTags(
  category: string,
  additions: readonly string[],
): { category: string; added: string[] } {
  const existing = parseTags(category);
  const merged = joinTags([...existing, ...parseTags(joinTags(additions))]);
  const added = parseTags(merged).filter((tag) => !existing.includes(tag));
  return { category: merged, added };
}

// 標籤清單排序：預設例示依 TAG_PRESETS 順序，已用產業標籤
// 依 INDUSTRY_TAGS 順序次之（保留顯示且順序穩定，不因退出
// 預設例示而散成字序），其餘自訂標籤最後依字序。
export function sortTags(tags: readonly string[]): string[] {
  const rank = (tag: string) => {
    const preset = TAG_PRESETS.indexOf(tag);
    if (preset !== -1) return preset;
    const industry = INDUSTRY_TAGS.indexOf(
      tag as (typeof INDUSTRY_TAGS)[number],
    );
    return industry === -1
      ? TAG_PRESETS.length + INDUSTRY_TAGS.length
      : TAG_PRESETS.length + industry;
  };
  return [...new Set(tags)].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b, "zh-Hant"),
  );
}

// 列表篩選列順序（2027-01-02 使用者「分類標籤，全部、常用、
// 新增...」，附截圖指當時順序為全部／最近新增／常用）：
// 「全部」之後先「常用」、再「新增」（原「最近新增」，
// 同日使用者「『最近新增』改成『新增』」）、其餘標籤依既有
// sortTags 順序接在後面。「常用」未被任何名片使用時篩選列
// 不列它（篩選列只列已用標籤），「新增」遞補緊接
// 「全部」。本函式只把已用標籤拆成提前的「常用」與其餘，
// 「全部／新增」兩個非標籤選項由列表畫面插入。
export function splitFilterTags(tags: readonly string[]): {
  favoriteTag: string | null;
  otherTags: string[];
} {
  const unique = [...new Set(tags)];
  return {
    favoriteTag: unique.includes(FAVORITE_TAG) ? FAVORITE_TAG : null,
    otherTags: unique.filter((tag) => tag !== FAVORITE_TAG),
  };
}
