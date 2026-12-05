# 2.1 期簡報：完成畫面、5 分鐘重複提醒、常駐新增品名連結、規格分頁併入紀錄表

> 撰寫：主 session（設計師），2026-12-05
> 依據：使用者第二期實測回饋（2026-12-05）、[spec.md](../spec.md)、[ADR-0002](../adr/0002-前端視覺風格.md)（本期一併修訂）
> 草圖：顧問審查兩輪後定稿（見交接文件 §0.8）。**畫面以本簡報文字為準**。
> 工作位置：worktree `C:\dev\wt\rubber-21`，分支 `feat/phase-2.1`。**只在這個 worktree 內寫檔。**

## 0. 目標與已定決策

| # | 決策 | 誰、何時 |
|---|---|---|
| D1 | 送出後改成「完成畫面」：說明本次已記錄、下次巡檢再掃碼；「再填一筆」降為次要按鈕 | 使用者，2026-12-05 |
| D2 | 開表單時，同機台 **5 分鐘內**已有紀錄 → 提醒，不阻擋。由後端查最後的紀錄（跨手機有效）；離線時退回只查這支手機 | 使用者，2026-12-05（方案 b，冷卻 5 分鐘） |
| D3 | 品名旁常駐「＋新增品名規格」連結，新分頁開 Google 表單；回到頁面重抓品名清單 | 使用者，2026-12-05 |
| D4 | 品名規格改放在紀錄試算表的「品名規格」分頁：把 Google 表單「新增品名與規格」的回覆目的地改到紀錄試算表（方案 A）。系統仍不提供新增品名 | 使用者，2026-12-05 |
| D5 | 介面上不出現「更正」：紀錄只增不改，再填一筆只是多一筆 | 顧問建議，主 session 採納 |

## 1. 產出檔案

| 路徑 | 變更 |
|---|---|
| `shared/logic.js` | 新增 `RECENT_MINUTES = 5`、`findRecent(rows, machine, nowMs, minutes)`（§2.1）。重新產生 `gas/Logic.gs`、`web/logic.js` |
| `gas/Code.gs` | 規格來源改為綁定的試算表（§2.1）；`init` 加 `recent` |
| `web/core.js` | §3 新函式 |
| `web/app.js`、`web/index.html`、`web/style.css` | §2.2–2.5 |
| `web/sw.js` | VERSION 由 build 重新計算（既有機制） |
| `docs/deploy-gas.md` | 新增「品名規格分頁」設定步驟與屬性說明（§2.1）。給使用者看的，用繁體中文、步驟式 |
| `test/*.test.mjs` | §6 |

`docs/spec.md`、`docs/adr/`、`docs/HANDOFF.md` 由主 session 修改，協調者**不改**。

## 2. 行為

### 2.1 後端

**規格來源**
- `readSpecs_()`：`SPEC_SHEET_ID` 有值 → 照舊用 `openById`（過渡期相容）；沒值 → 用綁定的試算表 `SpreadsheetApp.getActive()`。
- `SPEC_SHEET_NAME` 預設改為 `品名規格`。欄位順序不變：時間戳記、品名、厚度規格(下限)、厚度規格(上限)。`latestSpecs` 規則不變（同品名取最新一筆）。
- 找不到分頁 → 維持現行錯誤處理（`init` 回伺服器錯誤，log 寫明分頁名稱）。
- `setupSheets()` **不建立**「品名規格」分頁（由 Google 表單建立）。
- 檔頭註解的屬性說明同步更新。

**最近紀錄 `recent`**
- `init` 回應多一個欄位 `recent`：陣列，0–2 筆，依時間新到舊。每筆：`{ minutesAgo, category, inspector, mold, product, judgment }`。`minutesAgo` 為整數（無條件捨去，最小 0）。
- 規則（純函式 `findRecent`，在 `shared/logic.js`，Node 可測）：
  - 輸入 `rows`（「檢查紀錄」資料列，欄位順序依 spec §5）、正規化後的 `machine`、`nowMs`、`minutes`。
  - 只看 `伺服器時間` 是 Date 且 `nowMs - t` 介於 `0` 與 `minutes*60000`（含）的列；機台用 `normalizeMachine` 比對。未來時間（時鐘誤差）超過 1 分鐘的不算。
  - **每個模號只取最新一筆**，最多回 2 筆。
  - 欄位值輸出前，如有 `escapeCell` 加上的前導 `'`，要還原（顯示原值）。
- `Code.gs` 只讀「檢查紀錄」**最後 300 列**（`getRange(max(2,last-299), 1, n, 欄數)`），不讀整張表。
- 讀「檢查紀錄」失敗 → `recent: []`，**不讓 `init` 失敗**。
- `recent` 只是提醒，`submit` 行為完全不變。

### 2.2 表單上方的提醒（D2）

- 時機：在**載入結束、表單第一次顯示時**決定，之後不插入、不移除、不改內容（避免把正在點的欄位往下推）。回到頁面重抓清單時**不更新提醒**。
- 資料來源：
  - `init` 成功（線上）→ 用 `init.recent`，再和本機紀錄（見下）合併：本機紀錄裡**還在待送佇列**、伺服器還沒有的，也算進來。
  - 用快取或離線 → 只用本機紀錄，時間用手機時間，標題改「這支手機 5 分鐘內已送出」。
- 本機紀錄：每次送出（成功或進佇列）存 `rmi:recent:<機台>`，最多保留 5 筆 `{ recordId, atMs, category, inspector, mold, product, judgment }`；讀到壞 JSON 當作沒有。合併規則同 `findRecent`：每個模號取最新、最多 2 筆、超過 5 分鐘不算；同一 `recordId` 只算一次。
- 畫面：在第 1 區上方，一個區塊。
  - 標題：「H2 在 5 分鐘內已有紀錄」（離線：「這支手機 5 分鐘內已送出」）。
  - 每筆一行：「3 分鐘前 ・ 測試員A ・ 巡檢 ・ 模號 TEST-A100-2 ・ OK」（太長可換行）。
  - 最後一行：「首模、另一副模具或補記，可直接填寫。」
  - 樣式：底 `#F3F4F5`、框 1px `#8E9399`、左邊 6px `#3A3E43`。**不用藍、不用紅、不用黃。** `role="status"`。
- 沒有符合的紀錄 → 不顯示，也不保留空位。

### 2.3 完成畫面（D1、D5）

取代現在的「已送出＋再填一筆」畫面。不顯示底部送出列。

1. **狀態章**（面板底、面板框）：
   - 成功：「✓ 已送出」，✓ 方塊底色 `#3A3E43`、白字；下一行「HH:MM 寫入紀錄表」。
   - 進佇列：「… 已存到手機，等待上傳」，左邊 6px `#E0A000`，方塊底 `#E0A000` 黑字；下一行「連上網路後自動上傳，不要重填。上傳前請勿清除瀏覽器資料。」
   - 後來補送成功時，只更新頁首待送數字，完成畫面不跳動。
2. **摘要表**：檢查人員、類別、品名、模號、厚度（帶 mm）、判定。數值用等寬字。判定 NG 時，那一格加 4px `#A1262A` 內框。全部用 `textContent`。
3. **主訊息**（頁首灰底白字）：成功時「H2 本次首模已記錄」或「H2 本次巡檢已記錄」（依類別）；進佇列時改為「H2 本次首模已存好」／「H2 本次巡檢已存好」（避免和「等待上傳」矛盾）；小字「下次巡檢時再掃機台 QR 碼」。
4. **次要按鈕**：「同機台另一副模具，再填一筆」。外框樣式（透明底、1px `#8E9399`），高 **56**，和上方間距 20px。
   - 按下：照現行 `resetForNext`（保留機台、人員、類別、模號；清空其餘；新的 recordId），回到表單，**捲到模號欄、聚焦並全選文字**。
   - 回到表單時**不顯示** 5 分鐘提醒（使用者是主動選擇再填）。
5. 焦點：進入完成畫面時把焦點移到狀態章（`tabindex="-1"`），螢幕閱讀器會念出結果。

### 2.4 常駐「＋新增品名規格」連結（D3）

- 位置：品名欄標題列右側，和輸入框間距 ≥ 6px。文字「＋新增品名規格 ↗」，粗體、底線，觸控高度 ≥ 44px。
- 只有 `safeFormUrl(init.formUrl)` 通過時顯示；否則整個連結不出現。`target="_blank" rel="noopener noreferrer"`。
- 原本「搜尋無結果」時的提示保留（同一個網址）。
- 點下時記一個旗標 `pendingSpecRefresh = true`。

### 2.5 回到頁面重抓品名 ＋ 草稿

**重抓**
- 觸發：`visibilitychange` 變成可見，且 `pendingSpecRefresh` 為真。觸發後立刻清掉旗標（避免重複）。
- 離線（`navigator.onLine === false` 或抓取失敗）→ 提示「離線，無法更新清單」。
- 成功 → 更新規格清單與快取（`saveCache`），**不動**人員、表單內容、提醒。已選的品名如果還在新清單裡，保留；不在了（極少見）→ 清空品名並顯示該欄錯誤。
- 比對新舊品名（用 `normalizeText`）：
  - 有新增 → 「新增 N 項：A、B」（最多列 3 個，其餘「等」）。
  - 沒有新增 → 「還沒看到新品名」＋〔重新整理〕按鈕（高 56，按了再抓一次，結果同上；表單寫入可能慢幾秒）。
- 提示樣式：浮在底部列上方（`position:fixed`，不推動版面），頁首灰底白字、1px `#8E9399` 框，6 秒後消失（有〔重新整理〕時 10 秒）。`role="status"`。

**草稿**
- 表單任何欄位變更後（debounce 500ms）存 `rmi:draft:<機台>`：`{ savedAtMs, form }`（含 recordId）。
- 頁面載入、表單第一次顯示時：草稿存在且未超過 **60 分鐘** → 還原（品名只在仍存在於清單時還原，人員只在仍啟用時還原），並在提示列顯示「已還原未送出的內容」。超過 60 分鐘或壞 JSON → 刪掉、不還原。
- 送出成功或進佇列 → 刪草稿。按「再填一筆」後的新表單照常存草稿。
- 還原後的 recordId 沿用草稿的（同一份草稿重送不會變兩筆）。

## 3. `web/core.js` 新函式（不碰 DOM）

| 函式 | 行為 |
|---|---|
| `recentKey(machine)`、`loadLocalRecent(storage, machine)`、`saveLocalRecent(storage, machine, entry)` | 本機紀錄，最多 5 筆，新到舊 |
| `mergeRecent(serverRecent, localRecent, pendingIds, nowMs, online)` | 依 §2.2 合併；回 `{ title, items }`，沒有就回 `null`。`online=false` 時忽略 serverRecent，標題用離線版 |
| `buildSummary(payload)` | 完成畫面摘要：`[{label, value, ng}]`，依 §2.3 順序 |
| `doneHeadline(machine, category, queued)` | 「H2 本次首模已記錄」／「…巡檢…」；`queued` 為真時「已記錄」改「已存好」 |
| `diffProducts(oldSpecs, newSpecs)` | 回新增的品名陣列（依 `normalizeText` 去重） |
| `refreshMessage(result)` | `result` 為 `{offline:true}` 或 `{added:[...]}` → 回 `{ text, showRetry }` |
| `saveDraft(storage, machine, form, nowMs)`、`loadDraft(storage, machine, nowMs, ctx)`、`dropDraft(storage, machine)` | §2.5；`loadDraft` 過期或壞資料回 `null` 並刪除；依 ctx 把失效的品名、人員清掉 |

既有函式行為不變（`resetForNext`、`submitOrQueue`、`classifyResponse` 等）。

## 4. 視覺

依 ADR-0002。本期新增元件都用既有色碼；**藍色 `#1F4F8A` 只用於選取**（完成章的 ✓ 用 `#3A3E43`）。所有可點元件 ≥ 44px，按鈕依 ADR 為 56 以上。

## 5. 測試環境（主 session 負責，協調者不做）

主 session 會在「測試_橡膠成型檢查紀錄表」建立測試用 Google 表單與「品名規格」分頁、刪除 `SPEC_SHEET_ID`、設定 `FORM_URL`，並重新部署測試後端。協調者**不得**對測試 Web App 送資料（本機預覽可呼叫 `init`）。

## 6. 測試（最低要求）

- `findRecent`：5 分鐘內與剛好 5 分鐘（含）、超過 5 分鐘、未來時間 > 1 分鐘、非 Date、別台機台、機台大小寫或全形、同模號多筆只取最新、3 個模號只回 2 筆、前導 `'` 還原、空陣列。
- `mergeRecent`：線上合併伺服器與待送；同 recordId 只算一次；離線忽略伺服器並換標題；全部過期回 `null`。
- `saveLocalRecent`：最多 5 筆、壞 JSON。
- `buildSummary`／`doneHeadline`：首模、巡檢、已送出與進佇列兩種、NG 旗標、厚度帶 mm。
- `diffProducts`／`refreshMessage`：新增 0、1、4 項（只列 3 個加「等」）、大小寫視為同一品名、離線。
- 草稿：存取、59 分鐘還原、61 分鐘不還原並刪除、壞 JSON、品名已不在清單時清空、人員停用時清空、recordId 沿用、**H2 的草稿不會被 H3 讀到**、送出成功與進佇列後都已刪除。
- `web-lint`：既有禁用 API 規則仍適用；新增檢查 `index.html` 文字中不出現「更正」。
- 後端：`gas-sync` 照舊；`Code.gs` 無法在 Node 跑，`readSpecs_` 的分支邏輯請寫得最小，並在交工報告說明。

## 7. 紅線（違反即退件）

沿用第二期簡報 §8 第 1–7、10 項（worktree 內寫檔、不 `git config`、不新增套件、不 push 不開 PR、無真實人名或 ID 或個人路徑、Edit/Write 寫檔、不結束別人的程式、不對測試 Web App 送資料）。另外：

1. 不改 `docs/spec.md`、`docs/adr/`、`docs/HANDOFF.md`、`docs/briefs/`。
2. 介面文字不得出現「更正」。
3. 不改 `submit` 的後端驗證與寫入行為。

commit：`git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit -F -`，訊息由 stdin 傳入，結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## 8. 完成標準

- **L1（Haiku，每輪）**：在 worktree 執行 `npm run verify`：exit code 0；最後一行 JSON `pass: true`、`tests.fail = 0`、`tests.pass ≥ 280`、四項檢查都是 `pass`。
- **L2（Sonnet，期末，換新的）**：
  1. 突變測試（只改 worktree 內追蹤檔，測完 `git checkout -- .` 還原），每項都必須讓測試失敗：
     - `findRecent` 的 5 分鐘界線改成 `<`（排除剛好 5 分鐘）或改成 6 分鐘；
     - `findRecent` 不依模號去重，或上限改 3；
     - `mergeRecent` 離線時仍用伺服器資料；同 recordId 重複計算；
     - `doneHeadline` 不看類別，或進佇列時仍寫「已記錄」；
     - 草稿鍵不含機台；進佇列後不刪草稿；
     - `diffProducts` 大小寫視為不同；
     - `loadDraft` 不檢查 60 分鐘、或不清掉失效品名；
     - `resetForNext` 保留品名（既有測試要仍能抓到）；
     - `index.html` 加入「更正」字樣。
  2. 邊角情境：草稿與快取同時壞掉；回到頁面時 `init` 逾時；連按〔重新整理〕；完成畫面上待送補送成功；品名或人員含 `<img onerror>`；`recent` 欄位缺少或格式錯（舊版後端）時不報錯也不顯示提醒；寬 320px 與平板版面。
  3. 逐條對照本簡報 §2、ADR-0002（含修訂）、spec A1–A11，列出符合與不符合。
- **交工報告**：完成項目、`npm run verify` 最後一行、偏離簡報之處及理由、發現的規格問題。
