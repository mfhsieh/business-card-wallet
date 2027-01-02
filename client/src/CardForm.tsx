// 手動新增／確認名片資訊／編輯名片共用的同一張表單
// （2026-12-27 使用者「手動新增頁和編輯名片頁的多數功能，
// 幾乎一樣。共通處務必共用，避免不一致」）。
//
// 三種 mode（deriveForm.ts cardFormMode）共用這裡的全部：
// 抬頭版式、名片照片區塊（縫線框住照片四邊，見下）、照片
// 操作（裁切／還原／旋轉／重新辨識／換照片／刪除）、
// 01 基本資料、02 聯絡方式、03 地址、04 標籤（含「建議
// 產業標籤」按鈕，2026-12-31 使用者要求）、05 備註
// （標籤與備註原同在 04，2026-12-31 使用者「拆兩個區塊
// 會不會比較好」後拆開：標籤是可複選的分類、備註是自由
// 文字，性質不同）。
// mode 只影響抬頭文字（cardFormTitle／Subtitle）；其餘差異
// 由呼叫端以 props 明確傳入，且僅限必要者：返回鈕（導覽
// 一致性：手動新增是三大功能之一不顯示，確認／編輯是子頁
// 顯示 <）、抬頭右側動作（既有名片是刪除垃圾桶、新名片是
// 設定齒輪）。下方儲存／取消列同樣共用一份（App.tsx），
// 僅儲存鈕文字依 mode；手動新增下方已有底部圖示列，儲存／
// 取消列改排在表單末尾隨頁捲動、不固定底部（2026-12-27
// 使用者「太佔空間」），確認／編輯子頁無圖示列，維持固定。
//
// 加入照片的辨識規則也共用一條（shouldRecognizeAddedPhoto）：
// 欄位空白才辨識填入，已有內容只加入照片、不覆寫——手動
// 已輸入與既有名片的已儲存資料一視同仁。
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type DragEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  Camera,
  ChevronLeft,
  Crop,
  ImageUp,
  Loader2,
  RotateCcw,
  RotateCw,
  ScanLine,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { isTollFreePhone } from "../../server/src/normalize";
import {
  type ContactEntry,
  type FaxEntry,
  type FormFields,
  type PhoneEntry,
  type StringFieldKey,
  CATEGORY_PRESETS,
  FIELD_GROUPS,
  mergeTags,
  parseTags,
  toggleTag,
} from "./cardTypes";
import { api } from "./api";
import {
  type CardFormMode,
  cardFormSubtitle,
  cardFormTitle,
  fullAddress,
  shouldRecognizeAddedPhoto,
} from "./deriveForm";
import { AutoGrowTextarea } from "./AutoGrowText";
import { EntryList } from "./EntryList";
import { chipClass, secondaryBtn } from "./buttonStyles";
import type { Actions } from "../../server/src/actions";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };

const FIELDS = actionFields<typeof Actions>();

// 表單共用樣式（編輯表單與詳情頁的背景／追蹤信編輯共用，
// 原定義在 App.tsx，隨表單抽出至此）。
export const inputClass =
  // focus 時底邊銅色＋一圈淡銅 ring（2026-12-27 配色修正：
  // 原先只有底邊變色，鍵盤／觸控聚焦位置不夠明顯）。
  "w-full rounded-t-xl rounded-b-sm border-b-2 border-[var(--border)] bg-[var(--bg)]/70 px-4 py-3 text-base text-[var(--text)] outline-none placeholder:text-[var(--placeholder)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25";
export const labelClass =
  "mb-1.5 block text-sm font-black tracking-[0.14em] text-[var(--dim)]";
// 按鈕樣式見 buttonStyles.ts（主要在左、次要一種描邊）。
export const panelClass = "paper-card rounded-[var(--radius)] p-5 sm:p-6";

// 名片照片區塊：三種 mode 一致（2026-12-27 手動新增先加上
// 縫線，編輯／確認頁原為一般紙卡；共用後三處一致，縫線
// 加粗規格見 theme.css）。有照片時縫線框住照片四邊
// （同日使用者寬畫面檢視後「框住四邊好了」）：照片區保留面板
// 底色＋.photo-stitch，標題與操作鈕區回到一般紙卡，不再
// 整區被四邊縫線框住。無照片時沒有照片可框，維持
// .wallet-panel 四邊縫線（photoPanelClass）。
// 標題「名片照片」與 01 基本資料同字級 text-xl（2026-12-27
// 使用者「放大到與基本資料一樣」），有／無照片兩態一致。
const photoPanelClass =
  "wallet-panel rounded-[var(--radius)] p-5 shadow-[0_2px_10px_rgba(35,32,22,0.08),0_10px_28px_rgba(35,32,22,0.06)] sm:p-6";

export type CardFormPhotoBusy = {
  correcting: boolean;
  recognizing: boolean;
  applyingCrop: boolean;
  restoringPhoto: boolean;
  rotating: boolean;
};

export function CardForm(props: {
  mode: CardFormMode;
  // null = 不顯示返回鈕（手動新增主功能）；確認／編輯子頁傳入。
  onBack: (() => void) | null;
  backDisabled: boolean;
  // 抬頭右側：既有名片刪除垃圾桶／新名片設定齒輪（App 傳入）。
  headerAction: ReactNode;
  recognizeNote: string;
  previewUrl: string | null;
  correctionNote: string;
  canRestoreOriginal: boolean;
  photoBusy: CardFormPhotoBusy;
  onOpenLightbox: () => void;
  onOpenCrop: () => void;
  onRestoreOriginal: () => void;
  onRotate: (degreesClockwise: number) => void;
  onReRecognize: () => void;
  // recognizeAfter 已依共用規則算好（shouldRecognizeAddedPhoto）。
  onPickPhoto: (source: "camera" | "upload", recognizeAfter: boolean) => void;
  onDropPhoto: (file: File, recognizeAfter: boolean) => void;
  onRemovePhoto: () => void;
  // 裁切編輯器（開啟時由 App 傳入），位置固定在照片區塊與
  // 欄位之間，三種 mode 相同。
  cropEditor?: ReactNode;
  fields: FormFields;
  onFieldChange: (key: StringFieldKey, value: string) => void;
  onFieldsChange: Dispatch<SetStateAction<FormFields>>;
  categories: string[];
  // 備註自動擴展高度的 remount key（換名片時重算高度）。
  notesKey: string;
}) {
  const { fields, previewUrl, photoBusy } = props;
  const subtitle = cardFormSubtitle(props.mode);
  const recognizeAddedPhoto = shouldRecognizeAddedPhoto(
    fields,
    previewUrl !== null,
  );
  // One busy matrix for every photo operation: rotation is photo
  // work too, so crop/restore/re-recognize/replace/remove/drop
  // all wait for it instead of racing the rotated result.
  const photoWorkBusy =
    photoBusy.correcting ||
    photoBusy.recognizing ||
    photoBusy.applyingCrop ||
    photoBusy.restoringPhoto ||
    photoBusy.rotating;
  const dropHandlers = {
    onDragOver: (e: DragEvent<HTMLElement>) => e.preventDefault(),
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      if (photoWorkBusy) return;
      const file = e.dataTransfer.files[0];
      if (file) props.onDropPhoto(file, recognizeAddedPhoto);
    },
  };

  // 產業標籤建議（2026-12-31 使用者「加上一個 btn，讓系統
  // 直接建議產業標籤」）：以目前表單內容送 suggestIndustryTags
  // 判斷（依公司產業為主，部門／職稱／備註／背景佐證，無法
  // 判斷不猜，見 server/src/suggestTags.ts），建議只併入既有
  // 標籤、不移除已選／自訂者，儲存時才落地。判斷期間使用者
  // 改了相關欄位或離開表單，結果不套用，避免把舊資料的建議
  // 貼到新內容上。
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [suggestNote, setSuggestNote] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const suggestInputOf = (f: FormFields) => ({
    company: f.company,
    companyEn: f.companyEn,
    department: f.department,
    departmentEn: f.departmentEn,
    title: f.title,
    titleEn: f.titleEn,
    notes: f.notes,
    background: f.background,
  });
  const handleSuggestTags = async () => {
    if (suggestBusy) return;
    const input = suggestInputOf(fieldsRef.current);
    setSuggestBusy(true);
    setSuggestNote(null);
    try {
      const { tags, reason } = await api.suggestIndustryTags(input);
      if (!mountedRef.current) return;
      if (
        JSON.stringify(suggestInputOf(fieldsRef.current)) !==
        JSON.stringify(input)
      ) {
        setSuggestNote({
          text: "資料已變更，請再按一次建議。",
          isError: false,
        });
        return;
      }
      const suffix = reason ? ` ${reason}` : "";
      if (tags.length === 0) {
        setSuggestNote({
          text: `無法判斷產業，未加入標籤。${suffix}`,
          isError: false,
        });
        return;
      }
      const merged = mergeTags(fieldsRef.current.category, tags);
      if (merged.added.length === 0) {
        setSuggestNote({
          text: `建議「${tags.join("、")}」已選，未新增。${suffix}`,
          isError: false,
        });
        return;
      }
      props.onFieldChange("category", merged.category);
      setSuggestNote({
        text: `已加入「${merged.added.join("、")}」。${suffix}`,
        isError: false,
      });
    } catch {
      if (mountedRef.current) {
        setSuggestNote({
          text: "建議失敗，請稍後再試。",
          isError: true,
        });
      }
    } finally {
      if (mountedRef.current) setSuggestBusy(false);
    }
  };

  return (
    <>
      <header className="flex items-center gap-2 pt-5">
        {props.onBack && (
          <button
            type="button"
            aria-label="返回"
            onClick={props.onBack}
            disabled={props.backDisabled}
            className="paper-card flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl disabled:opacity-50"
          >
            <ChevronLeft size={24} />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-black tracking-wide">
            {cardFormTitle(props.mode)}
          </h1>
          {subtitle && <p className="text-sm text-[var(--dim)]">{subtitle}</p>}
        </div>
        {props.headerAction}
      </header>

      {props.recognizeNote && (
        <p role="status" className="mt-4 rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-5 py-4 text-base font-medium">
          辨識提醒：{props.recognizeNote}
        </p>
      )}

      {previewUrl ? (
        // 有照片：外層紙卡，照片區面板底色＋縫線框住照片
        // 四邊（.photo-stitch，規格見 theme.css），標題與
        // 操作鈕在紙卡區。手機照片在上、按鈕在下；桌機照片
        // 左欄垂直置中、按鈕在右，縫線兩者都只貼照片。
        // 照片區內距大於縫線外擴的 9px（手機上下左右皆
        // 20px，縫線四邊與面板邊距離一致）；桌機右內距
        // 16px＋按鈕區左內距 0，標題位置與改版前相同。
        <section aria-label="名片照片" className="paper-card mt-4 flex flex-col overflow-hidden rounded-[var(--radius)] sm:flex-row" {...dropHandlers}>
          <div className="shrink-0 bg-[var(--panel-bg)] p-5 sm:flex sm:items-center sm:p-6 sm:pr-4">
            <div className="photo-stitch mx-auto w-fit max-w-full">
              {/* 照片依原比例完整顯示、按鈕貼合實際影像，縫線
                  才真正框住照片（2026-12-27 直立名片修正，同
                  詳情頁）：原固定橫框 h-52/sm:h-32＋contain
                  讓直立卡縮在框中央、縫線離卡邊很遠，看起來
                  像裁壞了。橫式卡手機滿寬、桌機寬 192px 不變；
                  直立卡手機高至 320px、桌機高至 160px。 */}
              <button type="button" aria-label="放大檢視名片照片" onClick={props.onOpenLightbox} className="relative z-10 mx-auto block w-fit max-w-full cursor-zoom-in">
                <img src={previewUrl} alt="名片照片" className="block h-auto max-h-80 w-auto max-w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] sm:max-h-40 sm:max-w-48" />
              </button>
            </div>
          </div>
          <div className="min-w-0 px-5 pb-5 pt-3 sm:flex-1 sm:py-6 sm:pl-0 sm:pr-6">
            <h2 className="text-xl font-black tracking-wide">名片照片</h2>
            <p className="text-sm text-[var(--dim)]">會跟著這張名片一起儲存</p>
            {props.correctionNote && (
              <p role="status" className="mt-1 text-sm font-bold text-[var(--accent)]">
                {props.correctionNote}
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={secondaryBtn} onClick={props.onOpenCrop} disabled={photoWorkBusy}>
                <Crop size={18} /> 調整裁切
              </button>
              {props.canRestoreOriginal && (
                <button type="button" className={secondaryBtn} onClick={props.onRestoreOriginal} disabled={photoWorkBusy}>
                  <Undo2 size={18} /> 還原原圖
                </button>
              )}
              <button type="button" className={secondaryBtn} onClick={() => props.onRotate(-90)} disabled={photoWorkBusy}>
                <RotateCcw size={18} /> 左轉 90°
              </button>
              <button type="button" className={secondaryBtn} onClick={() => props.onRotate(90)} disabled={photoWorkBusy}>
                <RotateCw size={18} /> 右轉 90°
              </button>
              <button type="button" className={secondaryBtn} onClick={props.onReRecognize} disabled={photoWorkBusy}>
                <ScanLine size={18} /> 重新辨識
              </button>
              <button type="button" className={secondaryBtn} onClick={() => props.onPickPhoto("camera", recognizeAddedPhoto)} disabled={photoWorkBusy}>
                <Camera size={18} /> 重新拍照
              </button>
              <button type="button" className={secondaryBtn} onClick={() => props.onPickPhoto("upload", recognizeAddedPhoto)} disabled={photoWorkBusy}>
                <ImageUp size={18} /> 換一張
              </button>
              <button type="button" className={`${secondaryBtn} text-[var(--danger)]`} onClick={props.onRemovePhoto} disabled={photoWorkBusy}>
                <Trash2 size={18} /> 刪除照片
              </button>
            </div>
            {photoWorkBusy && <Loader2 size={28} className="mt-3 animate-spin text-[var(--accent)]" />}
          </div>
        </section>
      ) : (
        <section aria-label="加入名片照片" className={`${photoPanelClass} mt-4`} {...dropHandlers}>
          <div className="relative z-10">
            <h2 className="text-xl font-black tracking-wide">名片照片</h2>
            <p className="mt-1 text-sm text-[var(--panel-dim)]">
              拍照或上傳，AI 辨識填入空白欄位，不覆寫已有內容。
            </p>
            {props.correctionNote && (
              <p role="status" className="mt-1 text-sm font-bold text-[var(--panel-accent)]">
                {props.correctionNote}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={secondaryBtn}
                onClick={() => props.onPickPhoto("camera", recognizeAddedPhoto)}
                disabled={photoWorkBusy}
              >
                <Camera size={18} /> 拍照加入
              </button>
              <button
                type="button"
                className={secondaryBtn}
                onClick={() => props.onPickPhoto("upload", recognizeAddedPhoto)}
                disabled={photoWorkBusy}
              >
                <ImageUp size={18} /> 上傳加入
              </button>
              {(photoBusy.correcting || photoBusy.recognizing) && (
                <Loader2 size={24} className="animate-spin text-[var(--panel-accent)]" />
              )}
            </div>
          </div>
        </section>
      )}

      {props.cropEditor}

      {FIELD_GROUPS.map((group) => (
        <div key={group.title}>
        {group.title.startsWith("地址") && (
          <section aria-label="聯絡方式" className={`${panelClass} mt-4`}>
            <h2 className="flex items-baseline gap-2.5 text-xl font-black tracking-wide"><span className="tnum text-base text-[var(--accent)]">02</span>聯絡方式</h2>
            <div className="mt-4 space-y-5">
              <EntryList
                title="電話"
                valueMaxLength={200}
                entries={fields.phones}
                typeOptions={[
                  { value: "cell", label: "手機" },
                  { value: "work", label: "公司" },
                  { value: "home", label: "住家" },
                  { value: "service", label: "客服專線" },
                ]}
                defaultType="cell"
                withExt
                inputType="tel"
                placeholder="0912-345-678"
                inputClass={inputClass}
                labelClass={labelClass}
                onChange={(entries) =>
                  props.onFieldsChange((prev) => {
                    // 0800/0809 is always 客服專線， even when typed
                    // or re-typed by hand in the edit form — the
                    // type menu snaps back to service immediately,
                    // matching save/import/recognition.
                    const phones = (entries as PhoneEntry[]).map((p) =>
                      isTollFreePhone(p.value)
                        ? { ...p, type: "service" as const }
                        : p,
                    );
                    return {
                      ...prev,
                      phones,
                      mobile: phones.find((p) => p.type === "cell" && p.value.trim())?.value ?? "",
                      phone: phones.find((p) => p.type === "work" && p.value.trim())?.value ?? "",
                    };
                  })
                }
              />
              <EntryList
                title="傳真"
                valueMaxLength={200}
                entries={fields.faxes}
                typeOptions={[
                  { value: "work", label: "公司" },
                  { value: "home", label: "住家" },
                ]}
                defaultType="work"
                withExt
                inputType="tel"
                placeholder="02-2345-6789"
                inputClass={inputClass}
                labelClass={labelClass}
                onChange={(entries) =>
                  props.onFieldsChange((prev) => {
                    const faxes = entries as FaxEntry[];
                    return {
                      ...prev,
                      faxes,
                      fax: faxes.find((p) => p.value.trim())?.value ?? "",
                    };
                  })
                }
              />
              <EntryList
                title="Email"
                valueMaxLength={500}
                entries={fields.emails}
                typeOptions={[
                  { value: "work", label: "公司" },
                  { value: "home", label: "個人" },
                ]}
                defaultType="work"
                inputType="email"
                placeholder="name@example.com"
                inputClass={inputClass}
                labelClass={labelClass}
                onChange={(entries) =>
                  props.onFieldsChange((prev) => {
                    const emails = entries as ContactEntry[];
                    return {
                      ...prev,
                      emails,
                      email: emails.find((p) => p.value.trim())?.value ?? "",
                    };
                  })
                }
              />
              <EntryList
                title="網站"
                valueMaxLength={500}
                entries={fields.urls}
                typeOptions={[
                  { value: "work", label: "公司" },
                  { value: "home", label: "個人" },
                ]}
                defaultType="work"
                placeholder="www.example.com"
                inputClass={inputClass}
                labelClass={labelClass}
                onChange={(entries) =>
                  props.onFieldsChange((prev) => {
                    const urls = entries as ContactEntry[];
                    return {
                      ...prev,
                      urls,
                      website: urls.find((p) => p.value.trim())?.value ?? "",
                    };
                  })
                }
              />
            </div>
          </section>
        )}
        <section aria-label={group.title} className={`${panelClass} mt-4`}>
          <h2 className="flex items-baseline gap-2.5 text-xl font-black tracking-wide"><span className="tnum text-base text-[var(--accent)]">{group.title.startsWith("地址") ? "03" : "01"}</span>{group.title}</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {group.fields.map((def) => (
              <div key={def.key} className={def.wide ? "sm:col-span-2" : ""}>
                <label htmlFor={`field-${def.key}`} className={labelClass}>
                  {def.label}
                </label>
                <input
                  id={`field-${def.key}`}
                  aria-label={def.label}
                  {...FIELDS.saveCard.fields[def.key as keyof typeof FIELDS.saveCard.fields]}
                  type={def.type ?? "text"}
                  placeholder={def.placeholder ?? ""}
                  className={inputClass}
                  value={fields[def.key]}
                  onChange={(e) => props.onFieldChange(def.key, e.target.value)}
                />
              </div>
            ))}
          </div>
          {group.title.startsWith("地址") && fullAddress(fields) && (
            <p className="mt-4 text-base text-[var(--dim)]">
              完整地址：{fullAddress(fields)}
            </p>
          )}
        </section>
        </div>
      ))}

      <section aria-label="標籤" className={`${panelClass} mt-4`}>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <h2 className="flex items-baseline gap-2.5 text-xl font-black tracking-wide"><span className="tnum text-base text-[var(--accent)]">04</span>標籤<span className="text-sm font-bold tracking-normal text-[var(--dim)]">可複選</span></h2>
          <button
            type="button"
            className={`${secondaryBtn} ml-auto`}
            onClick={() => void handleSuggestTags()}
            disabled={suggestBusy}
          >
            {suggestBusy ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Sparkles size={18} />
            )}
            {suggestBusy ? "判斷中…" : "建議產業標籤"}
          </button>
        </div>
        <p className="mt-2 text-sm text-[var(--dim)]">
          建議會依公司、部門、職稱、備註與背景判斷產業。
        </p>
        {suggestNote && (
          <p
            role={suggestNote.isError ? "alert" : "status"}
            className={`mt-3 text-base font-bold ${suggestNote.isError ? "text-[var(--danger)]" : "text-[var(--accent)]"}`}
          >
            {suggestNote.text}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {[...new Set([...CATEGORY_PRESETS, ...props.categories, ...parseTags(fields.category)])].map((cat) => {
            const selected = parseTags(fields.category).includes(cat);
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={selected}
                onClick={() => props.onFieldChange("category", toggleTag(fields.category, cat))}
                className={chipClass(selected)}
              >
                {cat}
              </button>
            );
          })}
        </div>
        <input
          aria-label="自訂標籤"
          aria-describedby="tag-separator-hint"
          placeholder="或自訂標籤…"
          {...FIELDS.saveCard.fields.category}
          className={`${inputClass} mt-3`}
          value={fields.category}
          onChange={(e) => props.onFieldChange("category", e.target.value)}
        />
        {/* 間隔提醒常駐顯示（2026-12-31 使用者「能否加到該
            區塊中，提醒使用者？」）：原只寫在 placeholder，
            欄位有值時就看不到。拆分規則見 tags.ts parseTags
            （[,，、] 皆可，儲存統一為「、」）。 */}
        <p id="tag-separator-hint" className="mt-2 text-sm text-[var(--dim)]">
          多個標籤以頓號「、」分隔，逗號亦可。
        </p>
      </section>

      <section aria-label="備註" className={`${panelClass} mt-4`}>
        <h2 className="flex items-baseline gap-2.5 text-xl font-black tracking-wide"><span className="tnum text-base text-[var(--accent)]">05</span>備註</h2>
        <label htmlFor="field-notes" className={`${labelClass} mt-4`}>
          認識場合、聊了什麼…
        </label>
        {/* 長文字區塊：自動擴展至全部內容（上限 480px／65vh，
            超出內部捲動），把手可拖拉調整高度（AutoGrowText.tsx）。 */}
        <AutoGrowTextarea
          key={props.notesKey}
          label="備註"
          id="field-notes"
          ariaLabel="備註"
          rows={3}
          fieldProps={FIELDS.saveCard.fields.notes}
          className={inputClass}
          value={fields.notes}
          onChange={(value) => props.onFieldChange("notes", value)}
          minHeight={96}
          maxHeightPx={480}
          maxHeightVh={65}
        />
      </section>
    </>
  );
}
