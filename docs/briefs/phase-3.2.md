# 3.2 期簡報：下模溫度改 3 點、產品厚度改最小值／最大值

> 撰寫：主 session（設計師），2026-12-07
> 依據：使用者回饋與草圖審查（顧問審查後修正，2026-12-07）
> 工作位置：worktree `C:\dev\wt\rubber-32`，分支 `phase-3.2`。**只在這個 worktree 內寫檔。**
> 注意：2 區試辦已上線，正式試算表已有資料。本期涉及資料寫入與欄位搬移，屬高風險變更。

## 0. 決策

| # | 決策 | 誰、何時 |
|---|---|---|
| D1 | 下模溫度改為 3 個點，標示 1、2、3，**3 點都必填** | 使用者，2026-12-07 |
| D2 | 上模溫度維持 1 個 | 使用者，2026-12-07 |
| D3 | 產品厚度改為「最小值」「最大值」兩格，都必填 | 使用者，2026-12-07 |
| D4 | 試算表新欄位**插在原位置**；舊紀錄不補造數值 | 使用者，2026-12-07 |
| D5 | 下模 3 點各自有 −／＋（和上模相同元件），不做「一鍵沿用上一筆」 | 主 session 依顧問建議，2026-12-07 |
| D6 | 判定維持人工 OK／NG，厚度超出規格不自動判定、不擋送出 | 沿用既有決定 |

## 1. 資料格式

### 1.1 「檢查紀錄」欄位（新版 `RECORD_HEADERS`，共 21 欄）

```
紀錄ID、伺服器時間、機台、檢查人員、檢驗類別、模號、品名、
上模溫度、下模溫度1、下模溫度2、下模溫度3、厚度最小值、厚度最大值、
厚度下限、厚度上限、規格時間戳記、外觀檢查、判定、異常內容、改善處置措施、用戶端時間
```

- 程式中**不得再用寫死的欄號**（例如 `r[14]`）讀紀錄列。改由 `RECORD_HEADERS` 推導欄位索引（例如 `COL.judgment = RECORD_HEADERS.indexOf('判定')`），`findRecent`、`recentProducts`、`TEXT_COLUMNS` 都要改。
- `TEXT_COLUMNS` 改由標題名稱推導（紀錄ID、機台、檢查人員、檢驗類別、模號、品名、外觀檢查、判定、異常內容、改善處置措施、用戶端時間）。

### 1.2 送出 payload

新欄位：`tempLower1`、`tempLower2`、`tempLower3`、`thicknessMin`、`thicknessMax`（取代 `tempLower`、`thickness`）。

**舊格式相容（必做）**：舊版網頁存在手機裡、尚未送出的紀錄只有 `tempLower`、`thickness`。
- 判斷：payload **完全沒有**任何新欄位（5 個鍵都不存在）且有 `tempLower` 或 `thickness` → 舊格式。
- 舊格式：`tempLower` → `下模溫度1`，`下模溫度2/3` 留空；`thickness` → `厚度最小值`，`厚度最大值` 留空。舊格式仍驗證原本的規則（數字、厚度 > 0）。
- 新舊混雜（有任何新欄位）一律以新格式驗證，舊鍵忽略。
- **不得**把舊的單一厚度同時填進最小值與最大值（不捏造範圍）。

### 1.3 驗證規則（`shared/logic.js`，前後端共用）

- `tempLower1/2/3`：都必填、都是數字（規則同上模溫度）。錯誤鍵分別為各自欄位名。
- `thicknessMin`、`thicknessMax`：
  - 都必填、數字、> 0；
  - ≤ `SPEC_MAX_UPPER`（50）；超過時訊息「厚度不得超過 50 mm，請確認小數點」；
  - 小數位數 ≤ `SPEC_MAX_DECIMALS`（沿用規格的位數規則與 `decimalsOk`）；
  - 最小值 ≤ 最大值（可相等）；違反時錯誤訊息「最小值不能大於最大值」。後端錯誤鍵用 `thicknessMax`；前端顯示在**使用者最後編輯**的那一格。

### 1.4 欄位搬移（`gas/Code.gs` 新增 `migrateRecords32()`）

給管理者在 Apps Script 編輯器手動執行一次（部署新版後端後立刻執行）：
- 取 `LockService` 腳本鎖。
- 讀第 1 列標題：
  - 已是新版 21 欄 → 不做事，記錄「已是新版」（**可重複執行**）。
  - 是舊版 18 欄（與舊 `RECORD_HEADERS` 完全相同）→ 在「下模溫度」後插入 2 欄、在「產品厚度」後插入 1 欄，把第 1 列改為新標題。舊資料隨插入自然位移：舊下模溫度留在「下模溫度1」，舊產品厚度留在「厚度最小值」，新插入的格子留空。接著對新的文字欄重設 `@` 格式（同 `setupSheets`）。
  - 其他 → 丟出錯誤，不改任何東西。
- 只用 `insertColumnsAfter` 與改第 1 列，**不得**改寫任何資料列。

### 1.5 寫入前檢查標題（`submit`）

`submit` 在鎖內寫入前讀第 1 列；不等於新版 `RECORD_HEADERS` 時回 `{ ok:false, error:'試算表欄位版本不符，請通知管理者' }`，不寫入。這可避免新後端寫進尚未搬移的試算表。`setupSheets` 建新分頁時用新標題（現有行為）。

## 2. 前端

| 項目 | 變更 |
|---|---|
| `web/index.html` | 下模溫度：標題「下模溫度（°C）」右側小字「3 個點」；3 列，每列＝點號標籤（1／2／3，窄深色塊）＋現有 `.step` 元件（−、輸入、＋）。`aria-label` 例：「下模溫度 2 減 1」。產品厚度：標題「產品厚度（mm）」，兩格並排，小標「最小值」「最大值」，`inputmode="decimal"` |
| 樣式 | 依草圖：點號標籤約 26px 寬；3 列間距 6px；按鈕維持 64px 高（戴手套） |
| 上一筆溫度 | `lastTemps` 改存 `{ tempUpper, tempLower1, tempLower2, tempLower3 }`。讀到舊格式 `{ tempUpper, tempLower }` 時，3 點都以舊 `tempLower` 當「上一筆」提示 |
| 草稿 | 還原舊草稿：`tempLower` → `tempLower1`，`thickness` → `thicknessMin`；其他新欄位空白 |
| 尚缺計數 | 新的 5 個欄位都算必填 |
| 錯誤顯示 | 最小值 > 最大值：紅框與訊息標在最後編輯的那一格 |
| 完成畫面 | 厚度顯示「最小 – 最大 mm」；兩者相等時只顯示一個值 |
| 離線佇列 | 新版送出的 payload 用新欄位；舊佇列內容原樣送出（由後端相容） |
| `web/sw.js` | `npm run build:web` 更新 VERSION |

## 3. 不得改變

上模溫度、其他欄位、品名選單、新增品名、5 分鐘提醒的顯示條件、`addSpec`、`init` 回傳格式（`recent`、`recentProducts` 內容不變，只是讀法改用標題推導）。

## 4. 測試要求

- logic：新舊 payload 驗證、各邊界（0、負數、50、50.001、小數位數、min=max、min>max）、混雜格式、舊格式不捏造最大值。
- `buildRecordRow`：新欄位順序正確，長度 = 21。
- `findRecent`／`recentProducts`：用新版列資料測，判定等欄位讀對。
- `migrateRecords32`：以 fake sheet 測舊→新、新→不動（重跑）、未知標題→丟錯且不改；資料列不被改寫。
- `submit` 標題不符時拒寫。
- core：舊 `lastTemps`、舊草稿還原、尚缺計數、完成畫面厚度文字。
- web-lint：新元素 id 與 aria-label 存在；舊 `f-tempLower`、`f-thickness` 不存在。

## 5. 完成標準

- **L1**：`npm run verify` 回 `pass: true`，測試數 > 421、0 失敗。
- **L2（對抗）**：以下突變每一個都要被測試抓到：
  1. 拿掉 min ≤ max 檢查
  2. 拿掉 ≤ 50 上限
  3. 拿掉厚度小數位數檢查
  4. 舊格式把厚度同時填進最小值與最大值
  5. 舊格式判斷錯誤（例如只要有 `tempLower` 就當舊格式）
  6. 拿掉 `submit` 的標題檢查
  7. `findRecent` 判定欄改回寫死的 `r[14]`
  8. `migrateRecords32` 重跑時再次插欄
  9. `migrateRecords32` 遇未知標題仍插欄
  10. 下模溫度 2 或 3 改成選填
  11. 舊 `lastTemps` 讀不到時拋錯或全部顯示空白
  12. 舊草稿的 `thickness` 遺失

  另需逐條對照本簡報，並在 375px 寬檢查版面。

## 6. 文件

協調者更新：`docs/spec.md`（欄位表 #7、#9、資料表「檢查紀錄」欄位、驗證規則）、`docs/deploy-gas.md`（加一節「3.2 期升級步驟」：備份試算表 → 貼新程式 → 管理部署作業 → 編輯 → 新版本 → 執行 `migrateRecords32` → 確認標題 → 手機送一筆）。`docs/HANDOFF.md` 由主 session 修改，協調者**不改**。

## 7. 紅線

沿用 2.2 期簡報 §7：不碰真實資料；repo 不得出現 Sheet ID、人名、個人路徑；只在本 worktree 寫檔；不執行 `git config`；不新增套件。commit：`git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit -F -`，結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。若 `web/logic.js` 只因換行顯示修改，用 `git checkout -- web/logic.js` 還原。不 push、不開 PR（由主 session 處理）。
