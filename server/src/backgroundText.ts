// 背景摘要引用對齊、長度裁切與「查無人物」判定（原 actions.ts 拆分）。

// Person section of a background summary ("人物：…\n公司：…").
// Text without the 人物 label is treated as one whole section, so a
// label-less substantive summary still counts as existing content
// worth preserving.
function personSection(background: string): string {
  const match = background.match(/人物\s*[：:]\s*([\s\S]*)/);
  const rest = match?.[1] ?? background;
  const companyAt = rest.search(/\n\s*公司\s*[：:]/);
  return (companyAt >= 0 ? rest.slice(0, companyAt) : rest).trim();
}

function cleanedPersonText(background: string): string {
  return personSection(background)
    .replace(/\[\d+\]/g, "")
    .replace(/\s+/g, "");
}

// A result whose person section says nothing was found — in any
// wording, not just the exact prompted sentence (2026-12-26 某名片
// manual re-query: the inline summary wrote a 查無 variant that
// missed the exact-phrase check, so it was stored as a success,
// overwriting the already-researched background and clearing the
// research status without deep research ever running). A short
// person section counts too: the prompts ask for 2–4 sentences, so
// a near-empty person section is a no-find, not an update. A long
// person section that merely mentions 查無 in passing (e.g. 查無
// 不良紀錄） is substantive and does not match.
const NO_PERSON_PATTERN =
  /查無|查不到|未找到|找不到|無公開資料|沒有公開資料|未有公開資料|無可對應/;
// A no-find verdict leads the person section （查無…／未找到…／公開
// 網路上查無…); the same words deep inside a long section are an
// incidental mention, not a verdict.
function isNoPersonText(person: string): boolean {
  if (person.length < 20) return true;
  const match = person.match(NO_PERSON_PATTERN);
  return (
    match !== null &&
    (match.index ?? 0) <= 12 &&
    person.length <= 100
  );
}
export function isNoPersonBackground(background: string): boolean {
  return isNoPersonText(cleanedPersonText(background));
}

// An existing background with real person content. A 查無 result
// must never overwrite it: the re-query keeps the old text and
// persists "kept" status so reopening shows the kept notice
// rather than a failure (2026-12-26).
export function hasSubstantivePersonBackground(background: string): boolean {
  const person = cleanedPersonText(background);
  return person.length >= 20 && !isNoPersonText(person);
}
import {
  normalizeTaiChar,
  separateBackgroundSections,
} from "./normalize";
import { BACKGROUND_LIMIT } from "./cardSchema";

// Align a background summary's [n] citations with its source list
// by the citations actually written, in first-citation order
// (code review 2026-12-26: the model's usedSourceIndexes / the
// deep-research agent's source order and the markers in the text
// could disagree, leaving [n] pointing at the wrong source).
// Uncited sources are dropped, duplicate URLs collapse to one
// entry, and a marker whose source is missing, out of range or
// not https loses the marker instead of pointing elsewhere — so
// stored markers and the stored list always correspond 1:1.
export function alignBackgroundCitations(
  background: string,
  sources: { title: string; url: string }[],
): { background: string; sources: { title: string; url: string }[] } {
  const aligned: { title: string; url: string }[] = [];
  const newIndexByOld = new Map<number, number>();
  const newIndexByUrl = new Map<string, number>();
  for (const match of background.matchAll(/\[(\d+)\]/g)) {
    const oldIndex = Number(match[1]);
    if (newIndexByOld.has(oldIndex)) continue;
    const source = sources[oldIndex - 1];
    const url = source?.url.trim() ?? "";
    if (!source || !isSafeHttpsUrl(url)) continue;
    const existing = newIndexByUrl.get(url);
    if (existing !== undefined) {
      newIndexByOld.set(oldIndex, existing);
    } else if (aligned.length < 20) {
      aligned.push({
        // Title cap matches sourceSchema (1000): a stored
        // source re-imported through fitBackground is not
        // silently shortened (2027-01-03 evaluation).
        title: normalizeTaiChar(source.title).slice(0, 1000),
        url,
      });
      newIndexByUrl.set(url, aligned.length);
      newIndexByOld.set(oldIndex, aligned.length);
    }
  }
  const renumbered = background
    .replace(/\[(\d+)\]/g, (_match, digits: string) => {
      const next = newIndexByOld.get(Number(digits));
      return next !== undefined ? `[${next}]` : "";
    })
    // A dropped marker can leave "事實 。" behind.
    .replace(/[ \t]+(?=[，。；：、！？])/g, "");
  return { background: renumbered, sources: aligned };
}

// Fit a background summary to the storage limit (code review
// 2026-12-26: inference-written backgrounds were stored unbounded,
// then the next saveCard/read-back failed the 8000-char schema).
// Truncation happens before citation alignment so markers past
// the cut never enter the source list, and a marker sliced in
// half at the cut is dropped whole.
export function fitBackground(
  background: string,
  sources: { title: string; url: string }[],
): { background: string; sources: { title: string; url: string }[] } {
  // 人物／公司段間空一行，先分段再裁切（同 deriveCardFields）。
  const separated = separateBackgroundSections(background);
  const fitted =
    separated.length > BACKGROUND_LIMIT
      ? separated.slice(0, BACKGROUND_LIMIT).replace(/\[\d*$/, "")
      : separated;
  let result = alignBackgroundCitations(fitted, sources);
  if (result.background.length > BACKGROUND_LIMIT) {
    // Renumbering itself grew the text past the limit ([9]→[10]
    // repeatedly): cut the aligned text and re-align; markers
    // are already sequential, so this pass cannot grow it again.
    result = alignBackgroundCitations(
      result.background.slice(0, BACKGROUND_LIMIT).replace(/\[\d*$/, ""),
      result.sources,
    );
  }
  return result;
}

// ---- 來源 URL 與同名佐證（2026-12-27 第二次 code review
// P2 prompt/href 注入＋同名佐證偏弱）----

// 來源連結只接受形狀完整的 https URL：無空白／控制字元、
// 有 hostname、不含帳密（user:pass@host）。先前只驗
// startsWith("https://")，https:// 後面接什麼都放行。
export function isSafeHttpsUrl(value: string): boolean {
  const url = value.trim();
  if (!url || url.length > 4000 || /[\s\u0000-\u001f\u007f]/.test(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.includes(".") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

// 公司／機關名稱看起來是政府機關（.gov.tw 來源才算官方
// 佐證；私人公司名片不因同名者出現在政府網站就成立）。
export function isGovernmentCompany(company: string): boolean {
  return /部|署|局|中心|政府|院|公所|縣政府|市政府/.test(company);
}

// 常見職稱本身不構成佐證（同名＋「經理」到處都是）；
// 具體職稱（資安長、副執行長、資訊處處長等）才算。
const GENERIC_TITLES = new Set([
  "經理", "主任", "專員", "工程師", "顧問", "教授", "副教授",
  "助理教授", "講師", "研究員", "副研究員", "助理研究員",
  "董事長", "總經理", "副總經理", "執行長", "處長", "副處長",
  "科長", "組長", "店長", "負責人", "代表", "理事", "監事",
  "秘書", "助理", "業務", "行銷", "會計", "律師", "醫師",
  "藥師", "建築師", "設計師", "記者", "編輯", "校長", "院長",
  "所長", "局長", "署長", "部長", "次長", "委員", "主席",
  "會長", "社長", "廠長", "課長", "股長", "技士", "技正",
  "專門委員", "職員", "先生", "女士", "小姐", "博士",
]);

const GENERIC_DEPARTMENTS = new Set([
  "資訊部", "資訊處", "資訊科", "資訊室", "資訊中心",
  "人事部", "人事處", "人事室", "行政部", "行政處", "行政室",
  "財務部", "財務處", "會計部", "會計室", "業務部", "業務處",
  "行銷部", "行銷處", "研發部", "研發處", "工程部", "工程處",
  "客服部", "客服中心", "管理部", "管理處", "秘書室", "辦公室",
  "總經理室", "董事長室", "法務部", "法務室", "採購部", "製造部",
  "生產部", "品質部", "品保部", "企劃部", "公關部", "稽核室",
]);

export function isSpecificDepartment(department: string): boolean {
  const dept = department.trim().replace(/\s+/g, "");
  if (!dept || GENERIC_DEPARTMENTS.has(dept)) return false;
  // Short unit names are common across organisations; a longer
  // named unit (e.g. 資訊安全處、數位金融部) is meaningful alone.
  return dept.length >= 5;
}

export function isCorroboratedPersonHit(hit: {
  nameHit: boolean;
  companyHit: boolean;
  deptHit: boolean;
  department?: string;
  title: string;
  titleHit: boolean;
  cardDomainHit: boolean;
  govHost: boolean;
  companyIsGov: boolean;
}): boolean {
  if (!hit.nameHit) return false;
  if (hit.companyHit || hit.cardDomainHit) return true;
  if (hit.govHost && hit.companyIsGov) return true;
  const title = hit.title.trim();
  const specificTitle =
    hit.titleHit && title.length >= 3 && !GENERIC_TITLES.has(title);
  if (specificTitle) return true;
  if (!hit.deptHit || !hit.titleHit) return false;
  // Department alone never corroborates (M11 residual), and a
  // generic department + generic title （資訊部＋經理） is just
  // as common: that combination must not corroborate either
  // (2027-01-02 second residual review). Only a specific
  // department together with a title hit counts here; a
  // specific title already returned above.
  return isSpecificDepartment(hit.department ?? "");
}
