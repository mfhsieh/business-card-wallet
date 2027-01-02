// 月備份 zip 的 blob key 格式 — 唯一來源（2026-12-27 第二次
// code review P1 回歸：createMonthlyBackup 的 key 加了隨機後綴
// 防併發同毫秒撞 key，但 privileged.ts 的下載／列舉驗證 regex
// 仍是舊格式，下一次新建的月備份將無法下載，現有舊備份卻
// 正常，所以問題潛伏到月底才會爆發）。建立（actions）、
// 下載與孤兒列舉（privileged）、孤兒清理挑選（monthlyBackup）
// 一律共用本檔的 builder 與判定，格式再改也不會三處漂移。
// 本檔不 import 任何模組，privileged bundle 可安全引用。

// backups/monthly-YYYY-MM-<建立時間 ms>[-<隨機後綴>].zip
// 後綴為選填：後綴出現前的舊備份（無後綴）必須永遠可下載。
export const MONTHLY_BACKUP_BLOB_KEY_RE =
  /^backups\/monthly-(\d{4})-(\d{2})-(\d+)(?:-([a-z0-9]+))?\.zip$/;

export function isMonthlyBackupBlobKey(key: string): boolean {
  return MONTHLY_BACKUP_BLOB_KEY_RE.test(key) && !key.includes("..");
}

// 建立時間（ms）供孤兒清理判斷新舊；非月備份 key 回 null。
export function monthlyBackupBlobKeyStoredAt(key: string): number | null {
  const match = key.match(MONTHLY_BACKUP_BLOB_KEY_RE);
  if (!match) return null;
  const storedAt = Number(match[3]);
  return Number.isFinite(storedAt) ? storedAt : null;
}

// 新備份的 key：隨機後綴讓同一毫秒的兩個併發建立不寫同一
// 個 blob（輸家刪自己的 zip 時不會刪到贏家的）。後綴只留
// [a-z0-9] 並補齊長度，產出的 key 必通過上面的判定。
export function buildMonthlyBackupBlobKey(
  monthKey: string,
  nowMs: number,
  randomSuffix: string,
): string {
  const suffix = randomSuffix
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .padEnd(8, "0")
    .slice(0, 16);
  return `backups/monthly-${monthKey}-${nowMs}-${suffix}.zip`;
}
