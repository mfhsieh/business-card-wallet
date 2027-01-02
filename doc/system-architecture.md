# 系統架構（Business Card Wallet／名片快手）

本專案在 [Muse](https://muse.ai) 下開發，是專為 Muse Space 打造的單人全端名片管理空間：拍下或上傳實體名片，交由 Muse 內建 AI 辨識整理，建立可搜尋、可查詢背景、可分享與備份的個人名片皮夾。無需自備 API 金鑰或主機。

---

## 1. 總覽

```mermaid
flowchart TB
  subgraph Client["client/（React 19 + TypeScript）"]
    UI["App.tsx：名片夾／掃描／手動新增／詳細資料／設定"]
    FORM["CardForm：新增・確認・編輯共用表單"]
    IMG["影像處理：邊界偵測・透視裁切・方向校正・強化"]
    QUEUE["scanQueue：連拍佇列（背景依序處理）"]
    BK["備份：backupZip 串流讀取・分批匯入"]
    VC["vcard / qrCode：vCard 3.0 與 ECI UTF-8 QR"]
  end

  subgraph Server["server/src/（Space Actions）"]
    ACT["actions.ts：對外 action 入口"]
    NORM["normalize / deriveCard：台灣規則正規化與衍生欄位"]
    REC["recognize：Muse 內建 AI 辨識"]
    RES["背景研究生命週期與寫回"]
    MB["monthlyBackup：月備份打包與瘦身"]
    TH["thumbnail / cardPhoto：縮圖・warp 比對"]
  end

  subgraph Store["Muse Space 儲存"]
    DB[("SQLite（Drizzle）\ncards / monthly_backups\nnav_state / sender_profile")]
    BLOB[("Blob：顯示圖・原圖・縮圖・月備份 zip")]
  end

  UI --> ACT
  QUEUE --> ACT
  BK --> ACT
  ACT --> NORM & REC & RES & MB & TH
  ACT --> DB
  ACT --> BLOB
```

設計原則：

- **以名片為單位，不合併**：同人換公司或身兼多職，各自留存一張。
- **為上千張規模設計**：清單只回摘要分頁、伺服器 192px 縮圖、近畫面才載入、匯入串流分批，不把整包備份載入記憶體。
- **不確定寧可留空，不亂猜**：鄉鎮市區與郵遞區號僅在明確判定時補齊。
- **資料可完整帶走**：匯出 zip（資料＋通訊錄＋照片），不被鎖死在單一工具。

---

## 2. 目錄結構

| 路徑 | 內容 |
| --- | --- |
| `client/` | React 前端：`index.html`、`build.mjs`、`src/`（畫面、表單、影像、備份、vCard/QR、筆劃表） |
| `server/src/` | 後端 actions 與領域邏輯（正規化、辨識、背景、備份、縮圖） |
| `server/.generated/` | 平台產生的 privileged action 合約 |
| `drizzle/` | SQLite migrations（baseline＋增量，見 §5） |
| `doc/` | 本文件 |
| `tests/` | 單元測試與 `tests/tsconfig.json`（`bun run typecheck` 一併檢查；重建空間時不必複製） |
| `space.json` | Space 名稱、slug、runtime 與入口 |
| `package.json` / `bun.lock` / `bunfig.toml` | Bun 套件與建置設定 |
| `README.md` / `LICENSE` | 使用與重建說明、CC BY-NC-SA 4.0 授權 |

---

## 3. 前端（`client/src`）

三大功能底部圖示列常駐：**名片夾／掃描／手動新增**；子頁面改用標題列返回。

| 模組 | 職責 |
| --- | --- |
| `App.tsx` | 主畫面與導覽：清單（「全部／常用／新增／標籤」橫向捲動篩選列，單選互斥；「新增」不限張數、依新到舊，該模式收起筆劃索引；捲動箭頭僅滑鼠／桌機顯示，手機靠滑動；筆劃分組、搜尋）、詳細資料（滑動翻卡、已選標籤、背景、分享）、設定（字級、日／夜、備份、版本更新、授權條款、診斷紀錄；CC 膠囊徽章隨日夜切換底色） |
| `LicenseIcons.tsx` / `tagScrollRow.ts` | 設定頁授權區塊圖示（GitHub／CC／BY／NC／SA 原文 SVG，顏色隨銅色系統）；標籤篩選列箭頭判定（僅滑鼠裝置）與點選半露標籤時只捲動標籤列本身 |
| `BottomNav.tsx` / `browserShell.ts` | 底部三大功能導覽列呈現（名片夾／掃描／手動新增，掃描鈕依使用中狀態變色、連拍佇列計數徽章，切換邏輯留 `App.tsx` 以 callback 傳入）；手機瀏覽器（含 Android Firefox）開啟 Muse 網頁版時偵測殼層底部導覽列並預留底部空間（瀏覽器分頁 62px、主畫面開啟 96px），底部工具列、燈箱工具列與對話框不被遮住（App 內、桌機與直接開啟不受影響；主機回報達該開啟方式所需預留時自動停用推估，改由主機值主導） |
| `CardForm.tsx` / `EntryList.tsx` | 手動新增／辨識確認／編輯共用表單（標籤區含預設例示七項、已用標籤與自訂輸入，並有「建議產業標籤」按鈕）；電話、Email 等多值欄位編輯 |
| `imageCorrection.ts` / `CropEditor.tsx` | 名片邊界偵測、透視校正、自動方向與傾斜校正、四角手動微調、影像強化 |
| `scanQueue.ts` | 連拍佇列：拍完立即入列，背景依序裁切、辨識、存檔，存檔後釋放影像，未完成上限 200 張且總容量 256 MB、單張逾時標失敗續跑（處理中頁面須保持開啟，關頁前攔截提醒） |
| `backupZip.ts` / `backupPackage.ts` / `importParse.ts` | 備份 zip 串流索引讀取、照片延後分批匯入、匯出照片模式（僅裁切圖）、zip／JSON／`.vcf` 解析 |
| `vcard.ts` / `qrCode.ts` | vCard 3.0 產生（`CATEGORIES` 保留「名片快手」並帶多個標籤）；自組 QR 位元流（ECI 26，UTF-8）避免中文亂碼 |
| `strokeCounts.ts` / `nameUtils.ts` | CNS11643 全字庫筆劃表，依姓氏／公司筆劃整串排序 |
| `navState.ts` / `researchTracking.ts` | 導覽位置還原、多張背景查詢並行追蹤與完成通知 |
| `theme.css` / `themeMode.ts` / `buttonStyles.ts` | 「皮夾與紙卡」視覺（深墨面板、銅色縫線、象牙紙卡）、日／夜模式 |

清單效能：第一頁摘要先渲染、其餘平行補齊，縮圖近畫面才載入並可重試；搜尋以摘要附帶的本機索引即時篩選（`searchIndex.ts`，語意與伺服器比對一致），索引文字預先存成欄位、名片異動時同步更新，開啟時直接讀取，打字不往返伺服器；點開詳情先以摘要＋縮圖立即顯示、完整欄位與大圖背景補齊（`detailPreview.ts`，補齊前擋編輯／刪除／分享），看過的名片以完整快取開啟；分頁組裝以 id 去重並核對張數與快照戳記（`pagedCards.ts`；戳記含張數、id 與版本總和、最新更新時間，載入中刪除或編輯亦可偵測），不符重抓或報錯。對話框開啟時背景設為 inert；對話框、照片燈箱與檔案儲存面板共用同一 overlay stack，僅最上層回應 Esc／Tab。

---

## 4. 後端（`server/src`）

所有對外操作集中在 `actions.ts` 的 `Actions`，輸入以 zod 驗證，寫入具版本檢查與冪等鍵，避免連拍或重試造成重複名片。

| Action 群組 | 說明 |
| --- | --- |
| `listCards` / `listCardSummaries` / `getCard` | 搜尋（含標籤篩選）、分頁摘要（附本機搜尋索引文字供前端即時篩選）、單張完整資料 |
| `recognizeCard` / `detectOrientation` / `recheckCards` | AI 辨識、方向判斷、唯讀重新辨識比對（批次上限 6） |
| `saveCard` / `deleteCard` / `importCards` | 新增／更新（版本檢查、冪等）、刪除、批次匯入（去除重複補齊） |
| `batchTagCards` | 批次貼標（id＋version 條件式寫入，衝突重讀重併，不覆寫同時發生的編輯） |
| `suggestIndustryTags` | 依公司產業為主、部門／職稱／備註／背景佐證建議產業標籤，無法判斷回空、不猜 |
| `researchBackground` / `saveBackgroundResearch` / `getPendingBackgroundResearch` | 背景查詢啟動、背景任務寫回、待處理查詢追蹤 |
| `draftEmail` / `getSenderProfile` / `saveSenderField` / `deleteSenderHistory` | 追蹤信草稿、署名與逐欄歷史（上限 10） |
| `createMonthlyBackup` / `primeSlimPlanCache` / `listMonthlyBackups` / `downloadMonthlyBackupChunk` | 月備份建立（含補跑判斷）、瘦身比對快取預先建立、清單、分段下載 |
| `getNavState` / `saveNavState` / `setDiagLogEnabled` | 導覽狀態與診斷開關（伺服器保存，重新開啟後還原） |
| `enhanceExistingCardPhotos` / `rotateCardPhotos` / `backfillCardThumbnails` | 既有照片強化、旋轉、縮圖補齊 |
| `checkForUpdate` | 比對 repo commit 版號（僅 `.md` 變更不提示新版）；有新版時由設定頁顯示更新指令，使用者複製到 Muse 對話窗送出更新（指令固定檢查當下的 commit） |

### 領域模組

- `normalize.ts` / `deriveCard.ts`：台灣電話（儲存 `+886`、顯示還原台灣習慣）、0800／0809 客服專線、地址組成（街道含樓層、延伸地址只放建築物名稱）、姓名與英文姓名拆分、衍生顯示欄位同步、資料不變式檢查。
- `recognize.ts`：組裝辨識提示並解析 Muse 內建 AI 回傳，額外資訊收進備註。
- `backgroundText.ts` / `researchLifecycle.ts`：背景文字整理、引用對齊、查無不覆蓋既有紀錄、深入查詢 60 分鐘視窗與條件式寫回（防舊結果覆蓋）；同名佐證不以部門名稱單獨成立（即使是「資訊安全處」等具體單位亦然，須與職稱同時命中），通用部門加通用職稱（如資訊部＋經理）亦不成立，深入查詢 prompt 同此標準；查詢進行中人工修改背景或身分欄位（姓名、公司、部門、職稱、英文欄位、統編、Email／網站網域）會作廢該次查詢，舊結果不寫回，既有實質背景同時標記可能過期；查詢完成後身分欄位再變更，既有背景標記為可能過期（`stale`）提示重新查詢，人工改寫背景文字則清除標記。快速查詢有總時間預算，逾時改走深入查詢或保留既有背景，不無限等待。
- `cardPhoto.ts` / `thumbnail.ts` / `enhanceExisting.ts`：透視 warp、影像強化、192px 縮圖、warp 重建比對（瘦身判定：400px 彩色全圖平均與 20×20 分區塊最差值都須通過門檻，小面積文字／標誌／顏色差異不被平均掉）；門檻與取樣幾何由 `framingThresholds.ts` 單一定義，用戶端匯出與月備份共用同一組常數，同一張名片在兩種備份的瘦身判定一致。
- `monthlyBackup.ts`：補跑判斷、zip 打包（`data.json` 與 `contacts.vcf` 壓縮、照片不重新編碼）、串流分卷規劃（`BackupVolumePlanner` 為唯一分卷規則，逐卷打包釋放記憶體；每卷 `data.json` 與 `contacts.vcf` 各以 60MiB 為分卷目標，不只看卷總量，長備註／背景不致使單一文字檔超過 64MiB 匯入上限）、瘦身計畫與快取（快取鍵含比對演算法版本，判定收緊時舊計畫自動失效重驗）、SHA-256、保留最近三期備份；新備份缺了既有同月備份有的照片時不取代既有備份：逐一記錄缺失照片身分（名片＋種類＋blob key；縮圖為可重建快取、不計入）比對，不只比數量，等量但缺不同照片同樣保留既有備份。
- `importSanitize.ts` / `importIdentity.ts` / `cardSchema.ts` / `cardQuery.ts` / `pagination.ts`：匯入清理（含多標籤清理）與欄位上限、匯入重複判定身分鍵（整卡比對，同人不同名片照常匯入）、共用 schema 與權限檢查、搜尋（範圍含標籤）與分頁；搜尋／標籤篩選在 SQL 內精確篩選並分頁（關鍵字以子字串比對預存索引、標籤以分隔符包覆後比對不誤中子字串），只回傳該頁 id；標籤清單以 `groupBy` 取相異值；索引版本不符的列先分批重建回填再篩選（回填無進展或逾時即熔斷，不空轉），重建無法完成時才退回窄欄位精確複核；標籤比對容忍舊資料分隔符旁的空白。分頁以首頁回傳的最大 id 與快照戳記為準，載入中新增、刪除或編輯名片不致使分頁重複或遺漏（戳記不符整批重抓），匯入既有名片判定只讀身分鍵與補齊所需欄位，皆不全表全欄位讀取，分頁後才取該頁完整列；重複匯入時，身分比對先正規化（全半形摺疊、「臺／台」統一、去空白與連字號）；雙方已填身分欄位相容（聯絡方式須為子集關係、不能互相矛盾，Email／網址連字號視為不同值，且公司與姓名之外還須有部門／職稱／街道地址等佐證相符；城市、郵遞區號與統編屬弱佐證、不單獨成立）且候選唯一者補齊缺漏欄位（既有值優先、標籤與聯絡方式聯集），候選歧義時另建一張、不猜測合併，匯入報告列出每張合併進哪張既有名片、補了哪些欄位（僅在條件式更新成功後記錄，不假留痕）；匯入批次以 UTF-8 位元組計總量預算、時間預算含單張照片處理，逾限回報可續傳。
- `tags.ts` / `tagging.ts` / `suggestTags.ts`：預設例示標籤（常用、客戶、廠商、夥伴、同事、朋友、其他）與產業標籤定義、批次貼標、產業標籤建議邏輯。
- `vcardCore.ts` / `zipWriter.ts` / `textBytes.ts` / `batchBudget.ts`：用戶端與伺服器共用的 vCard 組字與 zip 寫入核心、UTF-8 位元組估算、批次作業時間預算（逾時回報剩餘量可續跑）。
- `webUrl.ts` / `cardLimits.ts`：用戶端連結、vCard 匯出與伺服器共用的網站／Email 安全規則（只接受 http／https 或無 scheme 的 host／host:port，危險 scheme 與含帳密網址不產生連結、不進 vCard／QR，原文字仍保留在名片上）；備註／背景／追蹤信等長欄位上限的單一來源，用戶端與伺服器一致；既有超長內容載入時完整呈現不截斷，儲存時若仍超限會擋下並提示使用者自行刪減，不把截斷版寫回。
- `privileged.ts`：平台 privileged 通道三個唯讀 handler——讀取名片照片 bytes（重新辨識比對、月備份打包／瘦身驗證、照片修復）、列出月備份 zip blob key（孤兒清理）、分段讀取月備份 zip（下載）；名片照片只接受 `cards/*.jpg|jpeg|png` key 白名單、月備份只接受月備份 key 形狀，先驗證空間目錄形狀（`space.json` 宣告 TypeScript runtime 與 slug、具 `blobs/objects` 與 `app.db`；驗證結果快取 60 秒，目錄驗證失敗屬系統性錯誤、不計為照片缺失），檔案實體路徑再經 realpath 驗證必須位於本空間 `blobs/objects` 內，符號連結逃逸一律拒絕；blob 索引僅唯讀開啟作查詢，不寫入索引、物件檔或資料庫，不讀取本空間 `blobs` 目錄以外的任何檔案。
- `updateCheck.ts`：內埋目前 commit 版號，與 repo 最新 commit 比對，判斷變更是否僅為 `.md` 文件；進入空間後背景檢查，程式新版才提醒。

---

## 5. 資料模型（SQLite + Drizzle）

migrations 為 `drizzle/0001_baseline.sql`、`drizzle/0002_photo_pending_import.sql`（照片延後匯入的 `photo_pending` 欄位）、`drizzle/0003_monthly_backup_volumes.sql`（月備份分卷）、`drizzle/0004_stored_search_index.sql`（預存搜尋索引欄位，舊資料首次讀取時自動回填）`drizzle/0005_query_indexes.sql`（列表排序／背景研究狀態次要索引與月備份唯一索引對齊）`drizzle/0006_query_indexes_category_search_version.sql`（標籤與搜尋索引版本查詢索引）、`drizzle/0007_monthly_backup_missing_photo_identities.sql`（月備份缺失照片身分清單）、`drizzle/0008_monthly_backup_missing_identity_known_and_index_drift.sql`（缺失身分已知標記、刪除重複 unique 索引；schema 索引方向與實際一致）與 `drizzle/0009_monthly_backup_missing_identity_corrupt_repair.sql`（身分紀錄損壞或非字串陣列者改回未知，不誤標已知）。照片與備份檔案存 Blob，資料表只存 blob key。

| 資料表 | 內容 |
| --- | --- |
| `cards`（56 欄） | vCard 3.0 對齊欄位：`FN`、`N` 五段＋英文姓／名、`ORG`／部門、職稱（中英）、統編、型別化 `TEL`／`FAX`／`EMAIL`／`URL`（JSON 陣列，含分機）、`ADR` 七段、`NOTE`、`CATEGORIES`；另含背景與來源、照片 blob key（顯示圖／原圖／縮圖）、裁切四角、強化標記、照片待補標記（`photo_pending`）、瘦身比對快取、預存搜尋索引（`search_text`、`background_text`、`search_index_version`）、版本與冪等鍵、時間戳記 |
| `monthly_backups` | 每期一至多卷：`month_key`＋卷次、blob key、檔名、張數、大小、照片缺漏張數（以卡計、縮圖不計）與缺失身分清單（`missing_photos`／`missing_photos_known`）、SHA-256 |
| `nav_state` | 單列：目前畫面、名片、詳細資料頁籤、捲動位置、診斷開關 |
| `sender_profile` | 單列：追蹤信署名（姓名／公司／職稱）與逐欄歷史 |

衍生欄位（如組成地址、顯示用電話）由伺服器同步維護，供清單、搜尋與去除重複使用；搜尋範圍涵蓋姓名、公司、電話、Email、地址、備註、標籤與背景內容。

---

## 6. 主要流程

- **掃描／連拍**：拍照或上傳 → 入列 → 背景依序自動裁切、方向校正、AI 辨識、正規化、存檔（未確認狀態）→ 回名片夾檢查。單張可先確認欄位再儲存；手動新增共用同一表單，加照片只補空白欄位、不覆蓋已填內容。
- **背景查詢**：以中英文姓名、公司、部門、職稱與官方網域（由名片網站／Email 網域推導，不送電話、完整 Email、地址）做人物優先多重查詢，查無自動深入查詢；多張可並行，完成只通知、不跳頁；查無不覆蓋既有背景，查詢進行中人工修改身分欄位會作廢該次查詢。
- **分享**：單張產生 vCard 3.0 QR Code 與 `.vcf`（標示 UTF-8），手機分享、電腦版下載，另可複製 vCard 文字；名片照片點開燈箱放大檢視後，可在燈箱工具列分享圖片（手機開系統分享面板、電腦版下載，檔名「姓名-名片.jpg」，副檔名依圖片格式）。
- **匯出／匯入**：匯出 zip 含 `data.json`、`images/`（長邊 ≤1600px、JPEG 0.85）、`contacts.vcf`；匯出照片可選「含原圖」（預設，可還原原圖、重新裁切）或「僅裁切圖」（不含原圖、檔案較小、檔名加後綴，匯入後無法還原原圖），月備份不受此選項影響、仍保留完整照片。匯入採串流＋照片延後：zip 只讀索引與 `data.json`、JSON 備份逐張串流解析，第一階段先匯文字資料立即可查詢（待補照片者標記 `photo_pending`，清單／詳細資料顯示「照片補齊中」預留圖），第二階段逐批（約 8MB）讀取照片在背景補齊，不整檔載入記憶體；上限 zip 664MiB、解壓縮後 600MiB、5,000 張；匯出與月備份約 256MB 一卷分卷產出，每卷 `data.json`／`contacts.vcf` 另以 60MiB 為分卷目標，每卷可獨立匯入；匯入 zip 容忍檔尾至多 1MB 的零位元組填充，其餘尾端內容仍視為損壞，`DATA.JSON` 大小寫與照片檔名大小寫差異可還原，超限照片以宣告大小先擋下不整段載入；.vcf 依宣告 charset 解碼（Big5 可匯入，不支援編碼明確報錯）；匯出分頁組裝以 id 去重並核對各頁總數，不符整批重抓、仍不符報錯，不產出可能漏／重的備份。重複名片整卡比對去除重複、身分相容且候選唯一時逐欄補齊缺漏（歧義不合併，合併去向列入匯入報告）；匯入時超長欄位截斷會在報告中註明，不宣稱完整匯入；中斷可重新匯入同一檔案續傳補齊。分卷匯出逐卷交付，取消分享不推進卷號，桌機逐卷下載確認。
- **月備份**：排程每日 23:00（台北時間）觸發 `createMonthlyBackup`，action 自行判斷是否為月底，月底 23 時一律重建當月那期（即使當天稍早已手動備份）；若上月備份不存在或非月底建立，次月起補建上月那期（錯過次月 1 日仍在後續日子補上，補建成功後不重複，建立日期照實記錄、不回填月底，啟用首月不虛構上期），保留最近三期備份。打包時以 warp 比對判定顯示圖能否由原圖＋裁切範圍重建（彩色全圖平均與分區塊最差值雙門檻），可重建者不重複儲存（瘦身，原圖永遠保留）；比對結果快取於名片上（快取鍵含演算法版本），單次在時間預算內驗證、未完成部分由背景任務續跑後重建。新備份缺了既有同月備份有的照片時（逐一比對缺失身分，縮圖不計入），保留既有備份並在結果中說明；早期未記錄缺失身分（或身分紀錄損壞）的既有備份，僅在新備份完整時才取代，不以不完整副本取代，排程不誤報備份失敗，下次執行再重試。約 256MB 一卷分卷打包、逐卷釋放記憶體，保留最近三期全部卷；下載分段進行並驗證 SHA-256。

---

## 7. 安全與隱私

- 單人自用空間：名片、照片、備份與署名只存於擁有者自己的 Space，本 repo 不含任何名片資料、照片或備份。
- `assertOwner` 拒絕已驗證的非擁有者檢視者；無 viewer 身分的呼叫（擁有者 agent、月備份排程、背景查詢寫回）為刻意保留的內部通道，強制要求已驗證 viewer 會使這些功能失效。此為單人自用前提下的既定取捨，若要開放多人使用，須先改為強制身分驗證。
- 背景查詢只送中英文姓名、公司、部門、職稱與官方網域（不送電話、完整 Email、地址）；「建議產業標籤」送公司／部門／職稱（中英文）、備註與背景給 Muse 內建 AI 判斷；追蹤信署名不寫入名片與備份；草擬追蹤信送交 AI 的只有收件人姓名、職稱、公司、部門、寫信目的、語氣、寄件署名（姓名／公司／職稱）與背景摘要前 500 字，不送電話、Email、地址、備註或照片；重新辨識比對（`recheckCards`，唯讀）將名片顯示圖（缺時用原圖）送交 AI 重新辨識，與掃描辨識相同，不送其他名片欄位，比對結果不修改任何資料；草擬追蹤信未帶署名欄位時保留既有署名、不清空（無署名時不建立空列、舊裝置署名仍可遷移），清空只能由使用者在設定中自行編輯。舊資料超長欄位（含短欄位）完整載入、儲存前擋下提示，不靜默截斷寫回。
- `privileged.ts` 本機檔案存取三個唯讀 handler（名片照片 bytes、月備份 key 清單、月備份 zip 分段讀取）皆先驗證空間目錄形狀，名片照片限 key 白名單、月備份限月備份 key 形狀，realpath 驗證路徑不超出本空間 `blobs` 目錄，不寫入任何檔案。
- 匯入資料經清理與欄位上限檢查；備份 zip 的 local／central 檔名不一致視為損壞、不讀入，巢狀 zip 的 stored 條目分塊驗證大小與 CRC-32、損壞即報錯不誤讀；背景來源外部連結僅接受安全的 `https` 網址，名片網站連結與 vCard／QR 匯出的 URL 僅接受 `http`／`https`（無 scheme 補 `https://`），其他 scheme 或含空白、控制字元時略過（名片與備份資料仍完整保留）。
- 照片存檔、匯入與備份打包時剝除 EXIF/GPS（保留方向標籤）。
- 版本更新只比對 commit 版號，不送出任何名片資料；空間不直接更新，使用者複製指令到對話窗才進行。

---

## 8. 建置與重建

- 技術：TypeScript、React 19、Tailwind CSS、Drizzle ORM（SQLite）、Bun、Muse Space SDK（`@hatch/space-sdk`，平台本機套件）。
- 建置：`bun run build`（server 以 `bun build` 打包 actions，client 以 `client/build.mjs` 打包）；型別檢查 `bun run typecheck`（含 `tests/`），單元測試 `bun run test`。
- 在 Muse 重建：依 README「給 Muse 的重建指令」，將 `client/`、`drizzle/`、`server/` 與根目錄設定檔放入新 fullstack 空間，套用全部 migrations 從空資料庫開始，另建每日 23:00 月備份排程。`@hatch/space-sdk` 為 Muse 平台本機路徑，本機 `bun install` 預期無法完整執行。

---

## 9. 授權

- CC BY-NC-SA 4.0（姓名標示—非商業性—相同方式分享），詳見 [LICENSE](../LICENSE)。
- 作者：[mfhsieh](https://github.com/mfhsieh)
- Repo：https://github.com/mfhsieh/business-card-wallet
