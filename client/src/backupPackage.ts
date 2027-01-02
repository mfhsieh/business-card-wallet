// 備份打包：簽名、照片計畫與 zip 組裝（原 App.tsx 拆分，行為不變）。
import {
  toStoredPhoneNumber,
} from "../../server/src/normalize";
import { createZip, type ZipEntryInput } from "./backupZip";
import { type CardPoint } from "./imageCorrection";
import { type Card } from "./cardTypes";
import { deriveEnglishNameParts, englishName } from "./nameUtils";
import { buildVCard } from "./vcard";
import { imageUrlToBase64 } from "./importParse";
import { jsonByteLength, utf8ByteLength } from "../../server/src/textBytes";
import { planExportPhoto, compressPhotoForExport, formatFileSize } from "./backupPhoto";

// Manual-export photo choice (2026-12-28 user「匯出加選項『含
// 原圖／僅裁切圖』，預設含原圖」): "with-original" keeps the
// established original + cropQuad plan (both photos only when the
// display cannot be rebuilt); "cropped-only" stores just the
// current display/crop photo, never fetches or stores a separate
// original, and drops cropQuad so import cannot warp the cropped
// photo again. The monthly server backup is unaffected and always
// keeps the full photo set.
export type ExportPhotoMode = "with-original" | "cropped-only";

// A backup zip packed after 匯出 is tapped (see buildBackupPackage
// below), held until the second tap shares it on mobile:
// signature identifies the card data and photo mode it was built
// from, prefix is the count/size wording shown with the delivery
// notice.
export type BackupPackage = {
  signature: string;
  // First volume (single-volume packages: the whole backup).
  blob: Blob;
  // 分卷（2026-12-28 剩餘 P1，約 940 張撞 600MB 匯入上限）：
  // 每卷約 256MB 以內、各自可獨立匯入還原，逐卷匯入即還原
  // 全部；不縮原圖。單卷時只有一項。
  volumes: { blob: Blob; cardCount: number }[];
  prefix: string;
  photoMode: ExportPhotoMode;
};

export const BACKUP_VOLUME_TARGET_BYTES = 256 * 1024 * 1024;
// data.json / contacts.vcf each must stay under the 64 MiB
// per-entry import cap, not just the volume total (long
// notes/background fields; mirrors server BackupVolumePlanner).
export const BACKUP_TEXT_ENTRY_TARGET_BYTES = 60 * 1024 * 1024;

// Field hash for the backup signature: two independent 32-bit
// hashes (FNV-1a + djb2) plus the length, over the JSON of every
// card field. updatedAt alone is not enough — a write that does
// not bump it (deep-research write-back, the owner's agent, a
// crop-range fix) would otherwise ship a stale package.
export function hashBackupFields(text: string): string {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    fnv = Math.imul(fnv ^ code, 0x01000193);
    djb = Math.imul(djb, 33) ^ code;
  }
  return `${text.length.toString(36)}.${(fnv >>> 0).toString(36)}.${(djb >>> 0).toString(36)}`;
}
export type BackupPrepareResult =
  | { kind: "ready"; pkg: BackupPackage }
  | { kind: "empty" }
  | { kind: "error" }
  // Discarded mid-pack because the data changed or the user left
  // the settings view (generation counter); never delivered.
  | { kind: "aborted" };

// Run an async job over items with a few in flight at once,
// results in input order (backup packing: photo fetch + re-encode).
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await fn(item, index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

export function backupFilename(
  photoMode: ExportPhotoMode = "with-original",
  volumeIndex = 1,
  volumeCount = 1,
): string {
  const stamp = new Date()
    .toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" })
    .replace(/-/g, "");
  // The cropped-only file is not a full restore source for
  // originals; naming it as such prevents mistaking it for the
  // default complete backup later.
  const base =
    photoMode === "cropped-only"
      ? `名片快手備份-${stamp}-僅裁切圖`
      : `名片快手備份-${stamp}`;
  return volumeCount <= 1
    ? `${base}.zip`
    : `${base}-第${volumeIndex}卷-共${volumeCount}卷.zip`;
}

// What the cached backup package was built from; any card edit,
// photo change or crop change alters it, so a stale package is
// never exported. Every field is hashed (not just updatedAt):
// a write that does not bump updatedAt must still invalidate a
// packed package. Photo URLs contribute their path only — a
// signed query string rotating between calls is not a change.
export function backupSignature(
  cards: Card[],
  photoMode: ExportPhotoMode = "with-original",
): string {
  const photoPath = (url: string | null) =>
    url ? url.split("?")[0] ?? "" : "";
  // Photo mode is part of the identity: switching the export
  // option must never let a package packed the other way verify
  // as current.
  return `${photoMode}\n${cards
    .map((card) => {
      // thumbUrl excluded too: the thumbnail cache is not part
      // of the manual export (2026-12-26 user「不用放入匯出
      // 資料中」; only the monthly server backup carries it),
      // and its signed URL must not churn the signature.
      const { imageUrl, thumbUrl: _thumbUrl, originalImageUrl, ...fields } = card;
      void _thumbUrl;
      return [
        card.id,
        hashBackupFields(JSON.stringify(fields)),
        photoPath(imageUrl),
        photoPath(originalImageUrl),
      ].join("|");
    })
    .join(";")}`;
}

// Pack the backup zip (v4: data.json + contacts.vcf + compressed
// photos under images/). This takes seconds for dozens of cards,
// longer than a click's user activation, so sharing right after
// the pack fails into the fallback panel — the custom panel the
// user reported on every export (2026-12-25「點擊匯出備分後，
// 會跳出自己定義的面版，與多數人使用習慣不符」). Pre-packing
// on entering settings fixed that but read as unexpected work
// (「每次一進入，就出現打包中？」), so the chosen flow is two
// taps on mobile: 匯出 packs (button「打包中…」), then the
// button becomes「分享備份」and the second tap shares inside
// its own activation, like .vcf/PNG/SVG. Desktop downloads as
// soon as packing finishes; the panel is left for a share that
// genuinely fails.
export async function buildBackupPackage(
  cards: Card[],
  signature: string,
  photoMode: ExportPhotoMode = "with-original",
): Promise<BackupPackage> {
  // 匯入上限前置檢查（2026-12-28 code review P1）：超過
  // 5,000 張的備份匯入端會拒絕，先擋下不白打包照片。
  if (cards.length > 5000) {
    throw new Error(
      `名片 ${cards.length} 張，超過備份匯入上限 5000 張，無法匯出成可還原的單一備份。`,
    );
  }
  // A few cards at a time: fetching and re-encoding every photo
  // strictly one by one made the pack (and the 打包中 wait) long.
  // Processed in batches and flushed per volume (see below), so
  // held photo bytes stay near one volume however many cards.
  const processCard = async (card: Card, index: number) => {
    // v4 zip photo plan: original + cropQuad only, but only
    // when warping the original by that quad actually reproduces
    // the current display photo (planExportPhoto). A display
    // photo that was orientation-corrected, deskewed or manually
    // rotated after cropping cannot be rebuilt from the quad, so
    // those cards keep both photos — trusting a saved cropQuad
    // without verifying lost those corrections on restore
    // (code review 2026-12-26). The one exception is a display
    // photo that IS the original (same blob), which needs no
    // rebuild at all.
    let image: { mimeType: string; dataBase64: string } | null = null;
    let originalImage: { mimeType: string; dataBase64: string } | null = null;
    let cropQuad: CardPoint[] | null = null;
    let displayIsOriginal = false;
    // Whether the display photo in (or rebuilt from) this backup
    // is the enhanced variant. Adjusted below when the plan makes
    // the unenhanced original itself the display.
    let photoEnhanced = Boolean(card.imageUrl) && card.photoEnhanced;
    let photosMissing = 0;
    let originalsMissing = 0;
    let bothPhotos = 0;
    const displayMime = card.imageUrl?.includes(".png")
      ? "image/png"
      : "image/jpeg";
    // Cropped-only never fetches the original at all: the
    // current display photo is stored as displayImageFile with
    // no cropQuad/displayIsOriginal, so deferred import expects
    // (and fills) just that photo plus its regenerated thumbnail.
    // A card with an original but no display photo reports the
    // photo missing instead of silently substituting the
    // original the user asked to leave out.
    const originalBase64 =
      photoMode === "with-original" && card.originalImageUrl
        ? await imageUrlToBase64(card.originalImageUrl)
        : null;
    if (photoMode === "cropped-only") {
      const displayBase64 = card.imageUrl
        ? await imageUrlToBase64(card.imageUrl)
        : null;
      if (displayBase64) {
        image = { mimeType: displayMime, dataBase64: displayBase64 };
      } else if (card.imageUrl || card.originalImageUrl) {
        photosMissing++;
      }
      cropQuad = null;
      displayIsOriginal = false;
    } else if (originalBase64) {
      originalImage = { mimeType: "image/jpeg", dataBase64: originalBase64 };
      if (card.imageUrl && card.imageUrl === card.originalImageUrl) {
        cropQuad = card.cropQuad;
        displayIsOriginal = true;
      } else {
        const displayBase64 = card.imageUrl
          ? await imageUrlToBase64(card.imageUrl)
          : null;
        if (displayBase64) {
          const plan = await planExportPhoto(
            originalBase64,
            displayBase64,
            card.cropQuad,
            card.photoEnhanced,
          );
          if (plan.kind === "original-only") {
            cropQuad = plan.cropQuad;
            displayIsOriginal = plan.displayIsOriginal;
            if (displayIsOriginal) {
              // Import will show the original itself, which is
              // never enhanced — the flag must not claim otherwise.
              photoEnhanced = false;
            }
          } else {
            bothPhotos++;
            cropQuad = card.cropQuad;
            image = { mimeType: displayMime, dataBase64: displayBase64 };
          }
        } else if (card.imageUrl) {
          // Display photo unreachable: keep the original + quad
          // (import rebuilds an approximation) and report it.
          photosMissing++;
          cropQuad = card.cropQuad;
        } else {
          cropQuad = card.cropQuad;
        }
      }
    } else if (card.originalImageUrl) {
      // The original exists but could not be fetched. Store the
      // display photo AS the display photo — never as the
      // "original" with the saved cropQuad attached, or import
      // would warp the already-cropped photo a second time.
      // Counted separately so the export notice can say the
      // original is missing but the display photo was kept.
      const displayBase64 = card.imageUrl
        ? await imageUrlToBase64(card.imageUrl)
        : null;
      if (displayBase64) {
        originalsMissing++;
        image = { mimeType: displayMime, dataBase64: displayBase64 };
      } else {
        photosMissing++;
      }
      cropQuad = null;
    } else {
      // No separate original stored: the existing photo is its
      // own original, full frame (any saved quad pointed into an
      // original that is not being stored).
      const displayBase64 = card.imageUrl
        ? await imageUrlToBase64(card.imageUrl)
        : null;
      if (displayBase64) {
        originalImage = { mimeType: displayMime, dataBase64: displayBase64 };
        cropQuad = null;
        displayIsOriginal = true;
      } else if (card.imageUrl) {
        photosMissing++;
      }
    }
    // Compress each photo for the backup (stored originals in
    // the Space stay untouched) and reference it by filename
    // from data.json instead of embedding base64.
    const seq = String(index + 1).padStart(4, "0");
    const zipEntries: ZipEntryInput[] = [];
    let originalImageFile: string | null = null;
    let displayImageFile: string | null = null;
    if (originalImage) {
      const compressed = await compressPhotoForExport(
        originalImage.dataBase64,
        originalImage.mimeType,
      );
      originalImageFile = `images/card-${seq}.${compressed.ext}`;
      zipEntries.push({ name: originalImageFile, data: compressed.bytes });
    }
    if (image) {
      const compressed = await compressPhotoForExport(
        image.dataBase64,
        image.mimeType,
      );
      displayImageFile = `images/card-${seq}-display.${compressed.ext}`;
      zipEntries.push({ name: displayImageFile, data: compressed.bytes });
    }
    return {
      zipEntries,
      photosMissing,
      originalsMissing,
      bothPhotos,
      // One vCard per card for contacts.vcf (user 2026-12-25
      // 「一併產生所有名片的一個 vcf，並放入 zip 中」), reusing the
      // same generator as the single-card .vcf/QR export.
      vcf: buildVCard(card, card.updatedAt),
      // vCard 3.0-structured entry, same keys as the original app.
      entry: {
        fn: card.name,
        lastName: card.surname,
        firstName: card.givenName,
        middleName: card.middleName,
        prefix: card.namePrefix,
        suffix: card.nameSuffix,
        // Composed form plus split parts; old readers use
        // nameEn, new imports restore the parts exactly.
        nameEn: englishName(card),
        surnameEn: deriveEnglishNameParts(card).surnameEn,
        givenNameEn: deriveEnglishNameParts(card).givenNameEn,
        orgName: card.company,
        orgUnit: card.department,
        title: card.title,
        // Promoted from notes 2026-12-26 (additive, still v4;
        // old readers ignore them, new imports restore them).
        companyEn: card.companyEn,
        departmentEn: card.departmentEn,
        titleEn: card.titleEn,
        taxId: card.taxId,
        poBox: card.poBox,
        extendedAddress: card.extendedAddress,
        streetAddress: card.streetAddress,
        locality: card.district,
        region: card.city,
        postalCode: card.postalCode,
        country: card.country,
        // Backup data.json carries the +886 storage form.
        phones: card.phones.map((p) => ({
          ...p,
          value: toStoredPhoneNumber(p.value),
        })),
        faxes: card.faxes.map((p) => ({
          ...p,
          value: toStoredPhoneNumber(p.value),
        })),
        emails: card.emails,
        urls: card.urls,
        note: card.notes,
        categories: card.category,
        background: card.background,
        backgroundSources: card.backgroundSources,
        emailSubject: card.emailSubject,
        emailBody: card.emailBody,
        createdAt: card.createdAt,
        updatedAt: card.updatedAt,
        originalImageFile,
        displayImageFile,
        cropQuad,
        displayIsOriginal,
        // No photo file made it into the zip: nothing enhanced
        // to describe.
        photoEnhanced:
          photoEnhanced && Boolean(originalImageFile || displayImageFile),
      },
    };
  };
  type CardResult = Awaited<ReturnType<typeof processCard>>;
  const volumes: { blob: Blob; cardCount: number }[] = [];
  let photosMissing = 0;
  let bothPhotos = 0;
  let originalsMissing = 0;
  let volumeCards: CardResult[] = [];
  let volumeBytes = 0;
  let volumeJsonBytes = 0;
  let volumeVcfBytes = 0;
  const flushVolume = async () => {
    if (volumeCards.length === 0 && volumes.length > 0) return;
    const cardsInVolume = volumeCards;
    volumeCards = [];
    volumeBytes = 0;
    volumeJsonBytes = 0;
    volumeVcfBytes = 0;
    const payload = {
      app: "名片快手",
      version: 4,
      exportedAt: new Date().toISOString(),
      photoMode,
      cards: cardsInVolume.map((result) => result.entry),
    };
    const blob = await createZip([
      {
        name: "data.json",
        data: new TextEncoder().encode(JSON.stringify(payload, null, 2)),
        compress: true,
      },
      {
        name: "contacts.vcf",
        data: new TextEncoder().encode(
          cardsInVolume.map((result) => result.vcf).join(""),
        ),
        compress: true,
      },
      ...cardsInVolume.flatMap((result) => result.zipEntries),
    ]);
    volumes.push({ blob, cardCount: cardsInVolume.length });
  };
  const BATCH = 20;
  for (let start = 0; start < cards.length; start += BATCH) {
    const batch = cards.slice(start, start + BATCH);
    const results = await mapWithConcurrency(batch, 4, (card, i) =>
      processCard(card, start + i),
    );
    for (const result of results) {
      photosMissing += result.photosMissing;
      bothPhotos += result.bothPhotos;
      originalsMissing += result.originalsMissing;
      const jsonBytes = jsonByteLength(result.entry);
      const vcfBytes = utf8ByteLength(result.vcf);
      const cardBytes =
        result.zipEntries.reduce((sum, e) => sum + e.data.length, 0) +
        jsonBytes +
        vcfBytes;
      if (
        volumeCards.length > 0 &&
        (volumeBytes + cardBytes > BACKUP_VOLUME_TARGET_BYTES ||
          volumeJsonBytes + jsonBytes > BACKUP_TEXT_ENTRY_TARGET_BYTES ||
          volumeVcfBytes + vcfBytes > BACKUP_TEXT_ENTRY_TARGET_BYTES)
      ) {
        await flushVolume();
      }
      volumeCards.push(result);
      volumeBytes += cardBytes;
      volumeJsonBytes += jsonBytes;
      volumeVcfBytes += vcfBytes;
    }
  }
  await flushVolume();
  const totalSize = volumes.reduce((sum, v) => sum + v.blob.size, 0);
  const notes = [
    volumes.length > 1 ? `共 ${volumes.length} 卷，逐卷匯入還原全部` : "",
    photosMissing > 0 ? `${photosMissing} 張照片未能附上` : "",
    originalsMissing > 0
      ? `${originalsMissing} 張原圖未能附上（已保留顯示圖）`
      : "",
    bothPhotos > 0 ? `${bothPhotos} 張保留裁切圖與原圖` : "",
  ].filter(Boolean);
  return {
    signature,
    blob: volumes[0]?.blob as Blob,
    volumes,
    photoMode,
    prefix: `共 ${cards.length} 張名片${photoMode === "cropped-only" ? "（僅裁切圖，不含原圖）" : ""}，檔案大小 ${formatFileSize(totalSize)}${notes.length > 0 ? `（${notes.join("；")}）` : ""}。`,
  };
}
