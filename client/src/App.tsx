import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Camera, Check, ChevronLeft, ChevronRight, ContactRound, Copy, Download, Globe, ImageUp, Loader2, Mail, MapPin, MessageSquare, Moon, PenLine, Phone, QrCode, RefreshCw, RotateCcw, Save, ScanLine, Search, Settings, Share2, Sparkles, Sun, SunMoon, Trash2, TriangleAlert, Upload, UserRoundSearch, X } from "lucide-react";
import { toDisplayPhoneNumber } from "../../server/src/normalize";
import { api } from "./api";
import { fetchAllCardSummaries, fetchAllCards } from "./cardApi";
import { backgroundIndexText, filterCardsBySearchAndTag } from "./searchIndex";
import { detailHydrationBlocks, summaryPreviewFields, summaryPreviewPhotoUrl, type DetailHydration } from "./detailPreview";
import { openZipBackup } from "./backupZip";
import { canvasToJpeg, cropCanvasToQuad, defaultCropQuad, deskewCanvas, detectCardQuadInCanvas, enhanceCardCanvas, fileToCanvas, fullFrameCropQuad, imageSourceToCanvas, rotateCanvas, rotateCropQuad, rotateImageSource, type CardPoint } from "./imageCorrection";
import { type Card, type CardSummary, type Source, type View, type DetailTab, type PhoneEntry, type FormFields, type StringFieldKey, EMPTY, cloneFormFields, categoryTabColor, overLimitFieldLabels, parseTags, splitFilterTags } from "./cardTypes";
import { splitName, fullName, composeEnglishName, englishName, type CardGroup, type GroupMode, groupCardsBySurnameStroke, groupCardsByCompany } from "./nameUtils";
import { fullAddress, telHref, smsHref, canSendSms, needsPhonePicker, displayPhoneEntries, callablePhones, phoneTypeLabel, firstEmail, firstUrl, deriveStructured, cardFormMode, cardFormBackTarget, cardFormSaveLabel, showsBottomNav, showsFixedSaveBar, hasUnsavedDraft, shouldRecognizeAddedPhoto, type CardFormOrigin } from "./deriveForm";
import { addQrQuietZone, buildVCard } from "./vcard";
import { encodeQrUtf8, qrSvgPath, QR_MAX_PAYLOAD_BYTES } from "./qrCode";
import { downloadFile, canShareFile, IMAGE_SHARE_TYPES, SVG_SHARE_TYPES, pickShareFile, isIOSDevice, isMobileDevice, safeFileBaseName, willShareFile, imageExtensionForType } from "./shareFile";
import { type BackupPackage, type BackupPrepareResult, type ExportPhotoMode, backupFilename, backupSignature, buildBackupPackage } from "./backupPackage";
import { type ImportCardPayload, type NormalizedImport, type PhotoExpect, MAX_IMPORT_CARDS, assertImportTextFileSize, IMPORT_BATCH_MAX_BYTES, parseVCardImport,
  decodeVCardBytes, isOversizedZipPhoto, normalizeImport, BackupJsonStreamParser, normalizeImportCard, imageUrlToBase64, planImportBatches, estimateZipCardBytes, estimateNormalizedCardBytes, photoExpectOf, hasPhotoExpect, textPhasePayload } from "./importParse";
import { jsonByteLength } from "../../server/src/textBytes";
import { base64ToUint8Array, formatFileSize, prepareImportImages } from "./backupPhoto";
import { loadLocal, type ThemeMode, THEME_LABEL, applyThemeMode, loadThemeMode } from "./themeMode";
import { NAV_RESTORE_MAX_AGE_MS, NAV_STORAGE_KEY, navStateToHash, normalizeNavState, parseNavHash, parseSavedNav, researchAppliesToScreen, serializeNavState, summarizeNavHash, type SavedNavState } from "./navState";
import { clearNavLog, formatNavLog, logNav, readNavLog, setNavLogEnabled, summarizeSavedNavRaw } from "./navLog";
import { mergeLoadedCardResearch, mergeResumedResearch, removeResearchEntry, researchPollOutcome, researchTimedOut, updateResearchEntry, upsertResearchEntry, type ResearchEntries, type ResearchEntry } from "./researchTracking";
import { resolveDetailOrderIds, snapshotDetailOrder, snapshotDetailOrderForNewCard } from "./detailOrder";
import { nextQueuedScan, planScanQueueAcceptance, recognizedIsSaveable, recognizedToFormFields, scanQueueActiveCount, scanQueueCounts, scanQueueLabel, trimScanQueueDone, withScanTimeout, type ScanQueueStatus } from "./scanQueue";
import { AutoGrowTextarea, ResizableTextBlock } from "./AutoGrowText";
import { copyTextToClipboard } from "./copyText";
import { handleMailtoClick, httpsHref, logNativeProtocolClick, mailtoHref, webHref } from "./externalLinks";
import { SenderHistoryField } from "./SenderHistoryField";
import type { SenderField, SenderProfileData } from "../../server/src/senderHistory";
import { CURRENT_COMMIT, UPDATE_REPO_URL, buildUpdateInstruction, isCurrentCommitUnset, parseUpdateCheckResult, shortCommit } from "../../server/src/updateCheck";
import { PhotoLightbox } from "./PhotoLightbox";
import { BottomNav } from "./BottomNav";
import { CardThumb } from "./CardThumb";
import { DetailPhoto } from "./DetailPhoto";
import { matchingDetailThumb, type DetailThumbPair } from "./detailPhotoLogic";
import { DialogShell } from "./DialogShell";
import { nextTrapFocusIndex } from "./focusTrap";
import { isTopOverlay, overlayDepth, pushOverlay } from "./overlayStack";
import { CropEditor } from "./CropEditor";
import { CardForm, inputClass, labelClass, panelClass } from "./CardForm";
import { CcBadgeIcon, GithubIcon } from "./LicenseIcons";
import { TAG_ARROWS_MEDIA, scrollChipIntoRow } from "./tagScrollRow";
import { chipClass, dangerBtn, primaryBtn, primaryBtnLg, secondaryBtn, secondaryBtnLg } from "./buttonStyles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Actions } from "../../server/src/actions";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
const FIELDS = actionFields<typeof Actions>();

// 連拍佇列項目（scanQueue.ts 說明）：file 是原始照片，失敗
// 重試／手動編輯都從它重來；processed 是校正後待存檔的照片
// 組（顯示圖＋原圖＋裁切範圍＋強化旗標），fields 是辨識結果，
// 兩者讓失敗項目能帶著照片與欄位轉手動編輯，不必重拍。
type ScanQueueItem = {
  id: number;
  // 存檔完成（done）後釋放為 null（2026-12-28 code review
  // P1：done 項目保留 file＋processed＋fields，每張約 4 份
  // 影像字串常駐）；失敗項目保留供重試／手動編輯。
  file: File | null;
  // 處理世代：重試或逾時後遞增，逾時後晚到的舊請求結果
  // 以世代不符丟棄，不覆寫新狀態。
  attempt: number;
  // 原始照片的 object URL，供佇列列縮圖。存檔完成（done）
  // 即 revoke 並設 null（2026-12-28 code review P1 再修：
  // object URL 會把原圖 File 釘在記憶體，done 列保留它
  // 等於每張原圖常駐）；done 列改顯示姓名首字佔位。
  // 未完成／失敗保留，失敗列仍看得到照片供辨認重試。
  thumbUrl: string | null;
  status: ScanQueueStatus;
  stage: string;
  label: string;
  error: string;
  note: string;
  cardId: number | null;
  // Idempotency key for this item's save, generated at enqueue
  // and reused on retry: a save that committed but whose
  // response was lost returns the same card instead of
  // inserting a duplicate (2026-12-27 code review P2).
  saveKey: string;
  duplicates: string[];
  processed: {
    displayBase64: string;
    previewUrl: string;
    originalBase64: string;
    originalPreviewUrl: string;
    quad: CardPoint[];
    enhanced: boolean;
    correctionNote: string;
  } | null;
  fields: FormFields | null;
};

export function App() {
  const queryClient = useQueryClient();
  // Navigation saved before leaving/reloading (see navState.ts),
  // read synchronously so the first paint is already the page the
  // user left — no flash of the card list that a tap could then
  // cancel the restore into staying on. The URL hash comes first:
  // the diagnostic log proved neither localStorage nor
  // sessionStorage survives the phone recreating the webview
  // (boot restore-read local=[missing] session=[missing]), while
  // the shell hands the URL back on return. Storage is the
  // fallback for a hash-less opening, and still supplies scrollY
  // when it agrees with the hash on the page.
  // The raw hash/storage values are captured alongside the parsed
  // state for the diagnostic log's boot/restore-read entries
  // (navLog.ts), before later nav writes overwrite them.
  const [bootDiag] = useState(() => {
    const hashRaw = window.location.hash;
    const hashParsed = parseNavHash(hashRaw);
    let localRaw: string | null = null;
    let sessionRaw: string | null = null;
    let localError = false;
    let sessionError = false;
    try {
      localRaw = localStorage.getItem(NAV_STORAGE_KEY);
    } catch {
      localError = true;
    }
    try {
      sessionRaw = sessionStorage.getItem(NAV_STORAGE_KEY);
    } catch {
      sessionError = true;
    }
    const storageParsed: SavedNavState | null =
      parseSavedNav(localRaw) ?? parseSavedNav(sessionRaw);
    const parsed: SavedNavState | null = hashParsed
      ? {
          ...hashParsed,
          scrollY:
            storageParsed &&
            storageParsed.view === hashParsed.view &&
            storageParsed.cardId === hashParsed.cardId
              ? storageParsed.scrollY
              : 0,
        }
      : storageParsed;
    return {
      hashRaw,
      localRaw,
      sessionRaw,
      localError,
      sessionError,
      parsed,
      source: hashParsed ? "hash" : storageParsed ? "storage" : "none",
      // Entries already in the log before this page load: 0 on a
      // return means the log (and likely all localStorage) did not
      // survive leaving, which would explain the restore failing.
      prevLogEntries: readNavLog().length,
    };
  });
  const savedNav = bootDiag.parsed;
  // 桌機停用撥打（2026-12-26 使用者追加）：寬版面＋精細指標
  // （滑鼠）視為桌機，tel: 連結在桌機通常無撥號程式可用，改為
  // 停用灰且不可點；手機與觸控平板維持可撥。Email 的 mailto:
  // 在桌機有郵件程式可用，不停用，但開啟方式要改（同日使用者
  // 回報桌機 mailto 無反應、xdg-open 正常）：桌機在 sandboxed
  // iframe 內，無 target 的 mailto 導覽被沙盒丟棄，改走
  // target="_blank"／window.open 的彈出路徑（externalLinks.ts，
  // 與地圖／網站連結相同）；手機維持無 target 原樣。
  const [canCall, setCanCall] = useState(
    () =>
      !window.matchMedia(
        "(min-width: 768px) and (hover: hover) and (pointer: fine)",
      ).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(
      "(min-width: 768px) and (hover: hover) and (pointer: fine)",
    );
    const update = () => setCanCall(!mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  // 撥打走原生 tel: 連結、絕不攔截（2026-12-26 使用者 iPhone
  // 兩度實測「簡訊可以，但撥打不行」）：telprompt: 被 App 容器
  // 的協定白名單丟棄，攔截點擊改走 window.open／location
  // 退回同樣被擋；容器只放行使用者點原生連結觸發的白名單
  // 協定（簡訊 sms: 即如此而正常）。點擊只寫診斷紀錄
  // （logNativeProtocolClick，externalLinks.ts），iOS 會多跳
  // 系統致電／發訊息選單，撥得通優先。
  // 撥打選號（2026-12-26 使用者「如何選擇那用那個電話？」＋
  // 「只有手機才能有簡訊的選項」）：名片有多支電話時，列表與
  // 詳情的撥打先開選擇清單（類型＋台灣顯示號碼＋分機，傳真不
  // 列入），每支都有撥打、僅手機類型另有簡訊；單支手機也開
  // 清單選撥打／簡訊，單支非手機直接撥。桌機撥打本就停用，
  // 清單不會在桌機開啟，視窗變寬時一併關閉。
  const [callPicker, setCallPicker] = useState<{
    name: string;
    phones: PhoneEntry[];
  } | null>(null);
  // Esc／點背景關閉由 DialogShell 統一處理（等同取消）；這裡
  // 只負責視窗變寬成桌機（撥打停用）時一併關閉清單。
  useEffect(() => {
    if (callPicker && !canCall) setCallPicker(null);
  }, [callPicker, canCall]);
  const [view, setView] = useState<View>(savedNav?.view ?? "list");
  // 手動新增／確認名片資訊／編輯名片共用同一張表單 CardForm
  // （2026-12-27 使用者「共通處務必共用，避免不一致」），以
  // mode 區分抬頭與儲存鈕文字（deriveForm.ts cardFormMode）。
  // 導覽一致性（2026-12-27「依此一致性設計調整」）：三大功能
  // （名片夾／掃描／手動新增）底部圖示列常駐、抬頭無返回；
  // 子頁（詳情／編輯／設定／辨識確認）無底部列、抬頭有 < 返回。
  // formOrigin 只決定辨識確認返回何處（掃描／手動新增）與編輯
  // 返回詳情；draftRecognized 是新草稿是否已完成辨識
  // （manual → confirm，確認即成子頁）。
  const [formOrigin, setFormOrigin] = useState<CardFormOrigin>(null);
  const [draftRecognized, setDraftRecognized] = useState(false);
  // 設定是子頁：記住從哪一頁按齒輪進入，< 返回該頁（手動新增／
  // 確認頁的草稿原樣保留）；重載還原設定頁時預設回名片夾。
  const [settingsOrigin, setSettingsOrigin] = useState<
    "list" | "scan" | "edit"
  >("list");
  const [detailTab, setDetailTab] = useState<DetailTab>(
    savedNav?.detailTab ?? "info",
  );
  const [fields, setFields] = useState<FormFields>(EMPTY);
  // Mirror for async completions (recognize/draft/research):
  // they compare the fields at completion against the snapshot
  // taken when they started, so text typed while waiting is
  // never overwritten (2026-12-27 code review P1).
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  // Row version of the card on screen, sent back as
  // expectedVersion on save (optimistic concurrency).
  const [cardVersion, setCardVersion] = useState<number | null>(null);
  const cardVersionRef = useRef<number | null>(null);
  cardVersionRef.current = cardVersion;
  // Idempotency key for the current new-card draft's save,
  // reused across retries of the same draft session.
  const draftSaveKeyRef = useRef<{ session: number; key: string } | null>(
    null,
  );
  const [cardId, setCardId] = useState<number | null>(
    savedNav?.view === "detail" ? savedNav.cardId : null,
  );
  // 表單 mode 全域一份（抬頭／儲存鈕／返回／底部列共用判定，
  // deriveForm.ts）：manual 是主功能，confirm／edit 是子頁。
  const formMode = cardFormMode(cardId, draftRecognized);
  // 底部區域（一致性原則）：三大功能顯示圖示列，確認／編輯
  // 子頁顯示固定儲存列，子頁（詳情／設定）兩者皆無。手動
  // 新增下方已有圖示列，儲存／取消列不固定底部、改排表單
  // 末尾（2026-12-27 使用者「太佔空間」，deriveForm.ts
  // showsFixedSaveBar），故固定區任一時刻至多一列。
  const showBottomNav = showsBottomNav(view, formMode);
  const showFixedSaveBar = showsFixedSaveBar(view, formMode);
  // Card whose detail view is restored but whose fields are still
  // loading: render a loading panel instead of an empty card.
  const [restoringCardId, setRestoringCardId] = useState<number | null>(
    savedNav?.view === "detail" ? savedNav.cardId : null,
  );
  // 詳情先顯示快取、背景補齊（2027-01-02 使用者「先顯示
  // 快取、背景補齊」，見 detailPreview.ts）：只有列表摘要
  // 時先畫摘要版詳情，完整資料在背景載入；detailHydration
  // 標記畫面仍是摘要版（loading／failed 待重試），期間
  // 編輯／儲存／查詢／草擬／分享等需要完整欄位的操作
  // 一律擋下。ref 鏡像供非同步補齊完成時核對是否仍是
  // 同一張、同一狀態，避免舊補齊清掉新名片的標記。
  const [detailHydration, setDetailHydrationState] =
    useState<DetailHydration>(null);
  const detailHydrationRef = useRef<DetailHydration>(null);
  function setDetailHydration(next: DetailHydration) {
    detailHydrationRef.current = next;
    setDetailHydrationState(next);
  }
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  // 詳情縮圖預覽配對（2026-12-28「請改善」詳細頁照片）：
  // thumbUrl 只墊在它自己的 displayUrl 底下（matchingDetailThumb
  // 核對），編輯換圖／裁切／還原後 previewUrl 換址即自動失效，
  // 不露出舊縮圖。loadCard／refreshDetailPhoto 設定，resetForm 清除。
  const [detailThumb, setDetailThumb] = useState<DetailThumbPair>(null);
  // 詳情顯示圖已載入完成（或失敗）的網址：原圖延後下載與
  // 鄰近照片預載都等這一刻才啟動，不與顯示圖搶頻寬。
  const [detailDisplaySettled, setDetailDisplaySettled] = useState<{
    src: string;
    ok: boolean;
  } | null>(null);
  // Card photo opened full-screen (lightbox: wheel/pinch/buttons
  // zoom, drag pan). Holds the image URL being viewed.
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  // 燈箱分享圖片（2027-01-02 使用者「在燈箱的工具列，新增
  // 一個分享圖片的功能」）：開啟燈箱時先把圖片 blob 抓好
  // 快取（lightboxPhotoRef 以 src 配對，換圖自動失效），
  // 點分享時才能在點擊手勢內同步呼叫 navigator.share
  // （iOS 手勢啟用限制，同 QR PNG 預先渲染的理由）；抓取
  // 失敗存 null，點擊時再重抓一次。sharingLightboxPhoto
  // 期間停用按鈕，避免連點開出兩次分享面板。
  const lightboxPhotoRef = useRef<{
    src: string;
    blob: Promise<Blob | null>;
  } | null>(null);
  const [sharingLightboxPhoto, setSharingLightboxPhoto] = useState(false);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  // True after 刪除照片 in the edit view: the stored photo is
  // removed on the next save (server removePhoto flag). Cancel
  // restores it via the edit snapshot; adding a new photo clears it.
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  // ref 鏡像：補齊／背景更新換上完整版時，若背景查詢剛
  // 完成並已畫上新背景，保留畫面上的背景與來源。
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const [recognizeNote, setRecognizeNote] = useState("");
  const [correctionNote, setCorrectionNote] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const [rotating, setRotating] = useState(false);
  // Original (pre-crop) photo for manual crop adjustment / restore.
  // Persisted with the card (originalImageUrl) so restore still works
  // after saving and reopening. dataBase64 is "" until the stored
  // original's bytes are fetched — deferred (2026-12-28「請改善」)
  // until the display photo has loaded (idle) or the user enters
  // edit/restore, so it never competes with the display photo;
  // restore/save/crop fetch on demand if they have not arrived yet.
  const [sourcePhoto, setSourcePhoto] = useState<{
    previewUrl: string;
    dataBase64: string;
  } | null>(null);
  const [cropQuad, setCropQuad] = useState<CardPoint[] | null>(null);
  // True while the previewed photo IS the uncropped original (just
  // restored, or a saved card whose photo is its original). 重新辨識
  // then re-runs the full preprocessing (auto-crop + orientation)
  // before recognizing, instead of feeding the whole original —
  // background and all — to recognition. Cleared once the photo is
  // cropped (auto or manual) or rotated, so a manual crop is never
  // overwritten by re-recognition.
  const [photoIsOriginal, setPhotoIsOriginal] = useState(false);
  // True when the previewed display photo already went through the
  // post-crop enhancement (white balance / contrast / sharpening).
  // Persisted with the card: re-recognition enhances an old
  // unenhanced photo once, never twice, and backup export/import
  // rebuild the same variant that was exported. The original photo
  // is never enhanced, so restoring it clears this.
  const [photoEnhanced, setPhotoEnhanced] = useState(false);
  // Ref mirrors for save completion: edits made while a save is in
  // flight must not be mistaken for the snapshot that was stored.
  const previewUrlRef = useRef(previewUrl);
  previewUrlRef.current = previewUrl;
  const pendingImageRef = useRef(pendingImage);
  pendingImageRef.current = pendingImage;
  const photoRemovedRef = useRef(photoRemoved);
  photoRemovedRef.current = photoRemoved;
  const sourcePhotoRef = useRef(sourcePhoto);
  sourcePhotoRef.current = sourcePhoto;
  const cropQuadRef = useRef(cropQuad);
  cropQuadRef.current = cropQuad;
  const photoIsOriginalRef = useRef(photoIsOriginal);
  photoIsOriginalRef.current = photoIsOriginal;
  const photoEnhancedRef = useRef(photoEnhanced);
  photoEnhancedRef.current = photoEnhanced;
  // Deferred-photo import still owes the open card its photo
  // (2026-12-28「照片延後」): detail shows a「照片補齊中」
  // placeholder until the photo phase lands it (refreshDetailPhoto
  // then swaps the real photo in without reopening the card).
  const [cardPhotoPending, setCardPhotoPending] = useState(false);
  const [restoringPhoto, setRestoringPhoto] = useState(false);
  const [showCropEditor, setShowCropEditor] = useState(false);
  const [applyingCrop, setApplyingCrop] = useState(false);
  // Bumped on every 調整裁切 opening so the editor remounts with the
  // current quad instead of reusing a previous session's corners.
  const [cropEditorSession, setCropEditorSession] = useState(0);
  // Generation token for async photo work: bumped whenever the photo
  // is replaced/restored/reset, so a late crop-apply completion can
  // never overwrite a newer photo state.
  const photoGenerationRef = useRef(0);
  // Card-session token: bumped whenever a different card (or a new
  // draft) takes over the screen (loadCard/resetForm). Async work
  // captures it at start and applies its result only if the same
  // session is still on screen, so a recognition/background/draft/
  // save finishing after the user moved to another card can never
  // write into that card's fields (code review 2026-12-26).
  const cardSessionRef = useRef(0);
  const cardIdRef = useRef<number | null>(
    savedNav?.view === "detail" ? savedNav.cardId : null,
  );
  // 原圖 bytes 背景下載（2026-12-28「請改善」原圖延後）：
  // 同一網址只抓一次（side／full 兩份 DetailPhoto 都會通知
  // 顯示圖完成）；抓到後只填仍是同一張原圖、且 bytes 仍空
  // 的 sourcePhoto，換卡／換圖後不寫入。
  const originalBytesInFlightRef = useRef<Set<string>>(new Set());
  function fetchOriginalBytesInBackground(url: string) {
    if (!url || url.startsWith("data:")) return;
    if (originalBytesInFlightRef.current.has(url)) return;
    originalBytesInFlightRef.current.add(url);
    void imageUrlToBase64(url)
      .then((dataBase64) => {
        if (!dataBase64) return;
        setSourcePhoto((prev) =>
          prev && prev.previewUrl === url && !prev.dataBase64
            ? { ...prev, dataBase64 }
            : prev,
        );
      })
      .finally(() => {
        originalBytesInFlightRef.current.delete(url);
      });
  }
  // 顯示圖載入完成後，閒置時才抓原圖 bytes（還原／儲存先備
  // 好，又不與顯示圖、鄰近預載搶頻寬）；閒置前已換卡／換圖
  // 就放棄，新名片會自己排程。進編輯（beginEdit）則立即抓。
  function scheduleOriginalBytesAfterDisplay() {
    const source = sourcePhoto;
    if (!source || source.dataBase64) return;
    const url = source.previewUrl;
    const generation = photoGenerationRef.current;
    const ownerCardId = cardIdRef.current;
    const run = () => {
      if (generation !== photoGenerationRef.current) return;
      if (ownerCardId !== cardIdRef.current) return;
      fetchOriginalBytesInBackground(url);
    };
    const idle = (
      window as Window & {
        requestIdleCallback?: (
          cb: () => void,
          opts?: { timeout: number },
        ) => number;
      }
    ).requestIdleCallback;
    if (idle) idle(run, { timeout: 2_000 });
    else window.setTimeout(run, 400);
  }
  // 詳情顯示圖載入完成／失敗（DetailPhoto 通知，兩份都呼叫、
  // 此處以網址去重）：完成才排原圖延後下載；失敗不抓原圖，
  // 進編輯／還原時再按需抓取。
  function handleDetailDisplaySettled(src: string, ok: boolean) {
    setDetailDisplaySettled((prev) =>
      prev?.src === src && prev.ok === ok ? prev : { src, ok },
    );
    if (ok && src === previewUrl) scheduleOriginalBytesAfterDisplay();
  }
  // 照片預載（2026-12-28「請改善」鄰近預載照片）：以 Image
  // 先下載進瀏覽器快取，滑到該名片時 DetailPhoto 直接命中。
  // 同一網址只預載一次；保留最近 24 張的 Image 物件避免被
  // 回收取消下載，超過就放掉最舊的（快取仍在）。
  const preloadedPhotosRef = useRef<Map<string, HTMLImageElement>>(
    new Map(),
  );
  function preloadPhotoUrl(
    url: string | null | undefined,
    priority: "high" | "low",
  ) {
    if (!url || url.startsWith("data:")) return;
    const cache = preloadedPhotosRef.current;
    if (cache.has(url)) return;
    const img = new Image();
    img.decoding = "async";
    img.fetchPriority = priority;
    img.onerror = () => {
      // 預載失敗不擋路：DetailPhoto 之後會自己再試；放掉
      // 紀錄讓之後的新網址（或重試）能再預載。
      if (cache.get(url) === img) cache.delete(url);
    };
    cache.set(url, img);
    while (cache.size > 24) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    img.src = url;
  }
  // Last-saved background/mail values for the card on screen, to
  // detect unsaved detail-tab edits before leaving discards them
  // (swipe, back, bottom nav, settings gear). purpose is the
  // 寫信目的 last consumed by a draft for this card; a freshly
  // typed, not-yet-drafted purpose counts as unsaved too.
  const detailBaselineRef = useRef<{
    cardId: number;
    background: string;
    emailSubject: string;
    emailBody: string;
    purpose: string;
  } | null>(null);
  // Leaving the detail view with unsaved edits asks first: the
  // pending navigation is held here until the user confirms
  // discarding (or stays). See guardLeaveDetail.
  const pendingLeaveRef = useRef<(() => void) | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  // 手動新增未儲存時點底部列切換：先確認放棄（2026-12-27
  // 一致性設計補充），待執行的切換比照詳情守衛先扣住。
  const pendingManualLeaveRef = useRef<(() => void) | null>(null);
  const [confirmDiscardManual, setConfirmDiscardManual] = useState(false);
  // True when the next picked photo is only being attached and
  // must not trigger recognition over fields that already have
  // content. Decided at pick time by the shared rule
  // shouldRecognizeAddedPhoto (manual and edit alike).
  const addPhotoOnlyRef = useRef(false);
  // True while a save click is fetching the original photo's bytes
  // (see buildSaveSnapshot); blocks a second save click meanwhile.
  const savePreparingRef = useRef(false);
  // Snapshot taken when entering 編輯名片 from the detail view
  // (2026-12-26 user report「編輯地址時，沒有按確認，也生效了？」):
  // the detail and edit views share the one `fields` state, so
  // without this, 取消／返回 only switched the view and the unsaved
  // edits stayed on screen in the detail (address, QR/vCard, map
  // link…) as if they had been saved — and a later 儲存摘要修改／
  // 儲存草稿修改 would even persist them. Cancel/back restores
  // this snapshot; a successful save clears it.
  const editSnapshotRef = useRef<{
    cardId: number;
    fields: FormFields;
    previewUrl: string | null;
    pendingImage: string | null;
    photoRemoved: boolean;
    sourcePhoto: { previewUrl: string; dataBase64: string } | null;
    cropQuad: CardPoint[] | null;
    photoIsOriginal: boolean;
    photoEnhanced: boolean;
    recognizeNote: string;
    correctionNote: string;
    sources: Source[];
  } | null>(null);
  // Toast 停留時間統一（2026-12-26 盤點：先前 notice 無自動消失
  // 計時，約 50 個觸發點都會停留到手動關閉）：一般成功／資訊 4 秒、
  // 錯誤／需修正 8 秒、需下一步動作或查詢相關 10 秒（與下方查詢
  // 完成 toast 相同）。全部自動消失，✕ 仍可立即關閉；新訊息取代
  // 舊訊息並重新計時。
  const NOTICE_INFO_MS = 4_000;
  const NOTICE_ERROR_MS = 8_000;
  const NOTICE_LONG_MS = 10_000;
  const [notice, setNoticeState] = useState("");
  // 錯誤 toast 以 danger 色區別（2026-12-27 配色修正）：setNotice
  // 以 NOTICE_ERROR_MS 觸發者即錯誤／需修正，渲染時加 danger
  // 邊框、淡底與警示圖示，不再與成功訊息同色。
  const [noticeIsError, setNoticeIsError] = useState(false);
  const noticeTimerRef = useRef<number | null>(null);
  const noticeKeyRef = useRef(0);
  function setNotice(message: string, durationMs: number = NOTICE_INFO_MS) {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    const key = ++noticeKeyRef.current;
    setNoticeState(message);
    setNoticeIsError(message !== "" && durationMs === NOTICE_ERROR_MS);
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (noticeKeyRef.current === key) setNoticeState("");
      }, durationMs);
    }
  }
  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    },
    [],
  );
  const [saveError, setSaveError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 追蹤信「清空草稿」兩段式確認（2026-12-26 使用者「要如何清空
  // 追蹤信草稿？？」）：比照刪除名片／清除診斷紀錄，先按清空草稿、
  // 再按確定清空才真的清（主旨／內文／想提到的事一併清並存回）。
  const [confirmClearDraft, setConfirmClearDraft] = useState(false);
  // Card session whose save-then-research chain is waiting for its
  // save to land (research on an unsaved card saves first). Tied
  // to the session so another card's save completing cannot
  // consume or trigger it.
  const [pendingResearchSession, setPendingResearchSession] =
    useState<number | null>(null);
  // Background research tracked per card id (2026-12-26 user:
  // 「使用者可能同時觸發多個查詢的動作，點完一個查詢後，不想等待，
  // 就到下一個頁面，一樣按了查詢，再到下一個頁面」): several
  // queries run at once, each polled independently until its
  // write-back lands, then painted in place if that card is on
  // screen and announced with its own toast either way. Starting
  // or finishing one never overwrites or cancels another. The ref
  // mirrors the state for callbacks/timers that must read the
  // current set without re-subscribing (see researchTracking.ts).
  const [deepResearches, setDeepResearches] = useState<ResearchEntries>({});
  const deepResearchesRef = useRef<ResearchEntries>({});
  // Cards whose inline quick search is in flight right now (the
  // request itself, before it completes or hands off to deep
  // research). Per card, so one card's search never blocks
  // querying the next; the same card is deduped against both sets.
  const [inlineResearchIds, setInlineResearchIds] = useState<ReadonlySet<number>>(
    new Set(),
  );
  const inlineResearchRef = useRef<Set<number>>(new Set());
  // 連拍佇列（2026-12-27 使用者「拍照後繼續拍下一張，依辨識
  // 結果存檔，有需要再回頭檢查」）：掃描頁入列、背景依序辨識
  // 直接存檔，與目前畫面／草稿完全獨立，使用者可離開掃描頁，
  // 佇列照常處理（底部掃描鈕徽章顯示待處理數）。ref 鏡像供
  // 工作者迴圈讀最新佇列；workerRunningRef 保證同時只有一個
  // 迴圈在跑（依序處理，存檔順序＝拍攝順序）。
  const [scanQueue, setScanQueue] = useState<ScanQueueItem[]>([]);
  const scanQueueRef = useRef<ScanQueueItem[]>([]);
  const scanQueueSeqRef = useRef(0);
  const scanWorkerRunningRef = useRef(false);
  // Failed queue item currently open in manual edit. It stays in
  // the queue (photo retained) until that edit actually saves;
  // abandoning the edit leaves it failed and retryable. The
  // session ties removal to this draft, not a later screen.
  const [editingScanQueueItemId, setEditingScanQueueItemId] =
    useState<number | null>(null);
  const editingScanQueueItemRef = useRef<{
    id: number;
    session: number;
  } | null>(null);
  function setEditingScanQueueItem(
    next: { id: number; session: number } | null,
  ) {
    editingScanQueueItemRef.current = next;
    setEditingScanQueueItemId(next?.id ?? null);
  }
  // 佇列存檔後的清單 invalidate 合併（2026-12-28 code review
  // P1：每存一張全量 refetch，連拍 N 張就是 N 次全清單重抓，
  // 1,000 張時 O(n²)）：佇列未清空前只排程、最長等 10 秒，
  // 清空時立即 flush。備份失效（invalidateBackup）不合併，
  // 它只是丟棄已打包的匯出檔。
  const queueInvalidateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueInvalidateSinceRef = useRef(0);
  function updateScanQueue(
    fn: (items: ScanQueueItem[]) => ScanQueueItem[],
  ) {
    const next = fn(scanQueueRef.current);
    if (next === scanQueueRef.current) return;
    scanQueueRef.current = next;
    setScanQueue(next);
  }
  // Completion/failure toasts, one per finished query, stacked so
  // near-simultaneous completions each stay readable instead of
  // overwriting one another in the single notice slot.
  const [researchToasts, setResearchToasts] = useState<
    { key: number; message: string; isError: boolean }[]
  >([]);
  const researchToastKeyRef = useRef(0);
  // The tracked entry for the card on screen, if any (background
  // tab status line / button state).
  const deepResearch =
    cardId !== null ? (deepResearches[cardId] ?? null) : null;
  const [search, setSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 詳情頁左右滑動換名片（2026-12-25 使用者「能否在進入個別名片
  // 後，左右滑動來換名片？」）：記住是從哪個區段點入的，滑動順序
  // 依該區段的目前順序——最近新增依最近新增順序，其餘依分群模式
  // 與搜尋／分類篩選後的列表順序。null = 不是從列表點入（剛儲存
  // 的新名片），退回列表順序。
  const [detailOrderSource, setDetailOrderSource] = useState<
    "recent" | "list" | null
  >(savedNav?.detailOrderSource ?? null);
  // 翻看範圍快照（2026-12-27 使用者「希望可以滑動所有
  // 名片，由新至舊」，見 detailOrder.ts）：
  // 最近新增點入快照全部名片新到舊，分群列表點入快照該列表
  // 順序；計數／滑動／箭頭只用快照，不隨列表重抓或還原競態
  // 改寫來源標記而變動。還原進詳情時無快照，依來源推導。
  const [detailOrderSnapshot, setDetailOrderSnapshot] = useState<
    number[] | null
  >(null);
  const detailOrderSnapshotRef = useRef<number[] | null>(null);
  detailOrderSnapshotRef.current = detailOrderSnapshot;
  // 全部名片新到舊順序的 ref 鏡像：儲存新名片進詳情的
  // onSuccess 在順序計算之前定義，靠 ref 取得目前順序。
  const recentOrderIdsRef = useRef<number[]>([]);
  const detailSwipeRef = useRef<HTMLDivElement>(null);
  const swipeGestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    dx: number;
    locked: boolean;
    points: { x: number; t: number }[];
  } | null>(null);
  // 水平滑動鎖定後抑制隨後的 click，避免拖曳起點在按鈕／分頁上
  // 時放開還觸發點擊。
  const suppressClickUntilRef = useRef(0);
  const switchingCardRef = useRef(false);
  const [categoryFilter, setCategoryFilter] = useState("");
  // 「最近新增」是標籤捲動列的選項之一（2026-12-31 使用者
  // 「把『最近新增』也移到捲動的選項之一，而且，不再限
  // 10 個」，取代列表頂部的手風琴區）：與「全部」／各標籤
  // 單選互斥，選取時整份列表依建立時間新到舊顯示全部名片
  // （搜尋仍可疊加）。每次開啟空間都未選取，不記住上次狀態。
  const [recentSelected, setRecentSelected] = useState(false);
  // 標籤篩選捲動列左右箭頭（2027-01-01 使用者「加上左右
  // 箭頭」）：只在該方向還有標籤未露出時顯示（到端自動
  // 隱藏），點擊捲動一頁（保留一小段重疊，捲完仍看得到
  // 前一頁尾端的標籤）。同日使用者兩度附截圖指箭頭蓋住
  // 標籤——先是箭頭 absolute 覆疊在列緣，改站捲動區外
  // 後截圖仍見左箭頭壓在半露標籤上：捲動區的 -m-1
  // 水平負邊距把它的邊框盒伸進箭頭欄位、與箭頭相貼，
  // 捲動中途被裁切的標籤碎片緊貼箭頭圓邊，看起來就像
  // 被箭頭蓋住。現捲動區不帶任何水平負邊距，箭頭是
  // flex 佈局裡捲動區外側的獨立欄位，兩者之間留 6px
  // 間隔（見篩選列排版），被裁切的標籤邊緣停在距箭頭
  // 6px 處，幾何上不可能重疊。同日使用者另指「沒有
  // 箭頭時，不能佔位。箭頭與邊界的間隔太大」：隱藏的
  // 一側不渲染、不預留欄位，捲動區自動擴寬用滿到邊界；
  // 箭頭出現／消失時捲動區寬度隨之伸縮，不會來回
  // 切換——箭頭出現使列變窄、只加深溢出；捲到端箭頭
  // 消失使列變寬，捲動位置被夾回新上限後該側仍在端點。
  // 顯示狀態由捲動位置推導：onScroll 即時更新，另以
  // ResizeObserver（列寬／標籤寬變化，如視窗縮放、字型
  // 載入、字級切換）與標籤清單變化時的 effect 校正。
  // 手機不用箭頭（同日使用者「在手機上可以滑動，不用
  // 箭頭」）：僅滑鼠裝置（TAG_ARROWS_MEDIA）才渲染箭頭，
  // 觸控裝置不渲染、不佔位，捲動區用滿寬度靠滑動；
  // 指標型態改變（接上／拔除滑鼠）即時跟隨，箭頭出現／
  // 消失造成的列寬變化由上述 ResizeObserver 校正顯示。
  const [tagArrowsEnabled, setTagArrowsEnabled] = useState(
    () => window.matchMedia(TAG_ARROWS_MEDIA).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(TAG_ARROWS_MEDIA);
    const update = () => setTagArrowsEnabled(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const tagRowRef = useRef<HTMLDivElement>(null);
  const [tagArrows, setTagArrows] = useState({ left: false, right: false });
  function updateTagArrows() {
    const row = tagRowRef.current;
    if (!row) return;
    const maxScroll = row.scrollWidth - row.clientWidth;
    const next = {
      left: row.scrollLeft > 4,
      right: row.scrollLeft < maxScroll - 4,
    };
    setTagArrows((prev) =>
      prev.left === next.left && prev.right === next.right ? prev : next,
    );
  }
  function scrollTagRow(direction: -1 | 1) {
    const row = tagRowRef.current;
    if (!row) return;
    const page = Math.max(160, row.clientWidth - 64);
    row.scrollBy({
      left: direction * page,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }
  const [groupMode, setGroupMode] = useState<GroupMode>(() =>
    loadLocal("bce-group-mode", "stroke") === "company" ? "company" : "stroke",
  );
  // Highlighted side-index entry (indexKey, not group key: in
  // company mode several company groups share one stroke entry).
  const [activeIndex, setActiveIndex] = useState("");
  const [purpose, setPurpose] = useState("");
  // ref 鏡像：完整快取背景更新完成時核對未儲存編輯，
  // 不能讀點入當下閉包的舊值。
  const purposeRef = useRef(purpose);
  purposeRef.current = purpose;
  const [tone, setTone] = useState<"正式禮貌" | "親切自然" | "簡潔俐落">("正式禮貌");
  // 追蹤信署名改存伺服器跨裝置保留（2026-12-26 使用者要求，
  // 見 server senderHistory.ts）：舊 localStorage 值只在首次
  // 讀取時遷移上伺服器，之後以伺服器為準並移除本機鍵。輸入框
  // 先以本機值顯示避免閃爍，伺服器值讀回後覆蓋未編輯的欄位；
  // 每欄另有曾輸入值的歷史清單，點入欄位顯示、可帶入或以 ✕
  // 刪除（伺服器同步）。署名不寫入名片、也不進任何備份。
  const [legacySender] = useState(() => ({
    name: loadLocal("bce-sender-name", "").slice(0, 500),
    company: loadLocal("bce-sender-company", "").slice(0, 500),
    title: loadLocal("bce-sender-title", "").slice(0, 500),
  }));
  const [senderName, setSenderName] = useState(legacySender.name);
  const [senderCompany, setSenderCompany] = useState(legacySender.company);
  const [senderTitle, setSenderTitle] = useState(legacySender.title);
  const [openSenderField, setOpenSenderField] = useState<SenderField | null>(null);
  // Fields edited since load/last history commit: server reads
  // never overwrite them, and blur/Enter/page-hide commits exactly
  // these into the history (a mere focus+blur must not resurrect
  // a history item the user just deleted).
  const senderDirtyRef = useRef<Set<SenderField>>(new Set());
  // History item deleted while it was still the field's current
  // (possibly just-typed, dirty) value, per field: the blur/Enter/
  // page-hide commit that follows must save the current value
  // without re-adding it to the history, or the ✕ looks broken
  // (2026-12-26 user「X 無法刪除」, screenshot deleting 王 while
  // 王 was in the box). Cleared once the user edits the field to
  // a different value, so deliberately re-typing it later records
  // it again.
  const senderDeletedCurrentRef = useRef<
    Partial<Record<SenderField, string>>
  >({});
  const senderValuesRef = useRef({ ...legacySender });
  senderValuesRef.current = {
    name: senderName,
    company: senderCompany,
    title: senderTitle,
  };
  const senderSaveTimersRef = useRef<
    Partial<Record<SenderField, number>>
  >({});
  // Sender writes are serialized so a debounced save, a blur
  // commit and a history deletion can never land out of order
  // and resurrect a deleted item.
  const senderSyncChainRef = useRef<Promise<unknown>>(Promise.resolve());
  // Selecting a history item (or Escape from the dropdown)
  // refocuses the input; that programmatic focus must not
  // immediately reopen the list that was just closed.
  const suppressSenderOpenRef = useRef(false);
  const [fontScale, setFontScale] = useState<number>(() => {
    const v = Number(loadLocal("bce-font-scale", "1"));
    // 字型三段：小字 0.92／標準 1／大字 1.08（2026-12-27 使用者
    // 「字型改 0.92 1.00 1.08 倍，分別為 小字 標準 大字」；
    // 先前小 0.9／大 1.1，更早大 1.15、特大 1.3）。
    // 已存的舊小／大／特大選擇遷移至對應新倍率並改寫儲存值，
    // 不重置為標準，免重新選擇即套用新倍率。1.08 本身即新大字，
    // 已存該值者直接沿用。
    const migrated =
      v === 0.9 ? 0.92 : v === 1.3 || v === 1.15 || v === 1.1 ? 1.08 : null;
    if (migrated !== null) {
      try {
        localStorage.setItem("bce-font-scale", String(migrated));
      } catch { /* ignore */ }
      return migrated;
    }
    return [0.92, 1, 1.08].includes(v) ? v : 1;
  });
  const [themeMode, setThemeMode] = useState<ThemeMode>(loadThemeMode);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  // Keep the toggle's label/next step correct if the system setting
  // changes while the space is open (the CSS media query already
  // repaints the page itself in system mode).
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // Backup export packs only when 匯出 is tapped — entering the
  // settings view does not pre-pack (user 2026-12-25「每次一進入，
  // 就出現打包中？不是應該按下匯出才打包嗎？」then chose「按匯出
  // 打包，完成後按鈕變分享備份再點一次」). Phases drive the
  // button: idle「匯出」→ packing「打包中…」→ ready「分享備份」
  // (mobile only; the second tap shares inside its own click
  // activation) → delivering → idle. Desktop (and mobile without
  // file sharing) skips ready: packing → delivering downloads
  // directly. backupGenerationRef discards a pack that was in
  // flight while the data changed or the settings view was left.
  const [backupPhase, setBackupPhase] = useState<
    "idle" | "packing" | "ready" | "delivering"
  >("idle");
  // Export photo choice (2026-12-28 user「匯出加選項『含原圖／
  // 僅裁切圖』，預設含原圖」): deliberately not persisted, so
  // every fresh opening defaults to the complete backup; picking
  // 僅裁切圖 is a per-export decision. Switching drops any packed
  // package (chooseExportPhotoMode), and the mode is part of the
  // backup signature, so a ready package can never be shared
  // under the other option.
  const [exportPhotoMode, setExportPhotoMode] =
    useState<ExportPhotoMode>("with-original");
  const backupCacheRef = useRef<BackupPackage | null>(null);
  // 分卷匯出：下一卷要分享的卷號（0 起）；單卷恆為 0。
  const [backupVolumeIndex, setBackupVolumeIndex] = useState(0);
  const backupPrepareRef = useRef<Promise<BackupPrepareResult> | null>(null);
  const backupGenerationRef = useRef(0);
  const viewRef = useRef(view);
  // Saved navigation (see navState.ts and the savedNav initializer
  // at the top): the initial view already reflects it; the effect
  // after loadCard only fetches a restored detail card's fields
  // and scroll position. Saving stays disabled until that restore
  // settles, so nothing can overwrite the saved page before it is
  // read back, and the restore's own write passes the restored
  // state explicitly instead of reading navStateRef before the
  // re-render that would update it (which used to write the list
  // over the saved detail page, if only until the next render).
  const navSaveEnabledRef = useRef(false);
  const navScrollYRef = useRef(savedNav?.scrollY ?? 0);
  const navStateRef = useRef({ view, cardId, detailTab, detailOrderSource });
  navStateRef.current = { view, cardId, detailTab, detailOrderSource };
  // Diagnostic log helpers (navLog.ts): navSnap reads only refs, so
  // stale closures in mount-only effects still log the page that is
  // actually on screen. Ids/enums only, never card content.
  function navSnap(): string {
    return (
      `view=${viewRef.current} card=${cardIdRef.current ?? "-"} ` +
      `tab=${navStateRef.current.detailTab} vis=${document.visibilityState}`
    );
  }
  function errName(error: unknown): string {
    return error instanceof Error ? error.name : "unknown";
  }
  // Last nav-write signature logged, so scroll-driven writes of the
  // same page do not flood the 300-entry ring buffer.
  const lastLoggedNavWriteRef = useRef("");
  // Last navigation signature sent to the server copy (see
  // writeNavState): scroll-only writes of the same page do not
  // re-send; pagehide/visibility/interval refresh it anyway so
  // the saved timestamp stays inside the restore window.
  const lastServerNavSignatureRef = useRef("");
  // Server nav writes are serialized with latest-wins coalescing:
  // parallel fire-and-forget saves could land out of order and
  // restore an older page. While one save is in flight only the
  // newest pending state is kept, then sent after it settles.
  const navServerSaveInFlightRef = useRef(false);
  const navServerSavePendingRef = useRef<{
    normalized: ReturnType<typeof normalizeNavState>;
    signature: string;
    reason: string;
  } | null>(null);
  function sendNavStateToServer(
    normalized: ReturnType<typeof normalizeNavState>,
    signature: string,
    reason: string,
  ) {
    if (navServerSaveInFlightRef.current) {
      navServerSavePendingRef.current = { normalized, signature, reason };
      return;
    }
    navServerSaveInFlightRef.current = true;
    void api
      .saveNavState(normalized)
      .then(() => {
        logNav(
          "nav-server-save",
          `reason=${reason} result=ok view=${normalized.view} ` +
            `card=${normalized.cardId ?? "-"} tab=${normalized.detailTab}`,
        );
      })
      .catch((error: unknown) => {
        if (
          lastServerNavSignatureRef.current === signature &&
          !navServerSavePendingRef.current
        ) {
          lastServerNavSignatureRef.current = "";
        }
        logNav(
          "nav-server-save",
          `reason=${reason} result=error err=${errName(error)} ` +
            `view=${normalized.view} card=${normalized.cardId ?? "-"} ` +
            `tab=${normalized.detailTab}`,
        );
      })
      .finally(() => {
        navServerSaveInFlightRef.current = false;
        const pending = navServerSavePendingRef.current;
        navServerSavePendingRef.current = null;
        if (pending) {
          sendNavStateToServer(
            pending.normalized,
            pending.signature,
            pending.reason,
          );
        }
      });
  }

  function writeNavState(
    override?: {
      view: View;
      cardId: number | null;
      detailTab: DetailTab;
      detailOrderSource: "recent" | "list" | null;
    },
    reason = "auto",
  ) {
    const state = override ?? navStateRef.current;
    if (!navSaveEnabledRef.current) {
      if (reason !== "scroll") {
        logNav(
          "nav-write-skipped",
          `reason=${reason} view=${state.view} card=${state.cardId ?? "-"} tab=${state.detailTab}`,
        );
      }
      return;
    }
    const raw = serializeNavState({
      ...state,
      scrollY: navScrollYRef.current,
    });
    // The URL hash is the copy that survives leaving and
    // returning (storage proved not to — see navState.ts header);
    // replaceState keeps it current without piling up history
    // entries. Storage is still written as the fallback/scroll
    // carrier. Any of them failing only loses that channel.
    const hash = navStateToHash(state);
    let hashStatus: "ok" | "unchanged" | "error" = "unchanged";
    if (window.location.hash !== hash) {
      try {
        window.history.replaceState(null, "", hash);
        hashStatus = "ok";
      } catch {
        hashStatus = "error";
      }
    }
    let localOk = true;
    let sessionOk = true;
    try {
      localStorage.setItem(NAV_STORAGE_KEY, raw);
    } catch {
      localOk = false;
    }
    try {
      sessionStorage.setItem(NAV_STORAGE_KEY, raw);
    } catch {
      sessionOk = false;
    }
    const signature =
      `${state.view}/${state.cardId ?? "-"}/${state.detailTab}/` +
      `${state.detailOrderSource ?? "-"}`;
    // Server copy: the reliable restore channel (storage and the
    // hash both proved not to survive the phone host — see
    // navState.ts). Fire-and-forget; the nav-change save lands
    // long before the user leaves, pagehide/visibility saves are
    // a bonus refresh. Failures only lose this channel and are
    // logged for the diagnosis.
    const serverRefreshReasons = [
      "pagehide",
      "visibility-hidden",
      "interval",
      "restore-finish",
      "leave-cancel",
      "hash-revert",
    ];
    if (
      signature !== lastServerNavSignatureRef.current ||
      serverRefreshReasons.includes(reason)
    ) {
      lastServerNavSignatureRef.current = signature;
      sendNavStateToServer(
        normalizeNavState(state, navScrollYRef.current),
        signature,
        reason,
      );
    }
    if (
      (reason !== "auto" && reason !== "scroll") ||
      signature !== lastLoggedNavWriteRef.current ||
      !localOk ||
      hashStatus === "error"
    ) {
      lastLoggedNavWriteRef.current = signature;
      // Read back what storage now holds: a write that reports
      // success but reads back missing/different is itself a
      // finding for the jump-home diagnosis.
      let readBack: string;
      try {
        readBack = summarizeSavedNavRaw(
          localStorage.getItem(NAV_STORAGE_KEY),
        );
      } catch {
        readBack = "read-error";
      }
      logNav(
        "nav-write",
        `reason=${reason} view=${state.view} card=${state.cardId ?? "-"} ` +
          `tab=${state.detailTab} order=${state.detailOrderSource ?? "-"} ` +
          `scroll=${Math.round(navScrollYRef.current)} ` +
          `hash=${hashStatus} hashState=[${summarizeNavHash(window.location.hash)}] ` +
          `local=${localOk ? "ok" : "error"} session=${sessionOk ? "ok" : "error"} ` +
          `stored=[${readBack}]`,
      );
    }
  }

  // Boot + restore-read, logged once per page load. prevLogEntries
  // distinguishes "log survived leaving" from "storage was wiped /
  // a different origin", and restore-read shows whether the saved
  // page was there to restore at all.
  const bootLoggedRef = useRef(false);
  useEffect(() => {
    if (bootLoggedRef.current) return;
    bootLoggedRef.current = true;
    logNav(
      "boot",
      `initialView=${savedNav?.view ?? "list"} ` +
        `initialCard=${savedNav?.cardId ?? "-"} ` +
        `initialTab=${savedNav?.detailTab ?? "info"} ` +
        `prevLogEntries=${bootDiag.prevLogEntries} ${navSnap()}`,
    );
    logNav(
      "restore-read",
      `hash=[${summarizeNavHash(bootDiag.hashRaw)}] ` +
        `local=[${bootDiag.localError ? "read-error" : summarizeSavedNavRaw(bootDiag.localRaw)}] ` +
        `session=[${bootDiag.sessionError ? "read-error" : summarizeSavedNavRaw(bootDiag.sessionRaw)}] ` +
        `source=${bootDiag.source} ` +
        `parsed=${savedNav ? `${savedNav.view}/${savedNav.cardId ?? "-"}/${savedNav.detailTab}` : "null"}`,
    );
    // Mount-only; bootDiag/savedNav are the captured boot values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every view/card/tab change, whatever set it, with before/after
  // values. The explicit cause events (nav-click, research-*,
  // load-card…) logged right before a nav-change identify what
  // moved the page; a nav-change with no cause before it is the
  // jump itself.
  const prevNavRef = useRef({ view, cardId, detailTab });
  useEffect(() => {
    const prev = prevNavRef.current;
    if (
      prev.view === view &&
      prev.cardId === cardId &&
      prev.detailTab === detailTab
    ) {
      return;
    }
    logNav(
      "nav-change",
      `view=${prev.view}->${view} card=${prev.cardId ?? "-"}->${cardId ?? "-"} ` +
        `tab=${prev.detailTab}->${detailTab} vis=${document.visibilityState}`,
    );
    prevNavRef.current = { view, cardId, detailTab };
  }, [view, cardId, detailTab]);

  // Drop any packed/in-flight backup: the card data changed
  // (save/delete/import) or the settings view was left, so a held
  // package may no longer match. The button returns to「匯出」.
  function invalidateBackup() {
    backupGenerationRef.current++;
    backupCacheRef.current = null;
    setBackupVolumeIndex(0);
    setBackupPhase("idle");
  }

  useEffect(() => {
    viewRef.current = view;
    if (view !== "settings") invalidateBackup();
    // invalidateBackup only touches refs and setState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  const [importPreparing, setImportPreparing] = useState(false);
  // Deferred-photo import progress (2026-12-28 user「照片延後：
  // 先匯資料、照片背景補」): phase "text" lands every card's
  // fields first (searchable at once), phase "photos" then fills
  // photos in byte-budgeted batches in the background — the user
  // can leave 設定 and use the wallet meanwhile; a banner keeps
  // the progress (and the stop button) visible on other views.
  // Stopping or closing the page mid-photo-phase is resumable:
  // re-importing the same file skips what landed and only the
  // still-pending cards' photos are read/uploaded again.
  const [importProgress, setImportProgress] = useState<{
    phase: "text" | "photos";
    done: number;
    total: number;
  } | null>(null);
  const [importStopping, setImportStopping] = useState(false);
  const importCancelRef = useRef(false);
  const importBusy = importPreparing || importProgress !== null;
  // Monthly backups (server-side, month-end 23:00 Taipei, newest
  // three kept): listed in 設定 → 資料備份. Downloading one fetches
  // the stored zip; on mobile the fetched blob is held and the
  // button becomes「分享備份」so the share happens inside its own
  // tap (same two-tap flow as 匯出), desktop downloads directly.
  const [monthlyFetchingId, setMonthlyFetchingId] = useState<number | null>(null);
  const [monthlyHeld, setMonthlyHeld] = useState<{
    id: number;
    fileName: string;
    blob: Blob;
  } | null>(null);
  // Held-share in flight: the held branch previously set no
  // busy flag, so repeated taps while the share sheet was
  // open could share/download the same backup repeatedly
  // (2027-01-03 evaluation). Ref guards re-entry before the
  // state renders; state drives the button label/disabled.
  const [monthlyDeliveringId, setMonthlyDeliveringId] =
    useState<number | null>(null);
  const monthlyDeliveringRef = useRef(false);
  // 診斷紀錄 (設定, see navLog.ts): panel open/closed, a version
  // bump to re-read the log after copy/clear/refresh, and the
  // two-step clear confirm.
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagVersion, setDiagVersion] = useState(0);
  const [diagConfirmClear, setDiagConfirmClear] = useState(false);
  // 診斷紀錄開關：預設關閉，狀態存伺服器跨重載保留（navLog.ts
  // gate）。null = 尚未讀回；讀回前 logNav 只緩衝不寫入，確認
  // 開啟才 flush、關閉就丟棄，關閉期間不記錄任何事件。
  const [diagEnabled, setDiagEnabled] = useState<boolean | null>(null);
  const [diagToggleBusy, setDiagToggleBusy] = useState(false);
  // 檢查更新（設定版本更新區塊，2026-12-28 使用者「授權頁偵測
  // repo 有沒有新版；只是 md 檔修正就不會顯示有新版」，版本
  // 只用 commit，見 server/src/updateCheck.ts）：進入後背景
  // 自動檢查一次（同日補充「使用者進入後背景自動檢查更新，
  // 有程式新版時跳 toast 提醒（僅 md 不提醒），不打擾
  // 操作」；見下方 auto effect，1 小時內不重複查詢以省
  // GitHub 未登入額度），版本更新區塊也可手動按「檢查更新」。
  // 有程式新版時不在空間內直接更新（同日使用者「直接在空間中
  // 更新，使用者很難搞清楚發生什麼事。改變更新方式：發現版本
  // 更新後，直接要求使用者複製指令，到對話窗下指令更新」）：
  // 區塊直接顯示更新指令，請使用者複製後貼到 Muse 對話窗
  // 送出，更新完成後重新開啟確認目前版本。
  const [updateCheck, setUpdateCheck] = useState<Awaited<
    ReturnType<typeof api.checkForUpdate>
  > | null>(null);
  const [updateCheckBusy, setUpdateCheckBusy] = useState(false);

  async function handleCheckUpdate() {
    if (updateCheckBusy) return;
    setUpdateCheckBusy(true);
    try {
      setUpdateCheck(await api.checkForUpdate({}));
    } catch {
      setUpdateCheck({
        status: "error",
        currentCommit: CURRENT_COMMIT,
        latestCommit: null,
        aheadBy: 0,
        changedFileCount: 0,
        codeFileCount: 0,
        docOnly: false,
        latestMessage: "",
        message: "檢查更新失敗，請確認網路後再試。",
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setUpdateCheckBusy(false);
    }
  }

  // 進入後背景自動檢查更新（2026-12-28 補充）：延後 2.5 秒
  // 才查，不與名片清單載入搶資源；只有程式新版
  // （update-available，僅 .md 變更已在伺服器判為
  // up-to-date）才跳 toast 提醒，已是最新版／失敗／無法
  // 判斷一律安靜，不打擾操作。結果同時填入版本更新區塊狀態，
  // 使用者進設定即可複製更新指令。1 小時內查過就用快取結果
  // 填入、不再查詢也不重複 toast（GitHub 未登入額度有限，
  // 且避免每次進入都提醒同一版）；快取以目前 commit 為鍵，
  // 更新版本後自動失效重查。手動「檢查更新」不受此限。
  const autoUpdateCheckStartedRef = useRef(false);
  useEffect(() => {
    if (autoUpdateCheckStartedRef.current) return;
    autoUpdateCheckStartedRef.current = true;
    const CACHE_KEY = "bce-update-auto-check";
    const CACHE_MS = 60 * 60 * 1000;
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as {
          commit?: unknown;
          at?: unknown;
          result?: unknown;
        };
        const result = parseUpdateCheckResult(cached.result);
        if (
          cached.commit === CURRENT_COMMIT &&
          typeof cached.at === "number" &&
          Number.isFinite(cached.at) &&
          Date.now() - cached.at >= 0 &&
          Date.now() - cached.at < CACHE_MS &&
          result &&
          result.currentCommit === CURRENT_COMMIT
        ) {
          setUpdateCheck((prev) => prev ?? result);
          return;
        }
      }
    } catch { /* 快取讀不到就照常檢查 */ }
    let fired = false;
    const timer = window.setTimeout(() => {
      fired = true;
      void api
        .checkForUpdate({})
        .then((result) => {
          try {
            localStorage.setItem(
              CACHE_KEY,
              JSON.stringify({
                commit: CURRENT_COMMIT,
                at: Date.now(),
                result,
              }),
            );
          } catch { /* 快取寫不進去不影響本次提醒 */ }
          setUpdateCheck((prev) => prev ?? result);
          if (result.status === "update-available") {
            setNotice(
              `有新版可用（commit ${
                result.latestCommit
                  ? shortCommit(result.latestCommit)
                  : "最新"
              }），到「設定 → 版本更新」複製更新指令。`,
              NOTICE_LONG_MS,
            );
          }
        })
        .catch(() => {
          // 背景檢查失敗安靜略過；手動檢查仍會顯示錯誤。
        });
    }, 2_500);
    return () => {
      window.clearTimeout(timer);
      // StrictMode remount before the timer fires must not lose
      // the one background check to the ref guard above.
      if (!fired) autoUpdateCheckStartedRef.current = false;
    };
    // Mount-only background check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .getNavState({})
      .then(({ diagLogEnabled }) => {
        if (cancelled) return;
        setNavLogEnabled(diagLogEnabled);
        setDiagEnabled(diagLogEnabled);
        if (diagLogEnabled) {
          logNav("diag-enabled", `source=server ${navSnap()}`);
        }
      })
      .catch(() => {
        // Cannot confirm the switch: stay off (the default) rather
        // than recording without the user turning it on. The
        // settings toggle can still turn it on explicitly.
        if (cancelled) return;
        setNavLogEnabled(false);
        setDiagEnabled(false);
      });
    return () => {
      cancelled = true;
    };
    // Mount-only; navSnap reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggleDiagLog() {
    if (diagEnabled === null || diagToggleBusy) return;
    const next = !diagEnabled;
    setDiagToggleBusy(true);
    // Apply locally at once: turning on starts recording from
    // this moment, turning off stops it (the toggle-off itself is
    // the last entry while still on).
    if (!next) logNav("diag-disabled", navSnap());
    setNavLogEnabled(next);
    setDiagEnabled(next);
    if (next) logNav("diag-enabled", `source=settings ${navSnap()}`);
    try {
      await api.setDiagLogEnabled({ enabled: next });
      setNotice(next ? "診斷紀錄已開啟，開始記錄。" : "診斷紀錄已關閉，不再記錄。");
    } catch {
      // Persisting failed: revert so the switch never claims a
      // state that will not survive reload.
      setNavLogEnabled(diagEnabled);
      setDiagEnabled(diagEnabled);
      setNotice("診斷紀錄開關儲存失敗，請稍後再試。", NOTICE_ERROR_MS);
    } finally {
      setDiagToggleBusy(false);
      setDiagVersion((prev) => prev + 1);
    }
  }
  const [cardUpdatedAt, setCardUpdatedAt] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<{
    filename: string;
    blob: Blob;
    url: string;
    // Whether navigator.canShare accepts this file; gates the
    // panel's 「分享檔案」 button (unsupported desktop = download only).
    canShare: boolean;
    // Non-image share types to try, in order (QR PNG/SVG; see
    // pickShareFile). Empty = share under the blob's real type.
    shareTypes: string[];
  } | null>(null);

  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const qrRef = useRef<HTMLDivElement>(null);
  // Pre-rendered QR PNG for the card currently on the share tab, keyed
  // by its vCard text. Sharing must happen synchronously inside the
  // click (like 下載 .vcf does) so every file type reaches
  // navigator.share through the identical call shape and timing;
  // rasterizing on click would put an async image-load/canvas chain
  // between the gesture and the share call (and can lose transient
  // activation in Safari). Filled by the pre-render effect after the
  // quiet-zone effect below.
  const qrPngCacheRef = useRef<{ vcard: string; blob: Blob } | null>(null);
  const qrPngPendingRef = useRef<string | null>(null);
  // QR encoding is memoized on the vCard text: unrelated renders
  // on the share tab (toasts, research status) no longer rebuild
  // the vCard and QR bitstream every time.
  const qrVcard = useMemo(
    () =>
      view === "detail" && detailTab === "share"
        ? buildVCard(fields, cardUpdatedAt)
        : "",
    [view, detailTab, fields, cardUpdatedAt],
  );
  const qrCode = useMemo(
    () => (qrVcard ? encodeQrUtf8(qrVcard) : null),
    [qrVcard],
  );
  const qrPath = useMemo(
    () => (qrCode ? qrSvgPath(qrCode.modules) : ""),
    [qrCode],
  );

  // Give the on-screen QR its white quiet zone (see addQrQuietZone).
  // Runs after every render: cheap and idempotent, and re-applies when
  // switching cards changes the module count and React rewrites the
  // svg viewBox back to the bare grid.
  useEffect(() => {
    const svg = qrRef.current?.querySelector("svg");
    if (svg) addQrQuietZone(svg);
  });

  // Pre-render the QR PNG while the share tab is on screen (see
  // qrPngCacheRef). Runs after every render but the vCard-keyed cache
  // and pending guards make repeat runs no-ops; switching cards or
  // editing fields changes the vCard text and re-renders.
  useEffect(() => {
    if (view !== "detail" || detailTab !== "share") return;
    const vcard = qrVcard;
    if (new TextEncoder().encode(vcard).length > QR_MAX_PAYLOAD_BYTES) return;
    if (qrPngCacheRef.current?.vcard === vcard) return;
    if (qrPngPendingRef.current === vcard) return;
    qrPngPendingRef.current = vcard;
    renderQrPngBlob(
      (blob) => {
        if (qrPngPendingRef.current === vcard) qrPngPendingRef.current = null;
        qrPngCacheRef.current = { vcard, blob };
      },
      () => {
        if (qrPngPendingRef.current === vcard) qrPngPendingRef.current = null;
      },
    );
  });

  // 本機搜尋索引（2027-01-02 使用者「用本機索引，搜尋即時
  // 反應」）：全部摘要（含每張預先組好的 searchText／
  // backgroundText）一次載入，搜尋／標籤篩選在本機即時
  // 進行（searchIndex.ts），打字不再 debounce 後往返
  // 伺服器。名片異動沿用 invalidate() 重抓整份索引。
  //
  // 第一頁先渲染（2026-12-28 載入改善）：完整清單平行抓取
  // 期間，先顯示第一頁（最新 100 張，含最近新增），其餘頁
  // 到齊後由 cardsQuery.data 接手；載入期間搜尋只涵蓋已
  // 載入的部分，列表上方有「載入其餘名片中」提示。
  const [firstPage, setFirstPage] = useState<Awaited<
    ReturnType<typeof fetchAllCardSummaries>
  > | null>(null);
  const cardsQuery = useQuery({
    queryKey: ["cards"],
    queryFn: () => fetchAllCardSummaries((first) => setFirstPage(first)),
    // Keep the previous list on screen while a refetch runs, and
    // do not refetch on every focus/remount within 30s (mutations
    // invalidate explicitly).
    placeholderData: (previous) => previous,
    staleTime: 30_000,
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["cards"] });
    void queryClient.invalidateQueries({ queryKey: ["card"] });
  };
  // 連拍佇列專用合併版（見 queueInvalidateTimerRef 說明）：
  // 存檔後排程，佇列清空（flush）或最長 10 秒後才全量重抓。
  const flushQueueInvalidate = () => {
    if (queueInvalidateTimerRef.current) {
      clearTimeout(queueInvalidateTimerRef.current);
      queueInvalidateTimerRef.current = null;
    }
    queueInvalidateSinceRef.current = 0;
    invalidate();
  };
  const scheduleQueueInvalidate = () => {
    const now = Date.now();
    if (!queueInvalidateSinceRef.current) {
      queueInvalidateSinceRef.current = now;
    }
    if (queueInvalidateTimerRef.current) {
      clearTimeout(queueInvalidateTimerRef.current);
    }
    const wait = Math.min(
      2_000,
      Math.max(0, queueInvalidateSinceRef.current + 10_000 - now),
    );
    queueInvalidateTimerRef.current = setTimeout(flushQueueInvalidate, wait);
  };
  // 列表縮圖載入失敗（2026-12-27「排在後面的名片的縮圖無法
  // 載入」）：blob 網址是簽名網址，排隊等太久可能過期；失敗
  // 的縮圖重試前先重抓清單換新網址。節流 10 秒，避免多張
  // 同時失敗時連續重抓（CardThumb 退避重試會採用新網址）。
  const lastThumbRefetchRef = useRef(0);
  const refetchCardsForThumb = () => {
    const now = Date.now();
    if (now - lastThumbRefetchRef.current < 10_000) return;
    lastThumbRefetchRef.current = now;
    void cardsQuery.refetch();
  };

  const monthlyBackupsQuery = useQuery({
    queryKey: ["monthlyBackups"],
    queryFn: () => api.listMonthlyBackups({}),
    enabled: view === "settings",
    staleTime: 30_000,
  });

  // Sender signature from the server (cross-device). The first
  // successful read migrates this device's legacy localStorage
  // values server-side; the local keys are then removed so a
  // deleted history item can never resurrect from them. On read
  // failure the keys stay and the inputs keep showing the local
  // values, with an inline retry in the mail tab.
  const loadSenderProfile = async (): Promise<SenderProfileData> => {
    const data = await api.getSenderProfile({
      legacyName: legacySender.name,
      legacyCompany: legacySender.company,
      legacyTitle: legacySender.title,
    });
    try {
      localStorage.removeItem("bce-sender-name");
      localStorage.removeItem("bce-sender-company");
      localStorage.removeItem("bce-sender-title");
    } catch { /* ignore */ }
    return data;
  };
  const senderQuery = useQuery({
    queryKey: ["senderProfile"],
    queryFn: loadSenderProfile,
    staleTime: 30_000,
  });
  // Server values fill the inputs, except fields the user has
  // already edited on this device (their save is in flight).
  useEffect(() => {
    const data = senderQuery.data;
    if (!data) return;
    if (!senderDirtyRef.current.has("name")) setSenderName(data.current.name);
    if (!senderDirtyRef.current.has("company")) {
      setSenderCompany(data.current.company);
    }
    if (!senderDirtyRef.current.has("title")) setSenderTitle(data.current.title);
  }, [senderQuery.data]);
  // Re-read when entering the mail tab with stale data, so a
  // signature changed on another device shows up here.
  useEffect(() => {
    if (view === "detail" && detailTab === "mail" && senderQuery.isStale) {
      void senderQuery.refetch();
    }
    // senderQuery identity changes every render; view/tab are the
    // trigger, isStale is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, detailTab]);

  function enqueueSenderSync(
    task: () => Promise<SenderProfileData>,
  ): Promise<SenderProfileData> {
    const run = senderSyncChainRef.current.then(task, task);
    senderSyncChainRef.current = run.catch(() => undefined);
    return run;
  }

  // A write must not overtake the initial load/migration: wait
  // for it (retrying once via ensureQueryData if it failed), but
  // still write if the read keeps failing — saveSenderField seeds
  // the other fields from the legacy values itself.
  async function waitSenderLoaded(): Promise<void> {
    await queryClient
      .ensureQueryData({
        queryKey: ["senderProfile"],
        queryFn: loadSenderProfile,
      })
      .catch(() => undefined);
  }

  function persistSenderField(
    field: SenderField,
    value: string,
    commitHistory: boolean,
    showError: boolean,
    // A blur/Enter/page-hide commit settles the dirty flag even
    // when deleted-current suppression keeps it out of the
    // history; a debounced save does not (its history commit is
    // still pending).
    settlesDirty: boolean = commitHistory,
  ): Promise<void> {
    return enqueueSenderSync(async () => {
      await waitSenderLoaded();
      return api.saveSenderField({
        field,
        value,
        commitHistory,
        legacyName: legacySender.name,
        legacyCompany: legacySender.company,
        legacyTitle: legacySender.title,
      });
    })
      .then((data) => {
        queryClient.setQueryData(["senderProfile"], data);
        if (
          settlesDirty &&
          senderValuesRef.current[field] === value
        ) {
          senderDirtyRef.current.delete(field);
        }
      })
      .catch(() => {
        // Debounced current-value saves stay silent (the blur
        // commit retries and reports); explicit commits report.
        if (showError) {
          setNotice("署名儲存失敗，請稍後再試。", NOTICE_ERROR_MS);
        }
      });
  }

  function changeSenderField(
    field: SenderField,
    value: string,
    apply: (next: string) => void,
  ) {
    apply(value);
    senderDirtyRef.current.add(field);
    if (
      senderDeletedCurrentRef.current[field] !== undefined &&
      value.trim() !== senderDeletedCurrentRef.current[field]
    ) {
      delete senderDeletedCurrentRef.current[field];
    }
    setOpenSenderField(field);
    // Retain the current value server-side even if the app is
    // closed without blurring; the history entry waits for the
    // blur/Enter commit so partial typing never pollutes it.
    const timers = senderSaveTimersRef.current;
    if (timers[field] !== undefined) window.clearTimeout(timers[field]);
    timers[field] = window.setTimeout(() => {
      void persistSenderField(field, value, false, false);
    }, 600);
  }

  function focusSenderField(field: SenderField) {
    if (suppressSenderOpenRef.current) {
      suppressSenderOpenRef.current = false;
      return;
    }
    setOpenSenderField(field);
  }

  function closeSenderHistory(field: SenderField, refocus: boolean) {
    if (refocus) suppressSenderOpenRef.current = true;
    setOpenSenderField((prev) => (prev === field ? null : prev));
  }

  function commitSenderField(field: SenderField) {
    setOpenSenderField((prev) => (prev === field ? null : prev));
    const timers = senderSaveTimersRef.current;
    if (timers[field] !== undefined) {
      window.clearTimeout(timers[field]);
      delete timers[field];
    }
    if (!senderDirtyRef.current.has(field)) return;
    // Deleted-current suppression (see senderDeletedCurrentRef):
    // still save the value in the box, just not into the history
    // the user just pruned it from.
    const commitHistory =
      senderDeletedCurrentRef.current[field] === undefined ||
      senderValuesRef.current[field].trim() !==
        senderDeletedCurrentRef.current[field];
    void persistSenderField(
      field,
      senderValuesRef.current[field],
      commitHistory,
      true,
      true,
    );
  }

  function selectSenderHistory(
    field: SenderField,
    value: string,
    apply: (next: string) => void,
  ) {
    apply(value);
    senderDirtyRef.current.add(field);
    delete senderDeletedCurrentRef.current[field];
    // The component refocuses the input right after this; that
    // focus must not reopen the list.
    suppressSenderOpenRef.current = true;
    setOpenSenderField(null);
    const timers = senderSaveTimersRef.current;
    if (timers[field] !== undefined) {
      window.clearTimeout(timers[field]);
      delete timers[field];
    }
    // Picking a value makes it the current one and moves it to
    // the front of the history (server-side, cross-device).
    void persistSenderField(field, value, true, true);
  }

  function deleteSenderHistory(field: SenderField, value: string) {
    // Deleting the value still sitting in the box: remember it so
    // the following blur commit cannot write it straight back
    // into the history (see senderDeletedCurrentRef). The text
    // itself stays, per the original design.
    if (senderValuesRef.current[field].trim() === value) {
      senderDeletedCurrentRef.current[field] = value;
    }
    // Optimistic: the item disappears at once; a failed delete
    // refetches the server list and reports.
    queryClient.setQueryData<SenderProfileData>(
      ["senderProfile"],
      (prev) =>
        prev
          ? {
              ...prev,
              history: {
                ...prev.history,
                [field]: prev.history[field].filter((item) => item !== value),
              },
            }
          : prev,
    );
    void enqueueSenderSync(async () => {
      await waitSenderLoaded();
      return api.deleteSenderHistory({ field, value });
    })
      .then((data) => {
        queryClient.setQueryData(["senderProfile"], data);
      })
      .catch(() => {
        if (senderDeletedCurrentRef.current[field] === value) {
          delete senderDeletedCurrentRef.current[field];
        }
        void senderQuery.refetch();
        setNotice("刪除歷史紀錄失敗，請稍後再試。", NOTICE_ERROR_MS);
      });
  }

  // Leaving the app with a field still focused: commit edited
  // fields into the history (best effort; the debounced current
  // save already retained the value itself).
  useEffect(() => {
    const commitDirty = () => {
      for (const field of [...senderDirtyRef.current]) {
        commitSenderField(field);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") commitDirty();
    };
    window.addEventListener("pagehide", commitDirty);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", commitDirty);
      document.removeEventListener("visibilitychange", onVisibility);
      for (const timer of Object.values(senderSaveTimersRef.current)) {
        if (timer !== undefined) window.clearTimeout(timer);
      }
    };
    // Mount-only; commitSenderField reads refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 完整名片快取（看過或鄰近預載，pointer-down 也會預載）：
  // 30 秒內視為新鮮直接顯示；超過仍先顯示快取、背景更新
  // （2027-01-02 使用者「先顯示快取、背景補齊」）。
  const CARD_CACHE_STALE_MS = 30_000;
  const cardQueryOptions = (id: number) => ({
    queryKey: ["card", id] as const,
    queryFn: () => api.getCard({ id }),
    staleTime: CARD_CACHE_STALE_MS,
  });
  function cachedCard(id: number): Card | null {
    return queryClient.getQueryData<{ card: Card }>(["card", id])?.card ?? null;
  }

  // 只有摘要時先畫摘要版詳情（姓名／公司／部門／職稱／
  // 電話／Email／標籤＋縮圖），不等完整資料；狀態重置與
  // loadCard 完整版一致，差別只在欄位來源與補齊標記。
  // 回傳本次畫面的 session token，背景補齊以它核對是否
  // 仍是同一張畫面（使用者已離開／換卡就丟棄補齊結果）。
  function paintCardPreview(summary: CardSummary, keepTab: boolean): number {
    logNav(
      "open-card-preview",
      `target=${summary.id} keepTab=${keepTab} ${navSnap()}`,
    );
    photoGenerationRef.current++;
    cardSessionRef.current++;
    const session = cardSessionRef.current;
    setFormOrigin("detail");
    setDraftRecognized(false);
    addPhotoOnlyRef.current = false;
    editSnapshotRef.current = null;
    setCorrecting(false);
    setRotating(false);
    setApplyingCrop(false);
    setRestoringPhoto(false);
    setFields(summaryPreviewFields(summary));
    cardIdRef.current = summary.id;
    setCardId(summary.id);
    detailBaselineRef.current = {
      cardId: summary.id,
      background: "",
      emailSubject: "",
      emailBody: "",
      purpose: "",
    };
    setPurpose("");
    setCardVersion(summary.version);
    setCardUpdatedAt(null);
    // 先露縮圖（列表多半已載入）；補齊換上顯示圖時同一張
    // 縮圖墊底淡入，不閃空白（DetailPhoto）。
    setPreviewUrl(summaryPreviewPhotoUrl(summary));
    setDetailThumb(null);
    setPendingImage(null);
    setPhotoRemoved(false);
    setSourcePhoto(null);
    setCropQuad(null);
    setPhotoEnhanced(false);
    setCardPhotoPending(summary.photoPending);
    setPhotoIsOriginal(false);
    setShowCropEditor(false);
    setSources([]);
    setRecognizeNote("");
    setCorrectionNote("");
    setConfirmDelete(false);
    setConfirmClearDraft(false);
    setRestoringCardId(null);
    setDetailHydration({ id: summary.id, status: "loading" });
    if (!keepTab) setDetailTab("info");
    setView("detail");
    goTop();
    return session;
  }

  // 背景查詢恰在補齊／更新期間完成時，新背景已畫上畫面
  // （applyResearchCompletion）；抓回的完整版可能還是舊
  // 背景，換上時保留畫面上的新背景與來源，不讓它消失。
  function withPaintedBackground(card: Card): Card {
    const painted = fieldsRef.current.background;
    if (
      cardIdRef.current === card.id &&
      painted.trim() &&
      painted !== card.background &&
      detailBaselineRef.current?.cardId === card.id &&
      detailBaselineRef.current.background === painted
    ) {
      return {
        ...card,
        background: painted,
        backgroundSources: sourcesRef.current.map((src) => ({ ...src })),
      };
    }
    return card;
  }

  // 背景補齊完整資料：仍停在同一張摘要版才就地換上完整版
  // （保留使用者已切的分頁、捲動位置與已輸入的寫信目的）；
  // 已離開／換卡就丟棄，不劫持畫面。失敗保留摘要版並標記
  // failed 待重試，完整欄位操作持續擋下（detailPreview.ts）。
  // force：摘要版號與快取不一致（快取已過期）或重試時，
  // 不吃 30 秒新鮮期、直接重抓。
  function hydrateCardPreview(id: number, session: number, force = false) {
    const stillPreview = () =>
      session === cardSessionRef.current &&
      viewRef.current === "detail" &&
      cardIdRef.current === id;
    const clearIfLeft = () => {
      // 已離開這張（回列表或換卡）才清標記；同一張重新點入
      // 的新補齊擁有標記，舊補齊不得清掉它。
      if (
        detailHydrationRef.current?.id === id &&
        (viewRef.current !== "detail" || cardIdRef.current !== id)
      ) {
        setDetailHydration(null);
      }
    };
    queryClient
      .fetchQuery({
        ...cardQueryOptions(id),
        ...(force ? { staleTime: 0 } : {}),
      })
      .then(({ card }) => {
        if (!stillPreview()) {
          logNav("hydrate-card-discarded", `target=${id} ${navSnap()}`);
          clearIfLeft();
          return;
        }
        logNav("hydrate-card-loaded", `target=${id} ${navSnap()}`);
        loadCard(withPaintedBackground(card), true, {
          keepScroll: true,
          keepPurpose: true,
        });
      })
      .catch((error: unknown) => {
        logNav(
          "hydrate-card-error",
          `target=${id} err=${errName(error)} ${navSnap()}`,
        );
        if (!stillPreview()) {
          clearIfLeft();
          return;
        }
        setDetailHydration({ id, status: "failed" });
        fail("完整資料載入失敗，目前只顯示摘要，請重試載入。")(error);
      });
  }

  // 補齊失敗後的重試（資訊／背景／分享分頁的「重試載入」）。
  function retryHydrateCard() {
    const hydration = detailHydrationRef.current;
    if (!hydration || hydration.status !== "failed") return;
    if (cardIdRef.current !== hydration.id || viewRef.current !== "detail") {
      return;
    }
    logNav("hydrate-card-retry", `target=${hydration.id} ${navSnap()}`);
    setDetailHydration({ id: hydration.id, status: "loading" });
    hydrateCardPreview(hydration.id, cardSessionRef.current, true);
  }

  // 前端已有完整快取（看過或鄰近預載）：立即顯示完整版，
  // 第二次點開完全即時；快取超過新鮮期才背景更新，更新
  // 到不同版號且使用者未開始編輯摘要／追蹤信時就地換上，
  // 不打斷閱讀（保留分頁／捲動／寫信目的）。
  function showCachedCard(card: Card, keepTab: boolean) {
    logNav(
      "open-card-cached",
      `target=${card.id} keepTab=${keepTab} ${navSnap()}`,
    );
    loadCard(card, keepTab);
    const updatedAt =
      queryClient.getQueryState(["card", card.id])?.dataUpdatedAt ?? 0;
    if (Date.now() - updatedAt < CARD_CACHE_STALE_MS) return;
    const session = cardSessionRef.current;
    queryClient
      .fetchQuery(cardQueryOptions(card.id))
      .then(({ card: fresh }) => {
        if (
          session !== cardSessionRef.current ||
          viewRef.current !== "detail" ||
          cardIdRef.current !== card.id
        ) {
          return;
        }
        if (
          fresh.version === card.version &&
          fresh.updatedAt === card.updatedAt &&
          fresh.imageUrl === card.imageUrl &&
          fresh.thumbUrl === card.thumbUrl
        ) {
          return;
        }
        const baseline = detailBaselineRef.current;
        const unsaved =
          baseline?.cardId === card.id &&
          (fieldsRef.current.background !== baseline.background ||
            fieldsRef.current.emailSubject !== baseline.emailSubject ||
            fieldsRef.current.emailBody !== baseline.emailBody ||
            (purposeRef.current.trim() !== "" &&
              purposeRef.current !== baseline.purpose));
        if (unsaved) {
          logNav("cached-card-refresh-held", `target=${card.id} ${navSnap()}`);
          return;
        }
        logNav("cached-card-refreshed", `target=${card.id} ${navSnap()}`);
        loadCard(withPaintedBackground(fresh), true, {
          keepScroll: true,
          keepPurpose: true,
        });
      })
      .catch((error: unknown) => {
        // 快取版已在畫面上，背景更新失敗不打擾使用者。
        logNav(
          "cached-card-refresh-error",
          `target=${card.id} err=${errName(error)} ${navSnap()}`,
        );
      });
  }

  // 點開名片立即顯示（2027-01-02 使用者「先顯示快取、
  // 背景補齊」）：有完整快取且版號與摘要一致就顯示完整
  // 版；否則先畫摘要版、完整資料背景補齊，不再等伺服器
  // 回傳才切頁。
  function openCard(
    summary: CardSummary,
    source: "recent" | "list" = "list",
    orderIds: number[] = [],
  ) {
    logNav(
      "open-card",
      `target=${summary.id} source=${source} scope=${orderIds.length} ${navSnap()}`,
    );
    setDetailOrderSource(source);
    // 快照點入當下的翻看順序（最近新增＝全部名片新到舊），
    // 詳情翻看範圍就此固定，不隨列表重算變動。
    setDetailOrderSnapshot(orderIds.length ? [...orderIds] : null);
    const cached = cachedCard(summary.id);
    if (cached && cached.version === summary.version) {
      showCachedCard(cached, false);
      return;
    }
    const session = paintCardPreview(summary, false);
    hydrateCardPreview(summary.id, session, cached !== null);
  }

  const set = (key: StringFieldKey, value: string) =>
    setFields((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "surname" || key === "givenName") {
        next.name = fullName(next);
      }
      if (key === "surnameEn" || key === "givenNameEn") {
        next.nameEn = composeEnglishName(next.surnameEn, next.givenNameEn);
      }
      return next;
    });

  const fail = (fallback: string) => (error: unknown) => {
    setNotice(error instanceof Error && error.message ? error.message : fallback, NOTICE_ERROR_MS);
  };

  const goTop = () => window.scrollTo({ top: 0 });

  const recognizeBaselineRef = useRef<FormFields | null>(null);
  const recognize = useMutation({
    mutationFn: (vars: { dataBase64: string; session: number }) => {
      recognizeBaselineRef.current = cloneFormFields(fieldsRef.current);
      return api.recognizeCard({
        dataBase64: vars.dataBase64,
        mimeType: "image/jpeg",
      });
    },
    onSuccess: ({ fields: got }, vars) => {
      // Bound to the draft/card the photo belonged to: if the user
      // moved to another card meanwhile, discard the result rather
      // than overwriting that card's fields.
      if (vars.session !== cardSessionRef.current) return;
      // 辨識完成後新草稿轉「確認名片資訊」子頁：底部列收起、
      // 抬頭出現 < 返回（掃描流程回掃描、手動新增回手動新增），
      // 表單其餘部分不變。
      setDraftRecognized(true);
      if (!got.isBusinessCard) {
        setRecognizeNote(got.note || "這張影像看起來不像名片，請確認照片或手動輸入。");
        setNotice("辨識完成，但影像可能不是名片，請檢查欄位。", NOTICE_ERROR_MS);
        setView("edit");
        goTop();
        return;
      }
      // 欄位映射與連拍佇列共用一份（scanQueue.ts
      // recognizedToFormFields）：姓名／英文姓名拆分、公司英文
      // 名稱等四欄提升、電話台灣顯示形式、extraInfo 併入備註
      // （不覆寫使用者已寫的備註）。
      let liftedText = "";
      let keptEdits = false;
      const baseline = recognizeBaselineRef.current;
      setFields((prev) => {
        const mapped = recognizedToFormFields(got, prev.notes);
        liftedText = mapped.liftedText;
        const next: FormFields = {
          ...prev,
          ...mapped.fields,
          category: prev.category,
          address: prev.address,
          background: prev.background,
          emailSubject: prev.emailSubject,
          emailBody: prev.emailBody,
        };
        // Fields the user edited while recognition ran keep
        // their typed values (2026-12-27 code review P1:
        // completion overwrote unsaved edits and the leave
        // guard no longer saw them).
        if (baseline) {
          for (const key of Object.keys(mapped.fields) as (keyof FormFields)[]) {
            if (
              JSON.stringify(prev[key]) !== JSON.stringify(baseline[key]) &&
              JSON.stringify(next[key]) !== JSON.stringify(prev[key])
            ) {
              (next as Record<string, unknown>)[key] = prev[key];
              keptEdits = true;
            }
          }
        }
        return next;
      });
      setRecognizeNote(got.note);
      setNotice(
        keptEdits
          ? "辨識完成，您等待期間修改的欄位已保留，請檢查欄位後儲存。"
          : liftedText.trim()
            ? "辨識完成，額外資訊已整理到備註，請檢查欄位後儲存。"
            : "辨識完成，請檢查欄位後儲存。",
        NOTICE_LONG_MS,
      );
      setView("edit");
      goTop();
    },
    onError: (error, vars) => {
      if (vars.session === cardSessionRef.current) {
        fail("辨識失敗，請確認網路後再試一次，或手動輸入。")(error);
      }
    },
  });

  // Research completion never navigates and never refreshes the
  // page (2026-12-26 user reports, in order: completion jumped
  // back home; then it no longer jumped but still triggered a
  // page refresh — 「應該跳出 toast 之類的提醒，表示之前 OOO 的
  // XXX 工作已完成即可」). The refresh came from data
  // invalidation: the server actions called ctx.invalidateQueries()
  // with no key (whole query client refetch in every open client)
  // and this client invalidated ["cards"]+["card"] on completion.
  // Both are gone for background research (see actions.ts): the
  // result is already persisted server-side, so completion here
  // only (a) writes the new background into that card's cached
  // query data in place — setQueryData, no refetch — (b) paints
  // fields/sources when that card is on screen, and (c) shows a
  // toast naming whose background query finished. The list
  // summaries carry no background field, and a packed backup is
  // signature-verified before sharing, so neither needs touching.
  const researchOnScreen = (id: number) =>
    researchAppliesToScreen(cardIdRef.current, viewRef.current, id);
  const researchLabel = (f: {
    name: string;
    surname: string;
    givenName: string;
    nameEn: string;
    company: string;
  }) =>
    f.name.trim() ||
    `${f.surname}${f.givenName}`.trim() ||
    f.nameEn.trim() ||
    f.company.trim() ||
    "該名片";
  // Research toasts stack (one per finished query) and each
  // auto-dismisses on its own timer, so several queries completing
  // around the same time are each announced instead of the last
  // one overwriting the rest. The single notice slot stays for
  // immediate action feedback.
  function showResearchToast(message: string, isError = false) {
    const key = ++researchToastKeyRef.current;
    setResearchToasts((prev) => [...prev, { key, message, isError }]);
    window.setTimeout(() => {
      setResearchToasts((prev) => prev.filter((t) => t.key !== key));
    }, NOTICE_LONG_MS);
  }
  function dismissResearchToast(key: number) {
    setResearchToasts((prev) => prev.filter((t) => t.key !== key));
  }
  // Tracked-set updates go through here so the ref (read by the
  // poll timer and dedupe checks) and the state (rendered) never
  // diverge; a no-change merge keeps identity and skips rendering.
  function updateDeepResearches(
    fn: (entries: ResearchEntries) => ResearchEntries,
  ) {
    const next = fn(deepResearchesRef.current);
    if (next === deepResearchesRef.current) return;
    deepResearchesRef.current = next;
    setDeepResearches(next);
  }
  function trackResearch(entry: ResearchEntry) {
    updateDeepResearches((entries) => upsertResearchEntry(entries, entry));
  }
  function untrackResearch(id: number) {
    updateDeepResearches((entries) => removeResearchEntry(entries, id));
  }
  function applyResearchCompletion(
    id: number,
    label: string,
    background: string,
    sources: Source[],
    kind: "inline" | "deep",
    version?: number,
  ) {
    const onScreen = researchOnScreen(id);
    const onBackgroundTab =
      onScreen &&
      viewRef.current === "detail" &&
      navStateRef.current.detailTab === "background";
    logNav(
      "research-complete-notify",
      `card=${id} kind=${kind} onScreen=${onScreen} ` +
        `action=${onBackgroundTab ? "paint-in-place" : "toast-only"} ` +
        `invalidate=none ${navSnap()}`,
    );
    // In-place cache write for that one card only; no query is
    // invalidated, so nothing refetches or repaints the page the
    // user is looking at. Reopening the card reads this copy (or
    // refetches once stale) and shows the new background.
    queryClient.setQueryData<{ card: Card }>(["card", id], (prev) =>
      prev
        ? {
            card: {
              ...prev.card,
              background,
              backgroundSources: sources.map((src) => ({ ...src })),
              backgroundResearchStatus: "",
              backgroundResearchStartedAt: null,
              ...(version !== undefined ? { version } : {}),
            },
          }
        : prev,
    );
    // 本機搜尋索引同步（2027-01-02）：只換該張摘要的
    // backgroundText，背景新內容立刻可搜尋；同樣不失效
    // 任何查詢、不重抓列表。
    queryClient.setQueryData<
      Awaited<ReturnType<typeof fetchAllCardSummaries>>
    >(["cards"], (prev) =>
      prev
        ? {
            ...prev,
            cards: prev.cards.map((c) =>
              c.id === id
                ? { ...c, backgroundText: backgroundIndexText(background) }
                : c,
            ),
          }
        : prev,
    );
    if (onScreen && version !== undefined) setCardVersion(version);
    // Unsaved background edits on screen win over the arriving
    // result (2026-12-27 code review P1): the baseline moves to
    // the stored result, the typed text stays, and the leave
    // guard still sees it as unsaved against the new baseline.
    const hasUnsavedBackgroundEdit =
      onScreen &&
      detailBaselineRef.current?.cardId === id &&
      fieldsRef.current.background !== detailBaselineRef.current.background &&
      fieldsRef.current.background !== background;
    if (detailBaselineRef.current?.cardId === id) {
      detailBaselineRef.current.background = background;
    }
    // If they land while the edit view is open, fold them into
    // the pre-edit snapshot too, so cancelling the edit does not
    // revert the background on screen.
    if (editSnapshotRef.current?.cardId === id) {
      editSnapshotRef.current.fields.background = background;
      editSnapshotRef.current.sources = sources.map((src) => ({ ...src }));
    }
    if (onScreen) {
      if (!hasUnsavedBackgroundEdit) set("background", background);
      setSources(sources);
    }
    showResearchToast(
      hasUnsavedBackgroundEdit
        ? `${label}的背景查詢已完成；您未儲存的背景修改已保留，儲存後將以您的版本為準。`
        : `${label}的背景查詢已完成`,
    );
  }

  // Start one card's background query. Deliberately a plain async
  // call, not a useMutation: a mutation observer only reports its
  // latest call, while several cards' queries must run at once,
  // each with its own outcome. Only the same card's inline quick
  // search dedupes (it is already running inside another call);
  // a deep research still pending is superseded by the
  // re-trigger instead of blocking it (2026-12-27 user「pending
  // 中重新觸發應取代舊 attempt」) — the server stamps a newer
  // attempt and ignores the old task's late write-back, and the
  // tracked entry below is replaced with the new attempt. Other
  // cards are never blocked. The server behaves the same way
  // via the persisted per-card status, so a second session
  // re-triggering also supersedes rather than doubling.
  function startResearch(id: number, label: string) {
    if (inlineResearchRef.current.has(id)) {
      logNav("research-deduped", `card=${id} ${navSnap()}`);
      setNotice(`${label}的背景查詢進行中，完成後會通知。`, NOTICE_LONG_MS);
      return;
    }
    const superseding =
      deepResearchesRef.current[id]?.phase === "pending";
    inlineResearchRef.current.add(id);
    setInlineResearchIds(new Set(inlineResearchRef.current));
    logNav(
      "research-start",
      `card=${id} tracked=${Object.keys(deepResearchesRef.current).length} ` +
        `inline=${inlineResearchRef.current.size} ${navSnap()}`,
    );
    void (async () => {
      try {
        const data = await api.researchBackground({ id });
        logNav(
          "research-result",
          `card=${id} outcome=${data.failed ? "failed" : data.kept ? "kept" : data.pending ? "pending" : "complete"} ` +
            `onScreen=${researchOnScreen(id)} ${navSnap()}`,
        );
        if (data.kept) {
          // Completed, found nothing new, old background kept —
          // not an error (see researchTracking "kept").
          trackResearch({
            id,
            label,
            baseline: data.background,
            startedAt: Date.now(),
            phase: "kept",
          });
          showResearchToast(
            researchOnScreen(id)
              ? "查無新的公開資料，已保留原背景。"
              : `${label}查無新的公開資料，已保留原背景。`,
          );
          return;
        }
        if (data.failed) {
          trackResearch({
            id,
            label,
            baseline: data.background,
            startedAt: Date.now(),
            phase: "failed",
          });
          showResearchToast(
            researchOnScreen(id)
              ? "深入查詢啟動失敗，請按重新查詢再試一次。"
              : `${label}的深入查詢啟動失敗，請回到該名片再按重新查詢。`,
            true,
          );
          return;
        }
        if (data.pending) {
          // Track the deep research against its own card id even
          // if the user has moved on: the poll below paints the
          // result only when that card is on screen, otherwise
          // completion is just the named toast. The entry is
          // (re)stamped with this attempt's start — when this
          // re-trigger superseded a pending attempt, the old
          // entry and its timeout window are replaced, and the
          // poll adopts the server's deep start from there.
          trackResearch({
            id,
            label,
            baseline: data.background,
            startedAt: Date.now(),
            phase: "pending",
            deep: true,
          });
          setNotice(
            superseding
              ? researchOnScreen(id)
                ? "已取代先前的深入查詢，重新啟動深入查詢（查官網簡介與新聞），完成後會自動更新並通知。"
                : `已取代${label}先前的深入查詢並重新啟動，完成後會通知。`
              : researchOnScreen(id)
                ? "快速搜尋未找到人物資料，已啟動深入查詢（查官網簡介與新聞），完成後會自動更新並通知；同時查詢多張時可能需較久。"
                : `快速搜尋未找到人物資料，已啟動${label}的深入查詢，完成後會通知。`,
            NOTICE_LONG_MS,
          );
          return;
        }
        untrackResearch(id);
        applyResearchCompletion(id, label, data.background, data.sources, "inline", data.version);
      } catch (error) {
        logNav(
          "research-error",
          `card=${id} err=${errName(error)} onScreen=${researchOnScreen(id)} ${navSnap()}`,
        );
        showResearchToast(
          researchOnScreen(id)
            ? "背景查詢失敗，請稍後再試。"
            : `${label}的背景查詢失敗，請回到該名片再試一次。`,
          true,
        );
      } finally {
        inlineResearchRef.current.delete(id);
        setInlineResearchIds(new Set(inlineResearchRef.current));
      }
    })();
  }

  // One poll timer for every tracked query: each pending entry is
  // checked independently on the same tick, so several queries
  // finishing at different times each deliver their own toast,
  // and one timing out or failing never stops the others. Reads
  // the ref, so starting another query never resets the timer and
  // delays the ones already running.
  const researchPollingRef = useRef<Set<number>>(new Set());
  const hasPendingResearch = Object.values(deepResearches).some(
    (entry) => entry.phase === "pending",
  );
  useEffect(() => {
    if (!hasPendingResearch) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const entry of Object.values(deepResearchesRef.current)) {
        if (entry.phase !== "pending") continue;
        const elapsedSec = Math.round((now - entry.startedAt) / 1000);
        if (researchTimedOut(entry, now)) {
          logNav(
            "research-poll-timeout",
            `card=${entry.id} elapsed=${elapsedSec}s onScreen=${researchOnScreen(entry.id)} ${navSnap()}`,
          );
          updateDeepResearches((entries) =>
            updateResearchEntry(entries, entry.id, { phase: "failed" }),
          );
          showResearchToast(
            researchOnScreen(entry.id)
              ? "深入查詢逾時未完成，請稍後再按一次重新查詢。"
              : `${entry.label}的深入查詢逾時未完成，請回到該名片再按一次重新查詢。`,
            true,
          );
          continue;
        }
        if (researchPollingRef.current.has(entry.id)) continue;
        researchPollingRef.current.add(entry.id);
        void api
          .getCard({ id: entry.id })
          .then(({ card }) => {
            // The entry may have been resolved meanwhile (inline
            // completion, card deleted): never announce twice.
            const current = deepResearchesRef.current[entry.id];
            if (!current || current.phase !== "pending") return;
            // Completion is the persisted status clearing
            // (write-back clears it even when the new text equals
            // the baseline, e.g. a confirmed 查無）, not a text
            // diff: while searching/pending, keep waiting whatever
            // the stored text currently is, so a mid-flight change
            // never reads as completion and stops the poll before
            // the real write-back lands.
            logNav(
              "research-poll",
              `card=${entry.id} status=${card.backgroundResearchStatus || "done"} ` +
                `elapsed=${elapsedSec}s onScreen=${researchOnScreen(entry.id)} ${navSnap()}`,
            );
            const outcome = researchPollOutcome(
              card.backgroundResearchStatus,
            );
            if (outcome === "wait") {
              // The deep task's start replaces the inline search's
              // on the server; adopt it so the timeout window runs
              // from the deep start, not the quick search's.
              const serverStartedAt = card.backgroundResearchStartedAt
                ? Date.parse(card.backgroundResearchStartedAt)
                : NaN;
              if (
                Number.isFinite(serverStartedAt) &&
                serverStartedAt > current.startedAt
              ) {
                updateDeepResearches((entries) =>
                  updateResearchEntry(entries, entry.id, {
                    startedAt: serverStartedAt,
                    // Deep phase gets the longer window (batch
                    // bursts queue); see researchTracking.ts.
                    deep:
                      current.deep ||
                      card.backgroundResearchStatus === "pending",
                  }),
                );
              }
              return;
            }
            if (outcome === "failed") {
              updateDeepResearches((entries) =>
                updateResearchEntry(entries, entry.id, { phase: "failed" }),
              );
              showResearchToast(
                researchOnScreen(entry.id)
                  ? "深入查詢未完成，請按重新查詢再試一次。"
                  : `${current.label}的深入查詢未完成，請回到該名片再按重新查詢。`,
                true,
              );
              return;
            }
            if (outcome === "kept") {
              // Deep research completed but found no person data;
              // the old background stays. Sync the cached card's
              // status so reopening shows the kept line, and say
              // so plainly instead of an error toast.
              updateDeepResearches((entries) =>
                updateResearchEntry(entries, entry.id, { phase: "kept" }),
              );
              queryClient.setQueryData<{ card: Card }>(
                ["card", entry.id],
                (prev) =>
                  prev
                    ? {
                        card: {
                          ...prev.card,
                          backgroundResearchStatus: "kept",
                          backgroundResearchStartedAt: null,
                        },
                      }
                    : prev,
              );
              showResearchToast(
                researchOnScreen(entry.id)
                  ? "查無新的公開資料，已保留原背景。"
                  : `${current.label}查無新的公開資料，已保留原背景。`,
              );
              return;
            }
            untrackResearch(entry.id);
            // Paint in place on that card's background tab, toast
            // only anywhere else; never invalidate/refetch (see
            // applyResearchCompletion).
            applyResearchCompletion(
              entry.id,
              current.label,
              card.background,
              card.backgroundSources,
              "deep",
              card.version,
            );
          })
          .catch((error: unknown) => {
            // Transient poll failure: keep waiting for the next tick.
            logNav(
              "research-poll-error",
              `card=${entry.id} err=${errName(error)} elapsed=${elapsedSec}s ${navSnap()}`,
            );
          })
          .finally(() => {
            researchPollingRef.current.delete(entry.id);
          });
      }
    }, 15000);
    return () => window.clearInterval(timer);
    // Only run the 15s poll timer while at least one query is pending;
    // the tick reads refs (tracked set, nav, screen).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPendingResearch]);

  // Resume tracking every query that was already running when
  // this page load started (the phone recreated the webview onto
  // another page while they ran): the poll above then delivers
  // each completion as its named toast on whatever page is
  // showing, instead of results landing silently. Queries this
  // session already tracks keep their own entry.
  useEffect(() => {
    let cancelled = false;
    void api
      .getPendingBackgroundResearch({})
      .then(({ pending }) => {
        if (cancelled || pending.length === 0) return;
        const resumed = pending
          .map((item) => ({
            id: item.id,
            label: item.label,
            startedAt: Date.parse(item.startedAt),
            status: item.status,
          }))
          .filter((item) => Number.isFinite(item.startedAt));
        if (resumed.length === 0) return;
        logNav(
          "research-resume",
          `cards=${resumed.map((item) => item.id).join(",")} ${navSnap()}`,
        );
        updateDeepResearches((entries) =>
          mergeResumedResearch(entries, resumed),
        );
      })
      .catch((error: unknown) => {
        logNav("research-resume-error", `err=${errName(error)} ${navSnap()}`);
      });
    return () => {
      cancelled = true;
    };
    // Mount-only; navSnap/errName read refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The save payload is snapshotted at click time and passed as
  // mutation variables, so the stored photo is exactly the previewed
  // one (e.g. a just-applied crop), never a stale closure capture.
  const save = useMutation({
    mutationFn: (snapshot: {
      id: number | null;
      session: number;
      fields: FormFields;
      imageBase64: string | null;
      originalImageBase64: string | null;
      cropQuad: CardPoint[] | null;
      photoEnhanced: boolean;
      removePhoto: boolean;
      expectedVersion: number | null;
      idempotencyKey: string | null;
      // Screen state at click time, compared on completion so
      // edits made while saving are kept as unsaved instead of
      // being cleared/reset as if they had been stored.
      screenState: {
        previewUrl: string | null;
        pendingImage: string | null;
        photoRemoved: boolean;
        sourcePhoto: { previewUrl: string; dataBase64: string } | null;
        cropQuad: CardPoint[] | null;
        photoIsOriginal: boolean;
        photoEnhanced: boolean;
        recognizeNote: string;
        correctionNote: string;
        sources: Source[];
      };
      // 清空草稿的存回：snapshot.fields 的主旨／內文已清空，這裡記
      // 下確認當下的主旨／內文／想提到的事，存回成功後才清畫面，
      // 且只清仍與當下相同的值——儲存進行中使用者新打的文字不被
      // 抹掉（會成為未儲存修改，離開時受保護）。存回失敗則草稿
      // 原樣保留，可再按一次確定清空。
      clearDraft?: { subject: string; body: string; purpose: string };
    }) =>
      api.saveCard({
        id: snapshot.id,
        fields: snapshot.fields,
        // The form's typed arrays / ADR parts are the truth, so
        // clearing every entry really clears (no resurrection
        // from the flat derived copies).
        structuredAuthoritative: true,
        imageBase64: snapshot.imageBase64,
        removePhoto: snapshot.removePhoto,
        imageMimeType: "image/jpeg",
        originalImageBase64: snapshot.originalImageBase64,
        cropQuad: snapshot.cropQuad,
        photoEnhanced: snapshot.photoEnhanced,
        expectedVersion: snapshot.expectedVersion,
        idempotencyKey: snapshot.idempotencyKey,
      }),
    onSuccess: ({ id, duplicates, version, updatedAt, replayed }, snapshot) => {
      if (snapshot.session === cardSessionRef.current) {
        setCardVersion(version);
        setCardUpdatedAt(updatedAt);
      }
      invalidateBackup();
      invalidate();
      const notice = duplicates.length
        ? `${snapshot.clearDraft ? "追蹤信草稿已清空" : "已儲存"}。注意：與既有名片「${duplicates.join("、")}」的 Email 或手機相同，可能是同一人。`
        : snapshot.clearDraft
          ? "追蹤信草稿已清空。"
          : replayed
            ? "已儲存到先前建立的同一張名片（未重複新增）。"
            : "已儲存到名片夾。";
      logNav(
        "save-complete",
        `card=${id} sessionMatch=${snapshot.session === cardSessionRef.current} ` +
          `pendingResearch=${pendingResearchSession === snapshot.session} ${navSnap()}`,
      );
      if (snapshot.session !== cardSessionRef.current) {
        // A scan-queue manual edit that saved is complete even if
        // the user moved on while it was in flight: the card (and
        // photo) now exists, so the failed queue item is removed.
        if (editingScanQueueItemRef.current?.session === snapshot.session) {
          const editingId = editingScanQueueItemRef.current.id;
          setEditingScanQueueItem(null);
          removeScanQueueItem(editingId);
        }
        // Saved against its own card, but the user is looking at
        // another one now: do not hijack the screen or overwrite
        // its cardId with the saved card's.
        setNotice(notice, duplicates.length ? NOTICE_ERROR_MS : NOTICE_INFO_MS);
        if (pendingResearchSession === snapshot.session) {
          setPendingResearchSession(null);
          startResearch(id, researchLabel(snapshot.fields));
        }
        return;
      }
      // Whether the user is still on this card's edit/detail
      // screen — judged before cardIdRef is rewritten below,
      // because a brand-new card's draft screen is
      // cardIdRef === null and that check must see the pre-save
      // value. If they moved to another page while the save (or
      // the save-then-research chain) was in flight, stay there:
      // the save and any pending research still complete against
      // this card, without hijacking the current page.
      const onSaveScreen =
        (viewRef.current === "edit" || viewRef.current === "detail") &&
        (snapshot.id === null
          ? cardIdRef.current === null
          : cardIdRef.current === id);
      const expectedScreenFields = snapshot.clearDraft
        ? {
            ...snapshot.fields,
            emailSubject: snapshot.clearDraft.subject,
            emailBody: snapshot.clearDraft.body,
          }
        : snapshot.fields;
      const changedDuringSave =
        onSaveScreen &&
        (JSON.stringify(fieldsRef.current) !==
          JSON.stringify(expectedScreenFields) ||
          (snapshot.clearDraft !== undefined &&
            purposeRef.current !== snapshot.clearDraft.purpose) ||
          previewUrlRef.current !== snapshot.screenState.previewUrl ||
          pendingImageRef.current !== snapshot.screenState.pendingImage ||
          photoRemovedRef.current !== snapshot.screenState.photoRemoved ||
          (sourcePhotoRef.current?.previewUrl ?? null) !==
            (snapshot.screenState.sourcePhoto?.previewUrl ?? null) ||
          JSON.stringify(cropQuadRef.current) !==
            JSON.stringify(snapshot.screenState.cropQuad) ||
          photoIsOriginalRef.current !==
            snapshot.screenState.photoIsOriginal ||
          photoEnhancedRef.current !== snapshot.screenState.photoEnhanced);
      if (editingScanQueueItemRef.current?.session === snapshot.session) {
        const editingId = editingScanQueueItemRef.current.id;
        setEditingScanQueueItem(null);
        removeScanQueueItem(editingId);
      }
      // The edit is committed; the pre-edit snapshot no longer
      // applies (a later cancel must not resurrect it). When newer
      // edits arrived during the save, cancel instead returns to
      // the just-saved snapshot, discarding only those newer edits.
      editSnapshotRef.current = changedDuringSave
        ? {
            cardId: id,
            fields: cloneFormFields(snapshot.fields),
            previewUrl: snapshot.screenState.previewUrl,
            pendingImage: null,
            photoRemoved: false,
            sourcePhoto: snapshot.screenState.sourcePhoto
              ? { ...snapshot.screenState.sourcePhoto }
              : null,
            cropQuad: snapshot.cropQuad
              ? snapshot.cropQuad.map((pt) => ({ ...pt }))
              : null,
            photoIsOriginal: snapshot.screenState.photoIsOriginal,
            photoEnhanced: snapshot.photoEnhanced,
            recognizeNote: snapshot.screenState.recognizeNote,
            correctionNote: snapshot.screenState.correctionNote,
            sources: snapshot.screenState.sources.map((source) => ({
              ...source,
            })),
          }
        : null;
      cardIdRef.current = id;
      setCardId(id);
      detailBaselineRef.current = {
        cardId: id,
        background: snapshot.fields.background,
        emailSubject: snapshot.fields.emailSubject,
        emailBody: snapshot.fields.emailBody,
        // Saving does not consume the 寫信目的； keep its baseline
        // so an un-drafted purpose stays protected after a save.
        // 清空草稿例外：想提到的事一併清，baseline 歸零，儲存進行
        // 中新打的目的才會被當成未儲存修改保護。
        purpose: snapshot.clearDraft
          ? ""
          : detailBaselineRef.current?.cardId === id
            ? detailBaselineRef.current.purpose
            : "",
      };
      if (snapshot.clearDraft) {
        const cleared = snapshot.clearDraft;
        setFields((prev) =>
          prev.emailSubject === cleared.subject &&
          prev.emailBody === cleared.body
            ? { ...prev, emailSubject: "", emailBody: "" }
            : prev,
        );
        setPurpose((prev) => (prev === cleared.purpose ? "" : prev));
        setConfirmClearDraft(false);
      }
      if (!changedDuringSave) {
        setPendingImage(null);
        setPhotoRemoved(false);
      }
      setSaveError("");
      setNotice(
        changedDuringSave
          ? snapshot.clearDraft
            ? "追蹤信草稿已清空；等待期間輸入的新內容尚未儲存。"
            : `已儲存按下儲存當下的內容；等待期間的新修改尚未儲存，請再按一次儲存。${duplicates.length ? `注意：與既有名片「${duplicates.join("、")}」的 Email 或手機相同，可能是同一人。` : ""}`
          : notice,
        duplicates.length || changedDuringSave
          ? NOTICE_ERROR_MS
          : NOTICE_INFO_MS,
      );
      if (onSaveScreen && !changedDuringSave) {
        if (
          snapshot.id === null &&
          pendingResearchSession !== snapshot.session
        ) {
          // 新增名片（辨識後按「儲存名片」）儲存成功：跳回名片
          // 列表首頁（2026-12-26 使用者要求），不進詳情頁。
          // 編輯既有名片儲存維持原行為（進詳情）；「先儲存再
          // 查詢背景」的儲存不算按儲存，仍進詳情背景分頁看結果。
          resetForm();
          setView("list");
          goTop();
        } else {
          if (snapshot.id === null) {
            // 新名片經「先儲存再查詢」直接進詳情：它是最新
            // 一張，翻看範圍是含它的全部名片新到舊
            // （2026-12-27 使用者澄清可滑動所有名片）。
            setDetailOrderSource("recent");
            setDetailOrderSnapshot(
              snapshotDetailOrderForNewCard(id, recentOrderIdsRef.current),
            );
          }
          if (viewRef.current === "edit") goTop();
          setView("detail");
          if (pendingResearchSession === snapshot.session)
            setDetailTab("background");
        }
      }
      if (pendingResearchSession === snapshot.session) {
        setPendingResearchSession(null);
        startResearch(id, researchLabel(snapshot.fields));
      }
    },
    onError: (error, snapshot) => {
      if (pendingResearchSession === snapshot.session) {
        setPendingResearchSession(null);
      }
      if (snapshot.session === cardSessionRef.current) {
        fail(
          snapshot.clearDraft
            ? "清空草稿失敗，草稿未清除，請再試一次。"
            : "儲存失敗，請再試一次。",
        )(error);
      } else {
        setNotice(
          snapshot.clearDraft
            ? "清空草稿失敗，請回到該名片再試一次。"
            : "儲存失敗，請回到該名片再試一次。",
          NOTICE_ERROR_MS,
        );
      }
    },
  });

  const draft = useMutation({
    mutationFn: (vars: {
      id: number | null;
      session: number;
      fields: FormFields;
      purpose: string;
      tone: "正式禮貌" | "親切自然" | "簡潔俐落";
      senderName: string;
      senderCompany: string;
      senderTitle: string;
    }) =>
      api.draftEmail({
        id: vars.id,
        fields: vars.fields,
        purpose: vars.purpose,
        tone: vars.tone,
        senderName: vars.senderName,
        senderCompany: vars.senderCompany,
        senderTitle: vars.senderTitle,
      }),
    onSuccess: (data, vars) => {
      // The draft is persisted server-side against vars.id; only
      // show it when that card is still on screen.
      invalidateBackup();
      invalidate();
      if (vars.session !== cardSessionRef.current) {
        setNotice(
          data.stored || vars.id === null
            ? "追蹤信草稿完成，已存回該名片。"
            : "追蹤信草稿完成；該名片草稿在等待期間已被修改，未覆寫已存內容。",
        );
        return;
      }
      // Subject/body typed while drafting keep the user's text
      // (2026-12-27 code review P1); the generated draft is
      // already stored server-side either way, and the baseline
      // moves to it so the kept edit still counts as unsaved.
      const keptSubject =
        fieldsRef.current.emailSubject !== vars.fields.emailSubject &&
        fieldsRef.current.emailSubject !== data.subject;
      const keptBody =
        fieldsRef.current.emailBody !== vars.fields.emailBody &&
        fieldsRef.current.emailBody !== data.body;
      setFields((prev) => ({
        ...prev,
        emailSubject: keptSubject ? prev.emailSubject : data.subject,
        emailBody: keptBody ? prev.emailBody : data.body,
      }));
      if (data.version !== null) setCardVersion(data.version);
      // stored=false: the card's draft changed while drafting and
      // the server did not overwrite it. The generated text shown
      // here is unsaved (baseline stays put) until the user saves.
      if (
        data.stored &&
        vars.id !== null &&
        detailBaselineRef.current?.cardId === vars.id
      ) {
        detailBaselineRef.current.emailSubject = data.subject;
        detailBaselineRef.current.emailBody = data.body;
        // The purpose was consumed by this draft; it is no longer
        // an unsaved edit blocking navigation.
        detailBaselineRef.current.purpose = vars.purpose;
      }
      setNotice(
        !data.stored && vars.id !== null
          ? "追蹤信草稿完成；等待期間名片草稿已被修改，未覆寫已存內容，畫面上的草稿儲存後才會存回。"
          : keptSubject || keptBody
            ? "追蹤信草稿完成；您等待期間修改的主旨／內文已保留。"
            : "追蹤信草稿完成，可直接修改後複製或寄出。",
        !data.stored && vars.id !== null ? NOTICE_LONG_MS : undefined,
      );
    },
    onError: (error, vars) => {
      if (vars.session === cardSessionRef.current) {
        fail("草擬失敗，請稍後再試。")(error);
      }
    },
  });

  // Deferred-photo batched import (2026-12-28 user「照片延後：
  // 先匯資料、照片背景補」on top of the same day's streaming
  // batches): phase one sends every card's text only — fields
  // are small, so a existing-card backup lands in a few requests and
  // the wallet is searchable immediately, pending cards showing
  // a「照片補齊中」placeholder (server photoPending). The server
  // replies which cards it still owes a photo (photoNeeds);
  // phase two reads/uploads only those cards' photos, in the
  // same byte-budgeted batches as before (peak memory one batch,
  // however large the backup), filling placeholders as it goes.
  // Already-complete duplicates never have their photos read or
  // uploaded, so resuming an interrupted import — stop button,
  // closed page, dropped connection — is just re-importing the
  // same file: text dedupes, landed photos skip, the rest
  // continue. Reports aggregate across both phases with
  // file-wide indexes; photo failures are never silent success.
  type ImportAggregate = {
    imported: number;
    skipped: number;
    skippedDetails: { index: number; label: string; reason: string }[];
    photosRestored: number;
    fieldsRestored: number;
    mergedDetails: {
      index: number;
      label: string;
      cardId: number;
      filledFields: string[];
    }[];
    photoFailed: number;
    photoFailedDetails: { index: number; label: string; reason: string }[];
    incomplete: number;
    incompletePhotos: number;
    truncatedCards: number;
    photosStopped: boolean;
    failureReason: string;
  };
  const newImportAggregate = (): ImportAggregate => ({
    imported: 0,
    skipped: 0,
    skippedDetails: [],
    photosRestored: 0,
    fieldsRestored: 0,
    mergedDetails: [],
    photoFailed: 0,
    photoFailedDetails: [],
    incomplete: 0,
    incompletePhotos: 0,
    truncatedCards: 0,
    photosStopped: false,
    failureReason: "",
  });

  // One batch of either phase. Counts merge per phase so the
  // photo phase's duplicate skips (cards already counted in the
  // text phase) never double-report; returns the cards the
  // server still owes a photo, mapped to file-wide indexes.
  async function sendImportBatch(
    aggregate: ImportAggregate,
    cards: ImportCardPayload[],
    batchIndexes: number[],
    phase: "text" | "photos",
  ): Promise<{ index: number; cardId: number }[]> {
    const result = await api.importCards({ cards, phase });
    if (phase === "text") {
      aggregate.imported += result.imported;
      aggregate.skipped += result.skipped;
      aggregate.fieldsRestored += result.fieldsRestored;
      for (const detail of result.mergedDetails) {
        aggregate.mergedDetails.push({
          ...detail,
          index: batchIndexes[detail.index] ?? detail.index,
        });
      }
      for (const detail of result.skippedDetails) {
        aggregate.skippedDetails.push({
          ...detail,
          index: batchIndexes[detail.index] ?? detail.index,
        });
      }
    } else {
      aggregate.photosRestored += result.photosRestored;
      aggregate.photoFailed += result.photoFailed;
      for (const detail of result.photoFailedDetails) {
        aggregate.photoFailedDetails.push({
          ...detail,
          index: batchIndexes[detail.index] ?? detail.index,
        });
      }
    }
    return result.photoNeeds.map((need) => ({
      index: batchIndexes[need.index] ?? need.index,
      cardId: need.cardId,
    }));
  }

  function reportImportAggregate(aggregate: ImportAggregate) {
    const {
      imported,
      skipped,
      skippedDetails,
      photosRestored,
      fieldsRestored,
      mergedDetails,
      photoFailed,
      photoFailedDetails,
      incomplete,
      incompletePhotos,
      truncatedCards,
      photosStopped,
      failureReason,
    } = aggregate;
    // Group the per-card reasons the server reported, so the
    // notice says why cards were skipped / photos failed, not
    // just how many (photo failures are never silent success).
    const groupReasons = (details: { reason: string }[]) => {
      const byReason = new Map<string, number>();
      for (const detail of details) {
        byReason.set(detail.reason, (byReason.get(detail.reason) ?? 0) + 1);
      }
      return [...byReason.entries()]
        .map(([reason, count]) => `${reason} ${count} 張`)
        .join("、");
    };
    const parts: string[] = [];
    if (imported > 0 || (skipped === 0 && photosRestored === 0)) {
      parts.push(`新增 ${imported} 張`);
    }
    if (skipped > 0) {
      const reasonText = groupReasons(skippedDetails);
      parts.push(
        `略過 ${skipped} 張${reasonText ? `（${reasonText}）` : ""}`,
      );
    }
    if (photosRestored > 0) parts.push(`補上照片 ${photosRestored} 張`);
    if (fieldsRestored > 0) {
      const names = mergedDetails
        .slice(0, 5)
        .map((d) => d.label || `#${d.cardId}`)
        .join("、");
      parts.push(
        `補齊欄位 ${fieldsRestored} 張${names ? `（併入既有：${names}${mergedDetails.length > 5 ? " 等" : ""}）` : ""}`,
      );
    }
    if (photoFailed > 0) {
      const reasonText = groupReasons(photoFailedDetails);
      parts.push(
        `照片匯入失敗 ${photoFailed} 張${reasonText ? `（${reasonText}）` : ""}${incompletePhotos > 0 ? "" : "，可重新匯入同一檔案補上"}`,
      );
    }
    if (truncatedCards > 0) {
      parts.push(`${truncatedCards} 張的長欄位超過上限已截斷匯入`);
    }
    if (incomplete > 0) {
      parts.push(
        `尚有 ${incomplete} 張未處理${failureReason ? `（${failureReason}）` : "（連線或伺服器中斷）"}，請重新匯入同一檔案，已匯入的會自動略過並續傳其餘`,
      );
    }
    if (incompletePhotos > 0) {
      parts.push(
        `照片尚有 ${incompletePhotos} 張未補齊${photosStopped ? "（已停止）" : failureReason ? `（${failureReason}）` : "（連線或伺服器中斷）"}，重新匯入同一檔案即可續傳，已補齊的會自動略過`,
      );
    }
    if (incomplete > 0 || incompletePhotos > 0) {
      setNotice(`匯入未完成：${parts.join("，")}。`, NOTICE_ERROR_MS);
    } else if (photoFailed > 0) {
      // 照片失敗不算乾淨完成（欠照片假完成防護）：文字已匯
      // 入，但標題明說照片有失敗，重新匯入同一檔案可補。
      setNotice(
        `匯入完成，但照片有失敗：${parts.join("，")}。`,
        NOTICE_ERROR_MS,
      );
    } else {
      setNotice(`匯入完成：${parts.join("，")}。`, NOTICE_LONG_MS);
    }
    // A packed backup no longer matches the data; drop it so
    // the button returns to「匯出」and the next tap re-packs.
    invalidateBackup();
    invalidate();
  }

  // What the two-phase driver needs from a file format: text
  // payloads up front (no photo bytes read), then photo cards on
  // demand for just the indexes the server still owes.
  type DeferredImportSource = {
    total: number;
    expectAt: (index: number) => PhotoExpect;
    textPayloadAt: (index: number) => ImportCardPayload;
    textEstimateAt: (index: number) => number;
    photoEstimateAt: (index: number) => number;
    loadPhotoCardAt: (index: number) => Promise<NormalizedImport>;
    // Client-side dropped photos (oversized) for cards that
    // never reach the photo phase, so they still report.
    droppedPhotoIssuesAt: (
      index: number,
    ) => { kind: "display" | "original"; reason: string }[];
    truncatedFieldsAt?: (index: number) => string[];
    releaseAt?: (index: number) => void;
  };

  // The photo phase just filled the card open in detail: swap
  // the placeholder for the real photo in place (fields the user
  // may be editing are untouched; the version follows the row so
  // a later save does not conflict with the photo write).
  async function refreshDetailPhoto(cardId: number) {
    try {
      const { card } = await api.getCard({ id: cardId });
      if (cardIdRef.current !== cardId || viewRef.current !== "detail") {
        return;
      }
      setCardPhotoPending(card.photoPending);
      if (!card.imageUrl) return;
      setPreviewUrl(card.imageUrl);
      // 縮圖先預覽配對（2026-12-28「請改善」）：顯示圖下載
      // 期間先露出縮圖，載入完成再換上（DetailPhoto）。
      setDetailThumb(
        card.thumbUrl
          ? { displayUrl: card.imageUrl, thumbUrl: card.thumbUrl }
          : null,
      );
      setCardVersion(card.version);
      if (card.originalImageUrl) {
        // 原圖 bytes 延後：顯示圖載入完成後閒置抓取，或進
        // 編輯／還原時按需抓取，不與顯示圖搶頻寬。
        setSourcePhoto({
          previewUrl: card.originalImageUrl,
          dataBase64: "",
        });
      }
    } catch {
      // The placeholder stays; reopening the card shows the photo.
    }
  }

  async function runDeferredImport(source: DeferredImportSource) {
    const aggregate = newImportAggregate();
    const needs: { index: number; cardId: number }[] = [];
    // Phase one: text only. Fields are small, so batches close
    // on a higher count cap; the byte budget still guards a
    // file of unusually large backgrounds/notes.
    const textEstimates = Array.from({ length: source.total }, (_, i) =>
      source.textEstimateAt(i),
    );
    let processed = 0;
    setImportProgress({ phase: "text", done: 0, total: source.total });
    for (const batch of planImportBatches(
      textEstimates,
      IMPORT_BATCH_MAX_BYTES,
      100,
    )) {
      try {
        const payloads = batch.map((index) => source.textPayloadAt(index));
        needs.push(
          ...(await sendImportBatch(aggregate, payloads, batch, "text")),
        );
      } catch (error) {
        aggregate.incomplete = source.total - processed;
        aggregate.failureReason =
          error instanceof Error && error.message.startsWith("備份檔")
            ? error.message.replace(/。$/, "")
            : "";
        break;
      }
      processed += batch.length;
      setImportProgress({
        phase: "text",
        done: processed,
        total: source.total,
      });
    }
    // Cards whose only photo was dropped client-side (oversized)
    // never reach the photo phase; count their issues here so
    // they are not silently photoless. Cards the server already
    // holds complete are not in needs either, but their dropped
    // copy loses nothing — hasPhotoExpect is true for them, so
    // only no-usable-photo cards report.
    for (let index = 0; index < processed; index++) {
      if ((source.truncatedFieldsAt?.(index) ?? []).length > 0) {
        aggregate.truncatedCards++;
      }
    }
    const needIndexes = new Set(needs.map((need) => need.index));
    for (let index = 0; index < processed; index++) {
      if (needIndexes.has(index) || hasPhotoExpect(source.expectAt(index))) {
        continue;
      }
      const issues = source.droppedPhotoIssuesAt(index);
      if (issues.length > 0) {
        aggregate.photoFailed++;
        aggregate.photoFailedDetails.push({
          index,
          label: "",
          reason: [...new Set(issues.map((issue) => issue.reason))].join("、"),
        });
      }
    }
    for (let index = 0; index < source.total; index++) {
      if (!needIndexes.has(index)) source.releaseAt?.(index);
    }
    // Text is in: the wallet is searchable now, placeholders
    // where photos are still owed.
    invalidateBackup();
    invalidate();
    if (needs.length === 0) {
      reportImportAggregate(aggregate);
      return;
    }
    setNotice(
      `文字資料已匯入，名片可先查詢；照片背景補齊中（${needs.length} 張），請勿關閉頁面。`,
      NOTICE_LONG_MS,
    );
    // Phase two: only the owed cards' photos, byte-budgeted.
    const photoEstimates = needs.map((need) =>
      source.photoEstimateAt(need.index),
    );
    let photosDone = 0;
    // 仍欠照片集合（2026-12-28 code review P1：照片階段
    // 欠照片時報告可能顯示完成）：以伺服器每批回傳的
    // photoNeeds 為準，批次送出不等于補齊；結束時集合
    // 非空就回報未完成，不假裝完成。
    const remainingPhotoIndexes = new Set(needs.map((need) => need.index));
    setImportProgress({ phase: "photos", done: 0, total: needs.length });
    for (const batchPositions of planImportBatches(photoEstimates)) {
      if (importCancelRef.current) {
        aggregate.photosStopped = true;
        break;
      }
      const batchNeeds = batchPositions
        .map((position) => needs[position])
        .filter(
          (need): need is { index: number; cardId: number } =>
            need !== undefined,
        );
      try {
        const normalized: NormalizedImport[] = [];
        for (const need of batchNeeds) {
          normalized.push(await source.loadPhotoCardAt(need.index));
        }
        const prepared = await prepareImportImages(normalized);
        const stillOwed = await sendImportBatch(
          aggregate,
          prepared,
          batchNeeds.map((need) => need.index),
          "photos",
        );
        const stillOwedIndexes = new Set(stillOwed.map((need) => need.index));
        for (const need of batchNeeds) {
          if (!stillOwedIndexes.has(need.index)) {
            remainingPhotoIndexes.delete(need.index);
          }
        }
      } catch (error) {
        aggregate.failureReason =
          error instanceof Error && error.message.startsWith("備份檔")
            ? error.message.replace(/。$/, "")
            : "";
        break;
      }
      photosDone += batchNeeds.length;
      setImportProgress({
        phase: "photos",
        done: photosDone,
        total: needs.length,
      });
      for (const need of batchNeeds) {
        if (!remainingPhotoIndexes.has(need.index)) {
          source.releaseAt?.(need.index);
        }
      }
      // Placeholders fill in as batches land.
      void queryClient.invalidateQueries({ queryKey: ["cards"] });
      const openCardId = cardIdRef.current;
      if (
        openCardId !== null &&
        viewRef.current === "detail" &&
        batchNeeds.some((need) => need.cardId === openCardId)
      ) {
        void refreshDetailPhoto(openCardId);
      }
    }
    aggregate.incompletePhotos = remainingPhotoIndexes.size;
    reportImportAggregate(aggregate);
  }

  const remove = useMutation({
    mutationFn: (id: number) => api.deleteCard({ id }),
    onSuccess: (_data, id) => {
      logNav("delete-complete", `card=${id} ${navSnap()}`);
      untrackResearch(id);
      invalidateBackup();
      invalidate();
      if (cardIdRef.current === id) {
        resetForm();
        setView("list");
      }
      setNotice("名片已刪除。");
    },
    onError: fail("刪除失敗，請再試一次。"),
  });

  // 關頁攔截（2026-12-28 剩餘 P2）：連拍佇列（含失敗待重試
  // 的照片，只存在頁面記憶體）、匯入補照片、備份打包、儲存／
  // 辨識進行中，或手動新增／詳情有未儲存內容時，關閉或重新
  // 載入頁面前先跳瀏覽器確認，避免工作無聲遺失。匯入本身可
  // 續傳、佇列不可——攔截是提醒，不是禁止。beforeunload 在
  // 部分手機 webview 不觸發，屬盡力而為（既有「請勿關閉
  // 頁面」提示與續傳機制仍在）。
  // Unified busy matrix (2027-01-02 second residual review:
  // each guard listed a slightly different subset). Photo
  // work blocks save/switch/leave; draft/remove block
  // switching and page close the same way save does.
  const photoWorkBusy =
    correcting || rotating || applyingCrop || restoringPhoto ||
    recognize.isPending;
  const workInProgress =
    importBusy ||
    photoWorkBusy ||
    draft.isPending ||
    remove.isPending ||
    scanQueueActiveCount(scanQueue) > 0 ||
    scanQueueCounts(scanQueue).failed > 0 ||
    backupPhase === "packing" ||
    backupPhase === "delivering" ||
    save.isPending ||
    (view === "edit" &&
      formMode === "manual" &&
      hasUnsavedDraft(fields, previewUrl !== null || pendingImage !== null)) ||
    (view === "edit" && formMode !== "manual" && hasUnsavedEditChanges()) ||
    (view === "detail" && hasUnsavedDetailEdits());
  useEffect(() => {
    if (!workInProgress) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [workInProgress]);

  function resetForm() {
    logNav("reset-form", navSnap());
    photoGenerationRef.current++;
    cardSessionRef.current++;
    cardIdRef.current = null;
    detailBaselineRef.current = null;
    pendingLeaveRef.current = null;
    setConfirmLeave(false);
    pendingManualLeaveRef.current = null;
    setConfirmDiscardManual(false);
    addPhotoOnlyRef.current = false;
    editSnapshotRef.current = null;
    setEditingScanQueueItem(null);
    setCorrecting(false);
    setRotating(false);
    setApplyingCrop(false);
    setRestoringPhoto(false);
    setFields({ ...EMPTY, phones: [], faxes: [], emails: [], urls: [] });
    setFormOrigin(null);
    setDraftRecognized(false);
    setCardId(null);
    setCardVersion(null);
    setCardUpdatedAt(null);
    setPreviewUrl(null);
    setDetailThumb(null);
    setDetailDisplaySettled(null);
    setPendingImage(null);
    setPhotoRemoved(false);
    setSourcePhoto(null);
    setCropQuad(null);
    setPhotoIsOriginal(false);
    setPhotoEnhanced(false);
    setShowCropEditor(false);
    setSources([]);
    setRecognizeNote("");
    setCorrectionNote("");
    setSaveError("");
    setConfirmDelete(false);
    setConfirmClearDraft(false);
    setPurpose("");
    setDetailHydration(null);
    setDetailTab("info");
    setDetailOrderSource(null);
    setDetailOrderSnapshot(null);
  }

  function startScan() {
    logNav("nav-click", `target=scan ${navSnap()}`);
    resetForm();
    setFormOrigin("scan");
    setView("scan");
    goTop();
  }

  // 手動新增是三大功能之一：不論從底部列或掃描頁「手動輸入」
  // 進入，底部列常駐、抬頭無返回（origin 一律 "bottom"；
  // 加入照片辨識轉確認子頁後，返回手動新增保留內容）。
  function startManual() {
    logNav("nav-click", `target=manual ${navSnap()}`);
    resetForm();
    setFormOrigin("bottom");
    setView("edit");
    goTop();
  }

  // 手動新增已有未儲存內容時，點底部列切換先確認放棄，避免
  // 誤觸遺失（2026-12-27 一致性設計）；全空白直接切換。
  // 確認放棄才執行扣住的切換（切換本身負責 resetForm）。
  function guardLeaveManual(action: () => void) {
    const unsaved =
      view === "edit" &&
      formMode === "manual" &&
      hasUnsavedDraft(fields, previewUrl !== null || pendingImage !== null);
    logNav(
      "guard-leave-manual",
      `result=${unsaved ? "held" : "run"} unsaved=${unsaved} ${navSnap()}`,
    );
    if (!unsaved) {
      action();
      return;
    }
    pendingManualLeaveRef.current = action;
    setConfirmDiscardManual(true);
  }

  function confirmDiscardManualAndLeave() {
    logNav("guard-leave-manual-confirm", navSnap());
    const action = pendingManualLeaveRef.current;
    pendingManualLeaveRef.current = null;
    setConfirmDiscardManual(false);
    action?.();
  }

  function cancelDiscardManual() {
    logNav("guard-leave-manual-cancel", navSnap());
    pendingManualLeaveRef.current = null;
    setConfirmDiscardManual(false);
  }

  // keepTab: 左右滑動換名片時留在目前分頁（例如分享分頁連續翻看），
  // 從列表點入則一律回到資訊分頁。keepScroll／keepPurpose：
  // 摘要版背景補齊或完整快取背景更新就地換上時，保留使用者
  // 已捲到的位置與已輸入的寫信目的，不打斷閱讀。
  function loadCard(
    card: Card,
    keepTab = false,
    opts?: { keepScroll?: boolean; keepPurpose?: boolean },
  ) {
    logNav(
      "load-card",
      `card=${cardIdRef.current ?? "-"}->${card.id} keepTab=${keepTab} ` +
        `deepStatus=${card.backgroundResearchStatus || "none"} ${navSnap()}`,
    );
    photoGenerationRef.current++;
    cardSessionRef.current++;
    setFormOrigin("detail");
    setDraftRecognized(false);
    addPhotoOnlyRef.current = false;
    editSnapshotRef.current = null;
    setEditingScanQueueItem(null);
    setCorrecting(false);
    setRotating(false);
    setApplyingCrop(false);
    setRestoringPhoto(false);
    const { id, backgroundSources, backgroundResearchStatus, backgroundResearchStartedAt, cropQuad: savedCropQuad, photoEnhanced: savedPhotoEnhanced, photoPending: savedPhotoPending, imageUrl, thumbUrl, originalImageUrl, createdAt: _c, updatedAt, version, ...rest } = card;
    void _c;
    // Stored numbers are +886…; detail/edit show Taiwan form.
    const loaded = deriveStructured({
      ...EMPTY,
      ...rest,
      mobile: toDisplayPhoneNumber(rest.mobile),
      phone: toDisplayPhoneNumber(rest.phone),
      fax: toDisplayPhoneNumber(rest.fax),
      phones: displayPhoneEntries(rest.phones),
      faxes: displayPhoneEntries(rest.faxes),
    });
    if (!loaded.surname.trim() && !loaded.givenName.trim() && loaded.name.trim()) {
      const parts = splitName(loaded.name);
      loaded.surname = parts.surname;
      loaded.givenName = parts.givenName;
    }
    setFields(loaded);
    cardIdRef.current = id;
    setCardId(id);
    detailBaselineRef.current = {
      cardId: id,
      background: loaded.background,
      emailSubject: loaded.emailSubject,
      emailBody: loaded.emailBody,
      purpose: "",
    };
    // 寫信目的 belongs to the previous card; never carry it over
    // （同張名片補齊就地換上時保留使用者剛輸入的，見上方）。
    if (!opts?.keepPurpose) setPurpose("");
    setCardVersion(version);
    setCardUpdatedAt(updatedAt);
    setPreviewUrl(imageUrl);
    // 縮圖先預覽配對（2026-12-28「請改善」）：顯示圖下載
    // 期間先露出同一張名片的縮圖（列表多半已載入），載入
    // 完成再淡入換上（DetailPhoto／detailPhotoLogic）。
    setDetailThumb(
      imageUrl && thumbUrl
        ? { displayUrl: imageUrl, thumbUrl }
        : null,
    );
    setPendingImage(null);
    setPhotoRemoved(false);
    // The stored pre-crop original (when there is one) becomes the
    // restore/crop source, so 還原原圖 works on a reopened card too.
    // Its bytes are deferred (2026-12-28「請改善」): fetched idle
    // after the display photo loads, or immediately on entering
    // edit — never competing with the display photo download.
    // Restore/save/crop still fetch on demand if not yet arrived.
    setSourcePhoto(
      originalImageUrl ? { previewUrl: originalImageUrl, dataBase64: "" } : null,
    );
    // Reopen 調整裁切 on the range last applied to this card, not
    // from scratch. Null only for cards saved before ranges were
    // persisted — the editor then auto-detects or uses the default.
    setCropQuad(savedCropQuad ? savedCropQuad.map((pt) => ({ ...pt })) : null);
    setPhotoEnhanced(savedPhotoEnhanced);
    setCardPhotoPending(savedPhotoPending);
    // A saved card whose photo is its stored original (equal URLs)
    // is uncropped: re-recognition preprocesses it first, same as
    // right after 還原原圖. The exception is an enhanced display
    // photo that became its own original (legacy card with no
    // separate original): it is already the cropped/enhanced
    // display, so re-recognition uses it as-is instead of
    // enhancing it a second time through preprocessing.
    setPhotoIsOriginal(
      !!imageUrl &&
        !!originalImageUrl &&
        imageUrl === originalImageUrl &&
        !savedPhotoEnhanced,
    );
    setShowCropEditor(false);
    setSources(backgroundSources);
    // Resume/surface this card's persisted research state: fresh
    // searching/pending resumes polling, stale or failed shows
    // the retryable failure line in the background tab. Other
    // cards' tracked queries are untouched, and a query already
    // tracked for this card is never cancelled by this snapshot
    // (it may be a stale prefetch) — see mergeLoadedCardResearch.
    updateDeepResearches((entries) =>
      mergeLoadedCardResearch(
        entries,
        {
          id,
          label: researchLabel(loaded),
          baseline: loaded.background,
          status: backgroundResearchStatus,
          startedAt: backgroundResearchStartedAt
            ? Date.parse(backgroundResearchStartedAt)
            : null,
        },
        Date.now(),
      ),
    );
    setRecognizeNote("");
    setCorrectionNote("");
    setConfirmDelete(false);
    setConfirmClearDraft(false);
    // 完整版已上畫面：摘要補齊標記與還原載入標記一併清除。
    setDetailHydration(null);
    setRestoringCardId(null);
    if (!keepTab) setDetailTab("info");
    setView("detail");
    if (!opts?.keepScroll) goTop();
  }

  // Finish restoring the saved navigation once on mount (see
  // navState.ts): the initial view/tab/card already match the
  // saved page, so this only refetches a restored detail card's
  // fields — a background research that completed while the user
  // was away shows its result in place, and one still pending
  // resumes polling via loadCard — and restores the scroll
  // position. If the user navigates elsewhere before the fetch
  // lands, that page wins and the fetched card is not painted.
  // Afterwards, every navigation and scroll change is saved for
  // the next return.
  useEffect(() => {
    let cancelled = false;
    // A manual scroll/tap only cancels the scroll restore, never
    // the page restore itself: the restored page is already on
    // screen, so touching it must not strand the user elsewhere.
    let scrollCancelled = false;
    const cancelScroll = () => {
      scrollCancelled = true;
      if (savedNav && savedNav.scrollY > 0) {
        logNav(
          "restore-scroll-cancel",
          `savedScroll=${savedNav.scrollY} ${navSnap()}`,
        );
      }
    };
    window.addEventListener("pointerdown", cancelScroll, { once: true });
    window.addEventListener("wheel", cancelScroll, {
      once: true,
      passive: true,
    });
    const restoreScroll = (y: number) => {
      if (y <= 0) return;
      let tries = 0;
      const attempt = () => {
        if (cancelled || scrollCancelled) return;
        window.scrollTo({ top: y });
        // Content (list rows / card photo) may still be loading and
        // clamp the scroll; retry briefly until it sticks.
        if (Math.abs(window.scrollY - y) > 4 && ++tries < 20) {
          window.setTimeout(attempt, 150);
        }
      };
      requestAnimationFrame(attempt);
    };
    const finish = (override?: Parameters<typeof writeNavState>[0]) => {
      navSaveEnabledRef.current = true;
      writeNavState(override, "restore-finish");
    };
    const saved = savedNav;
    // Page on screen at boot (from hash/storage, or the list):
    // if it changes before the server copy arrives, the user has
    // already taken over and the restore must not pull them back.
    const initialNav = normalizeNavState(navStateRef.current);
    logNav(
      "restore-start",
      saved
        ? `savedView=${saved.view} savedCard=${saved.cardId ?? "-"} ` +
            `savedTab=${saved.detailTab} savedScroll=${saved.scrollY} ` +
            `localSource=${bootDiag.source} ${navSnap()}`
        : `saved=null localSource=${bootDiag.source} ${navSnap()}`,
    );
    const applyTarget = (
      target: SavedNavState,
      source: string,
      finishWithTarget = true,
    ) => {
      logNav(
        "restore-applied",
        `source=${source} view=${target.view} card=${target.cardId ?? "-"} ` +
          `tab=${target.detailTab} ${navSnap()}`,
      );
      setDetailTab(target.detailTab);
      setDetailOrderSource(target.detailOrderSource);
      // 還原的詳情沒有點入快照，依來源推導範圍（recent＝
      // 全部名片新到舊）；使用者已點入同一張（快照含它）時
      // 保留快照，不讓還原改掉翻看順序。
      if (
        target.cardId === null ||
        !(detailOrderSnapshotRef.current ?? []).includes(target.cardId)
      ) {
        setDetailOrderSnapshot(null);
      }
      navScrollYRef.current = target.scrollY;
      if (target.view !== "detail" || target.cardId === null) {
        setView(target.view);
        restoreScroll(target.scrollY);
        finish(
          finishWithTarget
            ? {
                view: target.view,
                cardId: null,
                detailTab: target.detailTab,
                detailOrderSource: target.detailOrderSource,
              }
            : undefined,
        );
        return;
      }
      const targetId = target.cardId;
      if (viewRef.current !== "detail" || cardIdRef.current !== targetId) {
        setRestoringCardId(targetId);
        cardIdRef.current = targetId;
        setCardId(targetId);
        setView("detail");
      }
      const session = cardSessionRef.current;
      const stillRestoring = () =>
        !cancelled &&
        session === cardSessionRef.current &&
        viewRef.current === "detail" &&
        cardIdRef.current === targetId;
      queryClient
        .fetchQuery(cardQueryOptions(targetId))
        .then(({ card }) => {
          if (cancelled) {
            logNav("restore-fetch-discarded", `card=${targetId} why=cancelled ${navSnap()}`);
            return;
          }
          if (stillRestoring()) {
            logNav("restore-fetch-ok", `card=${targetId} applied=true ${navSnap()}`);
            loadCard(card, true);
            restoreScroll(target.scrollY);
            finish(
              finishWithTarget
                ? {
                    view: "detail",
                    cardId: targetId,
                    detailTab: target.detailTab,
                    detailOrderSource: target.detailOrderSource,
                  }
                : undefined,
            );
          } else {
            // The user already moved to another page/card: save
            // where they are, never pull them back.
            logNav("restore-fetch-ok", `card=${targetId} applied=false ${navSnap()}`);
            finish();
          }
        })
        .catch((error: unknown) => {
          if (cancelled) {
            logNav("restore-fetch-discarded", `card=${targetId} why=cancelled err=${errName(error)} ${navSnap()}`);
            return;
          }
          logNav(
            "restore-fetch-error",
            `card=${targetId} err=${errName(error)} stillRestoring=${stillRestoring()} ${navSnap()}`,
          );
          if (stillRestoring()) {
            // Card gone or load failed: fall back to the list.
            cardIdRef.current = null;
            setCardId(null);
            setView("list");
            finish({
              view: "list",
              cardId: null,
              detailTab: target.detailTab,
              detailOrderSource: target.detailOrderSource,
            });
          } else {
            finish();
          }
        })
        .finally(() => {
          if (!cancelled) {
            setRestoringCardId((prev) => (prev === targetId ? null : prev));
          }
        });
    };
    // Server copy first when the hash did not survive (the phone
    // host strips it, and storage does not survive either — see
    // navState.ts): a fresh server state is where the user left
    // off. A hash that did survive is at least as new (written
    // synchronously on the same navigation), so it wins; storage
    // is the last fallback. The fetch is time-boxed so a hung
    // request cannot strand the restore.
    void (async () => {
      let serverNav: SavedNavState | null = null;
      let serverAgeSec: number | null = null;
      let serverResult = "null";
      try {
        const response = await Promise.race([
          api.getNavState({}),
          new Promise<null>((resolve) =>
            window.setTimeout(() => resolve(null), 3000),
          ),
        ]);
        if (response === null) {
          serverResult = "timeout";
        } else if (response.nav) {
          const updatedMs = Date.parse(response.nav.updatedAt);
          serverAgeSec = Number.isFinite(updatedMs)
            ? Math.round((Date.now() - updatedMs) / 1000)
            : null;
          if (
            serverAgeSec !== null &&
            serverAgeSec * 1000 <= NAV_RESTORE_MAX_AGE_MS
          ) {
            serverNav = {
              view: response.nav.view,
              cardId: response.nav.cardId,
              detailTab: response.nav.detailTab,
              detailOrderSource: response.nav.detailOrderSource,
              scrollY: response.nav.scrollY,
            };
            serverResult = "ok";
          } else {
            serverResult = "stale";
          }
        }
      } catch (error) {
        serverResult = `error err=${errName(error)}`;
      }
      if (cancelled) return;
      const target =
        bootDiag.source === "hash" ? saved : (serverNav ?? saved);
      const source =
        bootDiag.source === "hash"
          ? "hash"
          : serverNav
            ? "server"
            : bootDiag.source;
      logNav(
        "restore-server",
        `result=${serverResult} ` +
          (serverNav
            ? `serverView=${serverNav.view} serverCard=${serverNav.cardId ?? "-"} ` +
              `serverTab=${serverNav.detailTab} `
            : "") +
          `serverAge=${serverAgeSec === null ? "-" : `${serverAgeSec}s`} ` +
          `chosen=${target ? `${target.view}/${target.cardId ?? "-"}/${target.detailTab}` : "null"} ` +
          `source=${source} ${navSnap()}`,
      );
      const current = normalizeNavState(navStateRef.current);
      // detailOrderSource 也算「使用者已動作」：開啟空間後
      // 立刻點入最近新增的名片時，來源標記先變（點入即顯示
      // 摘要版，view/cardId 隨即跟上，2027-01-02 先顯示
      // 快取），只看那三項在競態下可能誤判未移動，還原便
      // 把來源 recent 覆寫成舊值，詳情順序就不再是全部
      // 名片新到舊（2026-12-27 使用者澄清）。
      const userMoved =
        current.view !== initialNav.view ||
        current.cardId !== initialNav.cardId ||
        current.detailTab !== initialNav.detailTab ||
        current.detailOrderSource !== initialNav.detailOrderSource;
      if (userMoved) {
        // The user already navigated: their page wins. Only a
        // detail card restored at boot whose fields never loaded
        // still gets its fetch, in place.
        logNav("restore-skipped", `why=user-moved ${navSnap()}`);
        if (
          saved?.view === "detail" &&
          saved.cardId !== null &&
          viewRef.current === "detail" &&
          cardIdRef.current === saved.cardId
        ) {
          // 只補載入欄位，不覆寫使用者點入時的來源標記
          // （最近新增點入同一張時，維持全部新到舊順序）。
          applyTarget(
            {
              ...saved,
              detailOrderSource: navStateRef.current.detailOrderSource,
            },
            "local-fields",
            false,
          );
        } else {
          finish();
        }
        return;
      }
      if (!target) {
        finish();
        return;
      }
      applyTarget(target, source);
    })();
    return () => {
      cancelled = true;
      window.removeEventListener("pointerdown", cancelScroll);
      window.removeEventListener("wheel", cancelScroll);
    };
    // Mount-only restore; writeNavState/loadCard/cardQueryOptions
    // read refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the current page when the webview is about to go away
  // (switching apps/pages, being killed in the background), and
  // refresh the saved timestamp periodically while open so a
  // long stay on one page does not age the restore window out
  // from under a research the user then waits on elsewhere.
  useEffect(() => {
    const onVisibility = () => {
      logNav(
        "visibility",
        `state=${document.visibilityState} ${navSnap()}`,
      );
      if (document.visibilityState === "hidden") {
        writeNavState(undefined, "visibility-hidden");
      }
    };
    const onPageHide = (event: PageTransitionEvent) => {
      logNav("pagehide", `persisted=${event.persisted} ${navSnap()}`);
      writeNavState(undefined, "pagehide");
    };
    const onPageShow = (event: PageTransitionEvent) => {
      let stored: string;
      try {
        stored = summarizeSavedNavRaw(localStorage.getItem(NAV_STORAGE_KEY));
      } catch {
        stored = "read-error";
      }
      logNav(
        "pageshow",
        `persisted=${event.persisted} hash=[${summarizeNavHash(window.location.hash)}] ` +
          `stored=[${stored}] ${navSnap()}`,
      );
    };
    const onFocus = () => logNav("focus", navSnap());
    const onBlur = () => logNav("blur", navSnap());
    // Another document of this space writing the nav state (a
    // second webview instance?) fires here; our own writes do not.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== NAV_STORAGE_KEY) return;
      logNav(
        "storage-event",
        `old=[${summarizeSavedNavRaw(event.oldValue)}] ` +
          `new=[${summarizeSavedNavRaw(event.newValue)}] ${navSnap()}`,
      );
    };
    const timer = window.setInterval(
      () => writeNavState(undefined, "interval"),
      5 * 60 * 1000,
    );
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // writeNavState/navSnap read only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    writeNavState(undefined, "nav-change");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, cardId, detailTab, detailOrderSource]);

  useEffect(() => {
    // Scroll position is recorded at most every 250ms (trailing):
    // writing both storages on every animation frame during a
    // long scroll is pure churn, and pagehide/visibility writes
    // still capture the final position on leaving.
    let timer = 0;
    let lastWriteAt = 0;
    const flush = () => {
      timer = 0;
      lastWriteAt = Date.now();
      writeNavState(undefined, "scroll");
    };
    const onScroll = () => {
      navScrollYRef.current = window.scrollY;
      if (timer) return;
      const wait = Math.max(0, 250 - (Date.now() - lastWriteAt));
      timer = window.setTimeout(flush, wait);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External hash changes (the shell handing back a URL, browser
  // back/forward): apply the hash's page to the screen. Our own
  // writes use replaceState, which never fires hashchange, so
  // this only runs for changes made outside the app. The screen
  // wins over an unparsable hash and over a change that would
  // discard an unsaved draft/edit — the hash is rewritten to
  // match the screen instead. Unsaved detail-tab edits go
  // through the usual leave guard; cancelling it rewrites the
  // hash back (see cancelLeaveDetail).
  function applyHashNav() {
    const target = parseNavHash(window.location.hash);
    if (!target) {
      logNav(
        "hash-change",
        `result=invalid hash=[${summarizeNavHash(window.location.hash)}] ${navSnap()}`,
      );
      writeNavState(undefined, "hash-revert");
      return;
    }
    const current = normalizeNavState(navStateRef.current);
    if (
      current.view === target.view &&
      current.cardId === target.cardId &&
      current.detailTab === target.detailTab &&
      current.detailOrderSource === target.detailOrderSource
    ) {
      logNav(
        "hash-change",
        `result=same hash=[${summarizeNavHash(window.location.hash)}] ${navSnap()}`,
      );
      return;
    }
    if (view === "edit" || view === "scan") {
      logNav(
        "hash-change",
        `result=held-draft hash=[${summarizeNavHash(window.location.hash)}] ${navSnap()}`,
      );
      writeNavState(undefined, "hash-revert");
      return;
    }
    const apply = () => {
      logNav(
        "hash-change",
        `result=applied hash=[${summarizeNavHash(window.location.hash)}] ${navSnap()}`,
      );
      setDetailTab(target.detailTab);
      setDetailOrderSource(target.detailOrderSource);
      // 同還原流程：快照含目標卡才保留，否則依來源推導。
      if (
        target.cardId === null ||
        !(detailOrderSnapshotRef.current ?? []).includes(target.cardId)
      ) {
        setDetailOrderSnapshot(null);
      }
      if (target.view !== "detail" || target.cardId === null) {
        setView(target.view);
        goTop();
        return;
      }
      if (target.cardId === cardIdRef.current && viewRef.current === "detail") {
        return;
      }
      const targetId = target.cardId;
      setRestoringCardId(targetId);
      cardIdRef.current = targetId;
      setCardId(targetId);
      setView("detail");
      queryClient
        .fetchQuery(cardQueryOptions(targetId))
        .then(({ card }) => {
          if (viewRef.current !== "detail" || cardIdRef.current !== targetId) {
            logNav("hash-fetch-discarded", `card=${targetId} ${navSnap()}`);
            return;
          }
          logNav("hash-fetch-ok", `card=${targetId} ${navSnap()}`);
          loadCard(card, true);
        })
        .catch((error: unknown) => {
          logNav(
            "hash-fetch-error",
            `card=${targetId} err=${errName(error)} ${navSnap()}`,
          );
          if (viewRef.current === "detail" && cardIdRef.current === targetId) {
            cardIdRef.current = null;
            setCardId(null);
            setView("list");
          }
        })
        .finally(() => {
          setRestoringCardId((prev) => (prev === targetId ? null : prev));
        });
    };
    if (view === "detail") {
      guardLeaveDetail(apply);
    } else {
      apply();
    }
  }
  const applyHashNavRef = useRef(applyHashNav);
  applyHashNavRef.current = applyHashNav;
  useEffect(() => {
    const onHashChange = () => applyHashNavRef.current();
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Enter 編輯名片: snapshot everything the edit view can change
  // (fields plus photo state), so leaving without 儲存變更 can
  // restore the card exactly as it was. Only saved cards have a
  // detail view to return to; a new card's edit form is the draft
  // itself and is discarded by resetForm instead.
  function beginEdit() {
    logNav("nav-click", `target=edit ${navSnap()}`);
    // 摘要版補齊完成前不進編輯：表單欄位還不完整，儲存會
    // 把未載入的欄位清掉（2027-01-02 先顯示快取）。
    if (detailHydrationBlocks(detailHydrationRef.current, cardId)) {
      setNotice(
        detailHydrationRef.current?.status === "failed"
          ? "完整資料尚未載入，請先重試載入再編輯。"
          : "完整資料載入中，請稍候再編輯。",
        NOTICE_ERROR_MS,
      );
      return;
    }
    // 原圖延後至編輯（2026-12-28「請改善」）：進編輯立即抓
    // 原圖 bytes，還原／裁切／儲存不必等；詳情頁期間不抓，
    // 不與顯示圖搶頻寬（顯示圖完成後閒置抓取是另一條路）。
    if (sourcePhoto && !sourcePhoto.dataBase64) {
      fetchOriginalBytesInBackground(sourcePhoto.previewUrl);
    }
    setFormOrigin("detail");
    if (cardId !== null) {
      editSnapshotRef.current = {
        cardId,
        fields: cloneFormFields(fields),
        previewUrl,
        pendingImage,
        photoRemoved,
        sourcePhoto: sourcePhoto ? { ...sourcePhoto } : null,
        cropQuad: cropQuad ? cropQuad.map((pt) => ({ ...pt })) : null,
        photoIsOriginal,
        photoEnhanced,
        recognizeNote,
        correctionNote,
        sources: sources.map((s) => ({ ...s })),
      };
    }
    setSaveError("");
    // 刪除鈕是編輯頁標題行右側的垃圾桶（2026-12-26 使用者
    // 「垃圾桶取代齒輪」）：每次進入都從未確認狀態開始，不沿用
    // 上次離開時停在刪除確認框的畫面。
    setConfirmDelete(false);
    setView("edit");
    goTop();
  }

  // Leave the edit view without saving （取消／返回）: restore the
  // beginEdit snapshot so unsaved changes — address included —
  // do not take effect anywhere (detail, QR/vCard, map link, or a
  // later save from another tab). Async photo/recognition work is
  // blocked from cancelling by the buttons' disabled state, so no
  // late completion can re-apply a discarded change afterwards.
  function cancelEdit(target: "detail" | "scan" | "list") {
    logNav("nav-click", `target=cancel-edit:${target} ${navSnap()}`);
    const snapshot = editSnapshotRef.current;
    editSnapshotRef.current = null;
    if (snapshot && snapshot.cardId === cardId) {
      setFields(cloneFormFields(snapshot.fields));
      setPreviewUrl(snapshot.previewUrl);
      setPendingImage(snapshot.pendingImage);
      setPhotoRemoved(snapshot.photoRemoved);
      setSourcePhoto(
        snapshot.sourcePhoto ? { ...snapshot.sourcePhoto } : null,
      );
      setCropQuad(
        snapshot.cropQuad
          ? snapshot.cropQuad.map((pt) => ({ ...pt }))
          : null,
      );
      setPhotoIsOriginal(snapshot.photoIsOriginal);
      setPhotoEnhanced(snapshot.photoEnhanced);
      setRecognizeNote(snapshot.recognizeNote);
      setCorrectionNote(snapshot.correctionNote);
      setSources(snapshot.sources.map((s) => ({ ...s })));
    }
    if (target !== "detail") setEditingScanQueueItem(null);
    setShowCropEditor(false);
    setSaveError("");
    setView(target);
    if (target !== "detail") goTop();
  }

  // 辨識確認 < 返回手動新增（手動新增加入照片辨識而來）：同一份
  // 草稿不動，僅 mode 回到 manual——底部列回來、抬頭改回
  // 「手動新增」，已辨識填入的欄位與照片保留，可繼續手動編輯。
  function backToManual() {
    logNav("nav-click", `target=manual-from-confirm ${navSnap()}`);
    setDraftRecognized(false);
    setShowCropEditor(false);
    setSaveError("");
    goTop();
  }

  // 儲存列「取消」：編輯既有名片回詳情（還原 snapshot）；
  // 手動新增／辨識確認是放棄整份新草稿，回名片夾並清空，
  // 不讓草稿留在記憶體裡被下一頁誤用。
  function cancelForm() {
    if (cardId !== null) {
      cancelEdit("detail");
      return;
    }
    logNav("nav-click", `target=cancel-form:list ${navSnap()}`);
    resetForm();
    setView("list");
    goTop();
  }

  // Orientation + deskew, shared by the upload flow and manual crop.
  // Uncertain orientation keeps the pixels as-is; the confirm view's
  // rotate buttons remain the manual fallback. The applied quarter
  // turn is returned so the caller can compose it into the original
  // photo and crop quad too — rotating only the display left the
  // crop editor on the unrotated original, and the next crop apply
  // discarded the rotation (2026-12-27 兩張直式名片：
  // 手動裁切後轉向，再裁切又變回橫式，方向判斷還不時把沿長邊
  // 印製的 email 當成已正向）. The small deskew angle is not
  // composed (backup export keeps both photos for those, as before).
  async function correctOrientation(
    input: HTMLCanvasElement,
    notes: string[],
  ): Promise<{ canvas: HTMLCanvasElement; rotationDegrees: number }> {
    let canvas = input;
    let rotationDegrees = 0;
    try {
      const probe = canvasToJpeg(canvas);
      const orientation = await api.detectOrientation({
        dataBase64: probe.dataBase64,
        mimeType: "image/jpeg",
      });
      if (orientation.rotationDegrees !== 0) {
        if (orientation.confidence === "high") {
          canvas = rotateCanvas(canvas, orientation.rotationDegrees);
          rotationDegrees = orientation.rotationDegrees;
          notes.push(`已自動轉正（${orientation.rotationDegrees}°）`);
        } else {
          notes.push("方向不確定，未自動轉正，可用下方旋轉按鈕調整");
        }
      }
    } catch {
      notes.push("自動校正未完成，可用下方旋轉按鈕手動調整");
    }
    const deskewed = deskewCanvas(canvas);
    canvas = deskewed.canvas;
    if (deskewed.correctionDegrees !== 0) {
      notes.push(`已拉直 ${Math.abs(deskewed.correctionDegrees).toFixed(1)}°`);
    }
    return { canvas, rotationDegrees };
  }

  // Full preprocessing of an uncropped photo: auto-crop to the card
  // itself (edge/Hough quad detection + perspective warp; background
  // dropped), auto-correct orientation/deskew, then enhance the
  // cropped card (white balance / contrast / sharpening — last, so
  // sharpening is not resampled away by the corrections). A photo
  // whose boundary was not found is NOT enhanced: it still contains
  // the desk/background, and the enhancement is tuned for the card
  // itself. Shared by the
  // upload flow and by 重新辨識 after 還原原圖. Detection failure keeps
  // the whole photo (orientation still corrected); the confirm view
  // offers manual crop adjustment. The returned quad is never null:
  // detection failure means the display photo is the whole original,
  // so the range to persist is the full frame — saving null instead
  // made 調整裁切 re-detect on reopen and show a different range
  // (某名片 id 72, 2026-12-25: scan-time detection missed, the
  // stored original re-detected successfully). `detected` lets the
  // restore + 重新辨識 path keep a previous manual range when the
  // fresh detection fails, per the restore-keeps-range rule. The
  // returned quad is already rotated by `rotationDegrees` (the
  // auto-orientation quarter turn, 0 when none); the caller rotates
  // the stored original by the same amount so original + quad +
  // display stay in one orientation.
  async function preprocessCardCanvas(
    input: HTMLCanvasElement,
    undetectedNote: string,
  ): Promise<{
    canvas: HTMLCanvasElement;
    notes: string[];
    quad: CardPoint[];
    detected: boolean;
    enhanced: boolean;
    rotationDegrees: number;
  }> {
    const notes: string[] = [];
    let canvas = input;
    const detection = detectCardQuadInCanvas(canvas);
    const autoCropped =
      detection && detection.areaFraction < 0.97
        ? cropCanvasToQuad(canvas, detection.corners)
        : null;
    const cropped = Boolean(
      detection && autoCropped && autoCropped !== canvas,
    );
    if (cropped && autoCropped) {
      canvas = autoCropped;
      notes.push("已自動裁切名片（去除背景）");
    } else if (!detection) {
      notes.push(undetectedNote);
    }
    const corrected = await correctOrientation(canvas, notes);
    canvas = corrected.canvas;
    let enhanced = false;
    if (cropped) {
      const enhancedCanvas = enhanceCardCanvas(canvas);
      if (enhancedCanvas) {
        canvas = enhancedCanvas;
        enhanced = true;
        notes.push("已強化影像（白平衡、對比、銳化）");
      }
    }
    return {
      canvas,
      notes,
      quad: rotateCropQuad(
        detection
          ? detection.corners.map((p) => ({ ...p }))
          : fullFrameCropQuad(),
        corrected.rotationDegrees,
      ),
      detected: !!detection,
      enhanced,
      rotationDegrees: corrected.rotationDegrees,
    };
  }

  // The stored original after an auto-orientation quarter turn:
  // rotated from the decoded canvas (one JPEG encode, no double
  // loss) so original + quad + display share one orientation and
  // 調整裁切／還原原圖 show the card the way it was saved.
  function originalAfterRotation(
    decoded: HTMLCanvasElement,
    rotationDegrees: number,
  ): { dataBase64: string; previewUrl: string } {
    return canvasToJpeg(
      rotationDegrees ? rotateCanvas(decoded, rotationDegrees) : decoded,
    );
  }

  // Upload flow: decode → preprocess (auto-crop + auto-correct) →
  // recognize the result, which is also what gets saved. The
  // pre-crop original is kept for manual crop adjustment / restore.
  // recognizeAfter=false attaches the photo to an existing card
  // without re-recognising over its saved fields (edit view of a
  // card that had no photo).
  async function handleImageFile(file: File, recognizeAfter = true) {
    if (!file.type.startsWith("image/")) {
      setNotice("請選擇影像檔案（拍照或上傳名片照片）。", NOTICE_ERROR_MS);
      return;
    }
    if (correcting || recognize.isPending || applyingCrop || restoringPhoto || rotating) return;
    const generation = ++photoGenerationRef.current;
    const session = cardSessionRef.current;
    // Bound to the card/draft the photo was picked for: if the user
    // moved to another card while decoding/preprocessing, discard
    // everything instead of attaching this photo (and its
    // recognition) to that card. loadCard/resetForm bump both
    // counters; checking both keeps the binding explicit.
    const stillCurrent = () =>
      generation === photoGenerationRef.current &&
      session === cardSessionRef.current;
    setCorrecting(true);
    setPhotoIsOriginal(false);
    setPhotoEnhanced(false);
    setShowCropEditor(false);
    try {
      const decoded = await fileToCanvas(file);
      if (!stillCurrent()) return;
      const original = canvasToJpeg(decoded);
      setSourcePhoto({ previewUrl: original.previewUrl, dataBase64: original.dataBase64 });
      setPreviewUrl(original.previewUrl);
      const { canvas, notes, quad, enhanced, rotationDegrees } =
        await preprocessCardCanvas(
          decoded,
          "未能確定名片邊界，保留原圖，可用「調整裁切」手動框選",
        );
      if (!stillCurrent()) return;
      if (rotationDegrees) {
        const rotatedOriginal = originalAfterRotation(decoded, rotationDegrees);
        setSourcePhoto({
          previewUrl: rotatedOriginal.previewUrl,
          dataBase64: rotatedOriginal.dataBase64,
        });
      }
      setCropQuad(quad);
      setPhotoEnhanced(enhanced);
      const { dataBase64, previewUrl: preview } = canvasToJpeg(canvas);
      setPreviewUrl(preview);
      setPendingImage(dataBase64);
      setPhotoRemoved(false);
      setRecognizeNote("");
      setCorrectionNote(notes.join("；"));
      if (recognizeAfter) {
        recognize.mutate({ dataBase64, session });
      } else {
        setNotice(
          `照片已加入，未重新辨識以免覆寫已填欄位；檢查裁切後按「${cardFormSaveLabel(cardFormMode(cardId, draftRecognized))}」。需要辨識時按「重新辨識」。`,
          NOTICE_LONG_MS,
        );
      }
    } catch (error) {
      if (stillCurrent()) {
        setNotice(error instanceof Error ? error.message : "影像處理失敗，請再試一次。", NOTICE_ERROR_MS);
      }
    } finally {
      if (stillCurrent()) {
        setCorrecting(false);
      }
    }
  }

  // 連拍佇列入列（掃描頁拍照／上傳／貼上／拖曳）：照片立即
  // 入列即可繼續拍下一張，不等辨識；背景工作者依序處理。
  // 非影像檔案直接擋下並說明，不入列。
  function enqueueScanFiles(files: File[]) {
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) {
      setNotice("請選擇影像檔案（拍照或上傳名片照片）。", NOTICE_ERROR_MS);
      return;
    }
    // 張數＋總容量雙上限（scanQueue.ts planScanQueueAcceptance）：
    // 大照片連拍時先撞容量上限，避免未完成照片吃滿記憶體。
    const plan = planScanQueueAcceptance(
      scanQueueRef.current.map((item) => ({
        status: item.status,
        fileSize: item.file?.size ?? 0,
      })),
      images.map((file) => file.size),
    );
    const accepted = images.slice(0, plan.accepted);
    if (accepted.length === 0) {
      setNotice(
        plan.limitedBy === "bytes"
          ? "佇列照片總容量已達上限（256 MB 未完成），請等處理完成或先處理失敗項目，再繼續拍。"
          : "佇列已達上限（200 張未完成），請等處理完成或先處理失敗項目，再繼續拍。",
        NOTICE_ERROR_MS,
      );
      return;
    }
    const items: ScanQueueItem[] = accepted.map((file) => ({
      id: ++scanQueueSeqRef.current,
      file,
      attempt: 0,
      thumbUrl: URL.createObjectURL(file),
      status: "queued",
      stage: "",
      label: "",
      error: "",
      note: "",
      cardId: null,
      saveKey:
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `scan-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
      duplicates: [],
      processed: null,
      fields: null,
    }));
    updateScanQueue((prev) => [...prev, ...items]);
    const dropped = images.length - accepted.length;
    setNotice(
      dropped > 0
        ? `已加入佇列 ${accepted.length} 張（${plan.limitedBy === "bytes" ? "佇列照片總容量上限 256 MB" : "佇列上限 200 張未完成"}，${dropped} 張未加入），可繼續拍下一張。`
        : images.length < files.length
          ? `已加入佇列 ${images.length} 張（略過 ${files.length - images.length} 個非影像檔案），可繼續拍下一張。`
          : `已加入佇列 ${images.length} 張，可繼續拍下一張。`,
      dropped > 0 ? NOTICE_ERROR_MS : undefined,
    );
  }

  // 佇列單張處理：與單張掃描相同的校正（自動裁切／轉正／
  // 強化）與辨識，差別只在辨識結果直接存檔、不進確認頁。
  // 任一步失敗都保留照片與已取得的欄位，標失敗供重試或
  // 手動編輯，絕不靜默丟棄。影像不是名片、或辨識不出姓名／
  // 公司時不存檔（避免存進空白卡），同樣標失敗保留。
  async function processScanQueueItem(item: ScanQueueItem) {
    const attempt = item.attempt;
    // 世代守衛：逾時標失敗後使用者重試（attempt 遞增），舊
    // 世代的任何晚到 patch 都不覆寫新狀態。
    const patchIfCurrent = (patch: Partial<ScanQueueItem>) => {
      updateScanQueue((items) =>
        items.map((entry) =>
          entry.id === item.id && entry.attempt === attempt
            ? { ...entry, ...patch }
            : entry,
        ),
      );
    };
    if (!item.file) {
      patchIfCurrent({
        status: "failed",
        stage: "",
        error: "照片資料已釋放，請重新拍照或上傳。",
      });
      return;
    }
    const file = item.file;
    patchIfCurrent({ status: "processing", stage: "自動校正中…", error: "" });
    try {
      // 每步逾時（2026-12-28 code review P1）：校正 90 秒、
      // 辨識／存檔各 150 秒（伺服器呼叫上限 120 秒，留餘裕
      // 給傳輸）；逾時標失敗保留照片，佇列繼續下一張，不再
      // 因單一請求卡住全停擺。存檔逾時後重試沿用同一
      // idempotency key，晚提交的存檔不會重複建卡。
      const { decoded, canvas, notes, quad, enhanced, rotationDegrees } =
        await withScanTimeout(
          (async () => {
            const decodedCanvas = await fileToCanvas(file);
            const corrected = await preprocessCardCanvas(
              decodedCanvas,
              "未能確定名片邊界，保留原圖，可用「調整裁切」手動框選",
            );
            return { decoded: decodedCanvas, ...corrected };
          })(),
          90_000,
          "自動校正逾時，照片已保留，請重試或手動編輯。",
        );
      const original = originalAfterRotation(decoded, rotationDegrees);
      const display = canvasToJpeg(canvas);
      const processed: NonNullable<ScanQueueItem["processed"]> = {
        displayBase64: display.dataBase64,
        previewUrl: display.previewUrl,
        originalBase64: original.dataBase64,
        originalPreviewUrl: original.previewUrl,
        quad,
        enhanced,
        correctionNote: notes.join("；"),
      };
      patchIfCurrent({ stage: "AI 辨識中…", processed });
      const { fields: got } = await withScanTimeout(
        api.recognizeCard({
          dataBase64: display.dataBase64,
          mimeType: "image/jpeg",
        }),
        150_000,
        "AI 辨識逾時，照片已保留，請重試或手動編輯。",
      );
      if (!got.isBusinessCard) {
        patchIfCurrent({
          status: "failed",
          stage: "",
          error: got.note || "這張影像看起來不像名片，未存檔。",
        });
        setNotice("佇列有一張影像可能不是名片，未存檔，可在掃描頁處理。", NOTICE_ERROR_MS);
        return;
      }
      const { fields } = recognizedToFormFields(got);
      const label = scanQueueLabel(fields);
      if (!recognizedIsSaveable(fields)) {
        patchIfCurrent({
          status: "failed",
          stage: "",
          label,
          fields,
          error: "辨識不出姓名或公司，未存檔，請手動編輯補上。",
        });
        setNotice("佇列有一張辨識不出姓名或公司，未存檔，可在掃描頁處理。", NOTICE_ERROR_MS);
        return;
      }
      patchIfCurrent({ stage: "儲存中…", label, fields, note: got.note });
      const { id, duplicates } = await withScanTimeout(
        api.saveCard({
          id: null,
          fields,
          structuredAuthoritative: true,
          imageBase64: processed.displayBase64,
          removePhoto: false,
          imageMimeType: "image/jpeg",
          originalImageBase64: processed.originalBase64,
          cropQuad: processed.quad,
          photoEnhanced: processed.enhanced,
          idempotencyKey: item.saveKey,
        }),
        150_000,
        "儲存逾時，照片已保留，請重試（不會重複建卡）。",
      );
      // 存檔完成即釋放影像與欄位，連縮圖 object URL 一併
      // revoke（它釘住原始照片 File；done 列改姓名首字
      // 佔位），並修剪一般 done 至保留上限（帶重複警告／
      // 辨識提醒者保留供回頭檢查，見 scanQueue.ts）。
      // 世代不符（逾時後已重試）時整段不執行：新世代仍
      // 需要 thumbUrl，不能誤 revoke。
      updateScanQueue((items) => {
        const current = items.find((entry) => entry.id === item.id);
        if (!current || current.attempt !== attempt) return items;
        if (current.thumbUrl) URL.revokeObjectURL(current.thumbUrl);
        return trimScanQueueDone(
          items.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  status: "done" as const,
                  stage: "",
                  cardId: id,
                  duplicates,
                  file: null,
                  processed: null,
                  fields: null,
                  thumbUrl: null,
                }
              : entry,
          ),
        );
      });
      invalidateBackup();
      scheduleQueueInvalidate();
      if (duplicates.length) {
        setNotice(
          `「${label}」已存檔。注意：與既有名片「${duplicates.join("、")}」的 Email 或手機相同，可能是同一人。`,
          NOTICE_ERROR_MS,
        );
      }
    } catch (error) {
      patchIfCurrent({
        status: "failed",
        stage: "",
        error:
          error instanceof Error && error.message
            ? error.message
            : "處理失敗，請重試或手動編輯。",
      });
      setNotice("佇列有一張處理失敗，照片已保留，可在掃描頁重試。", NOTICE_ERROR_MS);
    }
  }

  // 背景工作者：佇列一有待處理項目就依序跑完（同時只跑一個
  // 迴圈）；處理期間新入列的照片由同一個迴圈接著處理。
  // 與目前畫面無關，離開掃描頁照常進行。
  useEffect(() => {
    if (scanWorkerRunningRef.current) return;
    if (!nextQueuedScan(scanQueueRef.current)) return;
    scanWorkerRunningRef.current = true;
    void (async () => {
      try {
        for (;;) {
          const next = nextQueuedScan(scanQueueRef.current);
          if (!next) break;
          await processScanQueueItem(next);
        }
        // 佇列清空：合併中的清單重抓立即執行，列表馬上看到
        // 全部新名片，不等排程計時器。
        if (queueInvalidateTimerRef.current) flushQueueInvalidate();
      } finally {
        scanWorkerRunningRef.current = false;
      }
    })();
    // processScanQueueItem 只讀 refs 與穩定 setter。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanQueue]);

  function retryScanQueueItem(id: number) {
    if (editingScanQueueItemRef.current?.id === id) return;
    updateScanQueue((items) =>
      items.map((item) =>
        item.id === id
          ? { ...item, status: "queued", stage: "", error: "", attempt: item.attempt + 1 }
          : item,
      ),
    );
  }

  function removeScanQueueItem(id: number) {
    const item = scanQueueRef.current.find((entry) => entry.id === id);
    if (!item || item.status === "processing") return;
    // The manual-edit draft still needs this photo until it saves
    // or the edit is abandoned (which clears the marker first).
    if (editingScanQueueItemRef.current?.id === id) return;
    // done 項目 thumbUrl 已釋放為 null。
    if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
    updateScanQueue((items) => items.filter((entry) => entry.id !== id));
  }

  function clearDoneScanQueueItems() {
    for (const item of scanQueueRef.current) {
      if (item.status === "done" && item.thumbUrl) {
        URL.revokeObjectURL(item.thumbUrl);
      }
    }
    updateScanQueue((items) => items.filter((item) => item.status !== "done"));
  }

  // 失敗項目轉手動編輯：帶著校正後照片與已辨識欄位進確認
  // 表單（返回掃描頁）。項目保留在佇列直到手動存檔成功，
  // 放棄編輯照片仍在、可重試；存檔沿用佇列的 idempotency
  // key，先前存檔若已提交但回應遺失，同一 key 套用到同一張
  // 卡，不重複建卡也不吞掉手動修正。連校正都失敗（無
  // processed）時只帶原照片進表單，不辨識覆寫欄位。
  function editScanQueueItem(item: ScanQueueItem) {
    if (editingScanQueueItemRef.current?.id === item.id) return;
    resetForm();
    const session = cardSessionRef.current;
    setEditingScanQueueItem({ id: item.id, session });
    draftSaveKeyRef.current = { session, key: item.saveKey };
    setFormOrigin("scan");
    setDraftRecognized(true);
    if (item.fields) setFields(cloneFormFields(item.fields));
    setRecognizeNote(item.error);
    setView("edit");
    goTop();
    if (item.processed) {
      setPreviewUrl(item.processed.previewUrl);
      setPendingImage(item.processed.displayBase64);
      setSourcePhoto({
        previewUrl: item.processed.originalPreviewUrl,
        dataBase64: item.processed.originalBase64,
      });
      setCropQuad(item.processed.quad.map((pt) => ({ ...pt })));
      setPhotoEnhanced(item.processed.enhanced);
      setCorrectionNote(item.processed.correctionNote);
    } else {
      if (item.file) void handleImageFile(item.file, false);
    }
  }

  // 已存檔項目直接查看：進詳情，翻看範圍比照新名片（全部
  // 名片由新至舊）。
  async function viewScanQueueCard(item: ScanQueueItem) {
    if (item.cardId === null) return;
    try {
      const { card } = await api.getCard({ id: item.cardId });
      setDetailOrderSource("recent");
      setDetailOrderSnapshot(
        snapshotDetailOrderForNewCard(card.id, recentOrderIdsRef.current),
      );
      loadCard(card);
    } catch (error) {
      fail("載入這張名片失敗，請再試一次。")(error);
    }
  }

  // When a saved card has no stored original yet, its current photo
  // becomes the original for this crop/rotate, and its bytes are
  // fetched so saving persists it as the original from then on.
  function adoptCurrentPhotoAsSource() {
    if (sourcePhoto || !previewUrl) return;
    const adoptedUrl = previewUrl;
    const generation = photoGenerationRef.current;
    setSourcePhoto({ previewUrl: adoptedUrl, dataBase64: pendingImage ?? "" });
    if (!pendingImage && !adoptedUrl.startsWith("data:")) {
      void imageUrlToBase64(adoptedUrl).then((dataBase64) => {
        if (!dataBase64 || generation !== photoGenerationRef.current) return;
        setSourcePhoto((prev) =>
          prev && prev.previewUrl === adoptedUrl && !prev.dataBase64
            ? { ...prev, dataBase64 }
            : prev,
        );
      });
    }
  }

  async function openCropEditor() {
    if (!previewUrl || correcting || recognize.isPending || applyingCrop || restoringPhoto || rotating) return;
    adoptCurrentPhotoAsSource();
    // No saved range (card from before ranges were persisted): run
    // the same boundary detection as upload over the original photo
    // so the corners start on the card, not the default frame.
    // Detection failure keeps the default frame. A saved/applied
    // range is never re-detected over.
    if (!cropQuad) {
      const generation = photoGenerationRef.current;
      try {
        const canvas = await imageSourceToCanvas(
          sourcePhoto?.previewUrl ?? previewUrl,
        );
        if (generation !== photoGenerationRef.current) return;
        const detection = detectCardQuadInCanvas(canvas);
        if (detection) {
          setCropQuad(detection.corners.map((pt) => ({ ...pt })));
        }
      } catch {
        // Default frame below.
      }
    }
    setCropEditorSession((n) => n + 1);
    setShowCropEditor(true);
  }

  async function applyCrop(quad: CardPoint[]) {
    if (!sourcePhoto || correcting || recognize.isPending || applyingCrop || restoringPhoto || rotating) return;
    const source = sourcePhoto;
    const generation = photoGenerationRef.current;
    setApplyingCrop(true);
    try {
      const sourceCanvas = await imageSourceToCanvas(source.previewUrl);
      // Card switched while decoding: discard silently, the crop
      // belonged to the previous card.
      if (generation !== photoGenerationRef.current) return;
      const warped = cropCanvasToQuad(sourceCanvas, quad);
      if (warped === sourceCanvas) {
        // Warp not possible (quad too small/invalid): keep the editor
        // open and the previous photo untouched, say so plainly.
        setNotice("裁切範圍太小或無法裁切，請調整四個角落後再套用。", NOTICE_ERROR_MS);
        return;
      }
      // Enhance the cropped card (from the untouched original, so
      // re-cropping never stacks enhancements), then commit
      // immediately — preview, pending save image and quad — before
      // the slower AI orientation check. Previously the result only
      // landed after that call, so saving/rotating/replacing in
      // between silently kept the restored original and the crop
      // was lost.
      const enhancedCanvas = enhanceCardCanvas(warped);
      const displayCanvas = enhancedCanvas ?? warped;
      const committed = canvasToJpeg(displayCanvas);
      setPreviewUrl(committed.previewUrl);
      setPendingImage(committed.dataBase64);
      setCropQuad(quad.map((p) => ({ ...p })));
      setPhotoEnhanced(Boolean(enhancedCanvas));
      // The manual crop is the photo now: 重新辨識 uses it as-is and
      // must not re-run auto-crop over the user's corners.
      setPhotoIsOriginal(false);
      setShowCropEditor(false);
      setCorrectionNote("已套用手動裁切，方向校正中…");
      const notes = ["已套用手動裁切"];
      if (enhancedCanvas) notes.push("已強化影像（白平衡、對比、銳化）");
      const corrected = await correctOrientation(displayCanvas, notes);
      if (generation !== photoGenerationRef.current) return;
      if (corrected.canvas !== displayCanvas) {
        const { dataBase64, previewUrl: preview } = canvasToJpeg(
          corrected.canvas,
        );
        setPreviewUrl(preview);
        setPendingImage(dataBase64);
      }
      if (corrected.rotationDegrees) {
        // Compose the auto-rotation into the original + quad too,
        // or the next 調整裁切 reopens on the unrotated original
        // and re-applying the crop undoes the turn.
        const rotatedOriginal = originalAfterRotation(
          sourceCanvas,
          corrected.rotationDegrees,
        );
        setSourcePhoto({
          previewUrl: rotatedOriginal.previewUrl,
          dataBase64: rotatedOriginal.dataBase64,
        });
        setCropQuad(rotateCropQuad(quad, corrected.rotationDegrees));
      }
      setCorrectionNote(`${notes.join("；")}；欄位未自動更新，可按「重新辨識」`);
    } catch {
      if (generation === photoGenerationRef.current) {
        setNotice("裁切失敗，請再試一次。", NOTICE_ERROR_MS);
      }
    } finally {
      // Generation-gated like the other photo work: after a card
      // switch loadCard/resetForm already cleared the flag, and a
      // crop started on the new card owns it now.
      if (generation === photoGenerationRef.current) {
        setApplyingCrop(false);
      }
    }
  }

  async function restoreOriginalPhoto() {
    if (!sourcePhoto || correcting || recognize.isPending || applyingCrop || restoringPhoto || rotating) return;
    const source = sourcePhoto;
    const previousPreview = previewUrl;
    const previousPhotoIsOriginal = photoIsOriginal;
    const previousPhotoEnhanced = photoEnhanced;
    const generation = ++photoGenerationRef.current;
    // Bound to the card the restore was started on: a late success
    // or failure after switching cards must not touch the new
    // card's preview/photoIsOriginal/notes.
    const session = cardSessionRef.current;
    const stillCurrent = () =>
      generation === photoGenerationRef.current &&
      session === cardSessionRef.current;
    // Preview switches to the original immediately; the pending save
    // image follows as soon as the original's bytes are in hand
    // (save stays disabled until then, so it can never store the
    // cropped photo under an original-looking preview).
    setPreviewUrl(source.previewUrl);
    setPhotoIsOriginal(true);
    // The original is never enhanced.
    setPhotoEnhanced(false);
    setShowCropEditor(false);
    if (source.dataBase64) {
      setPendingImage(source.dataBase64);
      setCorrectionNote("已還原原圖；欄位未自動更新，按「重新辨識」會先自動裁切、轉正再辨識");
      return;
    }
    setRestoringPhoto(true);
    setCorrectionNote("還原原圖中…");
    try {
      const dataBase64 = await imageUrlToBase64(source.previewUrl);
      if (!stillCurrent()) return;
      if (!dataBase64) throw new Error("original fetch failed");
      setSourcePhoto((prev) =>
        prev && prev.previewUrl === source.previewUrl
          ? { ...prev, dataBase64 }
          : prev,
      );
      setPendingImage(dataBase64);
      setCorrectionNote("已還原原圖；欄位未自動更新，按「重新辨識」會先自動裁切、轉正再辨識");
    } catch {
      if (!stillCurrent()) return;
      setPreviewUrl(previousPreview);
      setPhotoIsOriginal(previousPhotoIsOriginal);
      setPhotoEnhanced(previousPhotoEnhanced);
      setCorrectionNote("");
      setNotice("還原原圖失敗，請確認網路後再試一次。", NOTICE_ERROR_MS);
    } finally {
      if (stillCurrent()) {
        setRestoringPhoto(false);
      }
    }
  }

  // 刪除照片 (edit view): clears the photo state now, removes the
  // stored photo on save (removePhoto). Cancelling the edit
  // restores everything from the snapshot, so no confirm step is
  // needed here. Bumping the photo generation discards any async
  // photo work still in flight for the removed photo.
  function removePhoto() {
    if (!previewUrl || correcting || recognize.isPending || applyingCrop || restoringPhoto || rotating) return;
    photoGenerationRef.current++;
    setPreviewUrl(null);
    setPendingImage(null);
    setSourcePhoto(null);
    setCropQuad(null);
    setPhotoIsOriginal(false);
    setPhotoEnhanced(false);
    setShowCropEditor(false);
    setCorrectionNote("");
    setPhotoRemoved(cardId !== null);
    setNotice(
      cardId !== null
        ? "照片已移除，按「儲存變更」後生效；取消編輯可還原。"
        : "照片已移除，欄位保留，可再加入照片。",
      NOTICE_LONG_MS,
    );
  }

  async function reRecognize() {
    if (!previewUrl || correcting || recognize.isPending || applyingCrop || restoringPhoto || rotating) return;
    // The previewed photo is the uncropped original (just restored):
    // re-run the full preprocessing first — auto-crop to the card,
    // perspective warp, orientation/deskew — then recognize the
    // corrected result, which also becomes the previewed/pending
    // photo. The original stays in sourcePhoto, so 還原原圖 still
    // works afterwards. Detection failure recognizes the (orientation-
    // corrected) original and says so.
    if (photoIsOriginal && sourcePhoto) {
      const source = sourcePhoto;
      const generation = photoGenerationRef.current;
      // Capture the card session at start, not when preprocessing
      // finishes: the recognition must stay bound to the card it
      // was started on even if the user moved on meanwhile.
      const session = cardSessionRef.current;
      const stillCurrent = () =>
        generation === photoGenerationRef.current &&
        session === cardSessionRef.current;
      setCorrecting(true);
      setShowCropEditor(false);
      setCorrectionNote("重新辨識前自動裁切、校正中…");
      try {
        const decoded = await imageSourceToCanvas(source.previewUrl);
        const { canvas, notes, quad, detected, enhanced, rotationDegrees } =
          await preprocessCardCanvas(
            decoded,
            "未能確定名片邊界，以原圖辨識，可用「調整裁切」手動框選",
          );
        if (!stillCurrent()) return;
        const { dataBase64, previewUrl: preview } = canvasToJpeg(canvas);
        setPreviewUrl(preview);
        setPendingImage(dataBase64);
        if (rotationDegrees) {
          const rotatedOriginal = originalAfterRotation(
            decoded,
            rotationDegrees,
          );
          setSourcePhoto({
            previewUrl: rotatedOriginal.previewUrl,
            dataBase64: rotatedOriginal.dataBase64,
          });
        }
        // A fresh auto-crop replaces the range; failed detection
        // keeps the previous one so manual adjustment still opens
        // on the last applied corners (rotated with the original
        // when the orientation check turned the photo). With no
        // previous range the full frame is saved (display is the
        // whole original), so the range is never null after a
        // photo save.
        setCropQuad((prev) =>
          detected
            ? quad
            : prev
              ? rotateCropQuad(prev, rotationDegrees)
              : quad,
        );
        setPhotoEnhanced(enhanced);
        setPhotoIsOriginal(false);
        setRecognizeNote("");
        setCorrectionNote(
          notes.length ? notes.join("；") : "名片已填滿畫面，直接重新辨識",
        );
        recognize.mutate({ dataBase64, session });
      } catch {
        if (stillCurrent()) {
          setCorrectionNote("已還原原圖；欄位未自動更新，按「重新辨識」會先自動裁切、轉正再辨識");
          setNotice("影像處理失敗，請再試一次。", NOTICE_ERROR_MS);
        }
      } finally {
        // Only clear the flag if this run is still the current
        // one; after a card switch loadCard/resetForm already
        // cleared it, and a newer run on the new card owns it now.
        if (stillCurrent()) setCorrecting(false);
      }
      return;
    }
    // Already cropped/corrected (including a manual crop): never
    // re-crop over it. A photo saved before enhancement existed
    // (photoEnhanced false) is enhanced once here — the enhanced
    // result becomes both the previewed/pending display photo and
    // the recognition input, and the flag stops any later
    // re-recognition enhancing it again. Existing cards are
    // otherwise untouched until this explicit action.
    if (photoEnhanced && pendingImage) {
      recognize.mutate({
        dataBase64: pendingImage,
        session: cardSessionRef.current,
      });
      return;
    }
    const generation = photoGenerationRef.current;
    const session = cardSessionRef.current;
    const stillCurrent = () =>
      generation === photoGenerationRef.current &&
      session === cardSessionRef.current;
    if (!photoEnhanced) setCorrecting(true);
    try {
      const canvas = await imageSourceToCanvas(
        pendingImage
          ? `data:image/jpeg;base64,${pendingImage}`
          : previewUrl,
      );
      if (!stillCurrent()) return;
      const enhancedCanvas = photoEnhanced
        ? null
        : enhanceCardCanvas(canvas);
      if (enhancedCanvas) {
        const { dataBase64, previewUrl: preview } =
          canvasToJpeg(enhancedCanvas);
        setPreviewUrl(preview);
        setPendingImage(dataBase64);
        setPhotoEnhanced(true);
        setCorrectionNote(
          "已強化影像（白平衡、對比、銳化）後重新辨識；儲存後保留強化後的照片",
        );
        recognize.mutate({ dataBase64, session });
        return;
      }
      if (pendingImage) {
        recognize.mutate({ dataBase64: pendingImage, session });
        return;
      }
      const { dataBase64 } = canvasToJpeg(canvas);
      setPendingImage(dataBase64);
      recognize.mutate({ dataBase64, session });
    } catch {
      if (stillCurrent()) {
        setNotice("影像處理失敗，請再試一次。", NOTICE_ERROR_MS);
      }
    } finally {
      if (!photoEnhanced && stillCurrent()) setCorrecting(false);
    }
  }

  async function handleRotate(degreesClockwise: number) {
    if (!previewUrl || rotating || correcting || recognize.isPending || applyingCrop || restoringPhoto) return;
    const generation = ++photoGenerationRef.current;
    // Rotate the original and the crop quad along with the display
    // photo (2026-12-27 兩張直式名片「手動裁切後再
    // 轉向，都不會成功」: rotation changed only the display, so
    // 調整裁切 reopened on the unrotated original and applying the
    // crop discarded the turn, back to landscape). A card with no
    // stored original adopts the current photo as its original
    // first, so the rotated original is what saving persists.
    const source = sourcePhoto ?? {
      previewUrl,
      dataBase64: pendingImage ?? "",
    };
    setRotating(true);
    try {
      const rotated = await rotateImageSource(previewUrl, degreesClockwise);
      const rotatedSource =
        source.previewUrl === previewUrl
          ? rotated
          : await rotateImageSource(source.previewUrl, degreesClockwise);
      if (generation !== photoGenerationRef.current) return;
      setPreviewUrl(rotated.previewUrl);
      setPendingImage(rotated.dataBase64);
      setSourcePhoto({
        previewUrl: rotatedSource.previewUrl,
        dataBase64: rotatedSource.dataBase64,
      });
      setCropQuad((prev) =>
        prev ? rotateCropQuad(prev, degreesClockwise) : prev,
      );
      // A manually rotated photo is the user's chosen framing:
      // re-recognition uses it as-is.
      setPhotoIsOriginal(false);
      setCorrectionNote(
        `已${degreesClockwise > 0 ? "右" : "左"}轉 90°，原圖與裁切範圍同步轉向；按「${cardFormSaveLabel(cardFormMode(cardId, draftRecognized))}」後生效`,
      );
    } catch {
      if (generation === photoGenerationRef.current) {
        setNotice("旋轉失敗，請再試一次。", NOTICE_ERROR_MS);
      }
    } finally {
      if (generation === photoGenerationRef.current) {
        setRotating(false);
      }
    }
  }

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      // Pasting into a text field is text entry first: never
      // hijack it as a photo even when the clipboard also
      // carries an image (e.g. copied from a web page).
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable]",
        )
      ) {
        return;
      }
      // A dialog/lightbox/crop editor is open: pasting must not
      // swap the photo behind it (review residual).
      if (
        lightboxSrc ||
        showCropEditor ||
        document.querySelector(
          '[aria-modal="true"], [role="dialog"][aria-label="檔案儲存"]',
        )
      ) {
        return;
      }
      const file = Array.from(event.clipboardData?.files ?? []).find((f) =>
        f.type.startsWith("image/"),
      );
      if (file && (view === "scan" || view === "edit")) {
        event.preventDefault();
        if (view === "scan") {
          // 掃描頁貼上比照拍照：加入連拍佇列直接辨識存檔。
          enqueueScanFiles([file]);
          return;
        }
        // 表單貼上與拍照加入／上傳加入共用同一條規則：欄位
        // 已有內容時只加入照片、不辨識覆寫（手動已輸入與
        // 既有名片相同）；空白表單照常辨識確認。
        void handleImageFile(
          file,
          shouldRecognizeAddedPhoto(fields, previewUrl !== null),
        );
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, previewUrl, fields, lightboxSrc, showCropEditor]);

  // Click-time save snapshot: the previewed photo plus its pre-crop
  // original (only when the photo is changing; otherwise the stored
  // original stays as-is). A photo save must always carry BOTH the
  // original and the crop range (2026-12-25 某名片 id 72: detection
  // failure saved cropQuad=null, so 調整裁切 re-detected on reopen
  // and showed a different range). Returns null when the original's
  // bytes cannot be fetched — the caller aborts the save rather
  // than store a cropped photo whose range points into an original
  // that was never persisted.
  // Concurrency tokens for a save snapshot: existing cards
  // carry the loaded row version (stale whole-card saves are
  // refused server-side); new drafts carry one idempotency key
  // per draft session, reused on retry so a lost response
  // cannot duplicate the card.
  function saveConcurrencyTokens(session: number): {
    expectedVersion: number | null;
    idempotencyKey: string | null;
  } {
    if (cardId !== null) {
      return { expectedVersion: cardVersionRef.current, idempotencyKey: null };
    }
    if (draftSaveKeyRef.current?.session !== session) {
      draftSaveKeyRef.current = {
        session,
        key:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `draft-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
      };
    }
    return {
      expectedVersion: null,
      idempotencyKey: draftSaveKeyRef.current.key,
    };
  }

  async function buildSaveSnapshot() {
    const session = cardSessionRef.current;
    if (!pendingImage) {
      return {
        id: cardId,
        session,
        fields: cloneFormFields(fields),
        imageBase64: null,
        originalImageBase64: null,
        // Always sent (null clears): the range belongs to the
        // current original, and restoring the original keeps it
        // for re-editing. A removed photo takes its range with it.
        cropQuad:
          photoRemoved || !cropQuad
            ? null
            : cropQuad.map((pt) => ({ ...pt })),
        photoEnhanced: photoRemoved ? false : photoEnhanced,
        removePhoto: photoRemoved && cardId !== null,
        screenState: {
          previewUrl,
          pendingImage: null,
          photoRemoved,
          sourcePhoto: sourcePhoto ? { ...sourcePhoto } : null,
          cropQuad:
            photoRemoved || !cropQuad
              ? null
              : cropQuad.map((pt) => ({ ...pt })),
          photoIsOriginal,
          photoEnhanced: photoRemoved ? false : photoEnhanced,
          recognizeNote,
          correctionNote,
          sources: sources.map((source) => ({ ...source })),
        },
        ...saveConcurrencyTokens(session),
      };
    }
    let originalImageBase64 = sourcePhoto?.dataBase64 || null;
    let quad = cropQuad;
    if (sourcePhoto && !originalImageBase64) {
      // The original is a stored/adopted photo whose bytes have not
      // arrived yet (background fetch still running or failed):
      // fetch them now so the save persists the original alongside
      // the crop, instead of silently dropping it.
      const generation = photoGenerationRef.current;
      const source = sourcePhoto;
      originalImageBase64 = await imageUrlToBase64(source.previewUrl);
      if (!originalImageBase64 || generation !== photoGenerationRef.current) {
        return null;
      }
      const fetched = originalImageBase64;
      setSourcePhoto((prev) =>
        prev && prev.previewUrl === source.previewUrl && !prev.dataBase64
          ? { ...prev, dataBase64: fetched }
          : prev,
      );
    }
    if (!sourcePhoto) {
      // No separate original (e.g. re-recognizing a legacy card's
      // stored photo): the display photo is its own original, and
      // its range is the full frame.
      originalImageBase64 = pendingImage;
      quad = fullFrameCropQuad();
      setSourcePhoto({
        previewUrl: previewUrl ?? `data:image/jpeg;base64,${pendingImage}`,
        dataBase64: pendingImage,
      });
      setCropQuad(quad);
    } else if (!quad) {
      // Photo changing with no recorded range (legacy card rotated
      // or restored before ranges existed): the full frame is the
      // deterministic range; never save null and let the editor
      // re-detect a different one later.
      quad = fullFrameCropQuad();
      setCropQuad(quad);
    }
    const savedQuad = (quad ?? fullFrameCropQuad()).map((pt) => ({
      ...pt,
    }));
    return {
      id: cardId,
      session,
      fields: cloneFormFields(fields),
      imageBase64: pendingImage,
      originalImageBase64,
      cropQuad: savedQuad,
      photoEnhanced,
      removePhoto: false,
      screenState: {
        previewUrl,
        pendingImage,
        photoRemoved: false,
        sourcePhoto: sourcePhoto
          ? {
              previewUrl: sourcePhoto.previewUrl,
              dataBase64: originalImageBase64 ?? sourcePhoto.dataBase64,
            }
          : {
              previewUrl:
                previewUrl ?? `data:image/jpeg;base64,${pendingImage}`,
              dataBase64: pendingImage,
            },
        cropQuad: savedQuad.map((pt) => ({ ...pt })),
        photoIsOriginal,
        photoEnhanced,
        recognizeNote,
        correctionNote,
        sources: sources.map((source) => ({ ...source })),
      },
      ...saveConcurrencyTokens(session),
    };
  }

  async function handleSave() {
    await performSave(false);
  }

  // 清空追蹤信草稿（兩段式確認的第二步）：主旨／內文清空並存回
  // 該名片，想提到的事一併清（畫面在存回成功後才清，見 save 的
  // onSuccess）。未儲存的新名片沒有存回對象，只清畫面，不因此
  // 建立名片。草擬／儲存進行中不清空，避免非同步結果把草稿寫回。
  function handleClearDraft() {
    if (draft.isPending || save.isPending) return;
    if (cardId === null) {
      setFields((prev) => ({ ...prev, emailSubject: "", emailBody: "" }));
      setPurpose("");
      setConfirmClearDraft(false);
      setNotice("追蹤信草稿已清空。");
      return;
    }
    void performSave(true);
  }

  async function performSave(clearDraft: boolean) {
    // 摘要版補齊完成前不儲存：欄位還不完整，存回會清掉未
    // 載入的地址／備註／背景等（2027-01-02 先顯示快取）。
    if (detailHydrationBlocks(detailHydrationRef.current, cardId)) {
      setNotice(
        detailHydrationRef.current?.status === "failed"
          ? "完整資料尚未載入，請先重試載入再儲存。"
          : "完整資料載入中，請稍候再儲存。",
        NOTICE_ERROR_MS,
      );
      return;
    }
    // Never save while any photo work is in flight (crop apply,
    // restore, auto-correct, recognition, rotation): the pending
    // photo/fields must be the final previewed result. The save
    // buttons already disable on the same set; this guards the
    // programmatic paths (clear-draft) too.
    if (photoWorkBusy || savePreparingRef.current) return;
    // Over-limit fields (legacy rows load whole now) block the
    // save with a clear message instead of silently truncating
    // or failing server validation (2027-01-02 residual;
    // complete field/count list in cardTypes
    // overLimitFieldLabels, 2027-01-03 evaluation).
    const overLimit = overLimitFieldLabels(fields, {
      includeDraft: !clearDraft,
    });
    if (overLimit.length > 0) {
      const message = `${overLimit.join("、")}超過長度上限，請刪減後再儲存（原文未被截斷）。`;
      if (clearDraft) setNotice(message, NOTICE_ERROR_MS);
      else setSaveError(message);
      return;
    }
    if (!fullName(fields) && !englishName(fields) && !fields.company.trim()) {
      if (clearDraft) {
        // saveError 只顯示在表單儲存列旁，追蹤信頁看不到，改用 toast。
        setNotice(
          "這張名片沒有姓名或公司，無法存回清空結果，請先編輯補上再清空。",
          NOTICE_ERROR_MS,
        );
      } else {
        setSaveError("至少填寫姓名或公司名稱再儲存。");
      }
      return;
    }
    setSaveError("");
    const session = cardSessionRef.current;
    savePreparingRef.current = true;
    try {
      const snapshot = await buildSaveSnapshot();
      if (!snapshot) {
        // Null also when the card changed while the original was
        // fetching (generation bumped): say that, not a load error.
        setNotice(
          session === cardSessionRef.current
            ? clearDraft
              ? "原圖載入失敗，未清空草稿，請確認網路後再按一次確定清空。"
              : "原圖載入失敗，未儲存，請確認網路後再按一次儲存。"
            : clearDraft
              ? "已切換名片，草稿未清空，請回到該名片再按一次確定清空。"
              : "已切換名片，剛才的儲存未完成，請回到該名片再按一次儲存。",
          NOTICE_ERROR_MS,
        );
        return;
      }
      save.mutate(
        clearDraft
          ? {
              ...snapshot,
              fields: { ...snapshot.fields, emailSubject: "", emailBody: "" },
              clearDraft: {
                subject: fields.emailSubject,
                body: fields.emailBody,
                purpose,
              },
            }
          : snapshot,
      );
    } finally {
      savePreparingRef.current = false;
    }
  }

  async function handleResearch() {
    logNav(
      "research-click",
      `inline=${[...inlineResearchRef.current].join(",") || "none"} ` +
        `tracked=${Object.values(deepResearchesRef.current)
          .map((e) => `${e.id}/${e.phase}`)
          .join(",") || "none"} ${navSnap()}`,
    );
    // 摘要版補齊完成前不查詢：背景欄位還沒載入，查詢結果
    // 可能被隨後補齊的舊背景蓋掉（2027-01-02 先顯示快取）。
    if (detailHydrationBlocks(detailHydrationRef.current, cardId)) {
      setNotice(
        detailHydrationRef.current?.status === "failed"
          ? "完整資料尚未載入，請先重試載入再查詢。"
          : "完整資料載入中，請稍候再查詢。",
        NOTICE_ERROR_MS,
      );
      return;
    }
    // Other cards' queries never block this one; startResearch
    // dedupes only this same card.
    if (cardId) {
      startResearch(cardId, researchLabel(fields));
    } else {
      if (!fullName(fields) && !englishName(fields) && !fields.company.trim()) {
        logNav("research-blocked", `why=no-identity ${navSnap()}`);
        setNotice("先填寫姓名或公司，才能查詢背景資料。", NOTICE_ERROR_MS);
        return;
      }
      if (savePreparingRef.current) {
        logNav("research-blocked", `why=save-preparing ${navSnap()}`);
        return;
      }
      const session = cardSessionRef.current;
      savePreparingRef.current = true;
      try {
        const snapshot = await buildSaveSnapshot();
        if (!snapshot) {
          logNav(
            "research-blocked",
            `why=snapshot-null sessionMatch=${session === cardSessionRef.current} ${navSnap()}`,
          );
          setNotice(
            session === cardSessionRef.current
              ? "原圖載入失敗，未儲存，請確認網路後再試一次。"
              : "已切換名片，背景查詢未啟動，請回到該名片再試一次。",
            NOTICE_ERROR_MS,
          );
          return;
        }
        logNav("research-save-first", navSnap());
        setPendingResearchSession(session);
        setNotice("先儲存名片，再查詢背景資料…", NOTICE_LONG_MS);
        save.mutate(snapshot);
      } finally {
        savePreparingRef.current = false;
      }
    }
  }

  // Clipboard API first, hidden-textarea + execCommand fallback
  // when it rejects (copyText.ts; 2026-12-26「複製 vcf 文字
  // 失敗？」). Covers 複製 .VCF、診斷紀錄、欄位與追蹤信複製；
  // the manual-copy prompt shows only when both routes fail.
  async function copyText(text: string, label: string) {
    if (await copyTextToClipboard(text)) {
      setNotice(`已複製${label}。`);
    } else {
      setNotice("複製失敗，請長按選取文字手動複製。", NOTICE_ERROR_MS);
    }
  }

  // File delivery, per the user's rule 「在手機上用分享，但在桌機上
  // 應該是下載」 (2026-12-25): on a phone/tablet use the system share
  // sheet (save to Files, send, add contact — a plain download lands
  // somewhere the user can't find); on desktop always download
  // directly, no share sheet and no fallback panel, even when the
  // desktop browser supports file sharing. Applies to every file:
  // .vcf, QR PNG/SVG, backup zip, card photo (lightbox). Cancelling
  // the share sheet
  // (AbortError) ends the flow outright — no fallback panel pops up
  // after a deliberate cancel (user reported 2026-12-25). The in-page
  // panel appears only on mobile when sharing really failed, or on
  // iOS without file sharing; its 「分享檔案」 button shows only when
  // canShare accepts the file on a mobile device.
  // Track the active delivery ObjectURL outside React state updaters so
  // StrictMode double-invocation never leaks a 256 MB backup Blob URL.
  const deliveryUrlRef = useRef<string | null>(null);
  useEffect(() => {
    return () => {
      if (deliveryUrlRef.current) {
        URL.revokeObjectURL(deliveryUrlRef.current);
        deliveryUrlRef.current = null;
      }
    };
  }, []);

  function showDeliveryPanel(
    filename: string,
    blob: Blob,
    message: string,
    shareTypes: string[] = [],
  ) {
    if (deliveryUrlRef.current) {
      URL.revokeObjectURL(deliveryUrlRef.current);
    }
    const url = URL.createObjectURL(blob);
    deliveryUrlRef.current = url;
    const canShare =
      isMobileDevice() &&
      canShareFile(pickShareFile(filename, blob, shareTypes));
    setDelivery({
      filename,
      blob,
      url,
      canShare,
      shareTypes,
    });
    setNotice(message, NOTICE_LONG_MS);
  }

  function closeDelivery() {
    if (deliveryUrlRef.current) {
      URL.revokeObjectURL(deliveryUrlRef.current);
      deliveryUrlRef.current = null;
    }
    setDelivery(null);
  }

  // Outcome lets multi-volume backup delivery advance only when
  // the volume was actually handed off: share cancellation and
  // the fallback panel keep the same volume current, so a missing
  // volume is never silently skipped. "shared" means the share
  // sheet was opened/resolved (the shell can resolve on open),
  // not that the user finished saving it.
  type DeliverOutcome =
    | "shared"
    | "cancelled"
    | "download-started"
    | "panel";
  async function deliverFile(
    filename: string,
    blob: Blob,
    prefix = "",
    shareTypes: string[] = [],
  ): Promise<DeliverOutcome> {
    const file = pickShareFile(filename, blob, shareTypes);
    // Desktop never shares (see the rule above): shareable stays
    // false there, so the flow falls through to the direct download
    // below without any panel.
    const shareable = isMobileDevice() && canShareFile(file);
    let shareFailed = false;
    if (shareable) {
      try {
        // Clear any stale toast so nothing claims success behind the
        // share sheet. In the Muse shell the share promise resolves
        // when the sheet opens, not when the user finishes, so the
        // wording after it must stay neutral — never 「分享完成」.
        setNotice("");
        // Files only — no title/text/url — identical call shape for
        // every file type (.vcf, QR PNG/SVG, backup zip, card
        // photo). Images additionally share under a non-image
        // MIME type (pickShareFile) so the shell treats them like the
        // .vcf/zip and shows the iOS system sheet instead of its
        // in-app media panel.
        await navigator.share({ files: [file] });
        setNotice(
          `${prefix}檔案：${filename}。若選擇「儲存到檔案」，可在「檔案」App 找到。`,
          NOTICE_LONG_MS,
        );
        return "shared";
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          // User cancelled the share sheet: end here. No fallback
          // panel, no toast — cancelling was the choice. Close any
          // stale panel from an earlier file too.
          closeDelivery();
          return "cancelled";
        }
        // Sharing really failed (e.g. lost user activation after
        // async work): fall through to the panel, whose button is a
        // fresh gesture.
        shareFailed = true;
      }
    }
    if (!isIOSDevice() && !shareable) {
      downloadFile(filename, blob);
      setNotice(`${prefix}已開始下載 ${filename}，請在瀏覽器的下載資料夾查看。`, NOTICE_LONG_MS);
      return "download-started";
    }
    showDeliveryPanel(
      filename,
      blob,
      shareFailed
        ? `${prefix}分享未完成，檔案「${filename}」已準備好，可點下方「分享檔案」再試一次，或「下載檔案」儲存。`
        : `${prefix}檔案已準備好：${filename}。請點下方「下載檔案」儲存。`,
      shareTypes,
    );
    return "panel";
  }

  async function shareDelivery() {
    if (!delivery) return;
    const file = pickShareFile(
      delivery.filename,
      delivery.blob,
      delivery.shareTypes,
    );
    try {
      setNotice("");
      // Files only, same as deliverFile (see the note there).
      await navigator.share({ files: [file] });
      // Neutral wording, and keep the panel open: the share promise can
      // resolve while the sheet is still up, so the user may still
      // cancel and need the buttons again.
      setNotice(
        `檔案：${delivery.filename}。若選擇「儲存到檔案」，可在「檔案」App 找到。`,
        NOTICE_LONG_MS,
      );
    } catch (error) {
      // AbortError here means the user cancelled from the panel
      // itself: keep the panel open so 「下載檔案」 stays available
      // without regenerating the file (a backup zip is expensive).
      // Unlike deliverFile's first share, nothing new pops up.
      if (!(error instanceof Error && error.name === "AbortError")) {
        setNotice(`分享失敗，請改點「下載檔案」儲存 ${delivery.filename}。`, NOTICE_ERROR_MS);
      }
    }
  }

  // .VCF 與其他檔案相同：手機「分享 .VCF」開系統分享面板，
  // 桌機「下載 .VCF」直接下載（deliverFile 依裝置分流，
  // 按鈕文字以 willShareFile 對齊實際行為）。2026-12-27
  // 「加入通訊錄」實測仍不會觸發新增聯絡人，使用者要求改回
  // 此原本作法（失敗路徑紀錄見 shareFile.ts）。
  function downloadVcf() {
    const name = safeFileBaseName(fullName(fields) || englishName(fields) || fields.company);
    void deliverFile(
      `${name}.vcf`,
      new Blob([buildVCard(fields, cardUpdatedAt)], {
        type: "text/vcard;charset=utf-8",
      }),
    );
  }

  // 燈箱分享圖片（2027-01-02，見 lightboxSrc 處說明）：與
  // 其他檔案同一套交付——手機開系統分享面板（圖片以
  // IMAGE_SHARE_TYPES 非圖片標籤分享，系統面板提供「儲存
  // 影像」，同 QR PNG）、桌機直接下載，按鈕文字／圖示以
  // willShareFile 對齊。分享的是燈箱正在看的這張圖
  // （previewUrl：伺服器 blob／object URL／data URL 皆可
  // fetch），檔名「姓名-名片.jpg」（無姓名時「名片照片」，
  // 副檔名依實際 MIME type）。取消分享不關燈箱，回到檢視。
  async function fetchLightboxPhotoBlob(src: string): Promise<Blob | null> {
    try {
      const response = await fetch(src);
      if (!response.ok) return null;
      return await response.blob();
    } catch {
      return null;
    }
  }

  const lightboxSrcRef = useRef<string | null>(lightboxSrc);
  lightboxSrcRef.current = lightboxSrc;

  useEffect(() => {
    if (!lightboxSrc) {
      lightboxPhotoRef.current = null;
      return;
    }
    if (lightboxPhotoRef.current?.src === lightboxSrc) return;
    const src = lightboxSrc;
    lightboxPhotoRef.current = { src, blob: fetchLightboxPhotoBlob(src) };
  }, [lightboxSrc]);

  async function shareLightboxPhoto() {
    const src = lightboxSrc;
    if (!src || sharingLightboxPhoto) return;
    setSharingLightboxPhoto(true);
    try {
      const cached = lightboxPhotoRef.current;
      let blob =
        cached?.src === src ? await cached.blob : null;
      if (lightboxSrcRef.current !== src) return;
      if (!blob) {
        // 預抓失敗（或尚未預抓）：點擊當下再抓一次，並更新
        // 快取供下次點擊同步分享。
        const retry = fetchLightboxPhotoBlob(src);
        lightboxPhotoRef.current = { src, blob: retry };
        blob = await retry;
        if (lightboxSrcRef.current !== src) {
          if (lightboxPhotoRef.current?.blob === retry) {
            lightboxPhotoRef.current = null;
          }
          return;
        }
      }
      if (!blob) {
        setNotice("圖片載入失敗，未分享，請確認網路後再試一次。", NOTICE_ERROR_MS);
        return;
      }
      const rawName =
        fullName(fields) || englishName(fields) || fields.company;
      const filename = rawName.trim()
        ? `${safeFileBaseName(rawName)}-名片.${imageExtensionForType(blob.type)}`
        : `名片照片.${imageExtensionForType(blob.type)}`;
      await deliverFile(filename, blob, "", IMAGE_SHARE_TYPES);
    } finally {
      setSharingLightboxPhoto(false);
    }
  }

  function qrSvgElement(): SVGSVGElement | null {
    return qrRef.current?.querySelector("svg") ?? null;
  }

  // Standalone QR SVG text. The on-screen <svg> sizes itself with CSS
  // and has no intrinsic dimensions, so a raw serialization previews as
  // a blank box in the iOS share sheet and other viewers. Give the
  // exported file an explicit size, viewBox, xmlns and a white
  // background rect so it renders anywhere. The 4-module white quiet
  // zone is (re-)applied here too, so the exported SVG — and the PNG
  // rasterized from it — always carries the white border even if the
  // on-screen effect has not run. (PNG is still the primary share
  // format — iOS previews it reliably.)
  function qrSvgText(): string | null {
    const svg = qrSvgElement();
    if (!svg) return null;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    if (!clone.getAttribute("viewBox")) {
      clone.setAttribute("viewBox", "0 0 200 200");
    }
    addQrQuietZone(clone);
    const viewBox = clone.getAttribute("viewBox") ?? "0 0 200 200";
    clone.setAttribute("width", "640");
    clone.setAttribute("height", "640");
    clone.removeAttribute("style");
    clone.removeAttribute("class");
    const [minX = "0", minY = "0", vbWidth = "200", vbHeight = "200"] =
      viewBox.trim().split(/\s+/);
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("x", minX);
    bg.setAttribute("y", minY);
    bg.setAttribute("width", vbWidth);
    bg.setAttribute("height", vbHeight);
    bg.setAttribute("fill", "#ffffff");
    clone.insertBefore(bg, clone.firstChild);
    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
  }

  function downloadQrSvg() {
    const text = qrSvgText();
    if (!text) return;
    const name = safeFileBaseName(fullName(fields) || englishName(fields) || fields.company);
    // Non-image share types (text/plain first): system share sheet,
    // not the shell's media panel, and 「儲存到檔案」 instead of
    // 「儲存影像」 (see pickShareFile). Download fallback keeps the
    // .svg name and true image/svg+xml type.
    void deliverFile(
      `${name}-qr.svg`,
      new Blob([text], { type: "image/svg+xml" }),
      "",
      SVG_SHARE_TYPES,
    );
  }

  // Rasterize the on-screen QR SVG to a 640×640 PNG blob. Async
  // (image load + canvas encode), so the share tab pre-renders it
  // into qrPngCacheRef; downloadQrPng then shares synchronously
  // inside the click, exactly like downloadVcf.
  function renderQrPngBlob(
    onReady: (blob: Blob) => void,
    onFail?: () => void,
  ) {
    const text = qrSvgText();
    if (!text) {
      onFail?.();
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 640;
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) {
          onFail?.();
          return;
        }
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect(0, 0, 640, 640);
        ctx2d.drawImage(img, 0, 0, 640, 640);
        canvas.toBlob((blob) => {
          if (blob) onReady(blob);
          else onFail?.();
        }, "image/png");
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      onFail?.();
    };
    img.src = url;
  }

  function downloadQrPng() {
    const name = safeFileBaseName(fullName(fields) || englishName(fields) || fields.company);
    const vcard = buildVCard(fields, cardUpdatedAt);
    const cached = qrPngCacheRef.current;
    // Octet-stream share type: system share sheet, not the shell's
    // media panel (see pickShareFile). PNG stays an image share —
    // 「儲存影像」 is the right action for it.
    if (cached && cached.vcard === vcard) {
      void deliverFile(`${name}-qr.png`, cached.blob, "", IMAGE_SHARE_TYPES);
      return;
    }
    // Cache miss (clicked before the pre-render finished): generate
    // now and share from the callback, as before.
    renderQrPngBlob((blob) => {
      qrPngCacheRef.current = { vcard, blob };
      void deliverFile(`${name}-qr.png`, blob, "", IMAGE_SHARE_TYPES);
    });
  }

  // Pack a fresh backup package from current data. Runs only from
  // the 匯出 tap (never on entering settings). If the data changes
  // or the settings view is left mid-pack, the generation counter
  // marks the result aborted and it is discarded, not delivered.
  async function prepareBackup(): Promise<BackupPrepareResult> {
    if (backupPrepareRef.current) return backupPrepareRef.current;
    const run = (async (): Promise<BackupPrepareResult> => {
      const generation = backupGenerationRef.current;
      const photoMode = exportPhotoMode;
      try {
        const cards = await fetchAllCards();
        if (generation !== backupGenerationRef.current) {
          return { kind: "aborted" };
        }
        if (cards.length === 0) {
          backupCacheRef.current = null;
          return { kind: "empty" };
        }
        const signature = backupSignature(cards, photoMode);
        const pkg = await buildBackupPackage(cards, signature, photoMode);
        if (generation !== backupGenerationRef.current) {
          return { kind: "aborted" };
        }
        // Verify the signature against current data: a change
        // that bypassed this view's invalidation (deep-research
        // write-back, the owner's agent editing a card) while
        // packing must not ship a stale package. Mismatch aborts
        // and handleExport re-packs from fresh data.
        const current = await fetchAllCards();
        if (
          generation !== backupGenerationRef.current ||
          backupSignature(current, photoMode) !== pkg.signature
        ) {
          return { kind: "aborted" };
        }
        backupCacheRef.current = pkg;
        return { kind: "ready", pkg };
      } catch {
        if (generation !== backupGenerationRef.current) {
          return { kind: "aborted" };
        }
        backupCacheRef.current = null;
        return { kind: "error" };
      } finally {
        backupPrepareRef.current = null;
      }
    })();
    backupPrepareRef.current = run;
    return run;
  }

  // 匯出 button, two taps on mobile (see buildBackupPackage):
  // idle packs, ready shares; after sharing or cancelling the
  // button returns to「匯出」. Desktop packs then downloads in
  // the same tap — no second tap needed there.
  async function handleExport() {
    if (
      backupPhase === "packing" ||
      backupPhase === "delivering" ||
      importBusy
    ) {
      return;
    }
    if (backupPhase === "ready") {
      const pkg = backupCacheRef.current;
      if (!pkg) {
        setBackupPhase("idle");
        return;
      }
      // Verify before sharing: the package may have gone stale
      // while it sat ready (deep-research write-back, the owner's
      // agent editing a card — changes this view never saw).
      // Sharing an unverified package is not an option; a mismatch
      // drops it and falls through to the pack flow below, which
      // re-packs from fresh data and returns the button to
      // 「分享備份」. The verify fetch is quick, so the share
      // normally still lands inside this tap's user activation;
      // if it does not, deliverFile's fallback panel covers it.
      const generation = backupGenerationRef.current;
      setBackupPhase("packing");
      let verified = false;
      try {
        const cards = await fetchAllCards();
        if (generation !== backupGenerationRef.current) return;
        verified =
          backupSignature(cards, exportPhotoMode) === pkg.signature &&
          pkg.photoMode === exportPhotoMode;
      } catch {
        if (generation !== backupGenerationRef.current) return;
        // Could not verify: keep the package ready for another
        // tap rather than share it unchecked.
        setBackupPhase("ready");
        setNotice("核對備份失敗，請確認網路後再點一次「分享備份」。", NOTICE_ERROR_MS);
        return;
      }
      if (verified) {
        // 分卷逐卷交付：每點一次只交付一卷（分享面板一次一個
        // 檔案；桌機連續自動下載也可能被瀏覽器擋下）。只有
        // 分享面板已開啟或下載已開始才推進卷號；取消分享或
        // 改走下方檔案面板時停在同一卷，不會缺卷還以為完成。
        const volumeIndex = Math.min(
          backupVolumeIndex,
          pkg.volumes.length - 1,
        );
        const volume = pkg.volumes[volumeIndex] as { blob: Blob };
        setBackupPhase("delivering");
        let outcome: DeliverOutcome = "panel";
        try {
          outcome = await deliverFile(
            backupFilename(pkg.photoMode, volumeIndex + 1, pkg.volumes.length),
            volume.blob,
            pkg.prefix,
          );
        } catch {
          outcome = "panel";
        }
        if (outcome === "cancelled" || outcome === "panel") {
          setBackupVolumeIndex(volumeIndex);
          setBackupPhase("ready");
          if (outcome === "cancelled") {
            setNotice(
              pkg.volumes.length > 1
                ? `已取消分享，第 ${volumeIndex + 1} 卷尚未交付（共 ${pkg.volumes.length} 卷），請再點一次交付這一卷。`
                : "已取消分享，備份尚未交付，請再點一次。",
              NOTICE_LONG_MS,
            );
          }
          return;
        }
        if (volumeIndex + 1 < pkg.volumes.length) {
          const action = outcome === "shared" ? "分享" : "下載";
          setBackupVolumeIndex(volumeIndex + 1);
          setBackupPhase("ready");
          setNotice(
            `第 ${volumeIndex + 1} 卷已${outcome === "shared" ? "開啟分享" : "開始下載"}，請再點「${action}備份」${action}第 ${volumeIndex + 2} 卷（共 ${pkg.volumes.length} 卷）。`,
            NOTICE_LONG_MS,
          );
        } else {
          backupCacheRef.current = null;
          setBackupVolumeIndex(0);
          setBackupPhase("idle");
        }
        return;
      }
      backupCacheRef.current = null;
      setNotice("名片資料剛有變動，正在重新打包備份…", NOTICE_LONG_MS);
      // Fall through to the pack flow below (phase already
      // "packing"); it re-packs and lands back on ready.
    }
    backupCacheRef.current = null;
    setBackupPhase("packing");
    try {
      let result = await prepareBackup();
      // A pack aborted by a data change while the user is back in
      // settings (left, edited, returned, tapped 匯出 again while
      // the old pack was still in flight) re-packs from fresh
      // data — at most three attempts, so continuously changing
      // data cannot loop the pack forever.
      let attempts = 1;
      while (
        result.kind === "aborted" &&
        viewRef.current === "settings" &&
        attempts < 3
      ) {
        attempts++;
        result = await prepareBackup();
      }
      if (result.kind === "aborted") {
        // Left settings mid-pack, or data kept changing through
        // every retry; either way the button returns to「匯出」.
        setBackupPhase("idle");
        if (viewRef.current === "settings") {
          setNotice("名片資料剛有變動，備份未完成，請再按一次匯出。", NOTICE_ERROR_MS);
        }
        return;
      }
      if (result.kind === "empty") {
        setBackupPhase("idle");
        setNotice("還沒有名片可匯出，先掃描或新增一張吧。");
        return;
      }
      if (result.kind === "error") {
        setBackupPhase("idle");
        setNotice("匯出失敗，請稍後再試一次。", NOTICE_ERROR_MS);
        return;
      }
      const shareBackup = willShareFile(
        "名片快手備份.zip",
        "application/zip",
      );
      if (shareBackup || result.pkg.volumes.length > 1) {
        // Mobile sharing needs its own tap; multi-volume desktop
        // downloads also go one volume per click, because a loop
        // of automatic downloads can be blocked after the first
        // file while the UI would imply every volume arrived.
        setBackupVolumeIndex(0);
        setBackupPhase("ready");
        setNotice(
          shareBackup
            ? `${result.pkg.prefix}打包完成，請點「分享備份」${result.pkg.volumes.length > 1 ? `（共 ${result.pkg.volumes.length} 卷，逐卷分享）` : ""}。`
            : `${result.pkg.prefix}打包完成，共 ${result.pkg.volumes.length} 卷，請逐卷點「下載備份」下載。`,
          NOTICE_LONG_MS,
        );
        return;
      }
      // Desktop single volume: download now in the same tap.
      setBackupPhase("delivering");
      let outcome: DeliverOutcome = "panel";
      try {
        const volume = result.pkg.volumes[0] as { blob: Blob };
        outcome = await deliverFile(
          backupFilename(result.pkg.photoMode, 1, 1),
          volume.blob,
          result.pkg.prefix,
        );
      } catch {
        outcome = "panel";
      }
      if (outcome === "cancelled" || outcome === "panel") {
        setBackupVolumeIndex(0);
        setBackupPhase("ready");
        return;
      }
      backupCacheRef.current = null;
      setBackupVolumeIndex(0);
      setBackupPhase("idle");
    } catch {
      backupCacheRef.current = null;
      setBackupPhase("idle");
      setNotice("匯出失敗，請稍後再試一次。", NOTICE_ERROR_MS);
    }
  }

  // Download/share one stored monthly backup. First tap fetches
  // the zip from blob storage; mobile then holds it behind a
  //「分享備份」second tap (share inside its own activation, like
  // 匯出), desktop downloads as soon as the fetch lands.
  async function handleMonthlyBackupDownload(backup: {
    id: number;
    fileName: string;
    sizeBytes: number;
  }) {
    if (monthlyFetchingId !== null || monthlyDeliveringRef.current) return;
    if (monthlyHeld?.id === backup.id) {
      const held = monthlyHeld;
      monthlyDeliveringRef.current = true;
      setMonthlyDeliveringId(held.id);
      try {
        const outcome = await deliverFile(held.fileName, held.blob);
        // Cancelled / fallback panel: keep the fetched zip held so
        // the same button can retry without downloading it again.
        if (outcome === "shared" || outcome === "download-started") {
          setMonthlyHeld((prev) => (prev?.id === held.id ? null : prev));
        } else if (outcome === "cancelled") {
          setNotice("已取消分享，月備份尚未交付，可再點「分享備份」重試。", NOTICE_LONG_MS);
        }
      } finally {
        monthlyDeliveringRef.current = false;
        setMonthlyDeliveringId(null);
      }
      return;
    }
    setMonthlyFetchingId(backup.id);
    try {
      // The stored zip is tens of MB; fetching its blob URL from
      // the page fails at that size (verified 2026-12-26), so the
      // file is read back in 4 MB slices through an action and
      // assembled here. The assembled size must match the record
      // before anything is shared/downloaded.
      const parts: Uint8Array[] = [];
      let offset = 0;
      let totalBytes = backup.sizeBytes;
      // Pin the snapshot (2026-12-27 code review P1): every
      // chunk after the first must come from the same stored
      // zip, and the assembled file must match its recorded
      // SHA-256 (backups predating the hash verify by pin+size).
      let pinnedBlobKey: string | null = null;
      let expectedSha256 = "";
      while (offset < totalBytes) {
        const chunk = await api.downloadMonthlyBackupChunk({
          id: backup.id,
          offset,
          length: 4_000_000,
          expectedBlobKey: pinnedBlobKey,
        });
        if (pinnedBlobKey === null) {
          pinnedBlobKey = chunk.blobKey;
          expectedSha256 = chunk.sha256;
        } else if (chunk.blobKey !== pinnedBlobKey) {
          throw new Error("備份已被取代，請重新下載");
        }
        totalBytes = chunk.totalBytes;
        const bytes = base64ToUint8Array(chunk.dataBase64);
        if (bytes.length === 0) break;
        parts.push(bytes);
        offset += bytes.length;
      }
      if (offset !== totalBytes) {
        throw new Error("檔案不完整");
      }
      if (expectedSha256 && typeof crypto !== "undefined" && crypto.subtle) {
        const assembled = new Uint8Array(totalBytes);
        let at = 0;
        for (const part of parts) {
          assembled.set(part, at);
          at += part.length;
        }
        const digest = [
          ...new Uint8Array(
            await crypto.subtle.digest("SHA-256", assembled.buffer as ArrayBuffer),
          ),
        ]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
        if (digest !== expectedSha256) {
          throw new Error("檔案校驗失敗（SHA-256 不符），請重新下載");
        }
      }
      const zipBlob = new Blob(parts as BlobPart[], {
        type: "application/zip",
      });
      if (willShareFile(backup.fileName, "application/zip")) {
        setMonthlyHeld({ id: backup.id, fileName: backup.fileName, blob: zipBlob });
        setNotice("月備份已準備好，請點「分享備份」。", NOTICE_LONG_MS);
        return;
      }
      await deliverFile(backup.fileName, zipBlob);
    } catch (error) {
      const detail =
        error instanceof Error && error.message ? `（${error.message}）` : "";
      setNotice(`下載月備份失敗${detail}，請確認網路後再試一次。`, NOTICE_ERROR_MS);
    } finally {
      setMonthlyFetchingId(null);
    }
  }

  async function handleImportFile(file: File) {
    if (importBusy) return;
    importCancelRef.current = false;
    setImportStopping(false);
    setImportPreparing(true);
    try {
      // v4 backups are zip files (detect by magic bytes, not the
      // filename — a renamed backup still imports); older backups
      // are plain JSON; a .vcf (this app's export or iPhone
      // Contacts) is recognised by its BEGIN:VCARD content, so the
      // 客服專線 X-ABLabel round-trips back to the service type.
      const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      const isZip =
        magic[0] === 0x50 && magic[1] === 0x4b &&
        magic[2] === 0x03 && magic[3] === 0x04;
      if (isZip) {
        await importZipBackupStreaming(file);
      } else {
        // 檔案大小上限（2026-12-28 剩餘 P2）：整檔讀入前先
        // 以副檔名／型別（無則嗅探開頭）判定 JSON 或 .vcf
        // 並檢查大小，超大檔案不進記憶體。
        const lowerName = file.name.toLowerCase();
        let kind: "json" | "vcf" | null =
          lowerName.endsWith(".vcf") ||
          lowerName.endsWith(".vcard") ||
          file.type.includes("vcard")
            ? "vcf"
            : lowerName.endsWith(".json") || file.type.includes("json")
              ? "json"
              : null;
        if (kind === null) {
          const head = await file.slice(0, 65536).text();
          kind = /BEGIN:VCARD/i.test(head) ? "vcf" : "json";
        }
        assertImportTextFileSize(file.size, kind);
        // JSON 串流解析（2027-01-02）：逐塊讀、逐張正規化，
        // 不整檔 text()+JSON.parse 同時持有原文與解析樹；
        // 無 file.stream 的環境退回整檔解析。
        const normalized =
          kind === "vcf"
            ? parseVCardImport(
                decodeVCardBytes(new Uint8Array(await file.arrayBuffer())),
              )
            : await parseBackupJsonStreaming(file);
        await importParsedCards(normalized);
      }
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "匯入失敗，請確認檔案後再試一次。",
        NOTICE_ERROR_MS,
      );
    } finally {
      setImportPreparing(false);
      setImportProgress(null);
    }
  }

  async function parseBackupJsonStreaming(
    file: File,
  ): Promise<NormalizedImport[]> {
    if (typeof file.stream !== "function") {
      try {
        return normalizeImport(JSON.parse(await file.text()));
      } catch (error) {
        if (error instanceof Error && error.message.includes("名片")) {
          throw error;
        }
        throw new Error("檔案格式不正確，請選擇先前匯出的備份或 .vcf 檔案。");
      }
    }
    const parser = new BackupJsonStreamParser();
    const reader = file.stream().getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
      }
      parser.feed(decoder.decode());
      return parser.finish();
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  // Zip path: index + data.json up front (every photo reference
  // validated before the first batch). Text payloads normalise
  // from the data.json entries alone — no photo entry is read
  // until the photo phase, and then only for cards the server
  // still owes, one byte-budgeted batch at a time.
  async function importZipBackupStreaming(file: File) {
    const stream = await openZipBackup(file, MAX_IMPORT_CARDS);
    const textCards: NormalizedImport[] = [];
    const expects: PhotoExpect[] = [];
    const droppedIssues: { kind: "display" | "original"; reason: string }[][] =
      [];
    // zip 條目內嵌的 inline 照片（data.json 直接帶 base64、
    // 無 images/ 檔案）：期望值已計入，照片階段必須真的
    // 送出，否則伺服器永遠 pending（2026-12-28 code review
    // P1）。只保留沒有對應 zip 照片檔案的 inline bytes，
    // 一般備份（照片都在 images/）不佔記憶體。
    const inlinePhotos = new Map<
      number,
      {
        imageBase64: string | null;
        originalImageBase64: string | null;
        thumbImageBase64: string | null;
      }
    >();
    stream.cards.forEach((entry, index) => {
      const photos = stream.photos[index];
      const normalized = normalizeImportCard(entry);
      expects.push(
        photoExpectOf(normalized, {
          display: Boolean(photos?.display),
          original: Boolean(photos?.original),
          // An oversized thumbnail entry is not expected: it
          // is a derived cache the server regenerates from
          // the display photo on import, so skipping it loses
          // nothing and must not leave the card owing a photo
          // (2027-01-03 evaluation).
          thumbnail: Boolean(
            photos?.thumbnail &&
              !isOversizedZipPhoto(photos.thumbnail.size, true),
          ),
        }),
      );
      droppedIssues.push(normalized.photoIssues);
      const inline = {
        imageBase64: photos?.display ? null : normalized.imageBase64,
        originalImageBase64: photos?.original
          ? null
          : normalized.originalImageBase64,
        thumbImageBase64: photos?.thumbnail
          ? null
          : normalized.thumbImageBase64,
      };
      if (
        inline.imageBase64 ||
        inline.originalImageBase64 ||
        inline.thumbImageBase64
      ) {
        inlinePhotos.set(index, inline);
      }
      // Drop any inline photo bytes from the held copy; the
      // photo phase re-reads zip entries, or the retained
      // inline bytes above when there is no zip entry.
      textCards.push({
        ...normalized,
        imageBase64: null,
        originalImageBase64: null,
        thumbImageBase64: null,
      });
    });
    await runDeferredImport({
      total: stream.cards.length,
      expectAt: (index) =>
        expects[index] ?? { display: false, original: false, thumbnail: false },
      textPayloadAt: (index) =>
        textPhasePayload(
          textCards[index] as NormalizedImport,
          expects[index] as PhotoExpect,
        ),
      textEstimateAt: (index) =>
        jsonByteLength(stream.cards[index]),
      photoEstimateAt: (index) => {
        const photos = stream.photos[index];
        const inline = inlinePhotos.get(index);
        const inlineBytes =
          (inline?.imageBase64?.length ?? 0) +
          (inline?.originalImageBase64?.length ?? 0) +
          (inline?.thumbImageBase64?.length ?? 0);
        return inlineBytes + estimateZipCardBytes({
          fieldsBytes: jsonByteLength(stream.cards[index]),
          originalBytes: photos?.original?.size ?? null,
          displayBytes: photos?.display?.size ?? null,
          thumbnailBytes: photos?.thumbnail?.size ?? null,
          // No display file: prepareImportImages fills the display
          // from the original (rebuilt crop or the original
          // itself), so the original travels twice.
          rebuildsDisplay: !photos?.display && Boolean(photos?.original),
        });
      },
      loadPhotoCardAt: async (index) => {
        const entry = stream.cards[index];
        const photos = stream.photos[index];
        const record =
          entry && typeof entry === "object" && !Array.isArray(entry)
            ? { ...(entry as Record<string, unknown>) }
            : {};
        // Oversized entries are reported from their declared
        // size and never loaded whole just to be discarded.
        const oversizedIssues: {
          kind: "display" | "original";
          reason: string;
        }[] = [];
        if (photos?.original) {
          if (isOversizedZipPhoto(photos.original.size)) {
            oversizedIssues.push({
              kind: "original",
              reason: "原圖過大未匯入",
            });
          } else {
            record.originalImage = {
              mimeType: photos.original.mimeType,
              dataBase64: await stream.readPhotoBase64(photos.original),
            };
          }
        }
        if (photos?.display) {
          if (isOversizedZipPhoto(photos.display.size)) {
            oversizedIssues.push({
              kind: "display",
              reason: "顯示照片過大未匯入",
            });
          } else {
            record.image = {
              mimeType: photos.display.mimeType,
              dataBase64: await stream.readPhotoBase64(photos.display),
            };
          }
        }
        // Oversized thumbnail: skipped without a photo issue
        // — derived cache, regenerated server-side from the
        // display photo (see expect computation above).
        if (photos?.thumbnail && !isOversizedZipPhoto(photos.thumbnail.size, true)) {
          record.thumbnailImage = {
            mimeType: photos.thumbnail.mimeType,
            dataBase64: await stream.readPhotoBase64(photos.thumbnail),
          };
        }
        const normalized = normalizeImportCard(record);
        if (oversizedIssues.length > 0) {
          normalized.photoIssues = [
            ...normalized.photoIssues,
            ...oversizedIssues.filter(
              (issue) =>
                issue.kind === "original" || !normalized.originalImageBase64,
            ),
          ];
        }
        const inline = inlinePhotos.get(index);
        return {
          ...normalized,
          imageBase64: normalized.imageBase64 ?? inline?.imageBase64 ?? null,
          originalImageBase64:
            normalized.originalImageBase64 ??
            inline?.originalImageBase64 ??
            null,
          thumbImageBase64:
            normalized.thumbImageBase64 ?? inline?.thumbImageBase64 ?? null,
          photoExpect: expects[index] ?? null,
        };
      },
      droppedPhotoIssuesAt: (index) => droppedIssues[index] ?? [],
      truncatedFieldsAt: (index) => textCards[index]?.truncatedFields ?? [],
    });
  }

  // JSON / .vcf path: already parsed whole (photos inline), but
  // the same two phases — text first, then only the owed cards'
  // photos in byte-budgeted batches, releasing each card's held
  // photo bytes once it is no longer needed.
  async function importParsedCards(normalized: NormalizedImport[]) {
    const held: (NormalizedImport | null)[] = normalized;
    const expects = normalized.map((card) => photoExpectOf(card));
    await runDeferredImport({
      total: normalized.length,
      expectAt: (index) =>
        expects[index] ?? { display: false, original: false, thumbnail: false },
      textPayloadAt: (index) =>
        textPhasePayload(
          held[index] as NormalizedImport,
          expects[index] as PhotoExpect,
        ),
      textEstimateAt: (index) => {
        const card = held[index];
        return card
          ? jsonByteLength(card.fields) +
              jsonByteLength(card.backgroundSources) +
              512
          : 0;
      },
      photoEstimateAt: (index) => {
        const card = held[index];
        return card ? estimateNormalizedCardBytes(card) : 0;
      },
      loadPhotoCardAt: async (index) => ({
        ...(held[index] as NormalizedImport),
        photoExpect: expects[index] ?? null,
      }),
      droppedPhotoIssuesAt: (index) => held[index]?.photoIssues ?? [],
      truncatedFieldsAt: (index) => held[index]?.truncatedFields ?? [],
      releaseAt: (index) => {
        held[index] = null;
      },
    });
  }

  // Settings choices apply immediately and are remembered in
  // localStorage (same keys as the former header cycle buttons).
  // No toast: the selected row and the repaint/zoom itself show the
  // change, and a toast would cover the header.
  function chooseFontScale(next: number) {
    setFontScale(next);
    try {
      localStorage.setItem("bce-font-scale", String(next));
    } catch { /* ignore */ }
  }

  function chooseGroupMode(next: GroupMode) {
    setGroupMode(next);
    setActiveIndex("");
    try {
      localStorage.setItem("bce-group-mode", next);
    } catch { /* ignore */ }
  }

  function chooseThemeMode(next: ThemeMode) {
    setThemeMode(next);
    applyThemeMode(next);
    try {
      localStorage.setItem("bce-theme", next);
    } catch { /* ignore */ }
  }

  // Export photo mode is the one settings choice not remembered:
  // 含原圖 is the default on every fresh opening. Switching drops
  // a packed/ready package so the next 匯出 tap re-packs the
  // newly chosen way.
  function chooseExportPhotoMode(next: ExportPhotoMode) {
    if (next === exportPhotoMode) return;
    setExportPhotoMode(next);
    invalidateBackup();
  }

  const displayName = fullName(fields) || englishName(fields) || fields.company;
  const cardsData = cardsQuery.data ?? firstPage ?? undefined;
  const loadingRest =
    !cardsQuery.data && !!cardsData?.hasMore && !cardsQuery.error;
  const restLoadFailed =
    !cardsQuery.data && !!cardsData?.hasMore && !!cardsQuery.error;
  const total = cardsData?.total ?? 0;
  const categories = cardsData?.categories ?? [];
  // 篩選列順序：全部、常用、新增、其餘標籤（2027-01-02
  // 使用者「分類標籤，全部、常用、新增...」；拆法見
  // splitFilterTags）。「常用」與其餘標籤共用同一顆 chip
  // 渲染，點選行為（單選切換、離開「新增」）完全一致。
  const { favoriteTag, otherTags: otherCategories } =
    splitFilterTags(categories);
  const renderCategoryChip = (cat: string) => (
    <button
      key={cat}
      type="button"
      aria-pressed={categoryFilter === cat}
      onClick={(e) => {
        setRecentSelected(false);
        setCategoryFilter(categoryFilter === cat ? "" : cat);
        scrollChipIntoRow(e.currentTarget);
      }}
      className={`${chipClass(categoryFilter === cat)} shrink-0 whitespace-nowrap`}
    >
      {cat}
    </button>
  );
  // List grouped by surname stroke count or by company (user's
  // remembered choice); search/category filtering happens
  // locally against the loaded index (2027-01-02 本機索引，
  // searchIndex.ts), so only groups with results appear here
  // either way, and typing filters instantly with no refetch.
  // 清單衍生資料 memo（2026-12-28 code review P1：數百張已
  // 全量重算、1,000+ 為主要瓶頸）：分組／排序／索引只在
  // 名片資料、搜尋／標籤條件或分群方式改變時重算，不隨
  // 每次 render（toast、佇列進度）全量重跑。不做虛擬化：
  // 筆劃索引跳轉與捲動高亮依賴全部列存在 DOM，改以列的
  // content-visibility（theme.css .card-row）跳過畫面外
  // 列的版面／繪製。
  const allSummaryCards = cardsData?.cards;
  const summaryCards = useMemo(
    () =>
      allSummaryCards
        ? filterCardsBySearchAndTag(allSummaryCards, search, categoryFilter)
        : undefined,
    [allSummaryCards, search, categoryFilter],
  );
  const cardGroups = useMemo(
    () =>
      groupMode === "company"
        ? groupCardsByCompany(summaryCards ?? [])
        : groupCardsBySurnameStroke(summaryCards ?? []),
    [summaryCards, groupMode],
  );
  const cardGroupKeys = cardGroups
    .map((g) => `${g.key}:${g.indexKey}`)
    .join(",");
  // Right-side stroke index entries, one per indexKey present in
  // the (possibly filtered) groups: stroke mode = one per group;
  // company mode = one per first-character stroke bucket, jumping
  // to that bucket's first company group. Filtering therefore
  // shrinks the index to strokes that still have results.
  const indexEntries = useMemo(() => {
    const entries: {
      indexKey: string;
      indexLabel: string;
      indexName: string;
      targetKey: string;
      count: number;
    }[] = [];
    for (const group of cardGroups) {
      const entry = entries.find((e) => e.indexKey === group.indexKey);
      if (entry) entry.count += group.cards.length;
      else {
        entries.push({
          indexKey: group.indexKey,
          indexLabel: group.indexLabel,
          indexName: group.indexName,
          targetKey: group.key,
          count: group.cards.length,
        });
      }
    }
    return entries;
  }, [cardGroups]);
  // 「最近新增」選項（2026-12-31 使用者「把『最近新增』也
  // 移到捲動的選項之一，而且，不再限 10 個」）：原列表頂部
  // 手風琴區（最新 10 張）移除，改為標籤捲動列的選項之一
  // （順序全部、常用、新增、其餘標籤，2027-01-02
  // 使用者要求）；選取時整份列表就是全部名片依建立時間新到舊
  // （不再截斷），不再與下方分組重複顯示。與標籤單選互斥
  // （選取時 categoryFilter 為空），搜尋仍疊加其上——
  // summaryCards 已是搜尋篩選後的結果，此處只重排順序。
  const recentAllCards = useMemo(
    () =>
      [...(summaryCards ?? [])].sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id,
      ),
    [summaryCards],
  );
  // 最近新增與分組共用同一套區段／列樣式；選取最近新增時
  // 只有一個區段，右側筆劃索引不適用（見 showStrokeIndex）。
  const listSections: CardGroup[] = useMemo(
    () =>
      recentSelected
        ? [
            {
              key: "recent",
              // 區段標題與篩選 chip 同名（2027-01-02 使用者
              // 「『最近新增』改成『新增』」）。
              label: "新增",
              indexKey: "",
              indexLabel: "",
              indexName: "",
              cards: recentAllCards,
            },
          ]
        : cardGroups,
    [recentSelected, recentAllCards, cardGroups],
  );
  // 筆劃索引只在分群列表出現：最近新增是時間順序，沒有
  // 筆劃區段可跳，索引與右側溝槽一併收起。
  const showStrokeIndex = !recentSelected && indexEntries.length > 1;
  // 標籤列箭頭校正（見 tagArrows）：列表掛載、標籤清單／
  // 筆劃索引溝槽／字級改變時重算，並觀察列與各標籤尺寸，
  // 視窗縮放或字型載入改變可捲範圍時同步顯示／隱藏。
  useEffect(() => {
    const row = tagRowRef.current;
    if (!row) return;
    updateTagArrows();
    const observer = new ResizeObserver(() => updateTagArrows());
    observer.observe(row);
    for (const child of Array.from(row.children)) observer.observe(child);
    return () => observer.disconnect();
    // updateTagArrows 只讀 ref 與 setState，閉包恆有效。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, categories, showStrokeIndex, fontScale]);
  // 詳情頁左右滑動換名片：左滑下一張、右滑上一張（快照，
  // 見 detailOrder.ts）——最近新增點入依新到舊翻看（與列表
  // 所見一致，搜尋中則為搜尋結果的新到舊）；分群／篩選
  // 列表點入依該列表順序。無快照（還原進詳情）時依來源推導。
  const listOrderIds = useMemo(
    () => cardGroups.flatMap((g) => g.cards.map((c) => c.id)),
    [cardGroups],
  );
  const recentAllOrderIds = useMemo(
    () => recentAllCards.map((c) => c.id),
    [recentAllCards],
  );
  recentOrderIdsRef.current = recentAllOrderIds;
  const detailOrderIds = resolveDetailOrderIds({
    source: detailOrderSource,
    cardId,
    snapshotIds: detailOrderSnapshot,
    recentAllIds: recentAllOrderIds,
    listIds: listOrderIds,
  });
  const detailIndex = cardId === null ? -1 : detailOrderIds.indexOf(cardId);
  const detailOrderKey = detailOrderIds.join(",");

  // 滑動位移直接寫 DOM style，不經 state，避免拖曳中整頁重繪；
  // React 的 style prop 不含 transform/opacity，重繪不會覆寫。
  function setSwipeTransform(px: number, opacity: number, animate: boolean) {
    const el = detailSwipeRef.current;
    if (!el) return;
    el.style.transition = animate
      ? "transform 260ms cubic-bezier(0.22, 0.61, 0.36, 1), opacity 260ms ease"
      : "none";
    el.style.transform = px === 0 ? "" : `translateX(${px}px)`;
    el.style.opacity = opacity === 1 ? "" : String(opacity);
  }

  // dir 1 = 下一張（左滑），-1 = 上一張（右滑）。到第一／最後一張
  // 不循環，回傳 false 讓手勢回彈。儲存／查詢／草擬／辨識／照片
  // 校正進行中不切換，避免非同步結果套到另一張名片上（結果本身
  // 也已綁定啟動時的 card session，切換後會被丟棄；這裡先擋下
  // 切換，讓使用者等它完成而不是白等一場被丟棄的辨識）。
  // Unsaved detail-tab edits （背景摘要／追蹤信主旨內文／未草擬的
  // 寫信目的）: leaving the detail view must not silently discard
  // them. A cleared purpose is not an edit worth protecting.
  // Edit-view unsaved changes vs the beginEdit snapshot
  // (beforeunload residual: only manual drafts and detail
  // edits were protected, an edited existing card was not).
  // Confirm mode has no snapshot — its recognised fields are
  // unsaved work by definition when non-blank.
  function hasUnsavedEditChanges(): boolean {
    const snapshot = editSnapshotRef.current;
    if (!snapshot || snapshot.cardId !== cardId) {
      return hasUnsavedDraft(
        fields,
        previewUrl !== null || pendingImage !== null,
      );
    }
    // Field-wise compare instead of stringifying the whole
    // form (incl. long notes/background) on every render
    // (2027-01-02 second residual review).
    const scalarKeys = Object.keys(fields).filter(
      (key) => !Array.isArray(fields[key as keyof FormFields]),
    ) as (keyof FormFields)[];
    const scalarsDiffer = scalarKeys.some(
      (key) => fields[key] !== snapshot.fields[key],
    );
    const arraysDiffer = (["phones", "faxes", "emails", "urls"] as const).some(
      (key) =>
        JSON.stringify(fields[key]) !== JSON.stringify(snapshot.fields[key]),
    );
    return (
      scalarsDiffer ||
      arraysDiffer ||
      previewUrl !== snapshot.previewUrl ||
      pendingImage !== snapshot.pendingImage ||
      photoRemoved !== snapshot.photoRemoved
    );
  }

  function hasUnsavedDetailEdits(): boolean {
    const baseline = detailBaselineRef.current;
    if (!baseline || baseline.cardId !== cardId) return false;
    return (
      fields.background !== baseline.background ||
      fields.emailSubject !== baseline.emailSubject ||
      fields.emailBody !== baseline.emailBody ||
      (purpose.trim() !== "" && purpose !== baseline.purpose)
    );
  }

  // Guard every exit from the detail view (back, swipe/keyboard
  // card switch): with unsaved
  // edits, hold the navigation and ask; confirming reverts the
  // edits to the baseline first, then runs it. Outside the detail
  // view (or with nothing unsaved) the action runs immediately.
  function guardLeaveDetail(action: () => void): boolean {
    const unsaved = view === "detail" && hasUnsavedDetailEdits();
    logNav(
      "guard-leave",
      `result=${unsaved ? "held" : "run"} unsaved=${unsaved} ${navSnap()}`,
    );
    if (!unsaved) {
      action();
      return true;
    }
    pendingLeaveRef.current = action;
    setConfirmLeave(true);
    return false;
  }

  function confirmDiscardAndLeave() {
    logNav("guard-leave-confirm", navSnap());
    const action = pendingLeaveRef.current;
    pendingLeaveRef.current = null;
    setConfirmLeave(false);
    const baseline = detailBaselineRef.current;
    if (baseline && baseline.cardId === cardId) {
      setFields((prev) => ({
        ...prev,
        background: baseline.background,
        emailSubject: baseline.emailSubject,
        emailBody: baseline.emailBody,
      }));
      setPurpose(baseline.purpose);
    }
    action?.();
  }

  function cancelLeaveDetail() {
    logNav("guard-leave-cancel", navSnap());
    pendingLeaveRef.current = null;
    setConfirmLeave(false);
    // If the held navigation came from an external hash change,
    // the hash now points at the page the user chose not to go
    // to; rewrite it to the page still on screen.
    writeNavState(undefined, "leave-cancel");
  }

  function switchCard(
    dir: 1 | -1,
    fromGesture: boolean,
    force = false,
  ): boolean {
    const targetId = detailOrderIds[detailIndex + dir];
    logNav(
      "switch-card",
      `dir=${dir} gesture=${fromGesture} force=${force} ` +
        `target=${targetId ?? "-"} ${navSnap()}`,
    );
    if (switchingCardRef.current) {
      logNav("switch-card-blocked", `why=already-switching ${navSnap()}`);
      return false;
    }
    const busy = [
      save.isPending ? "save" : "",
      // Background research never blocks swiping away, this card's
      // included: it is tracked per card, completes against its
      // own card, and announces itself with a toast without moving
      // the page — trigger a query, swipe to the next card, query
      // that one too.
      draft.isPending ? "draft" : "",
      remove.isPending ? "remove" : "",
      recognize.isPending ? "recognize" : "",
      correcting ? "correcting" : "",
      rotating ? "rotating" : "",
      applyingCrop ? "applyingCrop" : "",
      restoringPhoto ? "restoringPhoto" : "",
    ]
      .filter(Boolean)
      .join(",");
    if (busy) {
      logNav("switch-card-blocked", `why=busy:${busy} ${navSnap()}`);
      return false;
    }
    if (targetId === undefined) {
      logNav("switch-card-blocked", `why=no-target ${navSnap()}`);
      return false;
    }
    if (!force && hasUnsavedDetailEdits()) {
      logNav("switch-card-blocked", `why=unsaved-held ${navSnap()}`);
      // Ask before discarding; confirming reverts the edits and
      // re-runs the switch with force (the fields state has not
      // re-rendered yet, so the dirty check would still trip).
      pendingLeaveRef.current = () => switchCard(dir, false, true);
      setConfirmLeave(true);
      return false;
    }
    // 先顯示快取、背景補齊（2027-01-02）：鄰近名片多半已
    // 預載完整快取、直接顯示完整版；只有摘要就先畫摘要版
    // 再背景補齊，滑動不再等網路。摘要與快取都沒有（還原
    // 進詳情、列表尚未載入）才退回下方等完整資料的舊路徑。
    const summary = cardsData?.cards.find((c) => c.id === targetId);
    const cached = cachedCard(targetId);
    if ((cached && (!summary || cached.version === summary.version)) || summary) {
      switchingCardRef.current = true;
      if (cached && (!summary || cached.version === summary.version)) {
        showCachedCard(cached, true);
      } else if (summary) {
        const previewSession = paintCardPreview(summary, true);
        hydrateCardPreview(targetId, previewSession, cached !== null);
      }
      const el = detailSwipeRef.current;
      if (el) {
        setSwipeTransform(dir * 72, 0.35, false);
        void el.offsetWidth;
      }
      setSwipeTransform(0, 1, true);
      switchingCardRef.current = false;
      return true;
    }
    switchingCardRef.current = true;
    const session = cardSessionRef.current;
    // 舊卡先滑出（手勢已拖出一段則續滑），新卡再從另一側滑入。
    setSwipeTransform(-dir * (fromGesture ? 160 : 56), 0.35, true);
    queryClient
      .fetchQuery(cardQueryOptions(targetId))
      .then(({ card }) => {
        if (
          session !== cardSessionRef.current ||
          viewRef.current !== "detail"
        ) {
          // Left the detail view while the neighbour loaded: stay
          // on the page the user chose.
          logNav(
            "switch-card-discarded",
            `target=${targetId} sessionMatch=${session === cardSessionRef.current} ${navSnap()}`,
          );
          setSwipeTransform(0, 1, true);
          return;
        }
        logNav("switch-card-loaded", `target=${targetId} ${navSnap()}`);
        loadCard(card, true);
        const el = detailSwipeRef.current;
        if (el) {
          setSwipeTransform(dir * 72, 0.35, false);
          void el.offsetWidth;
        }
        setSwipeTransform(0, 1, true);
      })
      .catch((error: unknown) => {
        logNav(
          "switch-card-error",
          `target=${targetId} err=${errName(error)} ${navSnap()}`,
        );
        setSwipeTransform(0, 1, true);
        if (session === cardSessionRef.current) {
          fail("載入這張名片失敗，請再試一次。")(error);
        }
      })
      .finally(() => {
        switchingCardRef.current = false;
      });
    return true;
  }
  const switchCardRef = useRef(switchCard);
  switchCardRef.current = switchCard;

  // 預載上一張／下一張的資料與照片，滑動切換不等待網路
  // （2026-12-28「請改善」鄰近預載照片：先前只預載資料，
  // 照片仍要等滑到才下載）。鄰近縮圖（小）立即低優先序
  // 預載，滑過去至少先有縮圖預覽；鄰近顯示圖等目前顯示圖
  // 載入完成（或失敗／無照片）後才低優先序預載，不與目前
  // 照片搶頻寬。fetchQuery 走同一份快取，滑動切換取到的
  // 網址與預載相同、直接命中瀏覽器快取。
  useEffect(() => {
    if (view !== "detail" || detailIndex < 0) return;
    const currentSettled =
      !previewUrl || detailDisplaySettled?.src === previewUrl;
    for (const neighborId of [
      detailOrderIds[detailIndex - 1],
      detailOrderIds[detailIndex + 1],
    ]) {
      if (neighborId === undefined) continue;
      void queryClient
        .fetchQuery(cardQueryOptions(neighborId))
        .then(({ card }) => {
          if (viewRef.current !== "detail") return;
          preloadPhotoUrl(card.thumbUrl, "low");
          if (currentSettled) preloadPhotoUrl(card.imageUrl, "low");
        })
        .catch(() => {
          // 預載失敗不擋路：滑到該名片時照常載入並報錯。
        });
    }
    // detailOrderIds 以 detailOrderKey 代表；cardQueryOptions 與
    // preloadPhotoUrl 為純函式／ref 操作，不需列入依賴。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, detailIndex, detailOrderKey, previewUrl, detailDisplaySettled]);

  // 桌機鍵盤 ←／→ 同樣換名片（輸入欄位中不攔截）。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (viewRef.current !== "detail") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable], [data-resize-handle]")) return;
      if (
        document.querySelector(
          '[aria-modal="true"], [role="dialog"][aria-label="檔案儲存"]',
        )
      ) {
        return;
      }
      if (e.key === "ArrowRight") switchCardRef.current(1, false);
      else if (e.key === "ArrowLeft") switchCardRef.current(-1, false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // iOS 上 touch-action: pan-y 不足以阻止系統把右滑接管成返回
  // 手勢／捲動（接管後只剩 pointercancel）。以 non-passive 的
  // touchmove 監聽在水平意圖成立（或已鎖定）時 preventDefault，
  // 讓手勢留在頁面內；垂直意圖不攔，捲動照常。React 的
  // onTouchMove 是 passive、無法 preventDefault，故直接掛 DOM。
  useEffect(() => {
    if (view !== "detail") return;
    const el = detailSwipeRef.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      const gesture = swipeGestureRef.current;
      if (!gesture) return;
      const touch = e.touches[0];
      if (!touch) return;
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (
        gesture.locked ||
        (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2)
      ) {
        e.preventDefault();
      }
    };
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onTouchMove);
  }, [view]);

  // 手勢判定：水平位移超過 12px 且明顯大於垂直（1.3 倍）才鎖定
  // 為換名片；垂直意圖先出現就放棄手勢，讓頁面正常捲動。放開時
  // 位移達 52px、或快速輕滑（30px 以上且速度夠）才切換，否則
  // 回彈。第一／最後一張往外拖只有阻尼位移，放開回彈不循環。
  // 輸入欄位起點不啟動（選字／游標操作優先）；滑鼠拖曳不啟動
  // （避免干擾桌機選字，桌機用鍵盤方向鍵）。
  //
  // 右滑上一張在 iOS 上特別容易失敗（2026-12-25 使用者「上一張
  // 好像不行？」左滑可以、右滑不行）：右滑會被系統邊緣返回手勢
  // 或捲動接管，瀏覽器改送 pointercancel 而非 pointerup，原本
  // 直接回彈丟棄手勢。對策三管齊下，左右對稱：鎖定後 capture
  // 指標讓後續事件都送達容器；touchmove 以 non-passive 監聽在
  // 水平意圖成立時 preventDefault，阻止系統接管；pointercancel
  // 時若位移已達門檻照樣切換，不因系統中斷而丟棄。左邊緣起滑
  // 仍可能被系統返回手勢先拿走，畫面中間起滑即可觸發。
  // 放開（pointerup）與被系統中斷（pointercancel）共用的收尾：
  // 位移達 52px、或快速輕滑（30px 以上且速度夠）就切換；被中斷
  // 時手勢是被系統截斷的，門檻降到 36px，右滑被返回手勢接管也
  // 能完成上一張。dx 以結束事件的位置為準（iOS 可能合併最後
  // 幾次 move），cancel 事件座標為 0 時退回最後記錄的位移。
  function finishSwipe(
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) {
    const gesture = swipeGestureRef.current;
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    swipeGestureRef.current = null;
    if (!gesture.locked) return;
    suppressClickUntilRef.current = Date.now() + 400;
    const dx =
      e.clientX !== 0 ? e.clientX - gesture.startX : gesture.dx;
    // 輕滑速度：與約 100ms 前的位置比較。
    const past =
      gesture.points.find((p) => e.timeStamp - p.t >= 60) ??
      gesture.points[0];
    const velocity =
      past && e.timeStamp > past.t
        ? (gesture.startX + dx - past.x) / (e.timeStamp - past.t)
        : 0;
    const committed = cancelled
      ? Math.abs(dx) >= 36
      : Math.abs(dx) >= 52 ||
        (Math.abs(dx) >= 30 &&
          Math.abs(velocity) >= 0.4 &&
          Math.sign(velocity) === Math.sign(dx));
    if (committed && switchCard(dx < 0 ? 1 : -1, true)) return;
    setSwipeTransform(0, 1, true);
  }

  const detailSwipeHandlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      if (switchingCardRef.current || swipeGestureRef.current) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable], [data-resize-handle]")) return;
      swipeGestureRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        dx: 0,
        locked: false,
        points: [{ x: e.clientX, t: e.timeStamp }],
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
      const gesture = swipeGestureRef.current;
      if (!gesture || gesture.pointerId !== e.pointerId) return;
      const dx = e.clientX - gesture.startX;
      const dy = e.clientY - gesture.startY;
      gesture.dx = dx;
      gesture.points.push({ x: e.clientX, t: e.timeStamp });
      if (gesture.points.length > 8) gesture.points.shift();
      if (!gesture.locked) {
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          gesture.locked = true;
          suppressClickUntilRef.current = Date.now() + 400;
          // 鎖定後把指標 capture 到容器，手指滑過其他元素或滑出
          // 容器範圍時 move/up 仍送達，不會半途遺失手勢。
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // 部分 webview 不支援 capture，維持原本的事件流即可。
          }
        } else if (Math.abs(dy) > 16 && Math.abs(dy) >= Math.abs(dx)) {
          swipeGestureRef.current = null;
          return;
        } else {
          return;
        }
      }
      const hasNeighbor =
        dx < 0
          ? detailOrderIds[detailIndex + 1] !== undefined
          : detailOrderIds[detailIndex - 1] !== undefined;
      const offset = hasNeighbor
        ? Math.sign(dx) * Math.min(Math.abs(dx), 240)
        : Math.sign(dx) * Math.min(Math.abs(dx) * 0.3, 64);
      setSwipeTransform(offset, 1, false);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      finishSwipe(e, false);
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => {
      // iOS 右滑常被系統返回手勢／捲動接管而送 pointercancel：
      // 位移已達門檻就照樣切換上一張，不直接回彈丟棄（見上方
      // 手勢判定註解）。垂直捲動接管時手勢未鎖定，不受影響。
      finishSwipe(e, true);
    },
    onClickCapture: (e: ReactMouseEvent<HTMLDivElement>) => {
      if (Date.now() < suppressClickUntilRef.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };

  // Highlight the right-side index entry for the group currently
  // scrolled into view (company groups highlight their shared
  // first-character stroke entry via data-index-key).
  useEffect(() => {
    // 最近新增列表沒有分群區段可觀察；切回分群時區段重新
    // 掛載，recentSelected 入 deps 讓 observer 重新綁定新節點。
    if (view !== "list" || !cardGroupKeys || recentSelected) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const indexKey = (entry.target as HTMLElement).dataset.indexKey;
            if (indexKey) setActiveIndex(indexKey);
          }
        }
      },
      { rootMargin: "-15% 0px -75% 0px" },
    );
    for (const pair of cardGroupKeys.split(",")) {
      const key = pair.split(":")[0];
      const el = key ? document.getElementById(`card-group-${key}`) : null;
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [view, cardGroupKeys, recentSelected]);

  // inputClass／labelClass／panelClass 定義在 CardForm.tsx，
  // 共用表單與詳情頁編輯區塊共用同一份。

  // Settings entry shared by most views' headers (詳情頁除外，
  // 2026-12-26 使用者要求移除該處齒輪；2026-12-25 使用者
  // 「新增一個類似功能設定的界面，把字型大小，日夜配色、資料備份都
  // 放進去」): one 48px gear button replaces the former day/night and
  // font-size cycle buttons, so the list header stays one compact row
  // (title + count + gear). `onPanel` renders it for the wallet
  // panel (list hero), whose colors flip with the theme.
  const renderSettingsButton = (onPanel: boolean) => (
    <button
      type="button"
      onClick={() => {
        logNav("nav-click", `target=settings ${navSnap()}`);
        // 設定是子頁：記住來源頁，< 返回該頁（手動新增／確認
        // 草稿保留）；詳情頁無齒輪，不會從詳情進入。
        if (view === "list" || view === "scan" || view === "edit") {
          setSettingsOrigin(view);
        }
        setView("settings");
        goTop();
      }}
      aria-label="設定"
      title="設定"
      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${
        onPanel
          ? "border border-[var(--panel-divider)] bg-[var(--panel-chip-bg)] text-[var(--panel-text)]"
          : "paper-card text-[var(--text)]"
      }`}
    >
      <Settings size={24} />
    </button>
  );

  const hiddenInputs = (
    <>
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="拍照辨識名片"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const photoOnly = addPhotoOnlyRef.current;
          addPhotoOnlyRef.current = false;
          // 掃描頁拍照加入連拍佇列（可馬上拍下一張）；表單
          // 加入照片維持辨識確認／只加照片的原流程。
          if (file && viewRef.current === "scan") enqueueScanFiles([file]);
          else if (file) void handleImageFile(file, !photoOnly);
          e.target.value = "";
        }}
      />
      <input
        ref={uploadRef}
        type="file"
        accept="image/*"
        multiple
        aria-label="上傳名片圖片"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          const photoOnly = addPhotoOnlyRef.current;
          addPhotoOnlyRef.current = false;
          // 掃描頁上傳可一次多張，全部加入連拍佇列；表單
          // 加入照片只取第一張，維持原流程。
          if (files.length && viewRef.current === "scan") {
            enqueueScanFiles(files);
          } else if (files[0]) {
            void handleImageFile(files[0], !photoOnly);
          }
          e.target.value = "";
        }}
      />
      <input
        ref={importRef}
        type="file"
        accept=".zip,.json,.vcf,.vcard,application/zip,application/json,text/vcard,text/x-vcard"
        aria-label="選擇備份或 .vcf 檔案匯入"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportFile(file);
          e.target.value = "";
        }}
      />
    </>
  );

  // 只建構目前 view（2026-12-28 code review P1：五個 view
  // 每 render 全建構，清單 1,000 列在詳情／設定頁也照建）。
  const listView = view !== "list" ? null : (
    <>
      {/* 標題面板的「名片快手 N 張」放大一級（2026-12-27
          使用者澄清「指『名片快手 N 張』的字型放大，其他
          不動」）：標題 text-xl→2xl、張數 text-sm→base；
          搜尋、索引、列表列等其他文字維持原樣。 */}
      {/* Compact one-line header (user 2026-12-25「上面佔了太多空間？」):
          title + small count + settings gear in a single row,
          no subtitle or big count block, so search and the list start
          right away. Extra bottom padding is only for the search card
          overlapping the wallet edge below.
          2026-12-27 使用者「title 可以下移一些，距縫線遠一些？
          調整時，請同時考量在手機上的呈現」：上內距 pt-3.5→pt-6
          （標題列下移 10px，離上方縫線遠些），下內距 pb-8→pb-6
          同步收回，面板總高只多 2px，手機上搜尋框與列表位置
          幾乎不變、不犧牲緊湊。
          2026-12-27 使用者再指「左側太接近縫線？」：左右內距
          px-4／sm:px-5 時標題距縫線僅約 5／9px（縫線 inset
          9px＋線寬 2.5px），改 px-6／sm:px-8，距縫線約
          13／21px，與上方距離相稱；右側齒輪同步內移保持對稱。
          手機 px-6 在 320px 窄螢幕仍容得下標題＋張數＋齒輪
          一列（內容寬約 240px），不換行。 */}
      <header className="wallet-panel mt-3 rounded-[24px] px-6 pb-6 pt-6 shadow-[0_2px_10px_rgba(35,32,22,0.08),0_10px_28px_rgba(35,32,22,0.06)] sm:px-8">
        <div className="relative z-10 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
            <h1 className="text-2xl font-black leading-none tracking-wide">名片快手</h1>
            <p className="whitespace-nowrap text-base text-[var(--panel-dim)]">
              <span className="tnum font-black text-[var(--panel-accent)]">{total}</span> 張
              {categories.length ? (
                <span className="hidden sm:inline"> · {categories.length} 種標籤</span>
              ) : null}
            </p>
          </div>
          {renderSettingsButton(true)}
        </div>
      </header>

      <section aria-label="搜尋名片" className="relative z-10 mx-2 -mt-5">
        <div className="relative">
          <Search size={22} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
          <input
            ref={searchInputRef}
            aria-label="搜尋名片"
            placeholder="搜尋姓名、公司、電話、Email…"
            {...FIELDS.listCardSummaries.query}
            className="paper-card w-full rounded-2xl py-4 pl-12 pr-14 text-base outline-none placeholder:text-[var(--placeholder)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              aria-label="清除搜尋文字"
              onClick={() => {
                setSearch("");
                searchInputRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[var(--dim)]"
            >
              <X size={20} />
            </button>
          )}
        </div>
        {/* 分群方式（依筆劃／依公司）改在設定界面切換
            （2026-12-25 使用者「依筆劃或依公司排序，移到設定
            頁面中切換」），列表頁不放切換控制。 */}
        {/* 標籤篩選橫向捲動一行（2026-12-31 使用者「太佔畫面
            了？」附截圖：產業標籤加入後 chips 折成六行，列表
            被推到畫面外）：不再 flex-wrap 折行，改 flex-nowrap
            ＋overflow-x-auto 一行橫捲，chips shrink-0 不壓縮。
            點選半露在邊緣的標籤時捲到完整可見（只捲標籤列、
            不動頁面，見 scrollChipIntoRow）。捲軸樣式見
            theme.css .tag-scroll-row。
            左右箭頭（2027-01-01 使用者「加上左右箭頭」，同日
            兩度附截圖指箭頭蓋住標籤；另指「沒有箭頭時，不能
            佔位。箭頭與邊界的間隔太大，佔了太多空間」）：
            箭頭是 flex 佈局裡捲動區外側的獨立欄位——該方向
            還有標籤時才渲染，隱藏的一側不預留、捲動區自動
            擴寬用滿到邊界。捲動區絕不帶水平負邊距（先前
            -m-1 把邊框盒伸進箭頭欄位相貼，半露標籤碎片
            看起來被箭頭蓋住），與箭頭之間留 flex gap-1.5
            （6px）：捲動中途被裁切的標籤邊緣停在距箭頭
            6px 處，零重疊；靜止時標籤再加捲動區 px-0.5
            內距，距箭頭 8px。垂直方向 -my-1／py-1 給 focus
            外框留 4px 不被捲動區裁掉，列高不變。箭頭
            32×44px 窄藥丸緊貼邊界，點擊捲動一頁
            （scrollTagRow，見 tagArrows）。手機不用箭頭
            （同日使用者「在手機上可以滑動，不用箭頭」）：
            僅滑鼠裝置渲染（tagArrowsEnabled），觸控裝置
            不渲染、不佔位，捲動區用滿寬度靠滑動。
            右側不再比照列表預留 pr-8／sm:pr-10 溝槽：
            筆劃索引藥丸寬 36px（按鈕 32px，2027-01-02 觸控目標補強；高度仍 flex 收縮容納多項目）、距主欄右緣 2px，本區段
            右緣距主欄 24px（主欄 px-4＋區段 mx-2），索引
            只侵入區段右側 8px，故 pr-3（12px）即留 4px
            間隔，標籤與右箭頭都不鑽到索引條底下；無索引
            時不留白，右箭頭與搜尋框右緣切齊。 */}
        {(categories.length > 0 || total > 0) && (
          <div className={showStrokeIndex ? "mt-4 pr-3" : "mt-4"}>
            <div className="flex items-center gap-1.5">
            {tagArrowsEnabled && tagArrows.left && (
              <button
                type="button"
                aria-label="標籤向左捲動"
                onClick={() => scrollTagRow(-1)}
                style={{ minHeight: 0 }}
                className="flex h-11 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] shadow-[0_2px_8px_rgba(35,32,22,0.16)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <ChevronLeft size={20} />
              </button>
            )}
            <div
              ref={tagRowRef}
              role="group"
              aria-label="篩選名片"
              onScroll={updateTagArrows}
              className="tag-scroll-row -my-1 flex min-w-0 flex-1 flex-nowrap gap-2 overflow-x-auto overscroll-x-contain px-0.5 py-1"
            >
              <button
                type="button"
                aria-pressed={categoryFilter === "" && !recentSelected}
                onClick={(e) => {
                  setCategoryFilter("");
                  setRecentSelected(false);
                  scrollChipIntoRow(e.currentTarget);
                }}
                className={`${chipClass(categoryFilter === "" && !recentSelected)} shrink-0 whitespace-nowrap`}
              >
                全部
              </button>
              {/* 順序：全部、常用、新增、其餘標籤
                  （2027-01-02 使用者「分類標籤，全部、常用、
                  新增...」，見 splitFilterTags；無「常用」
                  標籤時「新增」緊接「全部」）。「新增」
                  （原「最近新增」，2026-12-31 移入捲動列、
                  2027-01-02 改名）是捲動列的選項之一；與
                  標籤單選互斥，再點一次回到「全部」（比照
                  標籤的切換）。 */}
              {favoriteTag !== null && renderCategoryChip(favoriteTag)}
              <button
                type="button"
                aria-pressed={recentSelected}
                onClick={(e) => {
                  setCategoryFilter("");
                  setRecentSelected(!recentSelected);
                  scrollChipIntoRow(e.currentTarget);
                }}
                className={`${chipClass(recentSelected)} shrink-0 whitespace-nowrap`}
              >
                新增
              </button>
              {otherCategories.map((cat) => renderCategoryChip(cat))}
            </div>
            {tagArrowsEnabled && tagArrows.right && (
              <button
                type="button"
                aria-label="標籤向右捲動"
                onClick={() => scrollTagRow(1)}
                style={{ minHeight: 0 }}
                className="flex h-11 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] shadow-[0_2px_8px_rgba(35,32,22,0.16)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <ChevronRight size={20} />
              </button>
            )}
            </div>
          </div>
        )}
      </section>

      <section aria-label="名片清單" className="mt-5">
        {cardsQuery.isPending && !cardsData ? (
          <p className="flex items-center gap-2 py-10 text-base text-[var(--dim)]">
            <Loader2 size={20} className="animate-spin" /> 載入中…
          </p>
        ) : cardsQuery.error && !cardsData ? (
          <p className="py-10 text-base">載入失敗，請重新開啟這個空間再試。</p>
        ) : loadingRest && (summaryCards?.length ?? 0) === 0 ? (
          // 本機索引載入中：已載入部分暫無符合結果，其餘名片
          // 到齊後自動出現，不先誤報「找不到」。
          <p className="flex items-center gap-2 py-10 text-base text-[var(--dim)]" role="status">
            <Loader2 size={20} className="animate-spin" />
            載入其餘名片中（共 {cardsData?.filteredTotal ?? total} 張）…
          </p>
        ) : restLoadFailed && (summaryCards?.length ?? 0) === 0 ? (
          <p className="flex flex-wrap items-center gap-2 py-10 text-base text-[var(--danger)]" role="alert">
            其餘名片載入失敗，目前只顯示前 {cardsData?.cards.length} 張。
            <button
              type="button"
              className="font-bold underline"
              onClick={() => void cardsQuery.refetch()}
            >
              重試
            </button>
          </p>
        ) : !cardsData || (summaryCards?.length ?? 0) === 0 ? (
          <div className="rounded-[var(--radius)] border-2 border-dashed border-[var(--placeholder)] bg-[var(--surface)]/60 px-6 py-12 text-center">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-2xl bg-[var(--avatar-bg)] text-[var(--avatar-text)]">
              <ContactRound size={40} />
            </div>
            <p className="mt-4 text-xl font-black">
              {total === 0 ? "名片夾還是空的" : "找不到符合的名片"}
            </p>
            <p className="mx-auto mt-2 max-w-sm text-base text-[var(--dim)]">
              {total === 0
                ? "拍下名片，AI 辨識後確認儲存。"
                : "換個關鍵字或標籤試試。"}
            </p>
            {total === 0 && (
              <button type="button" className={`${primaryBtn} mt-6 px-8 py-3.5 text-lg`} onClick={startScan}>
                <Camera size={22} /> 掃描第一張名片
              </button>
            )}
          </div>
        ) : (
          <>
          {loadingRest && (
            <p className="flex items-center gap-2 pb-3 text-sm text-[var(--dim)]" role="status">
              <Loader2 size={16} className="animate-spin" />
              載入其餘名片中（共 {cardsData?.filteredTotal ?? total} 張）…
            </p>
          )}
          {restLoadFailed && (
            <p className="flex flex-wrap items-center gap-2 pb-3 text-sm text-[var(--danger)]" role="alert">
              其餘名片載入失敗，目前只顯示前 {cardsData?.cards.length} 張。
              <button
                type="button"
                className="font-bold underline"
                onClick={() => void cardsQuery.refetch()}
              >
                重試
              </button>
            </p>
          )}
          <div className={showStrokeIndex ? "pr-8 sm:pr-10" : ""}>
          {listSections.map((group) => (
            <section
              key={group.key}
              id={group.key === "recent" ? undefined : `card-group-${group.key}`}
              data-index-key={group.indexKey || undefined}
              aria-label={`${group.label}，${group.cards.length} 張`}
              className="scroll-mt-2 pb-3"
            >
              <h2 className="sticky top-0 z-10 flex items-baseline gap-2 bg-[var(--bg)]/95 py-2.5 backdrop-blur">
                <span className="min-w-0 break-words text-xl font-black tracking-wide [overflow-wrap:anywhere]">{group.label}</span>
                <span className="tnum shrink-0 whitespace-nowrap text-sm font-bold text-[var(--dim)]">{group.cards.length} 張</span>
                <span aria-hidden="true" className="min-w-4 flex-1 border-t border-[var(--border)]" />
              </h2>
              <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {group.cards.map((card) => {
              const name = fullName(card) || englishName(card) || card.company;
              const cardPhones = callablePhones(card.phones);
              return (
                <li key={card.id} className="card-row paper-card relative overflow-hidden rounded-[var(--radius)]">
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 w-1.5"
                    style={{ backgroundColor: parseTags(card.category)[0] ? categoryTabColor(parseTags(card.category)[0] ?? "") : "var(--cat-none)" }}
                  />
                  {/* Whole-card open target as an overlay, so the text
                      rows below can use the full card width instead of
                      being squeezed between thumbnail and call button
                      (at large font scales the zoomed layout narrows).
                      Content is pointer-events-none; the call link
                      re-enables its own taps above the overlay. */}
                  <button
                    type="button"
                    onClick={() =>
                      openCard(
                        card,
                        group.key === "recent" ? "recent" : "list",
                        snapshotDetailOrder(
                          group.key === "recent" ? "recent" : "list",
                          recentAllOrderIds,
                          listOrderIds,
                        ),
                      )
                    }
                    onPointerDown={() =>
                      void queryClient.prefetchQuery(cardQueryOptions(card.id))
                    }
                    aria-label={`開啟 ${name} 的名片`}
                    className="absolute inset-0 rounded-[var(--radius)] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                  />
                  <div className="pointer-events-none relative py-3.5 pl-5 pr-4">
                    <div className="flex items-center gap-3">
                      {card.thumbUrl || card.imageUrl ? (
                        // 192px 縮圖快取優先，缺縮圖或載入失敗
                        // 才 fallback 顯示圖（2026-12-26）；
                        // 載入時機與失敗重試見 CardThumb
                        // （2026-12-27 後段縮圖無法載入）。
                        <CardThumb
                          cardId={card.id}
                          photoVersion={card.version}
                          name={name}
                          thumbUrl={card.thumbUrl}
                          imageUrl={card.imageUrl}
                          onLoadError={refetchCardsForThumb}
                        />
                      ) : card.photoPending ? (
                        // 照片延後匯入待補（2026-12-28）：與無照片
                        // 的首字磚區別——首字淡化＋轉圈，照片補齊
                        // 後列表重抓即換成縮圖。
                        <span
                          aria-hidden="true"
                          title="照片補齊中"
                          className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--avatar-bg)] text-xl font-black text-[var(--avatar-text)]"
                        >
                          <span className="opacity-40">{name.slice(0, 1)}</span>
                          <Loader2
                            size={20}
                            className="absolute animate-spin text-[var(--accent)]"
                          />
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--avatar-bg)] text-xl font-black text-[var(--avatar-text)]"
                        >
                          {name.slice(0, 1)}
                        </span>
                      )}
                      {/* 只保留姓名＋正下方公司名稱（2026-12-25 使用者
                          「公司名稱移到名字下，其餘的小字移除」）：職稱、
                          電話、Email、分類文字都不在列表顯示，分類只留
                          左側色籤。姓名缺失時 name 已 fallback 為公司，
                          此時不再重複顯示公司。 */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          {/* 姓名同公司名稱單行省略（2026-12-27
                              使用者「姓名也要在一行內」，英文姓名
                              如 Hsiao-Ming Wang 原會折成兩行）：
                              truncate 需 min-w-0 才在 flex 內生效。 */}
                          <span
                            title={name}
                            className="min-w-0 truncate text-xl font-black leading-snug tracking-wide"
                          >
                            {name}
                          </span>
                        </div>
                        {/* 公司名稱單行省略（2026-12-25 使用者「公司名稱
                            用 css 調成一行」）：truncate = nowrap +
                            overflow hidden + ellipsis；父層 min-w-0
                            flex-1 使省略在窄寬／大字級正確生效，
                            不擠壓撥號鈕。 */}
                        {/* 依公司模式組標題已是公司全名，列內省略
                            重複的公司名稱（最近新增區保留）。 */}
                        {card.company && name !== card.company &&
                          !(groupMode === "company" && group.key !== "recent") && (
                          <p
                            title={card.company}
                            className="mt-0.5 truncate text-base leading-snug text-[var(--dim)]"
                          >
                            {card.company}
                          </p>
                        )}
                      </div>
                      {cardPhones.length > 0 &&
                        (!canCall ? (
                          <span
                            aria-hidden="true"
                            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)] opacity-45"
                          >
                            <Phone size={20} />
                          </span>
                        ) : needsPhonePicker(cardPhones) ? (
                          <button
                            type="button"
                            aria-haspopup="dialog"
                            aria-label={
                              cardPhones.length === 1
                                ? `選擇撥打或傳簡訊給 ${name}`
                                : `選擇 ${name} 的電話`
                            }
                            onClick={() =>
                              setCallPicker({ name, phones: cardPhones })
                            }
                            className="pointer-events-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                          >
                            <Phone size={20} />
                          </button>
                        ) : cardPhones[0] && telHref(cardPhones[0].value, cardPhones[0].ext) ? (
                          <a
                            href={telHref(cardPhones[0].value, cardPhones[0].ext)}
                            onClick={() => {
                              const phone = cardPhones[0];
                              if (!phone) return;
                              logNativeProtocolClick(
                                telHref(phone.value, phone.ext),
                                "list",
                              );
                            }}
                            aria-label={`撥打 ${name} 的電話${cardPhones[0].ext ? `，分機 ${cardPhones[0].ext}` : ""}`}
                            className="pointer-events-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                          >
                            <Phone size={20} />
                          </a>
                        ) : null)}
                    </div>
                  </div>
                </li>
              );
            })}
              </ul>
            </section>
          ))}
          </div>
          {showStrokeIndex && (
            /* 索引條高度限制（2026-12-25 使用者「筆劃索引太多，
               會被擋住」附截圖）：外層固定在安全區頂部到
               底部導覽列上方（bottom-index-offset = 封頂安全區
               +112px，導覽列內容約 84px）之間並垂直置中，
               內層藥丸 max-h-full，項目多到放不下時每項
               flex 收縮均分（minHeight 0 + leading-none），
               全部項目完整可見可點、不被導覽列遮擋。依筆劃
               與依公司兩種模式共用此索引，同步生效。外層
               pointer-events-none 避免擋住右側列表點擊。
               水平定位緊臨主內容區塊（2026-12-26 使用者
               「筆劃跳轉區塊，跑到緊臨頁面邊綠，應該要緊臨
               主要區塊才對」）：主欄 max-w-5xl（64rem）置中，
               右偏移 = 主欄右緣距視窗右緣的距離（50% - 32rem）
               再加 0.125rem，索引落在列表預留的 pr-10 溝槽
               內、貼主欄右緣；視窗不寬於主欄時 max() 取
               0.125rem，與原本貼邊相同，手機版面不變。 */
            <nav
              aria-label={groupMode === "company" ? "公司首字筆劃索引" : "姓氏筆劃索引"}
              style={{ right: "max(0.125rem, calc(50% - 32rem + 0.125rem))" }}
              className="pointer-events-none fixed bottom-index-offset top-safe-offset-2 z-20 flex flex-col justify-center"
            >
              <div className="pointer-events-auto flex max-h-full flex-col items-center rounded-full border border-[var(--border)] bg-[var(--surface)]/90 px-0.5 py-1 shadow-[0_6px_20px_rgba(35,32,22,0.16)] backdrop-blur">
              {indexEntries.map((entry) => (
                <button
                  key={entry.indexKey}
                  type="button"
                  aria-label={
                    groupMode === "company"
                      ? `跳至公司首字 ${entry.indexName}（${entry.count} 張）`
                      : `跳至 ${entry.indexName}（${entry.count} 張）`
                  }
                  aria-current={activeIndex === entry.indexKey ? "true" : undefined}
                  onClick={() => {
                    setActiveIndex(entry.indexKey);
                    document
                      .getElementById(`card-group-${entry.targetKey}`)
                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  style={{
                    minHeight: 0,
                    // 項目越多字級越小，配合行高收縮仍讀得清
                    fontSize:
                      indexEntries.length > 26
                        ? 10
                        : indexEntries.length > 20
                          ? 11
                          : 12,
                  }}
                  className={`tnum flex h-7 w-8 shrink items-center justify-center rounded-full font-black leading-none ${
                    activeIndex === entry.indexKey
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {entry.indexLabel}
                </button>
              ))}
              </div>
            </nav>
          )}
          </>
        )}
      </section>

    </>
  );

  // 設定界面（2026-12-25 使用者要求）：字型大小、日夜配色、
  // 列表分群、資料備份集中一頁，選擇即時生效並記住
  // （localStorage 沿用既有 key，含 bce-group-mode）。
  // 選項用整列按鈕（左圖示／標籤、右勾選），四種字級都不溢出。
  const settingsOptionClass = (selected: boolean) =>
    `flex w-full items-center gap-3 rounded-2xl border px-4 py-3.5 text-left text-base font-black ${
      selected
        ? "border-[var(--selected-bg)] bg-[var(--selected-bg)] text-[var(--selected-text)]"
        : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
    }`;

  // Backup button label follows the export phase: 匯出 → 打包中…
  // → 分享／下載備份. Single-volume desktop downloads right
  // after packing; multi-volume stays ready for one click per
  // volume so no volume is silently blocked or skipped.
  const backupWillShare = willShareFile("名片快手備份.zip", "application/zip");
  const backupVolumeCount = backupCacheRef.current?.volumes.length ?? 1;
  const backupDeliverLabel = backupWillShare ? "分享備份" : "下載備份";
  const backupButtonLabel =
    backupPhase === "packing"
      ? "打包中…"
      : backupPhase === "ready" || backupPhase === "delivering"
        ? backupVolumeCount > 1
          ? `${backupDeliverLabel}（第 ${backupVolumeIndex + 1}／共 ${backupVolumeCount} 卷）`
          : backupDeliverLabel
        : "匯出";

  // 診斷紀錄 (navLog.ts): read fresh while the settings view is on
  // screen so entries logged by arriving here are included;
  // diagVersion forces a re-read after clear/refresh.
  void diagVersion;
  const diagEntries = view === "settings" ? readNavLog() : [];
  const diagText = formatNavLog(diagEntries);

  const settingsView = view !== "settings" ? null : (
    <>
      <header className="flex items-center gap-3 pt-5">
        <button
          type="button"
          aria-label={
            settingsOrigin === "scan"
              ? "返回掃描"
              : settingsOrigin === "edit"
                ? formMode === "confirm"
                  ? "返回確認名片資訊"
                  : "返回手動新增"
                : "返回名片夾"
          }
          onClick={() => {
            logNav(
              "nav-click",
              `target=${settingsOrigin}-from-settings ${navSnap()}`,
            );
            setView(settingsOrigin);
            goTop();
          }}
          className="paper-card flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl"
        >
          <ChevronLeft size={24} />
        </button>
        <div className="min-w-0">
          <h1 className="text-3xl font-black tracking-wide">設定</h1>
        </div>
      </header>

      <section aria-label="字型大小" className={`${panelClass} mt-6`}>
        <h2 className="text-lg font-black tracking-wide">字型大小</h2>
        <p className="mt-1 text-base text-[var(--dim)]">調整文字與介面大小。</p>
        <div className="mt-4 flex flex-col gap-2.5">
          {[
            { value: 0.92, glyph: "A-", name: "小字" },
            { value: 1, glyph: "A", name: "標準" },
            { value: 1.08, glyph: "A+", name: "大字" },
          ].map((option) => {
            // 選項標籤是字級預覽（2026-12-25 使用者「小 標準 大
            // 這幾個字應該是絕對大小而不隨字型大小變化」，
            // 2026-12-27 重申「請使用絕對大小，避免切換字型大小時，
            // 大小也變動，使用者無法判斷大小」，同日改
            // 小字 0.92／標準 1.00／大字 1.08 倍）：
            // 各自以代表的絕對字級呈現（基準 18px × 0.92／1／1.08），
            // 不隨目前選定的全域 zoom 一起縮放，所以字級先除以
            // 目前 fontScale 抵銷外層 zoom，實際渲染恆為
            // 16.56／18／19.44px；A 欄寬與勾選圖示同樣除以
            // fontScale 固定實際尺寸，切換時預覽位置不位移。
            // 設定頁其他文字照常隨字級變化。
            const labelStyle: CSSProperties = {
              fontSize: `${(18 * option.value) / fontScale}px`,
              lineHeight: 1.5,
            };
            return (
              <button
                key={option.glyph}
                type="button"
                aria-pressed={fontScale === option.value}
                aria-label={`字型大小 ${option.glyph}（${option.name}）`}
                onClick={() => chooseFontScale(option.value)}
                className={settingsOptionClass(fontScale === option.value)}
              >
                <span aria-hidden="true" className="shrink-0" style={{ ...labelStyle, width: `${48 / fontScale}px` }}>{option.glyph}</span>
                <span style={labelStyle}>{option.name}</span>
                {fontScale === option.value && <Check size={22 / fontScale} className="ml-auto shrink-0" />}
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="日夜配色" className={`${panelClass} mt-4`}>
        <h2 className="text-lg font-black tracking-wide">日夜配色</h2>
        <p className="mt-1 text-base text-[var(--dim)]">跟隨系統，或固定淺色／深色。</p>
        <div className="mt-4 flex flex-col gap-2.5">
          {[
            { mode: "system" as ThemeMode, Icon: SunMoon, sub: systemDark ? "目前深色" : "目前淺色" },
            { mode: "light" as ThemeMode, Icon: Sun, sub: "" },
            { mode: "dark" as ThemeMode, Icon: Moon, sub: "" },
          ].map(({ mode, Icon, sub }) => (
            <button
              key={mode}
              type="button"
              aria-pressed={themeMode === mode}
              aria-label={`日夜配色：${THEME_LABEL[mode]}`}
              onClick={() => chooseThemeMode(mode)}
              className={settingsOptionClass(themeMode === mode)}
            >
              <Icon size={22} className="shrink-0" />
              <span>{THEME_LABEL[mode]}</span>
              {/* 副標不以 opacity 淡化（2026-12-27 配色修正：選中列白字
                  75% 疊銅底對比不足）；層級靠字級區分即可。 */}
              {sub && (
                <span className={`text-sm font-bold ${themeMode === mode ? "" : "text-[var(--dim)]"}`}>
                  {sub}
                </span>
              )}
              {themeMode === mode && <Check size={22} className="ml-auto shrink-0" />}
            </button>
          ))}
        </div>
      </section>

      <section aria-label="列表分群" className={`${panelClass} mt-4`}>
        <h2 className="text-lg font-black tracking-wide">列表分群</h2>
        <p className="mt-1 text-base text-[var(--dim)]">依姓氏或公司筆劃分組。</p>
        <div className="mt-4 flex flex-col gap-2.5">
          {(
            [
              { mode: "stroke", label: "依姓氏筆劃" },
              { mode: "company", label: "依公司筆劃" },
            ] as const
          ).map((option) => (
            <button
              key={option.mode}
              type="button"
              aria-pressed={groupMode === option.mode}
              aria-label={`列表分群：${option.label}`}
              onClick={() => chooseGroupMode(option.mode)}
              className={settingsOptionClass(groupMode === option.mode)}
            >
              <span>{option.label}</span>
              {groupMode === option.mode && <Check size={22} className="ml-auto shrink-0" />}
            </button>
          ))}
        </div>
      </section>

      <section aria-label="資料備份" className={`${panelClass} mt-4`}>
        <h2 className="text-lg font-black tracking-wide">資料備份</h2>
        <p className="mt-1 text-base text-[var(--dim)]">匯出全部名片為 zip，或從備份／.vcf 匯入（重複自動略過，中斷可續傳）。</p>
        <h3 className="mt-4 text-base font-black tracking-wide">匯出照片</h3>
        <div className="mt-2.5 flex flex-col gap-2.5">
          {(
            [
              {
                mode: "with-original",
                label: "含原圖",
                sub: "可還原原圖、重新裁切，檔案較大",
              },
              {
                mode: "cropped-only",
                label: "僅裁切圖",
                sub: "檔案較小，無法還原原圖",
              },
            ] as const
          ).map((option) => (
            <button
              key={option.mode}
              type="button"
              aria-pressed={exportPhotoMode === option.mode}
              aria-label={`匯出照片：${option.label}`}
              onClick={() => chooseExportPhotoMode(option.mode)}
              disabled={
                backupPhase === "packing" ||
                backupPhase === "delivering" ||
                importBusy
              }
              className={`${settingsOptionClass(exportPhotoMode === option.mode)} disabled:opacity-50`}
            >
              <span className="min-w-0 flex-1">
                <span className="block">{option.label}</span>
                <span
                  className={`block text-sm font-bold ${
                    exportPhotoMode === option.mode
                      ? ""
                      : "text-[var(--dim)]"
                  }`}
                >
                  {option.sub}
                </span>
              </span>
              {exportPhotoMode === option.mode && (
                <Check size={22} className="ml-auto shrink-0" />
              )}
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            aria-label={backupButtonLabel}
            className={`${primaryBtn} min-w-32 flex-1 py-3.5 disabled:opacity-50`}
            onClick={() => void handleExport()}
            disabled={
              backupPhase === "packing" ||
              backupPhase === "delivering" ||
              importBusy
            }
          >
            {backupPhase === "packing" || backupPhase === "delivering" ? (
              <Loader2 size={20} className="animate-spin" />
            ) : backupWillShare ? (
              <Share2 size={20} />
            ) : (
              <Download size={20} />
            )}
            {backupButtonLabel}
          </button>
          <button
            type="button"
            aria-label="匯入"
            className={`${secondaryBtn} min-w-32 flex-1 py-3.5 disabled:opacity-50`}
            onClick={() => importRef.current?.click()}
            disabled={
              backupPhase === "packing" ||
              backupPhase === "delivering" ||
              importBusy
            }
          >
            {importBusy ? <Loader2 size={20} className="animate-spin" /> : <Upload size={20} />}
            {importProgress ? (importProgress.phase === "photos" ? "補照片中…" : "匯入中…") : "匯入"}
          </button>
        </div>
        {importProgress ? (
          <div className="mt-3">
            <p aria-live="polite" className="tnum text-base text-[var(--dim)]">
              {importProgress.phase === "text"
                ? `正在匯入文字資料，已處理 ${importProgress.done} / ${importProgress.total} 張，照片稍後在背景補齊。`
                : `文字資料已匯入，名片可先查詢；照片背景補齊中，已補 ${importProgress.done} / ${importProgress.total} 張，請勿關閉頁面。`}
            </p>
            <div
              role="progressbar"
              aria-label={importProgress.phase === "text" ? "文字資料匯入進度" : "照片補齊進度"}
              aria-valuemin={0}
              aria-valuemax={importProgress.total}
              aria-valuenow={importProgress.done}
              className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
            >
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                style={{
                  width: `${importProgress.total > 0 ? Math.round((importProgress.done / importProgress.total) * 100) : 0}%`,
                }}
              />
            </div>
            {importProgress.phase === "photos" && (
              <button
                type="button"
                aria-label="停止補照片"
                className={`${secondaryBtn} mt-3 disabled:opacity-50`}
                disabled={importStopping}
                onClick={() => {
                  importCancelRef.current = true;
                  setImportStopping(true);
                }}
              >
                {importStopping ? "停止中…" : "停止補照片（可續傳）"}
              </button>
            )}
          </div>
        ) : null}
        <h3 className="mt-6 text-base font-black tracking-wide">月備份</h3>
        <p className="mt-1 text-base text-[var(--dim)]">每月最後一日 23 時一律重新備份，保留最近三期；月底沒跑成時次月補建。</p>
        {monthlyBackupsQuery.isPending ? (
          <p className="mt-3 flex items-center gap-2 text-base text-[var(--dim)]">
            <Loader2 size={18} className="animate-spin" /> 載入月備份…
          </p>
        ) : monthlyBackupsQuery.error ? (
          <p className="mt-3 text-base text-[var(--dim)]">月備份清單載入失敗，請稍後再試。</p>
        ) : (monthlyBackupsQuery.data?.backups.length ?? 0) === 0 ? (
          <p className="mt-3 text-base text-[var(--dim)]">尚無月備份。</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2.5">
            {monthlyBackupsQuery.data?.backups.map((backup) => {
              const [year = "", month = ""] = backup.monthKey.split("-");
              const dateText = new Date(backup.createdAt).toLocaleDateString(
                "zh-TW",
                { timeZone: "Asia/Taipei", month: "numeric", day: "numeric" },
              );
              const fetching = monthlyFetchingId === backup.id;
              const delivering = monthlyDeliveringId === backup.id;
              const held = monthlyHeld?.id === backup.id;
              const label = fetching
                ? "下載中…"
                : delivering
                  ? "分享中…"
                  : held
                    ? "分享備份"
                    : backupWillShare
                      ? "分享"
                      : "下載";
              return (
                <li
                  key={backup.id}
                  className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/70 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="tnum text-base font-black">
                      {year} 年 {Number(month)} 月備份
                      {backup.volumeCount > 1
                        ? `（第 ${backup.volumeIndex} 卷／共 ${backup.volumeCount} 卷）`
                        : ""}
                    </p>
                    <p className="tnum mt-0.5 text-sm text-[var(--dim)]">
                      {dateText} · {backup.cardCount} 張 · {formatFileSize(backup.sizeBytes)}
                      {backup.photosMissing > 0
                        ? ` · ${backup.photosMissing} 張照片未附上`
                        : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`${label} ${year} 年 ${Number(month)} 月備份${backup.volumeCount > 1 ? `第 ${backup.volumeIndex} 卷` : ""}`}
                    className={`${secondaryBtn} shrink-0 px-4 py-2.5 disabled:opacity-50`}
                    onClick={() => void handleMonthlyBackupDownload(backup)}
                    disabled={monthlyFetchingId !== null || monthlyDeliveringId !== null}
                  >
                    {fetching || delivering ? (
                      <Loader2 size={18} className="animate-spin" />
                    ) : backupWillShare ? (
                      <Share2 size={18} />
                    ) : (
                      <Download size={18} />
                    )}
                    {label}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 版本更新（2026-12-28 使用者「授權頁偵測 repo 有沒有
          新版；在使用者同意時，就可以更新版本；只是 md 檔
          修正就不會顯示有新版」「單純有 commit 的版號就好」）：
          目前版本只顯示 commit 短版號；進入後背景自動檢查
          一次（有程式新版才 toast 提醒），也可手動檢查，
          比對邏輯在 server/src/updateCheck.ts（僅 .md 變更回
          已是最新版，不顯示有新版）。同日使用者「讓版本更新
          變成一個獨立區塊，先版本更新，下面放授權條款」：
          自授權條款區塊拆出為獨立區塊，置於授權條款上方。
          同日再改更新方式（「直接在空間中更新，使用者很難
          搞清楚發生什麼事。改變更新方式：發現版本更新後，
          直接要求使用者複製指令，到對話窗下指令更新」）：
          發現新版後不再出現「更新到新版／確定更新」、空間
          也不送出更新請求，直接顯示更新指令並請使用者複製
          後貼到 Muse 對話窗送出；指令固定檢查當下確認的
          commit。同日使用者再簡化文案：「最新修正：…」
          （commit 訊息）那行沒有必要、移除；說明改為
          一句複製指令說明（2026-12-30 全站說明精簡為一句）。
          2026-12-31 版號改佔位（使用者「照建議改」）：repo 版
          CURRENT_COMMIT 為空字串佔位、建置或更新時寫入實際
          commit；未設定時此處顯示「版號未設定」，檢查回
          unknown 且不顯示複製更新指令。 */}
      <section aria-label="版本更新" className={`${panelClass} mt-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-black tracking-wide">版本更新</h2>
            <p className="tnum mt-0.5 text-sm text-[var(--dim)]">
              {isCurrentCommitUnset(CURRENT_COMMIT)
                ? "版號未設定"
                : `目前版本 commit ${shortCommit(CURRENT_COMMIT)}`}
            </p>
          </div>
          <button
            type="button"
            aria-label="檢查更新"
            className={`${secondaryBtn} shrink-0 disabled:opacity-50`}
            disabled={updateCheckBusy}
            onClick={() => void handleCheckUpdate()}
          >
            {updateCheckBusy ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <RefreshCw size={18} />
            )}
            {updateCheckBusy ? "檢查中…" : "檢查更新"}
          </button>
        </div>

        <div aria-live="polite">
          {updateCheck?.status === "up-to-date" && (
            <p className="mt-3 flex items-center gap-2 text-base font-bold">
              <Check size={20} className="shrink-0 text-[var(--accent)]" />
              已是最新版。
              <span className="tnum text-sm font-medium text-[var(--dim)]">
                {new Date(updateCheck.checkedAt).toLocaleTimeString(
                  "zh-TW",
                  { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit" },
                )}{" "}
                檢查
              </span>
            </p>
          )}

          {(updateCheck?.status === "error" ||
            updateCheck?.status === "unknown") && (
            <p className="mt-3 text-base text-[var(--danger)]">
              {updateCheck.message}{" "}
              <a
                href={UPDATE_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-[var(--accent)] underline underline-offset-4"
              >
                開啟 repo
              </a>
            </p>
          )}

          {updateCheck?.status === "update-available" &&
            !isCurrentCommitUnset(updateCheck.currentCommit) && (
            <div className="mt-3">
              <p className="tnum text-base font-bold">
                有新版可用：目前 {shortCommit(updateCheck.currentCommit)}
                {" → 最新 "}
                {updateCheck.latestCommit
                  ? shortCommit(updateCheck.latestCommit)
                  : "（版號無法確認）"}
                （{updateCheck.codeFileCount} 個程式檔案變更）
              </p>
              {updateCheck.latestCommit ? (
                <>
                  <p className="mt-2 text-base">
                    複製下方指令貼到 Muse 對話窗送出，更新完成後再開啟名片快手。
                  </p>
                  <p className="mt-3 select-text rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
                    {buildUpdateInstruction(updateCheck.latestCommit)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <button
                      type="button"
                      aria-label="複製更新指令"
                      className={`${primaryBtn} min-w-32 flex-1 py-3`}
                      onClick={() =>
                        void copyText(
                          buildUpdateInstruction(
                            updateCheck.latestCommit ?? "",
                          ),
                          "更新指令，請貼到 Muse 對話窗送出",
                        )
                      }
                    >
                      <Copy size={18} /> 複製更新指令
                    </button>
                    <button
                      type="button"
                      aria-label="稍後再更新"
                      className={`${secondaryBtn} min-w-32 flex-1 py-3`}
                      onClick={() => setUpdateCheck(null)}
                    >
                      稍後
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-1 text-base text-[var(--dim)]">
                    無法確認最新版號，請開啟 repo 確認後再更新。
                  </p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <a
                      href={UPDATE_REPO_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="開啟 repo 確認新版"
                      className={`${primaryBtn} min-w-32 flex-1 py-3`}
                    >
                      開啟 repo
                    </a>
                    <button
                      type="button"
                      aria-label="稍後再更新"
                      className={`${secondaryBtn} min-w-32 flex-1 py-3`}
                      onClick={() => setUpdateCheck(null)}
                    >
                      稍後
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 授權（2026-12-28 使用者「在設定頁加個區塊，說明授權
          author repo」，同日改「仿照 pdf-watermark-remover
          頁底的部分，呈現 CC 授權」）：置中直向兩行——第一行
          GitHub 圖示＋「mfhsieh at github」連到 Repo（作者與
          Repo 資訊由此一行承載，不再重複列出；圖示與文字同用
          主色 --accent，2026-12-28 使用者「mfhsieh at github
          也使用主色」）；第二行 CC
          膠囊徽章（圓角 9999px、邊框、微陰影，左
          CC／BY／NC／SA 四圖示，右粗體「CC BY-NC-SA 4.0」），
          整顆連到 Creative Commons 繁體中文版權頁。淺色維持
          白底，深色改暗色底（2026-12-28 使用者「暗色時，膠囊
          也要暗色」；--cc-badge-* token，見 theme.css）；圖示與
          「CC BY-NC-SA 4.0」文字同用系統主色 --accent（同日
          使用者「CC徽章文字也改系統主色」；深色自動提亮為
          鮭橘銅，暗底上保持可讀）。 */}
      <section aria-label="授權條款" className={`${panelClass} mt-4`}>
        <h2 className="text-lg font-black tracking-wide">授權條款</h2>
        <div className="mt-3 flex flex-col items-center gap-3 py-1 text-center">
          <a
            href="https://github.com/mfhsieh/business-card-wallet"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="mfhsieh at github（開啟 Repo）"
            className="inline-flex items-center gap-1.5 text-sm text-[var(--accent)]"
          >
            <GithubIcon />
            mfhsieh at github
          </a>
          <a
            href="https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-Hant"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="CC BY-NC-SA 4.0（姓名標示—非商業性—相同方式分享）授權說明"
            className="inline-flex items-center gap-2.5 rounded-[9999px] border border-[var(--cc-badge-border)] bg-[var(--cc-badge-bg)] px-4 py-2 shadow-[0_1px_4px_rgba(35,32,22,0.12)]"
          >
            <span className="inline-flex items-center gap-1" aria-hidden="true">
              <CcBadgeIcon kind="cc" />
              <CcBadgeIcon kind="by" />
              <CcBadgeIcon kind="nc" />
              <CcBadgeIcon kind="sa" />
            </span>
            <span className="text-sm font-bold tracking-wide text-[var(--cc-badge-text)]">CC BY-NC-SA 4.0</span>
          </a>
        </div>
      </section>

      {/* 診斷紀錄置於設定頁最下方（2026-12-28 使用者「把診斷
          紀錄移到最下面的區塊」）：版本更新、授權條款之後，
          為設定頁最後一個區塊。 */}
      <section aria-label="診斷紀錄" className={`${panelClass} mt-4`}>
        <h2 className="text-lg font-black tracking-wide">診斷紀錄</h2>
        <p className="mt-1 text-base text-[var(--dim)]">
          記錄操作過程（不含名片內容），可複製給 Muse 除錯。
        </p>
        <div className="mt-4 flex items-center justify-between gap-4">
          <p className="text-base font-bold">
            記錄診斷紀錄
            <span className="ml-2 font-medium text-[var(--dim)]">
              {diagEnabled === null
                ? "讀取中…"
                : diagEnabled
                  ? "已開啟"
                  : "已關閉"}
            </span>
          </p>
          <button
            type="button"
            role="switch"
            aria-checked={diagEnabled === true}
            aria-label="記錄診斷紀錄"
            disabled={diagEnabled === null || diagToggleBusy}
            onClick={() => void toggleDiagLog()}
            className={`relative h-12 w-20 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              diagEnabled ? "bg-[var(--accent)]" : "bg-[var(--surface-alt)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`absolute top-1.5 h-9 w-9 rounded-full bg-white shadow-[0_1px_3px_rgba(35,32,22,0.25),0_1px_2px_rgba(35,32,22,0.18)] transition-all ${
                diagEnabled ? "left-[38px]" : "left-1.5"
              }`}
            />
          </button>
        </div>
        <p className="tnum mt-3 text-base font-bold">
          目前 {diagEntries.length} 筆
        </p>
        <div className="mt-3 flex flex-wrap gap-3">
          <button
            type="button"
            aria-expanded={diagOpen}
            className={`${secondaryBtn} min-w-32 flex-1 py-3`}
            onClick={() => {
              setDiagOpen((prev) => !prev);
              setDiagVersion((prev) => prev + 1);
            }}
          >
            {diagOpen ? "收合紀錄" : "檢視紀錄"}
          </button>
          <button
            type="button"
            className={`${secondaryBtn} min-w-32 flex-1 py-3 disabled:opacity-50`}
            disabled={diagEntries.length === 0}
            onClick={() => void copyText(diagText, "診斷紀錄")}
          >
            <Copy size={18} /> 複製紀錄
          </button>
          {diagConfirmClear ? (
            <>
              <button
                type="button"
                className={`${dangerBtn} min-w-32 flex-1`}
                onClick={() => {
                  clearNavLog();
                  setDiagConfirmClear(false);
                  setDiagVersion((prev) => prev + 1);
                  setNotice("診斷紀錄已清除。");
                }}
              >
                確定清除
              </button>
              <button
                type="button"
                className={`${secondaryBtn} min-w-32 flex-1 py-3`}
                onClick={() => setDiagConfirmClear(false)}
              >
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`${secondaryBtn} min-w-32 flex-1 py-3 text-[var(--danger)] disabled:opacity-50`}
              disabled={diagEntries.length === 0}
              onClick={() => setDiagConfirmClear(true)}
            >
              <Trash2 size={18} /> 清除紀錄
            </button>
          )}
        </div>
        {/* 長文字區塊（AutoGrowText.tsx）：自動擴展至全部內容，
            診斷紀錄上限較嚴格（320px／45vh），超出內部捲動；
            下方把手可拖拉調整高度。 */}
        {diagOpen && (
          diagEntries.length === 0 ? (
            <p className="mt-4 text-base text-[var(--dim)]">尚無診斷紀錄。</p>
          ) : (
            <ResizableTextBlock
              pre
              label="診斷紀錄"
              ariaLabel="診斷紀錄內容"
              text={diagText}
              minHeight={120}
              maxHeightPx={320}
              maxHeightVh={45}
              wrapperClassName="mt-4"
              className="whitespace-pre-wrap break-all rounded-2xl border border-[var(--border)] bg-[var(--bg)]/70 px-4 py-3 font-mono text-sm leading-relaxed"
            />
          )
        )}
      </section>
    </>
  );

  const scanView = view !== "scan" ? null : (
    <>
      <header className="flex items-center justify-between gap-3 pt-4">
        <h1 className="text-2xl font-black tracking-wide">掃描名片</h1>
        {renderSettingsButton(false)}
      </header>

      <section
        aria-label="名片拍攝區"
        className="wallet-panel relative mt-4 overflow-hidden rounded-[28px] shadow-[0_2px_10px_rgba(35,32,22,0.08),0_10px_28px_rgba(35,32,22,0.06)]"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const files = Array.from(e.dataTransfer.files);
          if (files.length) enqueueScanFiles(files);
        }}
      >
        {previewUrl ? (
          <button type="button" aria-label="放大檢視名片照片" onClick={() => setLightboxSrc(previewUrl)} className="relative z-10 block w-full cursor-zoom-in">
            <img src={previewUrl} alt="名片照片預覽" decoding="async" className="max-h-64 w-full object-contain p-3" />
          </button>
        ) : (
          <div className="relative z-10 flex flex-col items-center px-6 py-8 text-center">
            <div className="relative flex h-20 w-36 items-center justify-center text-[var(--panel-accent)]">
              <span aria-hidden="true" className="absolute left-0 top-0 h-6 w-6 rounded-tl-lg border-l-[3px] border-t-[3px] border-[var(--panel-accent)]" />
              <span aria-hidden="true" className="absolute right-0 top-0 h-6 w-6 rounded-tr-lg border-r-[3px] border-t-[3px] border-[var(--panel-accent)]" />
              <span aria-hidden="true" className="absolute bottom-0 left-0 h-6 w-6 rounded-bl-lg border-b-[3px] border-l-[3px] border-[var(--panel-accent)]" />
              <span aria-hidden="true" className="absolute bottom-0 right-0 h-6 w-6 rounded-br-lg border-b-[3px] border-r-[3px] border-[var(--panel-accent)]" />
              <ScanLine size={36} />
            </div>
            <p className="mt-3 text-lg font-black">把名片放在這裡</p>
            <p className="mt-1 max-w-sm text-sm text-[var(--panel-dim)]">
              拍照、上傳、貼上或拖曳名片圖片。
            </p>
          </div>
        )}
        {(correcting || recognize.isPending) && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[var(--panel-bg)]/92 text-[var(--panel-text)]">
            <Loader2 size={44} className="animate-spin text-[var(--panel-accent)]" />
            <p className="text-lg font-black">{correcting ? "自動校正中…" : "AI 辨識中…"}</p>
            <p className="text-base text-[var(--panel-dim)]">
              {correcting ? "正在裁切、轉正並拉直名片照片" : "正在擷取姓名、公司與聯絡方式"}
            </p>
          </div>
        )}
      </section>

      <div className="mx-auto mt-4 grid max-w-xl grid-cols-2 gap-3">
        <button
          type="button"
          className={`${primaryBtn} whitespace-nowrap py-3.5 sm:text-lg`}
          onClick={() => { addPhotoOnlyRef.current = false; cameraRef.current?.click(); }}
        >
          <Camera size={24} /> 連拍拍照
        </button>
        <button
          type="button"
          className={`${secondaryBtn} whitespace-nowrap py-3.5 sm:text-lg`}
          onClick={() => { addPhotoOnlyRef.current = false; uploadRef.current?.click(); }}
        >
          <ImageUp size={24} /> 上傳圖片
        </button>
      </div>
      <p className="mt-2 text-center text-sm text-[var(--dim)]">
        背景辨識存檔，處理中請勿關閉頁面。
      </p>
      <p className="mt-1 text-center">
        <button type="button" className="px-3 py-2 text-base font-bold text-[var(--accent)] underline underline-offset-4" onClick={() => startManual()}>
          沒有名片照片？手動輸入
        </button>
      </p>

      {scanQueue.length > 0 && (
        <section aria-label="連拍佇列" className="paper-card mt-4 rounded-[24px] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-black">連拍佇列</h2>
            {scanQueueCounts(scanQueue).done > 0 && (
              <button
                type="button"
                className="px-2 py-1 text-sm font-bold text-[var(--accent)] underline underline-offset-4"
                onClick={clearDoneScanQueueItems}
              >
                清除已完成
              </button>
            )}
          </div>
          <p className="mt-1 text-sm text-[var(--dim)]">
            待處理 {scanQueueCounts(scanQueue).queued} 張 · 處理中{" "}
            {scanQueueCounts(scanQueue).processing} 張 · 已存檔{" "}
            {scanQueueCounts(scanQueue).done} 張 · 失敗{" "}
            {scanQueueCounts(scanQueue).failed} 張
          </p>
          <ul className="mt-3 divide-y divide-[var(--border)]">
            {scanQueue.map((item) => (
              <li key={item.id} className="flex items-start gap-3 py-3">
                {item.thumbUrl ? (
                  <img
                    src={item.thumbUrl}
                    alt="佇列名片照片"
                    decoding="async"
                    className="h-14 w-20 shrink-0 rounded-lg border border-[var(--border)] object-cover"
                  />
                ) : (
                  // done 已釋放照片（thumbUrl revoke）：同尺寸
                  // 姓名首字佔位，列高不跳動；查看名片看原圖。
                  <div
                    aria-hidden="true"
                    className="flex h-14 w-20 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--avatar-bg)] text-xl font-black text-[var(--avatar-text)]"
                  >
                    {(item.label.trim() || "名").slice(0, 1)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 font-black">
                    {item.status === "processing" && (
                      <Loader2 size={18} className="animate-spin text-[var(--accent)]" />
                    )}
                    {item.status === "done" && (
                      <Check size={18} className="text-[var(--accent)]" />
                    )}
                    {item.status === "failed" && (
                      <TriangleAlert size={18} className="text-[var(--danger)]" />
                    )}
                    <span className="min-w-0 break-words">
                      {item.label ||
                        (item.status === "queued"
                          ? "待處理"
                          : item.status === "processing"
                            ? item.stage
                            : "（未辨識出姓名）")}
                    </span>
                    {item.status === "done" && (
                      <span className="text-sm font-bold text-[var(--dim)]">已存檔</span>
                    )}
                    {item.status === "processing" && item.label && (
                      <span className="text-sm font-bold text-[var(--dim)]">{item.stage}</span>
                    )}
                  </p>
                  {item.status === "failed" && item.error && (
                    <p className="mt-0.5 text-sm font-bold text-[var(--danger)]">{item.error}</p>
                  )}
                  {item.duplicates.length > 0 && (
                    <p className="mt-0.5 text-sm font-bold text-[var(--danger)]">
                      與既有名片「{item.duplicates.join("、")}」的 Email 或手機相同，可能是同一人。
                    </p>
                  )}
                  {item.status === "done" && item.note && (
                    <p className="mt-0.5 text-sm text-[var(--dim)]">辨識提醒：{item.note}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {item.status === "done" && (
                      <button
                        type="button"
                        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-black"
                        onClick={() => void viewScanQueueCard(item)}
                      >
                        查看名片
                      </button>
                    )}
                    {item.status === "failed" &&
                      editingScanQueueItemId === item.id && (
                        <span className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-black">
                          手動編輯中
                        </span>
                      )}
                    {item.status === "failed" &&
                      editingScanQueueItemId !== item.id && (
                      <>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-black"
                          onClick={() => retryScanQueueItem(item.id)}
                        >
                          <RotateCcw size={16} /> 重試
                        </button>
                        <button
                          type="button"
                          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-black"
                          onClick={() => editScanQueueItem(item)}
                        >
                          手動編輯
                        </button>
                      </>
                    )}
                    {item.status !== "processing" &&
                      editingScanQueueItemId !== item.id && (
                      <button
                        type="button"
                        aria-label={`移除佇列項目${item.label ? ` ${item.label}` : ""}`}
                        className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-sm font-bold text-[var(--dim)]"
                        onClick={() => removeScanQueueItem(item.id)}
                      >
                        <X size={16} /> 移除
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  // 手動新增／確認名片資訊／編輯名片共用 CardForm 一份表單
  // （2026-12-27 使用者「共通處務必共用，避免不一致」）：mode
  // 只決定抬頭與儲存鈕文字；返回鈕依一致性原則（手動新增是
  // 主功能不顯示，確認／編輯是子頁顯示 < 並依來源返回），
  // 抬頭右側既有名片是刪除垃圾桶、新名片是設定齒輪——其餘
  // 欄位、照片區塊（含縫線）與照片操作完全共用，不在此分岔。
  const formBackTarget = cardFormBackTarget(formMode, formOrigin);
  // 儲存／取消列共用一份（共通處共用）：手動新增排在表單
  // 末尾隨頁捲動（下方已有圖示列，不固定底部），確認／編輯
  // 子頁固定底部（下方固定容器渲染同一份）。主要 btn 一律
  // 在左（2026-12-27 使用者）：儲存（flex-1）在左、取消在右。
  const saveActionRow = (
    <>
      {saveError && (
        <p role="alert" className="mb-2 text-base font-bold text-[var(--danger)]">
          {saveError}
        </p>
      )}
      <div className="flex gap-3">
        <button
          type="button"
          className={`${primaryBtnLg} flex-1`}
          onClick={handleSave}
          disabled={save.isPending || photoWorkBusy}
        >
          {save.isPending ? <Loader2 size={22} className="animate-spin" /> : <Save size={22} />}
          {save.isPending ? "儲存中…" : applyingCrop ? "方向校正中…" : restoringPhoto ? "還原原圖中…" : cardFormSaveLabel(formMode)}
        </button>
        <button
          type="button"
          className={secondaryBtnLg}
          onClick={cancelForm}
          disabled={save.isPending || photoWorkBusy}
        >
          取消
        </button>
      </div>
    </>
  );
  const editView = view !== "edit" ? null : (
    <>
    <CardForm
      key={`form-${cardId ?? "new"}-${formMode}`}
      mode={formMode}
      onBack={
        formBackTarget === null
          ? null
          : formBackTarget === "manual"
            ? backToManual
            : () => cancelEdit(formBackTarget)
      }
      backDisabled={save.isPending || photoWorkBusy}
      headerAction={
        cardId ? (
          // 已儲存名片：標題行右側垃圾桶取代設定齒輪（2026-12-26
          // 使用者「垃圾桶取代齒輪」），點按跳刪除確認框；新名片
          // 尚無可刪除的紀錄，維持齒輪。
          <button
            type="button"
            aria-label="刪除這張名片"
            title="刪除這張名片"
            onClick={() => {
              // 摘要版補齊完成前不刪除（2027-01-02 使用者
              // 「補齊前也擋刪除」）：與編輯／分享同一守衛，
              // 完整資料到齊前不做不可逆操作。
              if (detailHydrationBlocks(detailHydration, cardId)) {
                setNotice(
                  detailHydration?.status === "failed"
                    ? "完整資料尚未載入，請先重試載入再刪除。"
                    : "完整資料載入中，請稍候再刪除。",
                  NOTICE_ERROR_MS,
                );
                return;
              }
              setConfirmDelete(true);
            }}
            disabled={remove.isPending}
            className="paper-card flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-[var(--danger)] disabled:opacity-50"
          >
            <Trash2 size={24} />
          </button>
        ) : (
          renderSettingsButton(false)
        )
      }
      recognizeNote={recognizeNote}
      previewUrl={previewUrl}
      correctionNote={correctionNote}
      canRestoreOriginal={!!sourcePhoto && previewUrl !== sourcePhoto.previewUrl}
      photoBusy={{
        correcting,
        recognizing: recognize.isPending,
        applyingCrop,
        restoringPhoto,
        rotating,
      }}
      onOpenLightbox={() => previewUrl && setLightboxSrc(previewUrl)}
      onOpenCrop={() => void openCropEditor()}
      onRestoreOriginal={() => void restoreOriginalPhoto()}
      onRotate={(degrees) => void handleRotate(degrees)}
      onReRecognize={() => void reRecognize()}
      onPickPhoto={(source, recognizeAfter) => {
        addPhotoOnlyRef.current = !recognizeAfter;
        (source === "camera" ? cameraRef : uploadRef).current?.click();
      }}
      onDropPhoto={(file, recognizeAfter) =>
        void handleImageFile(file, recognizeAfter)
      }
      onRemovePhoto={removePhoto}
      cropEditor={
        showCropEditor && previewUrl ? (
          <CropEditor
            key={cropEditorSession}
            imageUrl={sourcePhoto?.previewUrl ?? previewUrl}
            initialQuad={cropQuad ?? defaultCropQuad()}
            applying={applyingCrop}
            onApply={(quad) => void applyCrop(quad)}
            onCancel={() => setShowCropEditor(false)}
          />
        ) : undefined
      }
      fields={fields}
      onFieldChange={set}
      onFieldsChange={setFields}
      categories={categories}
      notesKey={`notes-${cardId ?? "new"}`}
    />
    {/* 手動新增：儲存／取消列排在表單末尾（不固定底部，
        下方只剩圖示列）；確認／編輯改由底部固定容器渲染。 */}
    {formMode === "manual" && <div className="mt-4">{saveActionRow}</div>}
    </>
  );

  const structuredFields = deriveStructured(fields);
  // 詳情撥打與資訊列同源（structuredFields.phones，含備註提升的
  // 客服專線）；多支先選號、單支手機選撥打／簡訊、單支非手機
  // 直接撥，傳真不列入。
  const detailPhones = callablePhones(structuredFields.phones);
  // 詳情頁不列姓／名／英文姓／英文名（2026-12-26 使用者「移除」）：
  // 頂部已顯示姓名與英文名，拆分欄位在編輯頁保留。
  const infoRows: { label: string; value: string }[] = [
    { label: "中間名", value: fields.middleName },
    { label: "稱謂前綴", value: fields.namePrefix },
    { label: "後綴", value: fields.nameSuffix },
    // Fields promoted from notes 2026-12-26; hidden when identical
    // to the Chinese field already shown in the header summary
    // (English-only cards store the same string in both).
    {
      label: "公司英文名稱",
      value:
        structuredFields.companyEn.trim() === fields.company.trim()
          ? ""
          : structuredFields.companyEn,
    },
    {
      label: "英文部門",
      value:
        structuredFields.departmentEn.trim() === fields.department.trim()
          ? ""
          : structuredFields.departmentEn,
    },
    {
      label: "英文職稱",
      value:
        structuredFields.titleEn.trim() === fields.title.trim()
          ? ""
          : structuredFields.titleEn,
    },
    { label: "統一編號", value: structuredFields.taxId },
    ...structuredFields.phones
      .filter((phone) => phone.value.trim())
      // 客服專線排最後（2026-12-25 使用者「把客服專線列到最後」）；
      // sort 穩定，其餘電話維持原順序。
      .sort(
        (a, b) =>
          (a.type === "service" ? 1 : 0) - (b.type === "service" ? 1 : 0),
      )
      .map((phone) => ({
        label: phoneTypeLabel(phone.type),
        value: phone.ext.trim()
          ? `${toDisplayPhoneNumber(phone.value)} 分機 ${phone.ext}`
          : toDisplayPhoneNumber(phone.value),
      })),
    ...structuredFields.faxes
      .filter((fax) => fax.value.trim())
      .map((fax) => ({
        label: fax.type === "home" ? "住家傳真" : "公司傳真",
        value: fax.ext.trim()
          ? `${toDisplayPhoneNumber(fax.value)} 分機 ${fax.ext}`
          : toDisplayPhoneNumber(fax.value),
      })),
    ...structuredFields.emails
      .filter((email) => email.value.trim())
      .map((email) => ({
        label: email.type === "home" ? "個人 Email" : "公司 Email",
        value: email.value,
      })),
    ...structuredFields.urls
      .filter((url) => url.value.trim())
      .map((url) => ({
        label: url.type === "home" ? "個人網站" : "公司網站",
        value: url.value,
      })),
    { label: "地址", value: fullAddress(fields) },
    { label: "國家", value: fields.country },
    { label: "標籤", value: parseTags(fields.category).join("、") },
    { label: "備註", value: structuredFields.notes },
  ].filter((row) => row.value.trim());

  // 摘要版補齊狀態（2027-01-02 先顯示快取）：補齊中／失敗
  // 時詳情各分頁顯示對應狀態，需要完整欄位的按鈕停用。
  const detailHydrating = detailHydrationBlocks(detailHydration, cardId);
  const detailHydrationFailed =
    detailHydrating && detailHydration?.status === "failed";

  const quickActionBase =
    "flex flex-1 flex-col items-center gap-1.5 px-2 py-4 text-base font-black";
  const quickActionEnabled = `${quickActionBase} text-[var(--panel-accent)]`;
  const quickActionDisabled = `${quickActionBase} text-[var(--panel-dim)] opacity-45`;

  const detailView = view !== "detail" ? null : (
    <>
      <header className="flex items-center gap-2 pt-5">
        <button
          type="button"
          aria-label="返回名片夾"
          onClick={() => {
            logNav("nav-click", `target=list-from-detail ${navSnap()}`);
            guardLeaveDetail(() => setView("list"));
          }}
          className="paper-card flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl"
        >
          <ChevronLeft size={24} />
        </button>
        {/* 詳情抬頭同編輯名片兩行式（2026-12-27 使用者「文字
            改成名片編輯的樣式，去掉1/68，放到第二行，變成
            第 1 張，共 N 張」）：第一行標題 text-2xl font-black，
            第二行序號 text-sm dim，同 CardForm 抬頭版式。 */}
        <div className="min-w-0 flex-1">
          <p className="truncate text-2xl font-black tracking-wide text-[var(--text)]">
            聯絡人
          </p>
          {detailIndex >= 0 && detailOrderIds.length > 1 && (
            <p className="tnum text-sm text-[var(--dim)]">
              第 {detailIndex + 1} 張，共 {detailOrderIds.length} 張
            </p>
          )}
        </div>
        {/* 詳情頁不放設定齒輪（2026-12-26 使用者「此處的設定齒輪
            也刪除，編輯 btn 換用一隻筆代替？」）：編輯改為鉛筆圖示
            圓鈕，佔原齒輪位置（標題行最右）；其他頁齒輪保留。 */}
        <button
          type="button"
          aria-label="編輯"
          title={detailHydrating ? "完整資料載入中" : "編輯"}
          disabled={detailHydrating}
          onClick={beginEdit}
          className="paper-card flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-[var(--text)] disabled:opacity-45"
        >
          <PenLine size={24} />
        </button>
      </header>

      <section aria-label="聯絡人摘要" className="paper-card relative mt-4 overflow-hidden rounded-[24px]">
        {/* 摘要卡上半部仿列表標題面板（2026-12-27 使用者「第一張
            仿照第二張，上半部用縫線裝飾」，同日再「第二張圖的
            縫線不含下方，第一張圖的縫線請比照」）：wallet-stitch
            面板底色＋內縮縫邊，只上／左／右三邊，左右邊延伸
            至照片交界收尾（規格見 theme.css），邊框／圓角由
            外層 paper-card 提供；內容 relative z-10 壓在縫邊
            之上。下方名片照片與底部銅色條不變。 */}
        <div className="wallet-stitch flex items-start gap-4 p-6 pb-8 sm:p-8 sm:pb-10">
          <div className="relative z-10 min-w-0 flex-1">
            {parseTags(fields.category).length > 0 && (
              // 已選標籤逐一顯示，各自與列表左側色條同色系
              // （2026-12-27 配色修正：原先一律銅色）。
              <span className="mb-3 flex flex-wrap gap-1.5">
                {parseTags(fields.category).map((tag) => (
                  <span
                    key={tag}
                    className="inline-block rounded-md border px-2.5 py-0.5 text-sm font-black tracking-[0.14em]"
                    style={{
                      color: categoryTabColor(tag),
                      borderColor: `color-mix(in srgb, ${categoryTabColor(tag)} 55%, transparent)`,
                    }}
                  >
                    {tag}
                  </span>
                ))}
              </span>
            )}
            <h1 className="break-words text-[40px] font-black leading-tight tracking-wide">
              {fullName(fields) || englishName(fields) || fields.company}
            </h1>
            {fullName(fields) && englishName(fields) && <p className="mt-1 text-base font-medium text-[var(--panel-dim)]">{englishName(fields)}</p>}
            <span aria-hidden="true" className="mt-5 block h-1 w-14 rounded-full bg-[var(--accent)]" />
            {[fields.company, fields.department, fields.title].filter(Boolean).length > 0 && (
              <p className="mt-4 text-lg font-bold leading-relaxed">
                {[fields.company, fields.department, fields.title].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          {/* 桌機側圖／手機全寬圖共用 DetailPhoto：切換名片時
              不露出上一張照片（2026-12-27 使用者選定）；顯示圖
              下載期間先露出同一張的縮圖預覽、載入完成換上
              （2026-12-28「請改善」，見 DetailPhoto.tsx）。 */}
          {previewUrl ? (
            <DetailPhoto
              src={previewUrl}
              thumbSrc={matchingDetailThumb(previewUrl, detailThumb)}
              variant="side"
              onOpen={() => setLightboxSrc(previewUrl)}
              onDisplaySettled={handleDetailDisplaySettled}
            />
          ) : cardPhotoPending ? (
            // 照片延後匯入待補佔位（2026-12-28）：桌機側圖位置
            // 先佔住，照片補齊後 refreshDetailPhoto 直接換上。
            <div
              role="status"
              aria-label="名片照片補齊中"
              className="relative z-10 hidden h-28 w-44 shrink-0 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)] text-sm text-[var(--panel-dim)] sm:flex"
            >
              <Loader2 size={22} className="animate-spin text-[var(--panel-accent)]" />
              照片補齊中…
            </div>
          ) : null}
        </div>
        {previewUrl ? (
          <DetailPhoto
            src={previewUrl}
            thumbSrc={matchingDetailThumb(previewUrl, detailThumb)}
            variant="full"
            onOpen={() => setLightboxSrc(previewUrl)}
            onDisplaySettled={handleDetailDisplaySettled}
          />
        ) : cardPhotoPending ? (
          <div
            role="status"
            aria-label="名片照片補齊中"
            className="flex h-40 flex-col items-center justify-center gap-2 border-t border-[var(--border)] bg-[var(--panel-bg)] text-base text-[var(--panel-dim)] sm:hidden"
          >
            <Loader2 size={24} className="animate-spin text-[var(--panel-accent)]" />
            照片補齊中…
          </div>
        ) : null}
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1.5 bg-[var(--accent)]" />
      </section>

      <nav aria-label="快速聯絡" className="mt-4 flex divide-x divide-[var(--panel-divider)] overflow-hidden rounded-[20px] border border-[var(--border)] bg-[var(--panel-bg)] shadow-[0_2px_10px_rgba(35,32,22,0.08),0_10px_28px_rgba(35,32,22,0.06)]">
        {canCall && needsPhonePicker(detailPhones) ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={
              detailPhones.length === 1
                ? "選擇撥打或傳簡訊"
                : "選擇電話"
            }
            className={quickActionEnabled}
            onClick={() =>
              setCallPicker({
                name:
                  fullName(fields) || englishName(fields) || fields.company,
                phones: detailPhones,
              })
            }
          >
            <Phone size={24} /> 撥打
          </button>
        ) : canCall && detailPhones.length === 1 && detailPhones[0] && telHref(detailPhones[0].value, detailPhones[0].ext) ? (
          <a
            className={quickActionEnabled}
            href={telHref(detailPhones[0].value, detailPhones[0].ext)}
            onClick={() => {
              const phone = detailPhones[0];
              if (!phone) return;
              logNativeProtocolClick(
                telHref(phone.value, phone.ext),
                "detail",
              );
            }}
            aria-label={
              detailPhones[0].ext
                ? `撥打${phoneTypeLabel(detailPhones[0].type)} ${toDisplayPhoneNumber(detailPhones[0].value)}，分機 ${detailPhones[0].ext}`
                : undefined
            }
          >
            <Phone size={24} /> 撥打
          </a>
        ) : (
          <span className={quickActionDisabled} aria-hidden="true"><Phone size={24} /> 撥打</span>
        )}
        {mailtoHref(firstEmail(fields)) ? (
          <a
            className={quickActionEnabled}
            href={mailtoHref(firstEmail(fields))}
            {...(!canCall
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
            onClick={(e) =>
              handleMailtoClick(e, mailtoHref(firstEmail(fields)), !canCall)
            }
          >
            <Mail size={24} /> Email
          </a>
        ) : (
          <span className={quickActionDisabled} aria-hidden="true"><Mail size={24} /> Email</span>
        )}
        {fullAddress(fields) ? (
          <a
            className={quickActionEnabled}
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress(fields))}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <MapPin size={24} /> 地圖
          </a>
        ) : (
          <span className={quickActionDisabled} aria-hidden="true"><MapPin size={24} /> 地圖</span>
        )}
        {webHref(firstUrl(fields)) ? (
          <a
            className={quickActionEnabled}
            href={webHref(firstUrl(fields))}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Globe size={24} /> 網站
          </a>
        ) : (
          <span className={quickActionDisabled} aria-hidden="true"><Globe size={24} /> 網站</span>
        )}
      </nav>

      <div role="tablist" aria-label="聯絡人內容" className="mt-6 flex border-b-2 border-[var(--border)]">
        {([
          ["info", "資訊"],
          ["background", "背景"],
          ["mail", "追蹤信"],
          ["share", "分享"],
        ] as [DetailTab, string][]).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={detailTab === tab}
            onClick={() => {
              logNav("tab-click", `tab=${detailTab}->${tab} ${navSnap()}`);
              setDetailTab(tab);
            }}
            className={`relative flex-1 px-2 py-3 text-base font-black tracking-wide ${detailTab === tab ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}
          >
            {label}
            {detailTab === tab && (
              <span aria-hidden="true" className="absolute inset-x-3 -bottom-[2px] h-[3px] rounded-full bg-[var(--accent)]" />
            )}
          </button>
        ))}
      </div>

      {detailTab === "info" && (
        <section aria-label="聯絡資訊" className="mt-4">
          <div className="paper-card overflow-hidden rounded-[var(--radius)]">
            {infoRows.length === 0 && !detailHydrating ? (
              <p className="px-5 py-8 text-base text-[var(--dim)]">還沒有聯絡資訊，點右上角「編輯」補上。</p>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {infoRows.map((row, rowIndex) => (
                  <li key={`${row.label}-${rowIndex}`} className={`flex gap-3 px-5 py-4 ${row.value.includes("\n") || row.label === "備註" ? "items-start" : "items-center"}`}>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-black tracking-[0.14em] text-[var(--dim)]">{row.label}</p>
                      {row.label === "備註" ? (
                        /* 備註是長文字顯示區塊：自動擴展至全部內容
                           （上限 480px／65vh，超出內部捲動），把手
                           可拖拉調整高度（AutoGrowText.tsx）。
                           whitespace-pre-line 保留換行顯示
                           （2026-12-25 使用者「備註不會正確顯示換行」）。 */
                        <ResizableTextBlock
                          key={`notes-display-${cardId ?? "new"}`}
                          label="備註"
                          text={row.value}
                          minHeight={30}
                          maxHeightPx={480}
                          maxHeightVh={65}
                          className="tnum whitespace-pre-line break-words text-lg font-medium"
                        />
                      ) : (
                        <p className="tnum whitespace-pre-line break-words text-lg font-medium">{row.value}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`複製${row.label}`}
                      onClick={() => void copyText(row.value, row.label)}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)]"
                    >
                      <Copy size={20} />
                    </button>
                  </li>
                ))}
                {/* 摘要版補齊狀態列（2027-01-02 先顯示快取）：
                    已顯示的電話／Email／標籤是正確值，其餘
                    欄位（地址／備註等）補齊後接在後面出現；
                    失敗時保留摘要並提供重試。 */}
                {detailHydrating && (
                  <li className="flex items-center gap-3 px-5 py-4">
                    {detailHydrationFailed ? (
                      <>
                        <p role="alert" className="min-w-0 flex-1 text-base text-[var(--danger)]">
                          完整資料載入失敗，目前只顯示摘要。
                        </p>
                        <button
                          type="button"
                          className={secondaryBtn}
                          onClick={retryHydrateCard}
                        >
                          <RefreshCw size={18} /> 重試載入
                        </button>
                      </>
                    ) : (
                      <p role="status" className="flex items-center gap-2 text-base text-[var(--dim)]">
                        <Loader2 size={20} className="animate-spin text-[var(--accent)]" />
                        其餘欄位載入中…
                      </p>
                    )}
                  </li>
                )}
              </ul>
            )}
          </div>

        </section>
      )}

      {detailTab === "background" && (
        <section aria-label="背景資訊" className={`${panelClass} mt-4`}>
          {/* 主要 btn 一律在左（2026-12-27 使用者）：查詢按鈕
              移到列首、標題在其右，不再靠右對齊。 */}
          <div className="flex flex-wrap items-center gap-2">
            {/* 深入查詢 pending 中仍可按重新查詢：新查詢取代舊
                attempt（2026-12-27 使用者），舊任務晚寫回會被
                忽略；只有快速搜尋進行中才停用。 */}
            <button
              type="button"
              className={primaryBtn}
              onClick={handleResearch}
              disabled={
                detailHydrating ||
                (cardId !== null && inlineResearchIds.has(cardId)) ||
                // A save in flight blocks only its own card/draft,
                // not querying another card meanwhile.
                (save.isPending && (save.variables?.id ?? null) === cardId)
              }
            >
              {cardId !== null && inlineResearchIds.has(cardId) ? <Loader2 size={20} className="animate-spin" /> : <UserRoundSearch size={20} />}
              {cardId !== null && inlineResearchIds.has(cardId)
                ? "搜尋中…"
                : fields.background || deepResearch?.phase === "pending"
                  ? "重新查詢"
                  : "查詢背景"}
            </button>
            <h2 className="text-xl font-black tracking-wide">人物與公司背景</h2>
          </div>
          {deepResearch !== null && (
            <p className="mt-3 text-base leading-relaxed text-[var(--dim)]" role="status">
              {deepResearch.phase === "pending"
                ? "深入查詢中，完成後自動更新通知；等太久可按重新查詢。"
                : deepResearch.phase === "kept"
                  ? "查無新資料，保留先前結果；可重新查詢。"
                  : deepResearch.phase === "stale"
                    ? "名片資訊已變更，背景可能過期，建議重新查詢。"
                    : "上次查詢未完成，保留先前結果；可重新查詢。"}
            </p>
          )}
          {fields.background ? (
            <>
              <label htmlFor="field-background" className="sr-only">背景摘要（可編輯）</label>
              <AutoGrowTextarea
                key={`background-${cardId ?? "new"}`}
                label="背景摘要"
                id="field-background"
                ariaLabel="背景摘要"
                rows={8}
                fieldProps={FIELDS.saveCard.fields.background}
                wrapperClassName="mt-4"
                className={`${inputClass} leading-relaxed`}
                value={fields.background}
                onChange={(value) => set("background", value)}
                minHeight={144}
                maxHeightPx={640}
                maxHeightVh={75}
              />
              {sources.length > 0 && (
                <ul className="mt-3 space-y-1.5 text-sm">
                  {sources.map((s, i) => (
                    <li key={s.url}>
                      [{i + 1}]{" "}
                      {httpsHref(s.url) ? (
                        <a href={httpsHref(s.url)} target="_blank" rel="noopener noreferrer" data-compact-touch className="break-all font-medium text-[var(--accent)] underline">
                          {s.title}
                        </a>
                      ) : (
                        <span className="break-all">{s.title}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" className={`${secondaryBtn} mt-4`} onClick={handleSave} disabled={save.isPending}>
                <Save size={18} /> 儲存摘要修改
              </button>
            </>
          ) : detailHydrating ? (
            detailHydrationFailed ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <p role="alert" className="text-base leading-relaxed text-[var(--danger)]">
                  完整資料載入失敗，背景尚未載入。
                </p>
                <button
                  type="button"
                  className={secondaryBtn}
                  onClick={retryHydrateCard}
                >
                  <RefreshCw size={18} /> 重試載入
                </button>
              </div>
            ) : (
              <p role="status" className="mt-3 flex items-center gap-2 text-base leading-relaxed text-[var(--dim)]">
                <Loader2 size={20} className="animate-spin text-[var(--accent)]" />
                完整資料載入中…
              </p>
            )
          ) : (
            <p className="mt-3 text-base leading-relaxed text-[var(--dim)]">
              從公開網路整理人物與公司背景，附來源；查不到會直接說明。
            </p>
          )}
        </section>
      )}

      {detailTab === "mail" && (
        <section aria-label="追蹤信草稿" className={`${panelClass} mt-4`}>
          <h2 className="text-xl font-black tracking-wide">追蹤信草稿</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="mail-purpose" className={labelClass}>想提到的事（選填）</label>
              <input
                id="mail-purpose"
                aria-label="寫信目的"
                placeholder="例如：在資安研討會認識，想約下週通話聊合作"
                {...FIELDS.draftEmail.purpose}
                className={inputClass}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="mail-tone" className={labelClass}>語氣</label>
              <select
                id="mail-tone"
                aria-label="信件語氣"
                className={inputClass}
                value={tone}
                onChange={(e) => setTone(e.target.value as typeof tone)}
              >
                <option value="正式禮貌">正式禮貌</option>
                <option value="親切自然">親切自然</option>
                <option value="簡潔俐落">簡潔俐落</option>
              </select>
            </div>
            <SenderHistoryField
              field="name"
              id="sender-name"
              label="您的姓名（署名）"
              ariaLabel="您的姓名"
              value={senderName}
              history={senderQuery.data?.history.name ?? []}
              open={openSenderField === "name"}
              fieldProps={FIELDS.draftEmail.senderName}
              inputClass={inputClass}
              labelClass={labelClass}
              onChange={(value) => changeSenderField("name", value, setSenderName)}
              onFocus={() => focusSenderField("name")}
              onSelect={(value) => selectSenderHistory("name", value, setSenderName)}
              onDelete={(value) => deleteSenderHistory("name", value)}
              onBlurCommit={() => commitSenderField("name")}
              onClose={(refocus) => closeSenderHistory("name", refocus)}
            />
            <SenderHistoryField
              field="company"
              id="sender-company"
              label="您的公司"
              ariaLabel="您的公司"
              value={senderCompany}
              history={senderQuery.data?.history.company ?? []}
              open={openSenderField === "company"}
              fieldProps={FIELDS.draftEmail.senderCompany}
              inputClass={inputClass}
              labelClass={labelClass}
              onChange={(value) => changeSenderField("company", value, setSenderCompany)}
              onFocus={() => focusSenderField("company")}
              onSelect={(value) => selectSenderHistory("company", value, setSenderCompany)}
              onDelete={(value) => deleteSenderHistory("company", value)}
              onBlurCommit={() => commitSenderField("company")}
              onClose={(refocus) => closeSenderHistory("company", refocus)}
            />
            <SenderHistoryField
              field="title"
              id="sender-title"
              label="您的職稱"
              ariaLabel="您的職稱"
              value={senderTitle}
              history={senderQuery.data?.history.title ?? []}
              open={openSenderField === "title"}
              fieldProps={FIELDS.draftEmail.senderTitle}
              inputClass={inputClass}
              labelClass={labelClass}
              onChange={(value) => changeSenderField("title", value, setSenderTitle)}
              onFocus={() => focusSenderField("title")}
              onSelect={(value) => selectSenderHistory("title", value, setSenderTitle)}
              onDelete={(value) => deleteSenderHistory("title", value)}
              onBlurCommit={() => commitSenderField("title")}
              onClose={(refocus) => closeSenderHistory("title", refocus)}
            />
          </div>
          {senderQuery.isError && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <p role="alert" className="text-base text-[var(--danger)]">
                署名讀取失敗，暫用本機值；輸入後再存伺服器。
              </p>
              <button
                type="button"
                className={secondaryBtn}
                onClick={() => void senderQuery.refetch()}
              >
                重新讀取署名
              </button>
            </div>
          )}
          <div className="mt-5 flex flex-col flex-wrap gap-2 sm:flex-row sm:items-center">
            <button
              type="button"
              className={`${primaryBtn} w-full py-3.5 text-lg sm:w-auto sm:px-8`}
              onClick={() => {
                // Commit any just-typed signature into the
                // server history before drafting (draftEmail also
                // records the used values server-side).
                for (const field of [...senderDirtyRef.current]) {
                  commitSenderField(field);
                }
                draft.mutate({
                  id: cardId,
                  session: cardSessionRef.current,
                  fields,
                  purpose,
                  tone,
                  senderName,
                  senderCompany,
                  senderTitle,
                });
              }}
              disabled={draft.isPending || detailHydrating}
            >
              {draft.isPending ? <Loader2 size={22} className="animate-spin" /> : <Sparkles size={22} />}
              {draft.isPending ? "草擬中…" : fields.emailBody ? "重新草擬" : "草擬追蹤信"}
            </button>
            {confirmClearDraft ? (
              <>
                <p className="w-full text-base font-black sm:w-auto">
                  確定清空主旨、內文與想提到的事？
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={dangerBtn}
                    disabled={save.isPending || draft.isPending}
                    onClick={handleClearDraft}
                  >
                    {save.isPending ? (
                      <Loader2 size={18} className="animate-spin" />
                    ) : (
                      <Trash2 size={18} />
                    )}{" "}
                    {save.isPending ? "清空中…" : "確定清空"}
                  </button>
                  <button
                    type="button"
                    className={`${secondaryBtn} py-3`}
                    disabled={save.isPending}
                    onClick={() => setConfirmClearDraft(false)}
                  >
                    取消
                  </button>
                </div>
              </>
            ) : (
              <button
                type="button"
                className={`${secondaryBtn} w-full py-3.5 text-[var(--danger)] sm:w-auto`}
                disabled={
                  detailHydrating ||
                  (!fields.emailSubject && !fields.emailBody && !purpose) ||
                  save.isPending ||
                  draft.isPending
                }
                onClick={() => setConfirmClearDraft(true)}
              >
                <Trash2 size={18} /> 清空草稿
              </button>
            )}
          </div>

          {detailHydrating &&
            (detailHydrationFailed ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <p role="alert" className="text-base text-[var(--danger)]">
                  完整資料載入失敗，追蹤信草稿尚未載入。
                </p>
                <button
                  type="button"
                  className={secondaryBtn}
                  onClick={retryHydrateCard}
                >
                  <RefreshCw size={18} /> 重試載入
                </button>
              </div>
            ) : (
              <p role="status" className="mt-3 flex items-center gap-2 text-base text-[var(--dim)]">
                <Loader2 size={20} className="animate-spin text-[var(--accent)]" />
                完整資料載入中…
              </p>
            ))}

          {(fields.emailSubject || fields.emailBody) && (
            <div className="mt-6 space-y-4 border-t border-[var(--border)] pt-5">
              <div>
                <label htmlFor="mail-subject" className={labelClass}>主旨</label>
                <input
                  id="mail-subject"
                  aria-label="信件主旨"
                  {...FIELDS.saveCard.fields.emailSubject}
                  className={inputClass}
                  value={fields.emailSubject}
                  onChange={(e) => set("emailSubject", e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="mail-body" className={labelClass}>內文</label>
                <AutoGrowTextarea
                  key={`mail-${cardId ?? "new"}`}
                  label="信件內文"
                  id="mail-body"
                  ariaLabel="信件內文"
                  rows={10}
                  fieldProps={FIELDS.saveCard.fields.emailBody}
                  className={`${inputClass} leading-relaxed`}
                  value={fields.emailBody}
                  onChange={(value) => set("emailBody", value)}
                  minHeight={180}
                  maxHeightPx={640}
                  maxHeightVh={75}
                />
              </div>
              {/* 三按鈕等寬整齊排列（2026-12-26 使用者「調整
                  一下版面」）：手機全寬堆疊、寬版面等寬並排，
                  不再依文字長度參差。 */}
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  className={`${secondaryBtn} w-full min-w-0 flex-1`}
                  onClick={() => void copyText(`主旨：${fields.emailSubject}\n\n${fields.emailBody}`, "追蹤信")}
                >
                  <Copy size={18} /> 複製信件
                </button>
                {mailtoHref(firstEmail(fields), fields.emailSubject, fields.emailBody) && (
                  <a
                    className={`${secondaryBtn} w-full min-w-0 flex-1`}
                    href={mailtoHref(firstEmail(fields), fields.emailSubject, fields.emailBody)}
                    {...(!canCall
                      ? { target: "_blank", rel: "noopener noreferrer" }
                      : {})}
                    onClick={(e) =>
                      handleMailtoClick(
                        e,
                        mailtoHref(firstEmail(fields), fields.emailSubject, fields.emailBody),
                        !canCall,
                      )
                    }
                  >
                    <Mail size={18} /> 用郵件 App 開啟
                  </a>
                )}
                <button type="button" className={`${secondaryBtn} w-full min-w-0 flex-1`} onClick={handleSave} disabled={save.isPending}>
                  <Save size={18} /> 儲存草稿修改
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {detailTab === "share" && (
        <section aria-label="QR Code 與分享" className={`${panelClass} mt-4`}>
          {/* 摘要版補齊完成前不產生 QR／vCard，避免分享到
              缺地址／備註等欄位的不完整名片。 */}
          {detailHydrating ? (
            detailHydrationFailed ? (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <p role="alert" className="text-base text-[var(--danger)]">
                  完整資料載入失敗，無法產生 QR Code。
                </p>
                <button
                  type="button"
                  className={secondaryBtn}
                  onClick={retryHydrateCard}
                >
                  <RefreshCw size={18} /> 重試載入
                </button>
              </div>
            ) : (
              <p role="status" className="flex items-center justify-center gap-2 py-8 text-base text-[var(--dim)]">
                <Loader2 size={20} className="animate-spin text-[var(--accent)]" />
                完整資料載入中…
              </p>
            )
          ) : (
            <>
          <div className="flex flex-col items-center text-center">
            {/* No padding here: the QR svg already carries its own
                4-module white quiet zone (addQrQuietZone); container
                padding would stack a second white border around it
                (user report 2026-12-25:「重複加了兩層白邊」). The
                container only supplies the white ground showing
                through the quiet zone, the ink frame and the shadow.
                [&>svg]:block kills the inline-svg baseline gap that
                would otherwise add an uneven white strip below. */}
            <div ref={qrRef} className="rounded-2xl border-2 border-[var(--ink)] bg-white shadow-[0_10px_28px_rgba(35,32,22,0.16)] [&>svg]:block">
              {(() => {
                // Self-assembled QR bitstream with an ECI 26 (UTF-8)
                // header (qrCode.ts; user 2026-12-26「請換函式庫或
                // 自己組裝 QR 位元流」). Capacity at level L with the
                // ECI header is 2952 UTF-8 bytes; past it the encoder
                // returns null and long notes fall back to the .VCF.
                // The svg viewBox is the bare module grid (0 0 N N);
                // addQrQuietZone expands it to the single white quiet
                // zone, and PNG/SVG export clone this same node, so
                // all three carry the identical ECI bitstream.
                const qr = qrCode;
                return qr === null ? (
                  <p className="flex h-[200px] w-[200px] items-center justify-center px-4 text-center text-base text-[#22262d]">
                    資料過長，無法產生 QR Code，請改用
                    {willShareFile("contact.vcf", "text/vcard;charset=utf-8") ? "「分享 .VCF」" : "下載 .VCF"}。
                  </p>
                ) : (
                  <svg
                    viewBox={`0 0 ${qr.size} ${qr.size}`}
                    width={200}
                    height={200}
                    role="img"
                    aria-label="名片 QR Code"
                  >
                    <rect x={0} y={0} width={qr.size} height={qr.size} fill="#ffffff" />
                    <path d={qrPath} fill="#000000" />
                  </svg>
                );
              })()}
            </div>
            <p className="mt-4 text-xl font-black tracking-wide">{displayName}</p>
            <p className="mt-1 max-w-sm text-base text-[var(--dim)]">
              掃描 QR Code (vCard 3.0) 即可加入通訊錄
            </p>
          </div>
          {/* Two equal-width rows (user 2026-12-25:「上列 btn 分享
              .PNG／分享 .SVG，下列 btn 分享 .VCF／複製 .VCF」):
              QR image formats on top, vCard share/download and copy
              below. Labels read 分享 only when the press will open
              the system share sheet, otherwise 下載 (willShareFile)
              — mobile 分享 .VCF, desktop 下載 .VCF. 複製 .VCF
              copies the vCard text itself, not a contact summary. */}
          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              type="button"
              className={`${primaryBtn} whitespace-nowrap`}
              onClick={downloadQrPng}
            >
              <QrCode size={18} />{" "}
              {willShareFile("qr.png", "image/png", IMAGE_SHARE_TYPES) ? "分享 .PNG" : "下載 .PNG"}
            </button>
            <button
              type="button"
              className={`${secondaryBtn} whitespace-nowrap`}
              onClick={downloadQrSvg}
            >
              <QrCode size={18} />{" "}
              {willShareFile("qr.svg", "image/svg+xml", SVG_SHARE_TYPES) ? "分享 .SVG" : "下載 .SVG"}
            </button>
            <button
              type="button"
              className={`${secondaryBtn} whitespace-nowrap`}
              onClick={downloadVcf}
            >
              {willShareFile("contact.vcf", "text/vcard;charset=utf-8") ? (
                <>
                  <Share2 size={18} /> 分享 .VCF
                </>
              ) : (
                <>
                  <Download size={18} /> 下載 .VCF
                </>
              )}
            </button>
            <button
              type="button"
              className={`${secondaryBtn} whitespace-nowrap`}
              onClick={() =>
                void copyText(buildVCard(fields, cardUpdatedAt), " .VCF")
              }
            >
              <Copy size={18} /> 複製 .VCF
            </button>
          </div>
            </>
          )}
        </section>
      )}
    </>
  );

  // 燈箱分享按鈕文字／圖示對齊實際交付（手機分享、桌機
  // 下載，同 willShareFile 規則）；實際檔名／type 要等
  // blob 抓到才知道，判定只看名稱與 type 類別，用代表值。
  const lightboxPhotoWillShare = willShareFile(
    "名片.jpg",
    "image/jpeg",
    IMAGE_SHARE_TYPES,
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div
        className={fontScale < 1 ? "font-scale-small" : undefined}
        style={{ zoom: fontScale } as CSSProperties}
      >
        {(notice || researchToasts.length > 0) && (
          // z-[60] 高於燈箱（z-50，2027-01-02 燈箱分享圖片）：
          // 在燈箱內分享／下載的結果通知要看得到，不能被燈箱蓋住。
          <div className="fixed inset-x-4 top-safe-offset-3 z-[60] mx-auto flex max-w-xl flex-col gap-2">
            {notice && (
              <div
                role={noticeIsError ? "alert" : "status"}
                className={`flex items-start gap-2 rounded-2xl border px-5 py-3.5 text-base font-medium text-[var(--panel-text)] shadow-[0_14px_34px_rgba(35,32,22,0.40)] ${
                  noticeIsError
                    ? "border-[var(--danger)]/60 bg-[color-mix(in_srgb,var(--danger)_12%,var(--panel-bg))]"
                    : "border-[var(--panel-accent)]/40 bg-[var(--panel-bg)]"
                }`}
              >
                {noticeIsError && (
                  <TriangleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--danger)]" />
                )}
                <p className="flex-1">{notice}</p>
                <button type="button" aria-label="關閉訊息" data-compact-touch onClick={() => setNotice("")} className="shrink-0 p-1">
                  <X size={20} />
                </button>
              </div>
            )}
            {/* One toast per finished background query, stacked so
                concurrent completions never overwrite each other. */}
            {researchToasts.map((toast) => (
              <div
                key={toast.key}
                role={toast.isError ? "alert" : "status"}
                className={`flex items-start gap-2 rounded-2xl border px-5 py-3.5 text-base font-medium text-[var(--panel-text)] shadow-[0_14px_34px_rgba(35,32,22,0.40)] ${
                  toast.isError
                    ? "border-[var(--danger)]/60 bg-[color-mix(in_srgb,var(--danger)_12%,var(--panel-bg))]"
                    : "border-[var(--panel-accent)]/40 bg-[var(--panel-bg)]"
                }`}
              >
                {toast.isError && (
                  <TriangleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--danger)]" />
                )}
                <p className="flex-1">{toast.message}</p>
                <button type="button" aria-label="關閉訊息" data-compact-touch onClick={() => dismissResearchToast(toast.key)} className="shrink-0 p-1">
                  <X size={20} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 照片背景補齊進度橫幅（2026-12-28「照片延後」）：文字
            匯入完成後使用者可離開設定頁查詢名片，進度與停止鈕
            跟著顯示在底部導覽上方；設定頁本身已有進度區，不重複。 */}
        {importProgress?.phase === "photos" && view !== "settings" && (
          <div className="fixed inset-x-4 bottom-toast-offset z-30 mx-auto max-w-xl rounded-2xl border border-[var(--panel-accent)]/40 bg-[var(--panel-bg)] px-5 py-3.5 text-[var(--panel-text)] shadow-[0_14px_34px_rgba(35,32,22,0.40)]">
            <div className="flex items-center gap-3">
              <Loader2 size={20} className="shrink-0 animate-spin text-[var(--panel-accent)]" />
              <p aria-live="polite" className="tnum flex-1 text-base font-medium">
                照片背景補齊中，已補 {importProgress.done} / {importProgress.total} 張，請勿關閉頁面。
              </p>
              <button
                type="button"
                aria-label="停止補照片"
                data-compact-touch
                disabled={importStopping}
                onClick={() => {
                  importCancelRef.current = true;
                  setImportStopping(true);
                }}
                className="shrink-0 rounded-lg px-2 py-1 text-base font-bold text-[var(--panel-accent)] disabled:opacity-50"
              >
                {importStopping ? "停止中…" : "停止"}
              </button>
            </div>
            <div
              role="progressbar"
              aria-label="照片補齊進度"
              aria-valuemin={0}
              aria-valuemax={importProgress.total}
              aria-valuenow={importProgress.done}
              className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--panel-chip-bg)]"
            >
              <div
                className="h-full rounded-full bg-[var(--panel-accent)] transition-[width] duration-300"
                style={{
                  width: `${importProgress.total > 0 ? Math.round((importProgress.done / importProgress.total) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* 底部留白跟著底部區域高度：固定區至多一列（圖示列
            或固定儲存列），子頁（詳情／設定）無底部列。手動
            新增的儲存／取消列在表單末尾，靠這段留白不被圖示
            列遮住。 */}
        <main
          className={`mx-auto max-w-5xl px-4 ${
            showFixedSaveBar || showBottomNav ? "pb-32" : "pb-12"
          }`}
        >
          {view === "list" && listView}
          {view === "scan" && scanView}
          {view === "edit" && editView}
          {view === "detail" && (
            <>
              {/* 左右滑動換名片的容器：touch-action pan-y 讓垂直捲動
                 照常由瀏覽器處理，水平拖曳則以 pointer 事件送達
                 上面的手勢判定。md 以上左右留白，給桌機的上一張／
                 下一張箭頭（固定在兩側）讓出位置不遮內容。 */}
              <div
                ref={detailSwipeRef}
                className="md:px-14"
                style={{ touchAction: "pan-y" }}
                {...detailSwipeHandlers}
              >
                {restoringCardId !== null && restoringCardId === cardId ? (
                  <div
                    role="status"
                    className="paper-card mt-4 flex items-center justify-center gap-3 rounded-[24px] px-6 py-16 text-base font-bold text-[var(--dim)]"
                  >
                    <Loader2 size={24} className="animate-spin" />
                    載入名片中…
                  </div>
                ) : (
                  detailView
                )}
              </div>
              {/* 桌機上一張／下一張箭頭（2026-12-26 使用者：手機
                  左右滑動，桌機在左右兩側放箭頭）：順序與滑動相同
                  （detailOrderIds），首末張停用；手機不顯示，維持
                  滑動。固定在畫面兩側垂直置中，捲到背景分頁觸發
                  查詢後也能直接切下一張繼續查詢。 */}
              {detailIndex >= 0 && detailOrderIds.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="上一張名片"
                    title="上一張名片"
                    disabled={detailIndex <= 0}
                    onClick={() => switchCard(-1, false)}
                    style={{ left: "max(0.75rem, calc(50% - 35.5rem))" }}
                    className="paper-card fixed top-1/2 z-20 hidden h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full disabled:opacity-35 md:flex"
                  >
                    <ChevronLeft size={26} />
                  </button>
                  <button
                    type="button"
                    aria-label="下一張名片"
                    title="下一張名片"
                    disabled={detailIndex >= detailOrderIds.length - 1}
                    onClick={() => switchCard(1, false)}
                    style={{ right: "max(0.75rem, calc(50% - 35.5rem))" }}
                    className="paper-card fixed top-1/2 z-20 hidden h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full disabled:opacity-35 md:flex"
                  >
                    <ChevronRight size={26} />
                  </button>
                </>
              )}
            </>
          )}
          {view === "settings" && settingsView}
        </main>

        {lightboxSrc && (
          <PhotoLightbox
            src={lightboxSrc}
            alt="名片照片"
            onClose={() => setLightboxSrc(null)}
            onShareImage={() => void shareLightboxPhoto()}
            shareImageLabel={
              lightboxPhotoWillShare ? "分享圖片" : "下載圖片"
            }
            shareImageKind={lightboxPhotoWillShare ? "share" : "download"}
            shareImageBusy={sharingLightboxPhoto}
          />
        )}

        {hiddenInputs}

        {callPicker && (
          <DialogShell label="選擇電話" onCancel={() => setCallPicker(null)}>
            <p className="text-lg font-black">選擇電話</p>
            {callPicker.name && (
              <p className="mt-1 break-words text-base text-[var(--dim)]">
                {callPicker.name}
              </p>
            )}
            <ul className="mt-4 max-h-[60vh] divide-y divide-[var(--border)] overflow-y-auto rounded-2xl border border-[var(--border)]">
              {callPicker.phones.map((phone, phoneIndex) => {
                const display = toDisplayPhoneNumber(phone.value);
                const label = phoneTypeLabel(phone.type);
                const sms = canSendSms(phone);
                return (
                  <li
                    key={`${phone.type}-${phone.value}-${phone.ext}-${phoneIndex}`}
                    className="px-4 py-4"
                  >
                    <div className="flex items-center gap-3">
                      <span
                        aria-hidden="true"
                        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                      >
                        <Phone size={20} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-black tracking-[0.14em] text-[var(--dim)]">
                          {label}
                        </span>
                        <span className="tnum block break-words text-lg font-bold leading-snug">
                          {display}
                          {phone.ext && (
                            <span className="text-base font-bold text-[var(--dim)]">
                              {" "}
                              分機 {phone.ext}
                            </span>
                          )}
                        </span>
                      </span>
                    </div>
                    {/* 每支都有撥打（原生 tel: 連結不攔截，
                        帶分機暫停逗號，點擊只寫診斷紀錄）；
                        僅手機類型另有簡訊（原生 sms:，不帶
                        分機），公司／住家／客服專線不顯示
                        簡訊。 */}
                    <div
                      className={`mt-3 grid gap-2 ${sms && smsHref(phone.value) ? "grid-cols-2" : "grid-cols-1"}`}
                    >
                      {telHref(phone.value, phone.ext) && (
                        <a
                          href={telHref(phone.value, phone.ext)}
                          onClick={() => {
                            logNativeProtocolClick(
                              telHref(phone.value, phone.ext),
                              "picker",
                            );
                            setCallPicker(null);
                          }}
                          aria-label={`撥打${label} ${display}${phone.ext ? `，分機 ${phone.ext}` : ""}`}
                          className={`${primaryBtn} min-h-12`}
                        >
                          <Phone size={20} aria-hidden="true" /> 撥打
                        </a>
                      )}
                      {sms && smsHref(phone.value) && (
                        <a
                          href={smsHref(phone.value)}
                          onClick={() => {
                            logNativeProtocolClick(
                              smsHref(phone.value),
                              "picker",
                            );
                            setCallPicker(null);
                          }}
                          aria-label={`傳簡訊給${label} ${display}`}
                          className="flex min-h-12 items-center justify-center gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-6 py-3 text-base font-black text-[var(--accent-strong)]"
                        >
                          <MessageSquare size={20} aria-hidden="true" /> 簡訊
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              className={`${secondaryBtn} mt-5 w-full py-3`}
              onClick={() => setCallPicker(null)}
            >
              取消
            </button>
          </DialogShell>
        )}

        {confirmDelete && cardId !== null && view === "edit" && (
          <DialogShell
            label="刪除這張名片"
            alert
            cancelDisabled={remove.isPending}
            onCancel={() => setConfirmDelete(false)}
          >
            <p className="text-lg font-black">確定刪除這張名片？</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                className={`${dangerBtn} flex-1`}
                disabled={remove.isPending}
                onClick={() => {
                  // 確認當下再擋一次（2027-01-02「補齊前也擋
                  // 刪除」）：確認框開著期間狀態若變回摘要版，
                  // 不執行刪除。
                  if (detailHydrationBlocks(detailHydration, cardId)) {
                    setConfirmDelete(false);
                    setNotice(
                      detailHydration?.status === "failed"
                        ? "完整資料尚未載入，請先重試載入再刪除。"
                        : "完整資料載入中，請稍候再刪除。",
                      NOTICE_ERROR_MS,
                    );
                    return;
                  }
                  remove.mutate(cardId);
                }}
              >
                <Trash2 size={18} /> 確定刪除
              </button>
              <button
                type="button"
                className={`${secondaryBtn} flex-1 py-3`}
                disabled={remove.isPending}
                onClick={() => setConfirmDelete(false)}
              >
                取消
              </button>
            </div>
          </DialogShell>
        )}

        {confirmLeave && (
          <DialogShell label="未儲存的修改" alert onCancel={cancelLeaveDetail}>
            <p className="text-lg font-black">有未儲存的修改</p>
            <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
              背景摘要、追蹤信或寫信目的尚未儲存，離開會放棄這些修改。
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                className={`${dangerBtn} flex-1`}
                onClick={confirmDiscardAndLeave}
              >
                放棄修改離開
              </button>
              <button
                type="button"
                className={`${secondaryBtn} flex-1 py-3`}
                onClick={cancelLeaveDetail}
              >
                留下繼續編輯
              </button>
            </div>
          </DialogShell>
        )}

        {confirmDiscardManual && (
          <DialogShell
            label="未儲存的名片內容"
            alert
            onCancel={cancelDiscardManual}
          >
            <p className="text-lg font-black">有未儲存的名片內容</p>
            <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
              手動新增的內容尚未儲存，離開會放棄這些內容。
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                className={`${dangerBtn} flex-1`}
                onClick={confirmDiscardManualAndLeave}
              >
                放棄內容離開
              </button>
              <button
                type="button"
                className={`${secondaryBtn} flex-1 py-3`}
                onClick={cancelDiscardManual}
              >
                留下繼續編輯
              </button>
            </div>
          </DialogShell>
        )}

        {delivery && (
          <DeliveryDialog
            filename={delivery.filename}
            url={delivery.url}
            canShare={delivery.canShare}
            aboveLightbox={lightboxSrc !== null}
            onShare={() => void shareDelivery()}
            onClose={closeDelivery}
          />
        )}

        {/* 底部固定區（一致性原則）：三大功能顯示圖示列，
            確認／編輯子頁顯示固定儲存列，詳情／設定子頁兩者
            皆無，任一時刻至多一列。手動新增的儲存／取消列在
            表單末尾隨頁捲動（下方已有圖示列，2026-12-27 使用
            者「不要再固定在底部，太佔空間」）。兩列下內距用
            pb-bottom-bar 封頂安全區（見 theme.css），不再整段
            留白主畫面指示條區。 */}
        {(showFixedSaveBar || showBottomNav) && (
          <div className="fixed inset-x-0 bottom-0 z-20">
            {showFixedSaveBar && (
              <div className="border-t border-[var(--border)] bg-[var(--bg)]/95 pb-bottom-bar backdrop-blur">
                <div className="mx-auto max-w-5xl px-4 py-3">
                  {saveActionRow}
                </div>
              </div>
            )}
            {showBottomNav && (
              <BottomNav
                view={view}
                total={total}
                scanQueueCount={scanQueueActiveCount(scanQueue)}
                onList={() => {
                  logNav("nav-click", `target=list-bottom ${navSnap()}`);
                  if (view === "list") {
                    goTop();
                    return;
                  }
                  // 手動新增未儲存先確認放棄；確認後清空草稿
                  // 再回名片夾。掃描切回維持原行為不清空。
                  guardLeaveManual(() => {
                    if (view === "edit") resetForm();
                    setView("list");
                    goTop();
                  });
                }}
                onScan={() => {
                  if (view === "scan") {
                    goTop();
                    return;
                  }
                  guardLeaveManual(startScan);
                }}
                onManual={() => {
                  // 已在手動新增：不重置草稿，只回頂部。
                  if (view === "edit") {
                    goTop();
                    return;
                  }
                  startManual();
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function DeliveryDialog({
  filename,
  url,
  canShare,
  aboveLightbox,
  onShare,
  onClose,
}: {
  filename: string;
  url: string;
  canShare: boolean;
  aboveLightbox: boolean;
  onShare: () => void;
  onClose: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const overlayId = Symbol("delivery");
    const popOverlay = pushOverlay(overlayId);
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const container = containerRef.current;
    const focusables = () =>
      container
        ? Array.from(
            container.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    const initial = focusables()[0] ?? container;
    initial?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (!isTopOverlay(overlayId)) return;
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab" && overlayDepth() > 1) {
        const items = focusables();
        if (items.length === 0) {
          e.preventDefault();
          container?.focus();
          return;
        }
        const current = document.activeElement as HTMLElement | null;
        const nextIdx = nextTrapFocusIndex(
          items.length,
          current ? items.indexOf(current) : -1,
          e.shiftKey,
        );
        if (nextIdx >= 0) {
          e.preventDefault();
          items[nextIdx]?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      popOverlay();
      window.removeEventListener("keydown", onKey);
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  return (
    // 燈箱開啟時 z-[60] 高於燈箱（z-50）；一般頁面 z-[35] 低於
    // DialogShell（z-40），避免開啟模態對話框時被已設 inert 的底條壓住。
    <div
      ref={containerRef}
      role="dialog"
      aria-label="檔案儲存"
      tabIndex={-1}
      className={`fixed inset-x-4 bottom-toast-offset ${aboveLightbox ? "z-[60]" : "z-[35]"} mx-auto max-w-xl rounded-2xl border border-[var(--panel-accent)]/40 bg-[var(--panel-bg)] px-5 py-4 text-[var(--panel-text)] shadow-[0_14px_34px_rgba(35,32,22,0.40)] outline-none`}
    >
      <p className="break-all text-base font-bold">{filename}</p>
      <p className="mt-1 text-sm text-[var(--panel-dim)]">
        {canShare
          ? "選擇儲存位置，例如「儲存到檔案」存進「檔案」App。"
          : "點「下載檔案」將檔案存到這台裝置。"}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {canShare && (
          <button
            type="button"
            onClick={onShare}
            className="inline-flex items-center gap-2 rounded-2xl border border-transparent bg-[var(--panel-accent)] px-5 py-2.5 text-base font-black text-[var(--on-panel-accent)]"
          >
            <Share2 size={18} /> 分享檔案
          </button>
        )}
        <a
          href={url}
          download={filename}
          className="inline-flex items-center gap-2 rounded-2xl border border-[var(--panel-dim)]/50 px-5 py-2.5 text-base font-bold text-[var(--panel-text)]"
        >
          <Download size={18} /> 下載檔案
        </a>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-2 rounded-2xl border border-transparent px-5 py-2.5 text-base font-bold text-[var(--panel-dim)]"
        >
          關閉
        </button>
      </div>
    </div>
  );
}
