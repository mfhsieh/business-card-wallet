import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { Database } from "bun:sqlite";
import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "@hatch/space-sdk";
import { isMonthlyBackupBlobKey } from "./monthlyBackupKey";

/**
 * The blob client can store bytes and hand out (relative) URLs, but it
 * has no way to read bytes back inside a server action. These three
 * handlers read stored bytes from this artifact's own blob storage:
 * readCardPhotoBytes feeds the read-only recheckCards action,
 * monthly-backup packing/slimming verification and photo repair;
 * listMonthlyBackupBlobKeys lists stored monthly-backup zip keys
 * (read-only blob-index query) for orphan cleanup after a backup
 * create; readMonthlyBackupChunk serves a stored monthly-backup
 * zip back to the client in slices (the zip is tens of MB —
 * fetching its blob URL from the page fails, verified 2026-12-26,
 * while card-photo blob fetches work).
 *
 * Access surface, in full: every handler first validates that the
 * caller-supplied spaceDir really is a TypeScript space directory
 * (validateSpaceDir: space.json shape + blobs/objects + app.db),
 * then reads only under <spaceDir>/blobs — object files whose real
 * path stays inside blobs/objects (symlink escapes rejected), and
 * the blob index (blobs/index.sqlite) opened read-only as a lookup
 * fallback / key listing. Card photos are further restricted to
 * cards/*.jpg|jpeg|png keys, monthly backups to the shared
 * monthly-backup key shape. They never write to the blob index,
 * the object files, or the card database, and never read anything
 * outside this space's blobs directory.
 */
export const privileged = definePrivilegedContracts({
  readCardPhotoBytes: {
    request: z.object({
      spaceDir: z.string().min(1),
      blobKey: z.string().min(1).max(200),
    }),
    response: z.object({
      dataBase64: z.string(),
      contentType: z.string(),
    }),
    timeoutMs: 30000,
  },
  listMonthlyBackupBlobKeys: {
    request: z.object({
      spaceDir: z.string().min(1),
    }),
    response: z.object({
      keys: z.array(z.string()),
    }),
    timeoutMs: 30000,
  },
  readMonthlyBackupChunk: {
    request: z.object({
      spaceDir: z.string().min(1),
      blobKey: z.string().min(1).max(200),
      offset: z.number().int().min(0),
      length: z.number().int().min(1).max(4_000_000),
    }),
    response: z.object({
      dataBase64: z.string(),
      totalBytes: z.number(),
    }),
    timeoutMs: 30000,
  },
});

const MAX_PHOTO_BYTES = 12_000_000;

export function isCardPhotoBlobKey(blobKey: string): boolean {
  return (
    /^cards\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpg|jpeg|png)$/.test(blobKey) &&
    !blobKey.includes("..")
  );
}

/** Validate that spaceDir really is a TypeScript space directory
 * before reading anything under it (2027-01-02 review residual:
 * containment was relative to whatever directory the caller
 * named). The only caller is action code passing the runtime's
 * ctx.spaceDir — never user input — so this is defence in
 * depth: an arbitrary directory (or another app's folder)
 * without this space's shape is refused. Checks: real
 * directory, space.json declaring the typescript runtime and
 * a slug, blobs/objects present, app.db present. Returns the
 * real path; handlers use it for every join below. */
// Successful validations are cached per input path: monthly
// backup reads hundreds of photos through here, and
// re-statting space.json/app.db/blobs for every photo is
// pure overhead (2027-01-02 second residual review). A
// failure is never cached, and carries a recognisable
// message so callers can tell a systemic directory problem
// apart from one missing photo instead of counting every
// photo as missing (which froze backup replacement).
// Cache entries expire (2027-01-03 evaluation: the cache
// never invalidated, so a space directory replaced under the
// same path would keep validating against the old shape).
// 60s still covers a monthly-backup run's hundreds of photo
// reads; revalidation is three stats + one small read.
const VALIDATED_SPACE_DIR_TTL_MS = 60_000;
const validatedSpaceDirs = new Map<
  string,
  { real: string; validatedAt: number }
>();
export const SPACE_DIR_INVALID_MESSAGE = "空間目錄驗證失敗。";

export function validateSpaceDir(spaceDir: string): string {
  const cached = validatedSpaceDirs.get(spaceDir);
  if (cached && Date.now() - cached.validatedAt < VALIDATED_SPACE_DIR_TTL_MS) {
    return cached.real;
  }
  let real: string;
  try {
    real = realpathSync(spaceDir);
    if (!statSync(real).isDirectory()) throw new Error("not a directory");
    const meta = JSON.parse(
      readFileSync(join(real, "space.json"), "utf8"),
    ) as { runtime?: unknown; slug?: unknown };
    if (
      meta.runtime !== "typescript" ||
      typeof meta.slug !== "string" ||
      !/^[a-z0-9][a-z0-9-]*$/.test(meta.slug)
    ) {
      throw new Error("not a typescript space");
    }
    const blobsDir = realpathSync(join(real, "blobs"));
    const objectsDir = realpathSync(join(real, "blobs", "objects"));
    if (
      !isWithinDirectory(real, blobsDir) ||
      !isWithinDirectory(blobsDir, objectsDir) ||
      !statSync(objectsDir).isDirectory()
    ) {
      throw new Error("no blob objects");
    }
    if (!statSync(join(real, "app.db")).isFile()) {
      throw new Error("no app.db");
    }
  } catch {
    throw new Error(SPACE_DIR_INVALID_MESSAGE);
  }
  validatedSpaceDirs.set(spaceDir, { real, validatedAt: Date.now() });
  return real;
}

function isWithinDirectory(directory: string, candidate: string): boolean {
  const rel = relative(directory, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** Resolve an existing object file and require its real path to
 * stay under <spaceDir>/blobs/objects. This rejects symlink
 * escapes even if a blob key/index row was tampered with. */
export function containedObjectPath(
  spaceDir: string,
  objectPath: string,
): string {
  const realSpace = realpathSync(spaceDir);
  const blobsDir = realpathSync(join(realSpace, "blobs"));
  const objectsDir = realpathSync(join(realSpace, "blobs", "objects"));
  const resolved = realpathSync(objectPath);
  if (
    !isWithinDirectory(realSpace, blobsDir) ||
    !isWithinDirectory(blobsDir, objectsDir) ||
    !isWithinDirectory(objectsDir, resolved) ||
    !statSync(resolved).isFile()
  ) {
    throw new Error("找不到檔案。");
  }
  return resolved;
}

function containedBlobIndexPath(spaceDir: string): string {
  const realSpace = realpathSync(spaceDir);
  const blobsDir = realpathSync(join(realSpace, "blobs"));
  const indexPath = realpathSync(join(blobsDir, "index.sqlite"));
  if (
    !isWithinDirectory(realSpace, blobsDir) ||
    !isWithinDirectory(blobsDir, indexPath) ||
    !statSync(indexPath).isFile()
  ) {
    throw new Error("找不到檔案。");
  }
  return indexPath;
}


// Locate a blob's object file. Current blob storage shards object
// bytes by SHA-256 of the logical key; legacy blobs live directly
// under objects/<key>. Reading the object file directly avoids
// opening the WAL blob index read-only, which can fail when SQLite
// cannot create its -shm sidecar in the privileged process; the
// index is only a fallback. The key always comes from a stored row
// (never from the action's caller) and callers validate its shape
// before this runs.
function findObjectFile(
  spaceDir: string,
  blobKey: string,
): { objectPath: string; contentType: string | null } {
  const objectsDir = join(spaceDir, "blobs", "objects");
  const objectId = createHash("sha256").update(blobKey, "utf8").digest("hex");
  const directCandidates = [
    join(objectsDir, objectId.slice(0, 2), objectId),
    join(objectsDir, blobKey),
  ];
  for (const objectPath of directCandidates) {
    if (existsSync(objectPath)) {
      return {
        objectPath: containedObjectPath(spaceDir, objectPath),
        contentType: null,
      };
    }
  }

  const indexPath = containedBlobIndexPath(spaceDir);
  const db = new Database(indexPath, { readonly: true });
  try {
    const row = db
      .query("SELECT object_id, content_type FROM blobs WHERE key = ?")
      .get(blobKey) as {
      object_id: string | null;
      content_type: string | null;
    } | null;
    if (!row) {
      throw new Error("找不到檔案。");
    }
    const indexedId = row.object_id ?? "";
    const objectPath = /^[0-9a-f]{64}$/.test(indexedId)
      ? join(objectsDir, indexedId.slice(0, 2), indexedId)
      : join(objectsDir, blobKey);
    if (!existsSync(objectPath)) {
      throw new Error("找不到檔案。");
    }
    return {
      objectPath: containedObjectPath(spaceDir, objectPath),
      contentType: row.content_type,
    };
  } finally {
    db.close();
  }
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  readCardPhotoBytes(args) {
    // Only this artifact's own card-photo keys are readable.
    // Reject anything that could escape the blob object directory.
    if (!isCardPhotoBlobKey(args.blobKey)) {
      throw new Error("不支援的名片照片位置。");
    }
    let found: { objectPath: string; contentType: string | null };
    let size: number;
    let bytes: Buffer;
    try {
      found = findObjectFile(validateSpaceDir(args.spaceDir), args.blobKey);
      size = statSync(found.objectPath).size;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === SPACE_DIR_INVALID_MESSAGE
      ) {
        throw error;
      }
      throw new Error("找不到這張名片的照片檔案。");
    }
    if (size > MAX_PHOTO_BYTES) {
      throw new Error("名片照片檔案過大，無法重新辨識。");
    }
    try {
      bytes = readFileSync(found.objectPath);
    } catch {
      throw new Error("讀取這張名片的照片檔案失敗。");
    }
    return {
      dataBase64: bytes.toString("base64"),
      contentType:
        found.contentType ||
        (args.blobKey.toLowerCase().endsWith(".png")
          ? "image/png"
          : "image/jpeg"),
    };
  },

  listMonthlyBackupBlobKeys(args) {
    // Keys of stored monthly-backup zips, for orphan cleanup after
    // a successful create (a failed create can leave its zip
    // behind). Best-effort: if the blob index cannot be opened
    // read-only (WAL sidecar), report none and cleanup is skipped
    // rather than failing the backup that just succeeded.
    try {
      const indexPath = containedBlobIndexPath(validateSpaceDir(args.spaceDir));
      const db = new Database(indexPath, { readonly: true });
      try {
        const rows = db
          .query(
            "SELECT key FROM blobs WHERE key LIKE 'backups/monthly-%'",
          )
          .all() as { key: string }[];
        return {
          keys: rows
            .map((row) => row.key)
            // 共用 key 判定（含隨機後綴的新格式與無後綴的
            // 舊格式，見 monthlyBackupKey.ts）。
            .filter((key) => isMonthlyBackupBlobKey(key)),
        };
      } finally {
        db.close();
      }
    } catch {
      return { keys: [] };
    }
  },

  readMonthlyBackupChunk(args) {
    // Only monthly-backup zip keys written by createMonthlyBackup
    // (shared check in monthlyBackupKey.ts — the random-suffix keys
    // written since 2026-12-27 and the older suffix-less keys both
    // download; a hand-copied regex here once rejected the new
    // format and would have broken the next monthly backup).
    if (!isMonthlyBackupBlobKey(args.blobKey)) {
      throw new Error("不支援的月備份位置。");
    }
    let found: { objectPath: string; contentType: string | null };
    let totalBytes: number;
    try {
      found = findObjectFile(validateSpaceDir(args.spaceDir), args.blobKey);
      totalBytes = statSync(found.objectPath).size;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === SPACE_DIR_INVALID_MESSAGE
      ) {
        throw error;
      }
      throw new Error("找不到這份月備份檔案。");
    }
    if (args.offset >= totalBytes) {
      return { dataBase64: "", totalBytes };
    }
    const length = Math.min(args.length, totalBytes - args.offset);
    const buffer = Buffer.alloc(length);
    try {
      const fd = openSync(found.objectPath, "r");
      try {
        const read = readSync(fd, buffer, 0, length, args.offset);
        return {
          dataBase64: buffer.subarray(0, read).toString("base64"),
          totalBytes,
        };
      } finally {
        closeSync(fd);
      }
    } catch {
      throw new Error("讀取月備份檔案失敗。");
    }
  },
});
