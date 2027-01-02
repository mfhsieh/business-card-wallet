// 連拍佇列（2026-12-27 使用者「拍照後，在辨識中時，我繼續拍
// 下一張，你繼續辨識，我再拍下一張。這些都依你辨識結果存檔，
// 有需要時，我再回頭檢查」）：掃描頁拍照／上傳／貼上／拖曳的
// 照片立即入列，背景依序自動裁切校正、AI 辨識、直接存檔，
// 不經確認頁。佇列只活在目前頁面（照片 bytes 在記憶體），
// 處理中關閉頁面會遺失未完成的項目，掃描頁有明示。
// 本檔只放純邏輯（狀態計數、辨識結果→表單欄位），佇列執行
// 與畫面在 App.tsx；辨識欄位映射與單張確認流程共用同一份，
// 避免兩條路徑存出的欄位不一致。
import { extractNoteFields } from "../../server/src/normalize";
import type { api, ApiResponse } from "./api";
import {
  EMPTY,
  mergeExtraInfoIntoNotes,
  type FormFields,
} from "./cardTypes";
import { displayPhoneEntries } from "./deriveForm";
import { deriveEnglishNameParts, fullName, splitName } from "./nameUtils";

export type RecognizedFields = ApiResponse<
  typeof api,
  "recognizeCard"
>["fields"];

export type ScanQueueStatus = "queued" | "processing" | "done" | "failed";

export type ScanQueueCounts = Record<ScanQueueStatus, number>;

export function scanQueueCounts(
  items: readonly { status: ScanQueueStatus }[],
): ScanQueueCounts {
  const counts: ScanQueueCounts = {
    queued: 0,
    processing: 0,
    done: 0,
    failed: 0,
  };
  for (const item of items) counts[item.status]++;
  return counts;
}

// 待處理＋處理中：底部掃描鈕徽章與「佇列清空」判斷共用。
export function scanQueueActiveCount(
  items: readonly { status: ScanQueueStatus }[],
): number {
  const counts = scanQueueCounts(items);
  return counts.queued + counts.processing;
}

// 佇列容量上限（2026-12-28 code review P1：done 不釋放影像、
// 無總量上限，連拍數百張時每張約 4 份影像字串常駐記憶體）。
// 未完成（queued/processing/failed，照片必須保留供重試／
// 手動編輯）最多 200 張；done 項目存檔後即釋放影像（見
// App.tsx processScanQueueItem），不計入上限。200 張已遠超
// 一次連拍的合理量，擋下的是誤選整個相簿造成的記憶體爆量。
export const MAX_SCAN_QUEUE_PENDING = 200;

export function scanQueueCapacity(
  items: readonly { status: ScanQueueStatus }[],
): number {
  const pending = items.filter((item) => item.status !== "done").length;
  return Math.max(0, MAX_SCAN_QUEUE_PENDING - pending);
}

// 未完成照片總容量上限（2027-01-02 code review P2：佇列只以
// 張數限流，200 張大照片的 File＋校正後 base64 字串仍可把
// 手機記憶體吃滿）。張數上限外再加 bytes 上限：未完成項目
// 原始檔案大小合計最多 256 MiB（校正後影像由原圖衍生且受
// 存檔上限約束，以原圖大小估算足夠）。單張超過上限但佇列
// 空著時仍接受該一張（處理時會縮圖／失敗保留，不因上限
// 永遠進不了佇列）；其餘依序接受到任一上限為止。
export const MAX_SCAN_QUEUE_PENDING_BYTES = 256 * 1024 * 1024;

export function planScanQueueAcceptance(
  items: readonly { status: ScanQueueStatus; fileSize?: number }[],
  incomingSizes: readonly number[],
): { accepted: number; limitedBy: "count" | "bytes" | null } {
  const pending = items.filter((item) => item.status !== "done");
  let pendingBytes = pending.reduce(
    (sum, item) => sum + Math.max(0, item.fileSize ?? 0),
    0,
  );
  let accepted = 0;
  for (const size of incomingSizes) {
    if (pending.length + accepted >= MAX_SCAN_QUEUE_PENDING) {
      return { accepted, limitedBy: "count" };
    }
    const bytes = Math.max(0, size);
    if (
      pendingBytes + bytes > MAX_SCAN_QUEUE_PENDING_BYTES &&
      pending.length + accepted > 0
    ) {
      return { accepted, limitedBy: "bytes" };
    }
    pendingBytes += bytes;
    accepted++;
  }
  return { accepted, limitedBy: null };
}

// done 保留上限（2026-12-28 code review P1 再修：上一輪
// done 只釋放 file/processed/fields，thumbUrl 的 object URL
// 仍把原始照片 File 釘在記憶體，且 done 列無上限累積——
// 連拍數百張時每張原圖都常駐、掃描頁列數無限增長）。
// 存檔完成即 revoke thumbUrl（App.tsx），列改顯示姓名首字
// 佔位；一般 done 只保留最新 50 列供回頭檢查，較舊的自動
// 移除（名片已存檔，名片夾查得到）。帶重複警告或辨識提醒
// 的 done 不自動移除——那正是使用者要回頭檢查的項目，
// 保留到手動移除／清除已完成為止。未完成與失敗永不移除。
export const MAX_SCAN_QUEUE_DONE_RETAINED = 50;

export function trimScanQueueDone<
  T extends {
    status: ScanQueueStatus;
    duplicates?: readonly string[];
    note?: string;
  },
>(items: readonly T[], limit: number = MAX_SCAN_QUEUE_DONE_RETAINED): T[] {
  const isPlainDone = (item: T) =>
    item.status === "done" &&
    !(item.duplicates && item.duplicates.length > 0) &&
    !(item.note && item.note.trim());
  const plainDoneCount = items.filter(isPlainDone).length;
  if (plainDoneCount <= limit) return [...items];
  // 由舊至新移除超出上限的一般 done，其餘順序不變。
  let toRemove = plainDoneCount - limit;
  return items.filter((item) => {
    if (toRemove > 0 && isPlainDone(item)) {
      toRemove--;
      return false;
    }
    return true;
  });
}

// 單一步驟逾時（2026-12-28 code review P1：單一請求卡住全
// 佇列停擺，無 timeout／取消，唯一出路關頁面＝未處理照片
// 全失）。底層請求無法取消，逾時後標失敗讓佇列繼續；晚到的
// 結果由 attempt 世代守衛丟棄（App.tsx），存檔另有
// idempotency key 防重複建卡。
export class ScanQueueTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScanQueueTimeoutError";
  }
}

export function withScanTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ScanQueueTimeoutError(message)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

// 依入列順序取下一張待處理（先拍先辨識，存檔順序＝拍攝順序，
// 最近新增由新至舊因此與拍攝先後相反，符合既有列表慣例）。
export function nextQueuedScan<T extends { status: ScanQueueStatus }>(
  items: readonly T[],
): T | null {
  return items.find((item) => item.status === "queued") ?? null;
}

// 佇列列的顯示名稱：辨識出姓名優先，其次英文名、公司。
export function scanQueueLabel(fields: {
  name: string;
  nameEn: string;
  company: string;
}): string {
  return (
    fields.name.trim() ||
    fields.nameEn.trim() ||
    fields.company.trim() ||
    "（未辨識出姓名）"
  );
}

// 辨識結果是否達到存檔門檻（與伺服器 saveCard 同一規則：
// 姓名／英文名／公司至少一項），佇列先擋下並標失敗保留照片，
// 不送出必定被拒的存檔。
export function recognizedIsSaveable(fields: {
  name: string;
  nameEn: string;
  company: string;
}): boolean {
  return Boolean(
    fields.name.trim() || fields.nameEn.trim() || fields.company.trim(),
  );
}

// 辨識結果 → 表單欄位，單張確認流程與連拍佇列共用：姓名拆分、
// 英文姓名拆分、公司英文名稱等四欄從 extraInfo 提升、電話轉
// 台灣顯示形式（存檔時伺服器再轉回 +886 儲存形式）、extraInfo
// 併入備註（不覆寫既有備註）。回傳 liftedText 供確認流程判斷
// 是否提示「額外資訊已整理到備註」。
export function recognizedToFormFields(
  got: RecognizedFields,
  existingNotes = "",
): { fields: FormFields; liftedText: string } {
  const parts =
    got.surname.trim() || got.givenName.trim()
      ? { surname: got.surname.trim(), givenName: got.givenName.trim() }
      : splitName(got.name);
  const lifted = extractNoteFields(got.extraInfo, got);
  const phones = displayPhoneEntries(got.phones);
  const faxes = displayPhoneEntries(got.faxes);
  const fields: FormFields = {
    ...EMPTY,
    name: fullName({ name: got.name, ...parts }),
    surname: parts.surname,
    givenName: parts.givenName,
    middleName: got.middleName,
    namePrefix: got.namePrefix,
    nameSuffix: got.nameSuffix,
    ...deriveEnglishNameParts(got),
    company: got.company,
    department: got.department,
    title: got.title,
    companyEn: lifted.values.companyEn,
    departmentEn: lifted.values.departmentEn,
    titleEn: lifted.values.titleEn,
    taxId: lifted.values.taxId,
    phones,
    faxes,
    emails: got.emails.map((entry) => ({ ...entry })),
    urls: got.urls.map((entry) => ({ ...entry })),
    mobile: phones.find((p) => p.type === "cell")?.value ?? "",
    phone: phones.find((p) => p.type === "work")?.value ?? "",
    fax: faxes[0]?.value ?? "",
    email: got.emails[0]?.value ?? "",
    website: got.urls[0]?.value ?? "",
    poBox: got.poBox,
    extendedAddress: got.extendedAddress,
    streetAddress: got.streetAddress,
    postalCode: got.postalCode,
    city: got.city,
    district: got.district,
    country: got.country,
    notes: mergeExtraInfoIntoNotes(existingNotes, lifted.text),
  };
  return { fields, liftedText: lifted.text };
}
