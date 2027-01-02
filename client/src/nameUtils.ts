// 姓名／英文名拆分、筆劃分群（原 App.tsx 拆分，行為不變）。
import { type CardSummary } from "./cardTypes";
import { strokeCountOf } from "./strokeCounts";

// Compound surnames (複姓) recognised when splitting a full Chinese name
// into 姓 + 名. Keep in sync with the server list (server/src/deriveCard.ts) and migration 0003.
export const COMPOUND_SURNAMES = [
  "歐陽", "司馬", "上官", "諸葛", "夏侯", "東方", "皇甫", "尉遲",
  "公孫", "慕容", "長孫", "宇文", "司徒", "司空", "令狐", "鍾離",
  "子車", "亓官", "司寇", "巫馬", "公西", "穀梁", "拓跋", "軒轅",
  "段干", "百里", "呼延", "東郭", "南門", "梁丘", "左丘", "東門",
  "西門", "南宮", "第五", "范姜", "張簡",
];

export function splitName(full: string): { surname: string; givenName: string } {
  const name = full.trim();
  if (!name) return { surname: "", givenName: "" };
  if (/\s/.test(name)) {
    const parts = name.split(/\s+/);
    if (/^[A-Za-z'’-]+$/.test(name.replace(/\s/g, "")) && parts.length > 1) {
      return {
        surname: parts[parts.length - 1] ?? "",
        givenName: parts.slice(0, -1).join(" "),
      };
    }
    return { surname: "", givenName: "" };
  }
  const compound = COMPOUND_SURNAMES.find(
    (s) => name.startsWith(s) && name.length > s.length,
  );
  if (compound) {
    return { surname: compound, givenName: name.slice(compound.length) };
  }
  return { surname: name.slice(0, 1), givenName: name.slice(1) };
}

export function fullName(f: { name: string; surname: string; givenName: string }): string {
  const surname = f.surname.trim();
  const givenName = f.givenName.trim();
  if (surname || givenName) {
    return surname && givenName && /^[A-Za-z]/.test(surname)
      ? `${givenName} ${surname}`
      : `${surname}${givenName}`;
  }
  return f.name.trim();
}


// English name split into surnameEn/givenNameEn (2026-12-26 user
// report「英文姓名沒有拆出姓和名」): the edit form has 英文姓／
// 英文名 fields, detail/list show the composed form (given +
// surname), and nameEn is retained as that composed form for
// search, vCard FN and old backups. Mirrors the server helpers in
// server/src/deriveCard.ts — keep the two copies in sync. Comma form
// ("Wang, Hsiao-Ming") splits surname-first, name-first and
// nickname forms ("Danny Chen") surname-last, surname-first
// capitals ("CHUANG HSIAO-MING") by known romanised surname, and
// a single word / uncertain string goes whole into givenNameEn.
export const ROMANIZED_SURNAMES = new Set(
  (
    "chen lin huang chang lee wang wu liu tsai yang hsu cheng hsieh " +
    "kuo hung chou chiu liao lai ho hsiao lo chiang su yeh tseng " +
    "chuang chao chu fan feng hsia hu kao li ma pan peng shen shih " +
    "sun tai tang tsao tu wei wen yao yen yu yuan chien chin chung " +
    "hsu hwang kao kuo kwok lam lau leung liang liao lin loh low " +
    "lui mok ng ong ou pang pei pu qiu ren shao shih siao soh soong " +
    "sung tan teh teng teo thong tiong tsang tsao tse tseng tsui " +
    "tung wong woo wu xie xu yang yao ye yeh yip yiu yu yuan yue " +
    "zhang zhao zheng zhou zhu zhuang zou"
  ).split(" "),
);

export function splitEnglishName(full: string): {
  surnameEn: string;
  givenNameEn: string;
} {
  const name = full.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!name) return { surnameEn: "", givenNameEn: "" };
  const commaParts = name.split(/[,，]/).map((part) => part.trim());
  if (commaParts.length > 1 && commaParts[0] && commaParts[1]) {
    return {
      surnameEn: commaParts[0],
      givenNameEn: commaParts.slice(1).filter(Boolean).join(", "),
    };
  }
  const tokens = name.split(" ");
  const wordLike = (token: string) => /^[A-Za-z][A-Za-z'’.-]*$/.test(token);
  if (!tokens.every(wordLike)) {
    return { surnameEn: "", givenNameEn: name };
  }
  if (tokens.length === 1) {
    return { surnameEn: "", givenNameEn: tokens[0] ?? "" };
  }
  const suffixes = new Set(["jr", "sr", "ii", "iii", "iv", "phd", "md", "esq"]);
  const lastKey = (tokens[tokens.length - 1] ?? "")
    .toLowerCase()
    .replace(/\./g, "");
  if (tokens.length >= 3 && suffixes.has(lastKey)) {
    return {
      surnameEn: tokens.slice(-2).join(" "),
      givenNameEn: tokens.slice(0, -2).join(" "),
    };
  }
  const first = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  const firstKey = first.toLowerCase().replace(/[-.]/g, "");
  const firstAllCaps = /^[A-Z][A-Z'’-]+$/.test(first);
  if (
    ROMANIZED_SURNAMES.has(firstKey) &&
    (second.includes("-") || firstAllCaps)
  ) {
    return { surnameEn: first, givenNameEn: tokens.slice(1).join(" ") };
  }
  return {
    surnameEn: tokens[tokens.length - 1] ?? "",
    givenNameEn: tokens.slice(0, -1).join(" "),
  };
}

export function composeEnglishName(surnameEn: string, givenNameEn: string): string {
  return [givenNameEn.trim(), surnameEn.trim()].filter(Boolean).join(" ");
}

// Parts win when present (the edit form sends both parts plus a
// nameEn composed from them, so clearing both really clears);
// otherwise the whole string is split (legacy rows, old backups,
// AI results without parts) and nameEn recomposed from the parts.
export function deriveEnglishNameParts(f: {
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
}): { nameEn: string; surnameEn: string; givenNameEn: string } {
  const surnameEn = f.surnameEn.trim();
  const givenNameEn = f.givenNameEn.trim();
  if (surnameEn || givenNameEn) {
    return {
      nameEn: composeEnglishName(surnameEn, givenNameEn),
      surnameEn,
      givenNameEn,
    };
  }
  const parts = splitEnglishName(f.nameEn);
  return {
    nameEn: composeEnglishName(parts.surnameEn, parts.givenNameEn),
    ...parts,
  };
}

export function englishName(f: {
  nameEn: string;
  surnameEn: string;
  givenNameEn: string;
}): string {
  return deriveEnglishNameParts(f).nameEn;
}

// 筆劃分群（姓氏／公司首字共用）：筆劃數查 strokeCounts.ts
// 的全字庫完整筆劃表（2026-12-27 使用者「把名片以公司筆劃
// 排序，發現很多都沒有按照筆劃歸類？不能下載筆劃表來排序
// 嗎？」——舊手寫姓氏表 322 字加公司首字補表 22 字，表外
// 首字全落入「其他」；甯／符／叢先前逐字補表也是同一原因）。
// 查不到筆劃的英文字母歸 A-Z，其餘（數字、標點、造字）
// 歸「其他」排最後。複姓以首字筆劃分群。

// indexKey/indexLabel/indexName 描述右側筆劃索引：依筆劃模式每組
// 一項；依公司模式同筆劃的多個公司組共用一項，跳至該筆劃的
// 第一個公司組，捲動到任一同筆劃公司組都高亮該項。
export type CardGroup = {
  key: string;
  label: string;
  indexKey: string;
  indexLabel: string;
  indexName: string;
  cards: CardSummary[];
};

// 分群方式（2026-12-25 使用者「我也希望能按照公司分群排列」）：
// 依筆劃（姓氏筆劃，預設）／依公司，選擇記在 localStorage。
export type GroupMode = "stroke" | "company";

// 整個字串逐字依筆劃排列（2026-12-27 使用者「改整個字串依
// 筆劃排列」）：先前只以首字筆劃分組，組內依名稱字碼序
// （localeCompare），第二字起不看筆劃。現逐字比較筆劃數：
// 第一字筆劃相同（不論是否同字）就比第二字，依此類推；
// 筆劃序列全同才以字碼序定序；一字串是另一字串的前綴時
// 短的在前。查不到筆劃的字元排在漢字之後：英文字母依字母
// 序（不分大小寫，大小寫差異留待最後字碼序），其餘（數字、
// 標點、空格、表外造字）最後依字碼序，與分組的 A-Z／其他
// 順序一致。姓氏組內姓名、公司組間公司名共用此比較。
export function compareByStroke(a: string, b: string): number {
  const charsA = [...a.normalize("NFKC")];
  const charsB = [...b.normalize("NFKC")];
  const shared = Math.min(charsA.length, charsB.length);
  for (let i = 0; i < shared; i++) {
    const ca = charsA[i] ?? "";
    const cb = charsB[i] ?? "";
    if (ca === cb) continue;
    const sa = strokeCountOf(ca);
    const sb = strokeCountOf(cb);
    if (sa !== undefined && sb !== undefined) {
      if (sa !== sb) return sa - sb;
      continue; // 同筆劃不同字：比下一字
    }
    if (sa !== undefined) return -1;
    if (sb !== undefined) return 1;
    const letterA = /^[A-Za-z]$/.test(ca);
    const letterB = /^[A-Za-z]$/.test(cb);
    if (letterA && letterB) {
      const lowerA = ca.toLowerCase();
      const lowerB = cb.toLowerCase();
      if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
      continue;
    }
    if (letterA) return -1;
    if (letterB) return 1;
    return ca < cb ? -1 : 1;
  }
  if (charsA.length !== charsB.length) return charsA.length - charsB.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortCardsByName(list: CardSummary[]): CardSummary[] {
  const display = (c: CardSummary) =>
    fullName(c) || englishName(c) || c.company;
  return [...list].sort(
    (a, b) =>
      compareByStroke(display(a), display(b)) ||
      // 同名不同公司（不同身份都保留）：再依公司名筆劃定序。
      compareByStroke(a.company, b.company) ||
      a.id - b.id,
  );
}

// Group cards by surname stroke count (ascending), then A-Z for
// English names, then 其他 (unknown surname / company only) last.
// Within a group, the whole name sorts character by character by
// stroke count (compareByStroke).
export function groupCardsBySurnameStroke(cards: CardSummary[]): CardGroup[] {
  const buckets = new Map<string, CardSummary[]>();
  for (const card of cards) {
    const surname =
      card.surname.trim() || splitName(card.name).surname ||
      deriveEnglishNameParts(card).surnameEn || englishName(card);
    const first = [...surname.normalize("NFKC")][0] ?? "";
    const strokes = strokeCountOf(first);
    const key = strokes
      ? String(strokes)
      : /^[A-Za-z]/.test(first)
        ? "az"
        : "other";
    const bucket = buckets.get(key);
    if (bucket) bucket.push(card);
    else buckets.set(key, [card]);
  }
  const sortCards = sortCardsByName;
  const groups: CardGroup[] = [];
  const strokeKeys = [...buckets.keys()]
    .filter((k) => k !== "az" && k !== "other")
    .sort((a, b) => Number(a) - Number(b));
  for (const key of strokeKeys) {
    groups.push({
      key,
      label: `${key} 畫`,
      indexKey: key,
      indexLabel: key,
      indexName: `${key} 畫`,
      cards: sortCards(buckets.get(key) ?? []),
    });
  }
  if (buckets.has("az")) {
    groups.push({ key: "az", label: "A-Z", indexKey: "az", indexLabel: "A", indexName: "A-Z", cards: sortCards(buckets.get("az") ?? []) });
  }
  if (buckets.has("other")) {
    groups.push({ key: "other", label: "其他", indexKey: "other", indexLabel: "他", indexName: "其他", cards: sortCards(buckets.get("other") ?? []) });
  }
  return groups;
}

// Company first-character stroke bucket for ordering + the side
// index: numeric strokes ascending, then A-Z (English), then 其他
// (unknown first character). 未填公司 is handled separately, last.
export function companyStrokeBucket(company: string): {
  order: number;
  indexKey: string;
  indexLabel: string;
  indexName: string;
} {
  const first = [...company.normalize("NFKC")][0] ?? "";
  const strokes = strokeCountOf(first);
  if (strokes) {
    return {
      order: strokes,
      indexKey: String(strokes),
      indexLabel: String(strokes),
      indexName: `${strokes} 畫`,
    };
  }
  if (/^[A-Za-z]/.test(first)) {
    return { order: 100, indexKey: "az", indexLabel: "A", indexName: "A-Z" };
  }
  return { order: 101, indexKey: "other", indexLabel: "他", indexName: "其他" };
}

// Group cards by company name exactly as stored (trimmed only):
// different spellings of the same company are NOT merged. Groups
// sort by first-character stroke bucket (for the side index),
// then the whole company name character by character by stroke
// count (compareByStroke); cards within a group by name likewise;
// cards with no company go into「未填公司」last. Keys are
// index-based so company names with spaces/commas never reach
// DOM ids.
export function groupCardsByCompany(cards: CardSummary[]): CardGroup[] {
  const buckets = new Map<string, CardSummary[]>();
  for (const card of cards) {
    const company = card.company.trim();
    const bucket = buckets.get(company);
    if (bucket) bucket.push(card);
    else buckets.set(company, [card]);
  }
  const companies = [...buckets.keys()]
    .filter((company) => company !== "")
    .sort(
      (a, b) =>
        companyStrokeBucket(a).order - companyStrokeBucket(b).order ||
        compareByStroke(a, b),
    );
  const groups: CardGroup[] = companies.map((company, index) => {
    const bucket = companyStrokeBucket(company);
    return {
      key: `company-${index}`,
      label: company,
      indexKey: bucket.indexKey,
      indexLabel: bucket.indexLabel,
      indexName: bucket.indexName,
      cards: sortCardsByName(buckets.get(company) ?? []),
    };
  });
  if (buckets.has("")) {
    groups.push({
      key: "company-none",
      label: "未填公司",
      indexKey: "none",
      indexLabel: "未",
      indexName: "未填公司",
      cards: sortCardsByName(buckets.get("") ?? []),
    });
  }
  return groups;
}

