// 檢查更新（2026-12-28 使用者「我想在授權頁有個偵測 repo
// 有沒有新版的功能。在使用者同意時，就可以更新版本。檢查是否
// 有更版時，會判斷是程式修正或文件，如 md 檔修正，如果只是
// md 檔，那就不會顯示有新版」，同日補充「單純有 commit 的
// 版號就好」）：版本只用 commit 識別，不另設版號。
//
// CURRENT_COMMIT 是本空間目前程式碼對應的 repo commit（完整
// SHA），屬部署狀態、不是程式碼內容：repo 版此值為空字串
// 佔位，由建置或更新時寫入實際 commit（2026-12-31 使用者
// 「照建議改：repo 改佔位、檢查邏輯處理未設定」——repo 內
// 寫任何實際值都必然落後寫它的那個 commit，只會造成混淆）。
// 未設定（空字串）時檢查直接回 unknown「版號未設定，無法
// 檢查更新」，不打 API、不提示更新：漏設的結果是檢查停用，
// 而不是誤提示有新版。
// 檢查時以 GitHub compare API 比對 CURRENT_COMMIT 與
// repo main 最新狀態：
// - 相同（identical）→ 已是最新版。
// - main 較新（ahead）→ 看變更檔案：全部是 .md 文件檔時視為
//   無新版（不顯示有新版）；只要有一個非 .md 檔案（程式、
//   設定、migration、圖片等）才顯示有新版可用。
// - behind／diverged（目前 commit 不在 main 歷史上，例如
//   repo 改寫歷史）→ 無法判斷，誠實回報 unknown，不猜。
//
// 發現程式新版後不在空間內直接送出更新請求（2026-12-28
// 使用者「直接在空間中更新，使用者很難搞清楚發生什麼事。
// 改變更新方式：發現版本更新後，直接要求使用者複製指令，
// 到對話窗下指令更新」）：版本更新區塊直接顯示
// buildUpdateInstruction 產生的指令，請使用者複製後貼到
// Muse 對話窗送出。指令寫明更新完成後必須把
// CURRENT_COMMIT 改為新版 commit 的完整 SHA，否則下次檢查
// 會再次提示同一版。
//
// 本模組不含任何名片資料；fetch 只打 GitHub 公開 API 的
// compare 端點（未登入額度 60 次／小時／IP，故只在進入後
// 背景自動檢查一次（前端 1 小時快取節流）或使用者按
// 「檢查更新」時呼叫，不輪詢）。

export const UPDATE_REPO = "mfhsieh/business-card-wallet";
export const UPDATE_REPO_URL =
  "https://github.com/mfhsieh/business-card-wallet";
export const UPDATE_BRANCH = "main";

// repo 版此值為空字串佔位：版號是部署狀態、不是程式碼
// 內容，repo 內寫任何實際 commit 都必然落後寫它的那個
// commit，只會造成混淆。建置（重建）或更新空間時，必須
// 改為實際取用的 repo commit 完整 SHA，不可留空、不可填
// 其他版本；留空時設定頁顯示「版號未設定」，檢查回
// unknown 且不提示更新。此後 repo 若只有 .md 變更，檢查
// 仍顯示已是最新版；有程式變更才提示更新。
export const CURRENT_COMMIT = "";

const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;

function isFullCommitSha(value: unknown): value is string {
  return typeof value === "string" && FULL_SHA_PATTERN.test(value);
}

export function shortCommit(sha: string): string {
  return sha.slice(0, 7);
}

export type UpdateCheckStatus =
  | "up-to-date"
  | "update-available"
  | "unknown"
  | "error";

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  /** 本空間目前 commit（完整 SHA，見 CURRENT_COMMIT；版號未設定時為 ""）。 */
  currentCommit: string;
  /**
   * repo main 最新 commit（完整 SHA）。compare 回傳的 commits
   * 清單上限 250 筆，超過時清單最後一筆不是 HEAD，此時為
   * null（無法確認要更新的版號，不提供複製指令，請使用者
   * 開啟 repo 確認）。
   */
  latestCommit: string | null;
  /** main 比目前 commit 多幾個 commit。 */
  aheadBy: number;
  /** 變更檔案總數（compare 上限 300，超過時為 300）。 */
  changedFileCount: number;
  /** 其中非 .md 的檔案數；大於 0 才算有新版。 */
  codeFileCount: number;
  /** main 較新但變更全是 .md 文件檔（不顯示有新版）。 */
  docOnly: boolean;
  /** 最新 commit 訊息第一行（有新版時顯示；取不到為 ""）。 */
  latestMessage: string;
  /** unknown／error 時給使用者看的說明；其餘為 ""。 */
  message: string;
  checkedAt: string;
}

/**
 * Validate an update-check result read back from client storage.
 * The cache is untrusted (older app versions, manual edits,
 * partial writes): anything not exactly this shape is ignored
 * and rechecked instead of reaching the settings render.
 */
export function parseUpdateCheckResult(
  value: unknown,
): UpdateCheckResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const statuses: UpdateCheckStatus[] = [
    "up-to-date",
    "update-available",
    "unknown",
    "error",
  ];
  if (!statuses.includes(record.status as UpdateCheckStatus)) return null;
  if (
    typeof record.currentCommit !== "string" ||
    (record.currentCommit !== "" && !isFullCommitSha(record.currentCommit))
  ) {
    return null;
  }
  if (
    record.latestCommit !== null &&
    !isFullCommitSha(record.latestCommit)
  ) {
    return null;
  }
  const counts = [
    record.aheadBy,
    record.changedFileCount,
    record.codeFileCount,
  ];
  if (
    counts.some(
      (count) =>
        typeof count !== "number" ||
        !Number.isInteger(count) ||
        count < 0 ||
        count > 1_000_000,
    )
  ) {
    return null;
  }
  if (typeof record.docOnly !== "boolean") return null;
  if (
    typeof record.latestMessage !== "string" ||
    record.latestMessage.length > 500 ||
    typeof record.message !== "string" ||
    record.message.length > 1_000 ||
    typeof record.checkedAt !== "string" ||
    !Number.isFinite(Date.parse(record.checkedAt))
  ) {
    return null;
  }
  if (
    (record.codeFileCount as number) > (record.changedFileCount as number) ||
    (record.docOnly && (record.codeFileCount as number) !== 0) ||
    (record.status === "update-available" &&
      (record.codeFileCount as number) === 0 &&
      (record.changedFileCount as number) < 300)
  ) {
    return null;
  }
  return {
    status: record.status as UpdateCheckStatus,
    currentCommit: record.currentCommit,
    latestCommit: record.latestCommit as string | null,
    aheadBy: record.aheadBy as number,
    changedFileCount: record.changedFileCount as number,
    codeFileCount: record.codeFileCount as number,
    docOnly: record.docOnly,
    latestMessage: record.latestMessage,
    message: record.message,
    checkedAt: record.checkedAt,
  };
}

interface CompareFile {
  filename?: unknown;
  previous_filename?: unknown;
}

function isMarkdownPath(path: string): boolean {
  return /\.md$/i.test(path);
}

/**
 * 分類 compare 的變更檔案：檔名與（改名前的）舊檔名只要有
 * 一個不是 .md，就計為程式變更——例如把程式檔改名成 .md、
 * 或把 .md 改名成程式檔，都不是單純文件修正。
 */
export function classifyChangedFiles(files: CompareFile[]): {
  changedFileCount: number;
  codeFileCount: number;
} {
  let codeFileCount = 0;
  for (const file of files) {
    const names = [file.filename, file.previous_filename].filter(
      (name): name is string => typeof name === "string" && name !== "",
    );
    if (names.length === 0 || names.some((name) => !isMarkdownPath(name))) {
      codeFileCount += 1;
    }
  }
  return { changedFileCount: files.length, codeFileCount };
}

function baseResult(
  status: UpdateCheckStatus,
  checkedAt: string,
  currentCommit: string = CURRENT_COMMIT,
): UpdateCheckResult {
  return {
    status,
    currentCommit,
    latestCommit: null,
    aheadBy: 0,
    changedFileCount: 0,
    codeFileCount: 0,
    docOnly: false,
    latestMessage: "",
    message: "",
    checkedAt,
  };
}

/**
 * 版號未設定（repo 版的空字串佔位未被建置／更新寫入實際
 * commit，或只剩空白）：檢查停用、不提示更新。判斷抽成
 * 可注入參數的函式，測試不必改正式常數 CURRENT_COMMIT。
 */
export function isCurrentCommitUnset(
  currentCommit: string = CURRENT_COMMIT,
): boolean {
  return currentCommit.trim() === "";
}

/** 版號未設定時的檢查結果：unknown，不打 API、不提示更新。 */
export function unsetVersionResult(
  checkedAt: string = new Date().toISOString(),
): UpdateCheckResult {
  return {
    ...baseResult("unknown", checkedAt, ""),
    message: "版號未設定，無法檢查更新",
  };
}

/**
 * 把 GitHub compare 回應判讀為檢查結果。payload 形狀不符
 * （缺 status 等）一律 error，不猜測。
 */
export function evaluateCompare(
  payload: unknown,
  checkedAt: string = new Date().toISOString(),
  currentCommit: string = CURRENT_COMMIT,
): UpdateCheckResult {
  if (typeof payload !== "object" || payload === null) {
    return {
      ...baseResult("error", checkedAt, currentCommit),
      message: "檢查更新失敗：GitHub 回應格式異常，請稍後再試。",
    };
  }
  const data = payload as Record<string, unknown>;
  const status = data.status;
  const aheadBy =
    typeof data.ahead_by === "number" && Number.isFinite(data.ahead_by)
      ? Math.max(0, Math.floor(data.ahead_by))
      : 0;
  const commits = Array.isArray(data.commits) ? data.commits : [];
  const hasFilesArray = Array.isArray(data.files);
  const files = hasFilesArray ? (data.files as CompareFile[]) : [];
  const { changedFileCount, codeFileCount } = classifyChangedFiles(files);

  // commits 清單完整（筆數等於 aheadBy）時最後一筆即 HEAD。
  let latestCommit: string | null = null;
  let latestMessage = "";
  if (aheadBy > 0 && commits.length === aheadBy) {
    const last = commits[commits.length - 1] as
      | Record<string, unknown>
      | undefined;
    if (last && isFullCommitSha(last.sha)) {
      latestCommit = last.sha;
      const commit = last.commit as Record<string, unknown> | undefined;
      if (commit && typeof commit.message === "string") {
        latestMessage = commit.message.split("\n")[0]?.slice(0, 120) ?? "";
      }
    }
  }

  if (status === "identical") {
    return {
      ...baseResult("up-to-date", checkedAt, currentCommit),
      latestCommit: currentCommit,
    };
  }
  if (status === "ahead") {
    if (!hasFilesArray) {
      return {
        ...baseResult("error", checkedAt, currentCommit),
        aheadBy,
        latestCommit,
        message: "檢查更新失敗：GitHub 未回傳變更檔案清單，請稍後再試。",
      };
    }
    // files 上限 300 筆：滿 300 筆可能截斷、藏有程式變更，
    // 保守視為有新版（寧可多提示，不漏掉程式修正）。
    const truncated = files.length >= 300;
    const hasCodeChange = codeFileCount > 0 || truncated;
    return {
      ...baseResult(
        hasCodeChange ? "update-available" : "up-to-date",
        checkedAt,
        currentCommit,
      ),
      latestCommit,
      aheadBy,
      changedFileCount,
      codeFileCount,
      docOnly: !hasCodeChange && aheadBy > 0,
      latestMessage,
    };
  }
  if (status === "behind" || status === "diverged") {
    return {
      ...baseResult("unknown", checkedAt, currentCommit),
      aheadBy,
      changedFileCount,
      codeFileCount,
      message:
        "目前版本與 repo 的 main 不在同一條歷史上，無法判斷是否有新版；可開啟 repo 確認。",
    };
  }
  return {
    ...baseResult("error", checkedAt, currentCommit),
    message: "檢查更新失敗：GitHub 回應格式異常，請稍後再試。",
  };
}

/**
 * 向 GitHub compare API 查詢目前 commit 與 main 的差距。
 * 版號未設定（空字串佔位）時不打 API，直接回 unknown
 * 「版號未設定，無法檢查更新」。網路或 HTTP 失敗回 error
 * 結果（不 throw），UI 直接顯示 message 並可重試。
 * currentCommit 可注入供測試，正式呼叫用 CURRENT_COMMIT。
 */
export async function fetchUpdateStatus(
  fetchFn: typeof fetch = fetch,
  currentCommit: string = CURRENT_COMMIT,
): Promise<UpdateCheckResult> {
  const checkedAt = new Date().toISOString();
  if (isCurrentCommitUnset(currentCommit)) {
    return unsetVersionResult(checkedAt);
  }
  const commit = currentCommit.trim();
  if (!isFullCommitSha(commit)) {
    return {
      ...baseResult("unknown", checkedAt, commit),
      message: "目前版號格式不正確，無法檢查更新；可開啟 repo 確認。",
    };
  }
  const url =
    `https://api.github.com/repos/${UPDATE_REPO}/compare/` +
    `${encodeURIComponent(commit)}...${UPDATE_BRANCH}`;
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ming-pian-kuai-shou-update-check",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return {
      ...baseResult("error", checkedAt, commit),
      message: "檢查更新失敗：無法連線到 GitHub，請確認網路後再試。",
    };
  }
  if (!response.ok) {
    const message =
      response.status === 403 || response.status === 429
        ? "檢查更新失敗：GitHub 查詢額度暫時用完，請稍後再試。"
        : response.status === 404
          ? "檢查更新失敗：repo 或目前版本 commit 找不到，無法比對。"
          : `檢查更新失敗：GitHub 回應 ${response.status}，請稍後再試。`;
    return { ...baseResult("error", checkedAt, commit), message };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ...baseResult("error", checkedAt, commit),
      message: "檢查更新失敗：GitHub 回應格式異常，請稍後再試。",
    };
  }
  return evaluateCompare(payload, checkedAt, commit);
}

/**
 * 更新指令（2026-12-28 使用者核定文字）：發現新版後由使用者
 * 複製、貼到 Muse 對話窗送出，空間內不直接更新。指令固定
 * 使用檢查當下確認的 commit——即使之後 repo 又有更新的
 * commit，也不要改用較新的版本——並要求保留全部名片資料、
 * 照片與備份，更新完成後把 CURRENT_COMMIT 改為該 commit
 * 的完整 SHA。
 */
export function buildUpdateInstruction(commit: string): string {
  const clean = commit.trim();
  if (!isFullCommitSha(clean)) {
    throw new Error("無效的 commit SHA，無法產生更新指令。");
  }
  return `請依 ${UPDATE_REPO_URL} 的 commit ${clean} 更新名片快手。這是我同意更新的版本，即使之後有更新的 commit，也不要改用較新的版本。請保留全部名片資料、照片與備份，更新完成後，將 server/src/updateCheck.ts 的 CURRENT_COMMIT 改為這個 commit 的完整 SHA。`;
}
