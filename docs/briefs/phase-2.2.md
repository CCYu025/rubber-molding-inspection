# 2.2 期簡報：系統內新增品名規格、用戶端時間改台灣時間

> 撰寫：主 session（設計師），2026-12-05
> 依據：使用者 2.1 期實測回饋（2026-12-05）、[spec.md](../spec.md)、[ADR-0002](../adr/0002-前端視覺風格.md)（本期加「修訂 2」）
> 草圖：顧問審查結論「修改後通過」，必改項已全部寫進本簡報。**畫面以本簡報文字為準**。
> 工作位置：worktree `C:\dev\wt\rubber-22`，分支 `feat/phase-2.2`。**只在這個 worktree 內寫檔。**

## 0. 已定決策

| # | 決策 | 誰、何時 |
|---|---|---|
| D1 | 「用戶端時間」欄寫入台灣時間 `YYYY-MM-DD HH:mm:ss`，不再是 UTC 的 `…Z`。payload 仍送 ISO 8601，由後端換算寫入。已寫入的舊列不轉換 | 使用者回饋，2026-12-05 |
| D2 | 新增品名規格改在本系統內：品名旁的「＋新增品名規格」在同一頁切到新增畫面，風格與檢查表單一致。推翻 2.1 期 D3/D4 的「開 Google 表單」與 spec「系統內不可新增品名」 | 使用者，2026-12-05 |
| D3 | 資料仍寫入紀錄試算表的「品名規格」分頁（同 2.1 期），加第 5 欄「登錄人員」。Google 表單通道不拆除，表單寫入的列第 5 欄留空；app 不再連到 Google 表單，`formUrl` 前端不再使用 | 主 session，顧問審查後 |
| D4 | 無審核機制；以「登錄人員」欄與保留舊列追溯（更新規格＝新增一列，舊列不刪不改） | 主 session（審核待使用者決定，見交接文件） |
| D5 | 離線不能新增或更新品名規格，不進待送佇列 | 主 session，顧問同意 |

## 1. 產出檔案

| 路徑 | 變更 |
|---|---|
| `shared/logic.js` | `clientTimeText(iso)`；`validateSpecAdd(input, ctx)`；`buildSpecRow(value, serverTime)`；`PRODUCT_RE`；`SPEC_CHANGE_WARN_RATIO = 0.2`。`buildRecordRow` 的最後一欄改用 `clientTimeText`。重新產生 `gas/Logic.gs`、`web/logic.js` |
| `gas/Code.gs` | `doPost` 新增 `action: "addSpec"`（§2.2）；`setupSheets` 不動 |
| `web/core.js` | §3 新函式 |
| `web/app.js`、`web/index.html`、`web/style.css` | §2.3–2.5；移除 2.1 期「回到頁面重抓品名」（`pendingSpecRefresh`、`visibilitychange` 重抓、`diffProducts`／`refreshMessage` 的使用處）與無結果提示中的 Google 表單連結 |
| `docs/deploy-gas.md` | 「品名規格」分頁加「登錄人員」欄的說明；`FORM_URL` 標為不再使用 |
| `test/*.test.mjs` | §6 |

`docs/spec.md`、`docs/adr/`、`docs/HANDOFF.md` 由主 session 修改，協調者**不改**。

## 2. 行為

### 2.1 用戶端時間（D1）

- `clientTimeText(iso)`：`Date.parse(iso)` 加 8 小時後格式化為 `YYYY-MM-DD HH:mm:ss`（不依賴執行環境時區）。無法解析時回原字串。
- `buildRecordRow` 最後一欄寫 `clientTimeText(value.clientTime)`，仍是文字欄。
- `validateSubmission` 對 `clientTime` 的檢查不變（仍要求 ISO 8601）。

### 2.2 後端 `addSpec`

POST body：`{ action: "addSpec", requestId, product, lower, upper, registrant, confirmUpdate }`

驗證（純函式 `validateSpecAdd`，Node 可測），回 `{ ok, errors, value }`：
- `requestId`：UUID 格式（同 recordId 規則），必填。
- `product`：`normalizeText` 後符合 `PRODUCT_RE = /^[A-Z0-9][A-Z0-9\-_.\/()]{0,39}$/`（1–40 字，英數開頭，只允許英數與 `- _ . / ( )`）。不符 → 錯誤「品名只能用英數字與 - _ . / ( )，最多 40 字」。
  - **例外**：正規化後的品名已存在於規格清單（更新既有品名）時，不套 `PRODUCT_RE`，只檢查 `hasBadChars`、長度 ≤ 60。這樣既有的中文或含空白的舊品名仍可在系統內更新。
- `lower`、`upper`：`parseNumber` 成功；`0 < lower < upper ≤ 50`；最多 3 位小數。
- `registrant`：必須在啟用中的人員名單（`ctx.inspectors`）。
- 已存在（`ctx.specs` 以 `normalizeText` 為鍵）且 `confirmUpdate !== true` → 錯誤欄位 `confirmUpdate`，並在回應中附 `existing: { product, lower, upper, timestamp }`（最新規格）。
- 已存在且上下限任一相對變動 > 20% → 不擋，回應附 `warnings: ["厚度規格變動超過 20%"]`（前端在儲存前就會先警告，見 §2.3）。

寫入（`Code.gs`）：
- `LockService` 取得鎖（同 submit 的等待時間與失敗訊息）。
- **去重**：以 `requestId` 去重。用 Script Properties 以外的方式：在「品名規格」分頁之外，維護隱藏分頁 `_specRequests`（欄：requestId、伺服器時間、品名），`setupSheets` 不建立它，第一次 `addSpec` 時若不存在就建立並隱藏。已存在相同 requestId → 回 `{ ok: true, duplicate: true, spec }`，不重寫。
- 在鎖內**重讀**規格再驗證（避免別人剛新增同品名的競態）。
- 寫入「品名規格」分頁一列：`[伺服器時間 Date, 品名(正規化後), 下限, 上限, 登錄人員]`，用 `appendRow` 後把品名、登錄人員兩格設成文字格式 `@`（同 submit 的做法），並套 `escapeCell`。分頁不存在 → 伺服器錯誤（不自動建立；分頁由 Google 表單或管理者建立）。
- 成功回 `{ ok: true, spec: { product, lower, upper, timestamp, invalid:false }, updated: <是否為更新> }`。
- 錯誤分類沿用：`ok:false` 帶 `errors` → 驗證錯誤；不帶 → 可重試。
- 讀規格的 `latestSpecs` 已用 `normalizeText` 為鍵，Google 表單寫入的 `Twg-12h8` 與本系統的 `TWG-12H8` 視為同一品名。**補測試確認**；`latestSpecs` 讀前 4 欄，第 5 欄不影響。

### 2.3 新增畫面（D2）

**進入**
- 常駐連結文字改為「＋新增品名規格」（**去掉 ↗**，不再是外部連結；改成 `<button>` 外觀維持粗體底線、高 ≥ 44px）。
- 搜尋無結果時的提示改為：「找不到品名？」＋同一個按鈕「＋新增品名規格」。
- 進入時把品名搜尋框的目前關鍵字帶進新增畫面的品名欄。
- 用 `history.pushState({screen:'specAdd'})` 進入；**Android 返回鍵、側滑返回等同「取消」**（`popstate`）。
- 離線（`navigator.onLine === false`）→ 新增畫面只顯示「需要連線才能新增品名規格」與〔返回填寫〕（高 56），不顯示欄位。

**欄位**（單一面板，ADR 尺寸）
1. 標題：新品名時「新增品名規格」；品名已存在時切成「更新品名規格」。下方說明「儲存後立即可選。品名儲存前自動轉大寫、全形轉半形。」
2. 品名：文字輸入（等寬字，56）。下方即時顯示「將存為 **XXX**」（`normalizeText` 結果）；不符 `PRODUCT_RE` 時顯示錯誤文字。
3. 已存在提示（依快取的 specs 即時判斷；後端回報已存在時也顯示，用後端給的 `existing`）：
   - 區塊樣式同 2.1 期提醒（底 `#F3F4F5`、左 6px `#3A3E43`）。內容：「TEST-A100 已有規格」「1.75 – 1.95 mm（2026-12-04 版）」「儲存後以新規格為準，舊紀錄的規格快照不受影響。」
   - 勾選列「確認更新這個品名的規格」：**整列高 56 都可點**，方框 32，勾選＝藍底白 ✓（選取色）。
   - 品名欄內容一改變，勾選自動取消。
   - 變動警告：勾選後若輸入的上下限任一相對舊值變動 > 20%，區塊內多一行粗體「變動超過 20%，請再確認數值」（不擋儲存）。
4. 厚度下限 mm／厚度上限 mm：兩欄並排，等寬大字 64、`inputmode="decimal"`。下限 ≥ 上限時兩欄紅框，文字「下限必須小於上限」。
5. 登錄人員：下拉，來源同檢查人員（啟用中）；預設帶入檢查表單目前選的人員。

**底部列**（取代檢查表單的底部列）：〔取消〕（外框，寬 120）＋〔儲存品名規格〕（更新時文字「儲存更新」）。
- 儲存鍵**不變灰**：有錯時按下跳到第一個錯誤欄（同 ADR）。
- 按下後：鎖住按鈕並顯示「儲存中…」；同一次編輯重送沿用同一個 `requestId`（進入新增畫面時產生，儲存成功後才換）。
- 結果：
  - 成功／`duplicate` → 回到檢查表單（`history.back()` 或等效，不能多留一層歷史）。
  - 驗證錯誤 → 標到對應欄位；`confirmUpdate` 錯誤 → 切到已存在狀態（用 `existing`）並要求勾選。
  - 網路錯誤、逾時、非 JSON、`ok:false` 無 errors → 畫面上方顯示「不確定是否已儲存，請按重試（不會重複新增）」，按鈕文字變「重試」。
- 取消：欄位有任何輸入時，先在畫面內顯示確認列「已有內容，確定放棄？」〔放棄〕〔繼續編輯〕（都高 56），不用 `confirm()`。
- **歷史與 `popstate` 規則**（顧問第二輪必改）：
  - 程式自己要離開新增畫面時（儲存成功、〔放棄〕、離線畫面的〔返回填寫〕、欄位空白時的〔取消〕），先設旗標 `leavingByCode = true` 再 `history.back()`；`popstate` 處理器看到旗標就只做「回到檢查表單」並清旗標，**不得**顯示放棄確認。
  - 使用者按返回鍵（`popstate` 且旗標為假）時，歷史已退一層：欄位空白 → 直接回檢查表單；有內容 → 顯示放棄確認列，並**立刻再 `pushState` 一次**補回這一層。之後選〔繼續編輯〕就留在新增畫面（歷史已補回，下次返回鍵仍會再問）；選〔放棄〕則照程式離開的規則處理。
  - 這段狀態轉換寫成 core 的純函式 `specNavOnPop(state)`／`specNavLeave(state)`（回傳要做的動作，例如 `{show:'form'}`、`{confirm:true, push:true}`），app.js 只負責執行，方便在 Node 測試。

### 2.4 回到檢查表單

- 檢查表單的所有內容保留（新增畫面只是隱藏表單，不重建）。**不重新判斷** 5 分鐘提醒、**不觸發**草稿還原。
- 新品名（或更新後的規格）**立即**併入本頁的規格清單與快取（`saveCache`），不必重抓 `init`。
- 自動選取該品名並顯示規格。若原本已選了別的品名，提示寫「已改選 XXX」。
- 浮動提示（2.1 期的 toast 樣式）：新增「已新增 XXX（1.10 – 1.30 mm）」；更新「已更新 XXX（…）」；原本選了別的品名時後面加「，已改選」。
- 檢查表單的規格框維持 ADR 標籤「厚度規格（參考）」。

### 2.5 移除

- 2.1 期的 `pendingSpecRefresh`、`visibilitychange` 重抓、「還沒看到新品名／無法更新清單」提示與相關 DOM、CSS。core 的 `diffProducts`、`refreshMessage` 若不再使用就刪除（含測試）。
- 前端不再讀 `init.formUrl`；`safeFormUrl` 若不再使用就刪除（含測試）。後端照舊回 `formUrl`，不影響。
- `web-lint` 加：`index.html`、`app.js` 不得出現 `target="_blank"`、`forms.google.com`、`docs.google.com/forms`。

## 3. `web/core.js` 新函式（不碰 DOM）

| 函式 | 行為 |
|---|---|
| `newSpecDraft(keyword, inspector, uuidFn)` | 新增畫面的初始狀態 `{ requestId, product, lower, upper, registrant, confirmUpdate:false }` |
| `specAddCheck(draft, specs)` | 前端檢查：回 `{ errors:[{field,message}], existing, changeWarn, normalized }`；`existing` 依 `normalizeText` 查快取 |
| `onProductEdit(draft, value)` | 回新狀態，品名改變時 `confirmUpdate=false` |
| `buildSpecPayload(draft)` | `{ action:'addSpec', requestId, product, lower, upper, registrant, confirmUpdate }` |
| `classifySpecResponse(res)` | `'ok' \| 'rejected' \| 'needConfirm' \| 'retry'` |
| `mergeSpec(init, spec)` | 回新的 init（specs 以正規化鍵取代或加入），供 `saveCache` |
| `specToast(spec, updated, switched)` | 浮動提示文字 |

## 4. 視覺

依 ADR-0002（含修訂 1，以及主 session 新增的修訂 2）。藍色只用於選取（勾選框）。所有按鈕高 56 以上，連結類 ≥ 44。

## 5. 測試環境（主 session 負責）

主 session 會在「測試_橡膠成型檢查紀錄表」的「品名規格」分頁加「登錄人員」欄，部署測試後端版本 3。協調者不得對測試 Web App 送資料。

## 6. 測試（最低要求）

- `clientTimeText`：`2026-12-05T01:42:22.118Z` → `2026-12-05 09:42:22`；跨日（`…T16:30:00Z` → 隔日 00:30:00）；帶 `+08:00` 的輸入；無法解析回原值。`buildRecordRow` 最後一欄是台灣時間。
- `validateSpecAdd`：每條規則的通過與失敗；既有中文或含空白的品名可更新、同樣的字串當新品名被拒；全形與小寫正規化；已存在無確認 → `confirmUpdate` 錯誤且附 `existing`；已存在有確認 → 通過；變動 > 20% 附 warnings；人員停用被拒；requestId 格式。
- `buildSpecRow`：5 欄、Date、`escapeCell`。
- 後端（vm 假環境）：新增寫一列且第 5 欄為登錄人員；同 requestId 重送回 `duplicate` 不重寫；鎖內重讀（模擬兩次請求，第二次同品名無確認被拒）；`_specRequests` 不存在時自動建立；分頁不存在 → 伺服器錯誤；`init` 讀到新規格；表單寫入的 `Twg-12h8` 與新增的 `TWG-12H8` 合併為一品名、取較新。
- core：§3 每個函式；`specNavOnPop`／`specNavLeave` 涵蓋「程式離開不確認」「返回鍵＋有內容 → 確認＋補 push」「返回鍵＋空白 → 回表單」「繼續編輯後再返回仍確認」；`onProductEdit` 取消勾選；`classifySpecResponse` 各分類；`mergeSpec` 取代與新增。
- `web-lint`：§2.5 的禁用字串；新增畫面相關元素存在；介面仍無「更正」。

## 7. 紅線

沿用 2.1 期簡報 §7（worktree 內寫檔、不 `git config`、不新增套件、不 push 不開 PR、無真實人名或 ID 或個人路徑、Edit/Write 寫檔、不結束別人的程式、不對測試 Web App 送資料、不改 docs/spec、adr、HANDOFF、briefs、介面不出現「更正」）。另外：`submit` 的驗證與寫入行為除 D1 的時間欄外不得改變。

commit：`git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit -F -`，訊息由 stdin 傳入，結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## 8. 完成標準

- **L1（Haiku，每輪）**：`npm run verify` exit 0；最後一行 `pass: true`、`tests.fail = 0`、`tests.pass ≥ 320`、四項檢查皆 `pass`；commit trailer 皆為 Opus 5.5。
- **L2（Sonnet，期末，換新的）**：
  1. 突變（每項都必須讓測試失敗）：`clientTimeText` 不加 8 小時；`buildRecordRow` 仍寫 ISO；`PRODUCT_RE` 放寬到任何字元；`lower < upper` 改 `<=`；上限 50 拿掉；已存在不要求確認；`requestId` 不去重；鎖內不重讀；第 5 欄不寫登錄人員；`onProductEdit` 不取消勾選；`classifySpecResponse` 把無 errors 的 `ok:false` 判成 rejected；`mergeSpec` 用原字串而非正規化鍵；`index.html` 出現 `target="_blank"`。
  2. 邊角：儲存成功後不出現放棄確認；返回鍵後選〔繼續編輯〕再按返回鍵仍會再問、不離開整頁；連按儲存；儲存逾時後重試（不重複寫入）；返回鍵在新增畫面與確認列；離線進入；品名含 `<img onerror>`、`=1+1`、全形、前後空白；後端回 needConfirm 時的畫面；320px 寬；新增畫面中切換人員停用（後端拒絕）。
  3. 逐條對照本簡報 §2、ADR-0002（含修訂 1、2）、spec。
- **交工報告**：完成項目、`npm run verify` 最後一行、偏離簡報之處、發現的規格問題。
