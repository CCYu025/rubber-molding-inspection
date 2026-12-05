# 第二期簡報：前端頁面、離線快取與待送佇列、CI

> 撰寫：主 session（設計師），2026-12-05
> 依據：[spec.md](../spec.md)（規格）、[HANDOFF.md](../HANDOFF.md) §0.5、[ADR-0002 前端視覺風格](../adr/0002-前端視覺風格.md)（**視覺與互動以此為準**）
> 工作位置：worktree `C:\dev\wt\rubber-phase2`，分支 `phase2/frontend`。**只在這個 worktree 內寫檔。**

## 0. 目標

做出檢查人員在手機上使用的單頁表單（vanilla HTML/JS，無打包、無套件），接已部署的測試後端；斷網可填寫、可排隊、恢復後自動補送不重複。CI 在每個 PR 跑 `npm run verify`。後端程式（`gas/`）本期**不改**。

## 1. 產出檔案

| 路徑 | 內容 |
|---|---|
| `web/index.html` | 單頁；所有畫面都在同一頁，以區塊顯示／隱藏切換 |
| `web/style.css` | 依 ADR-0002 的色碼、尺寸；系統字型，不從網路載入任何資源 |
| `web/config.js` | `window.APP_CONFIG = { apiUrl: "<測試 Web App 網址>", requestTimeoutMs: 15000 }`。網址由主 session 在簡報外提供，寫進這個檔即可 |
| `web/logic.js` | 由 `scripts/build-web.mjs` 從 `shared/logic.js` 複製產生，**不可手改**（檔頭註明，同 `gas/Logic.gs` 的做法） |
| `web/core.js` | 前端核心邏輯，**不碰 DOM**，可在 Node 測試（UMD：瀏覽器全域 `InspectionCore`、Node `module.exports`）。見 §3 |
| `web/app.js` | DOM 綁定與畫面切換，盡量薄；呼叫 `InspectionCore` |
| `web/sw.js` | Service worker：快取 app shell（html、css、js），讓沒網路時也能打開頁面。**API 請求一律不快取**。快取名稱帶版本號，啟用時刪掉舊版快取 |
| `scripts/build-web.mjs` | 產生 `web/logic.js` |
| `scripts/serve-web.mjs` | 本機預覽用的靜態伺服器（Node 內建 `http`），只服務 `web/`，預設 port 8765，只綁 `127.0.0.1` |
| `scripts/verify.mjs` | 新增 `web-sync` 檢查（見 §6） |
| `scripts/repo-scan.mjs` | 新增 Web App 網址例外（見 §5） |
| `test/core.test.mjs`、`test/web-lint.test.mjs` 等 | 見 §7 |
| `.github/workflows/verify.yml` | PR 與 push 到 main 時：checkout → setup-node（20）→ `npm run verify` |
| `.github/workflows/pages.yml` | push 到 main 且 `web/**` 有變更時，把 `web/` 部署到 GitHub Pages（官方 `actions/upload-pages-artifact`、`actions/deploy-pages`；權限 `pages: write`、`id-token: write`） |
| `docs/deploy-web.md` | 給使用者：Pages 網址格式、如何切換後端網址（改 `config.js`）、更新後手機如何拿到新版 |
| `docs/spec.md` | **只改一處**：§2 規格 Sheet 那列刪掉「或本系統寫入」（系統不新增品名，見 §4.2） |

## 2. 畫面與行為（逐項對照 ADR-0002）

入口 `index.html?m=H2`。`m` 用 `InspectionLogic.normalizeMachine` 正規化。

**畫面**

| 畫面 | 何時 |
|---|---|
| 載入中 | 開啟後取 `init` 期間 |
| 機台錯誤（A1） | `m` 缺少或格式錯；或後端回「機台號碼無效」。不顯示表單 |
| 無法載入 | `init` 失敗**且**本機沒有這台機台的快取。顯示「重試」 |
| 表單 | 正常 |
| 送出成功 | 「已送出」；或「已存本機，連線後自動送出」（進佇列時）。按鈕「再填一筆」 |

**頁首**：機台號、區域（若有）、連線狀態、待送筆數。離線或使用快取時整條改 `#E0A000` 底、黑字「離線・使用離線資料（HH:MM）」。待送 > 0 用反白方塊。若有「被後端拒絕」的待送紀錄，頁首顯示「N 筆被退回」，點開列出原因，每筆可「刪除本機紀錄」（需再按一次確認）。

**表單欄位**：依規格 §4 順序，分 4 區（作業資訊、量測、外觀、判定）。單頁捲動，**不做分步、不放進度條**。

- 檢查人員：下拉，來源 `init.inspectors`；記住上次選擇（`localStorage`），不在名單內則不預選。
- 檢驗類別：首模／巡檢切換，選取＝藍底白字加「✓」。
- 品名：可搜尋的清單（ARIA combobox）。輸入時以 `normalizeText` 比對「包含」，最多列 50 筆。只能選清單內的品名，不能自由輸入送出。搜尋無結果時才顯示「找不到品名？到『新增品名與規格』表單建立」，連到 `init.formUrl`，新分頁開啟；`formUrl` 空白就只顯示文字不給連結。
- 模號：文字輸入；送出前正規化（後端也會）。
- 上／下模溫度：± 按鈕（步進 1）＋數字輸入。預設空白，placeholder「上一筆 165」（每台機台記住上一筆送出的溫度）。空白時按 ±，以上一筆為起點；沒有上一筆就從空白開始輸入。
- 厚度規格：選品名後顯示下限、上限、規格版本日期，虛線框、標「厚度規格（參考）」。`invalid: true` 的規格顯示「規格有誤（下限 ≥ 上限），請通知管理者」，不阻擋填寫。
- 產品厚度：80px 大輸入，`inputmode="decimal"`。
- 外觀 21 項：3 欄（寬度 ≥ 600px 時 4 欄）、可不選可複選，選取加「✓」。
- 判定：OK／NG 預設都不選。選 NG 時另加 4px `#A1262A` 外框。
- 異常內容、改善／處置措施：選填多行文字。

**底部固定列**（`position:fixed`，含 `env(safe-area-inset-bottom)`）：「尚缺 N 項」＋「送出」。N 由 §3 `missingFields` 算出。送出鍵**不因缺項變灰**：按下時若有缺項，捲到第一個缺項、該欄紅框加文字說明，並移動焦點到該欄。

**送出流程**

1. 用快取的 ctx（機台、人員、規格）跑 `InspectionLogic.validateSubmission`；有錯 → 標示，不送。
2. 送出中：按鈕停用並顯示「送出中…」，防連按。
3. 結果分類（`InspectionCore.classifyResponse`）：
   - `ok:true`（含 `duplicate:true`）→ 成功。
   - `ok:false` **且帶 `errors` 陣列** → 驗證錯誤，**不進佇列**，把錯誤對應回欄位顯示。
   - `ok:false` 不帶 `errors`（例如「系統忙碌中」「伺服器錯誤」）、網路錯誤、逾時（`AbortController`，`requestTimeoutMs`）、回應不是 JSON → **進待送佇列**，顯示「已存本機，連線後自動送出」。
4. 成功後「再填一筆」：保留機台、人員、類別、模號；清空品名、溫度、厚度、外觀、判定、異常、處置；產生新的 `recordId`（`crypto.randomUUID()`）。**不保留品名**（使用者 2026-12-05 決定）。

**待送佇列**

- 存 `localStorage`，每筆存送出當下的完整 payload（含 `recordId`、`clientTime`）。重送不得改變 payload。
- 觸發補送：頁面開啟、`online` 事件、送出新紀錄成功後、佇列非空時每 60 秒。
- 同一時間只能有一個補送流程在跑（防止同一筆並行送兩次）。依加入順序逐筆送；某筆網路失敗就停止本輪，等下次觸發。
- 回應分類同上：成功或 `duplicate` → 移除；驗證錯誤 → 標記「被退回」並保留原因，不再自動重送；可重試錯誤 → 留著。

**快取**

- `init` 成功 → 以機台為鍵存 `localStorage`（含取得時間）。`init` 失敗（網路、逾時、非 JSON、`ok:false` 但非機台錯誤）→ 有快取就用快取並標示離線；沒有快取 → 「無法載入」畫面。
- 後端明確回「機台號碼無效」→ 機台錯誤畫面，並刪除該機台的快取。

**安全**

- 所有來自後端或 `localStorage` 的文字（人員、品名、錯誤訊息）一律用 `textContent`／`createElement` 放進畫面。**禁止** `innerHTML`、`outerHTML`、`insertAdjacentHTML`、`document.write`、`eval`、`new Function`。
- `formUrl` 只在以 `https://` 開頭時才當連結使用。

## 3. `web/core.js`（不碰 DOM，可測試）

至少提供以下函式；`storage` 參數是有 `getItem/setItem/removeItem` 的物件，`fetchFn` 是可注入的 fetch，方便 Node 測試：

| 函式 | 行為 |
|---|---|
| `parseMachineParam(search)` | 從 `location.search` 取 `m` 並正規化；無效回 `null` |
| `buildCtx(init)` | 轉成 `validateSubmission` 需要的 `{machines:Set, inspectors:Set, specs}`（specs 以 `normalizeText(product)` 為鍵） |
| `buildPayload(form, now, uuidFn)` | 組出 `{action:'submit', recordId, machine, ..., clientTime}`；`clientTime` 為 ISO 8601 |
| `missingFields(form, ctx)` | 回傳缺少或錯誤的欄位名稱陣列，依畫面順序（用 `validateSubmission` 的錯誤欄位，去重、排序） |
| `resetForNext(form)` | 依 §2「再填一筆」規則回傳新表單狀態 |
| `classifyResponse(res)` | 回傳 `'ok' \| 'rejected' \| 'retry'`，規則見 §2；`res` 可能是 `null`（網路錯誤） |
| `loadCache / saveCache / dropCache(storage, machine, ...)` | 快取讀寫 |
| `createQueue(storage)` | 佇列：`list()`、`add(payload)`、`markRejected(id, reason)`、`remove(id)`、`pendingCount()`、`rejectedCount()` |
| `flushQueue(queue, sendFn)` | 依 §2 規則補送；回傳 `{sent, rejected, remaining}`；同時被呼叫兩次時，第二次立即回傳且不送任何東西 |
| `lastTemps / saveLastTemps(storage, machine, ...)` | 上一筆溫度 |
| `stepValue(current, last, delta)` | ± 的計算：空白時以 `last` 為起點，都空白回 `null` |

`localStorage` 的鍵一律以 `rmi:` 開頭；讀到壞掉的 JSON 要當作沒有資料，不能讓頁面掛掉。

## 4. 視覺

完全依 ADR-0002：色碼、字型、尺寸、字級、焦點框（3px `#1E2124`）。藍色 `#1F4F8A` **只用於選取**。寬度上限 560px 置中（平板）。不得有橫向捲動（A11）。觸控目標 ≥ 44px（大部分依 ADR 為 56px 以上）。

## 5. repo-scan 例外

Web App 網址允許進 repo（HANDOFF §2「Web App 網址」）。規則：

- **只在 `web/config.js`** 放行，且只放行完全符合 `https://script.google.com/macros/s/<ID>/exec` 的網址中的 `<ID>`。
- 同一檔案中其他 30 字以上的 ID 字串、其他檔案中的 Web App 網址，一律照舊擋下（Sheet ID 一定要擋）。
- 補測試：config.js 合法網址通過；config.js 夾帶一個 Sheet 形式的長 ID 失敗；其他檔案含 Web App 網址失敗。

## 6. `npm run verify`

在既有檢查之外新增 `web-sync`（`web/logic.js` 須與 `shared/logic.js` 產生結果一致）。最後一行 JSON：
`{"pass":true,"checks":{"gas-sync":"pass","web-sync":"pass","tests":{"pass":N,"fail":0},"repo-scan":"pass"}}`。

## 7. 測試（最低要求）

- `core.test.mjs`：§3 每個函式都要有測試，至少涵蓋：
  - A1：`m` 缺少、格式錯 → `null`；大小寫與全形正規化。
  - A8／A9：網路錯誤 → 進佇列；補送成功移除；`duplicate` 移除；驗證錯誤標記退回且不再重送；可重試錯誤保留；中途失敗停止本輪；`flushQueue` 並行呼叫只送一次；重送的 payload 與原始完全相同。
  - 快取：存取、壞 JSON、`dropCache`。
  - `resetForNext`：保留機台、人員、類別、模號；品名等清空；`recordId` 換新。
  - `missingFields`：判定未選、溫度空白、品名不在清單都列出；順序依畫面。
  - `classifyResponse`：`null`、非物件、`ok:true`、`duplicate`、帶 `errors`、不帶 `errors`。
  - `stepValue`：空白用上一筆、都空白、正負步進、小數。
- `web-lint.test.mjs`：靜態檢查 `web/*.js`（`logic.js` 除外）不得出現 §2「安全」列出的禁用 API；`index.html` 不得引用任何外部網址（`http://`、`https://`、`//` 開頭的 `src`／`href`），`config.js` 的 `apiUrl` 除外。
- repo-scan 例外的測試（§5）。
- 測試名稱標上驗收編號（A1、A8、A9 等）。

## 8. 紅線（違反即退件）

1. 只寫 worktree 內的檔案；不得寫入主 checkout `C:\dev\20261204_橡膠成型檢查紀錄表`。
2. 不得執行 `git config`、不得改 `.git/config` 或 hooks。commit 一律：
   `git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit ...`，訊息結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`，訊息用 stdin 傳入（避免 BOM）。
3. 不新增 npm 套件、不下載任何東西。只用 Node 內建模組。GitHub Actions 只用 GitHub 官方的 `actions/*`。
4. **不得 push、不得開 PR**（主 session 負責）。
5. 不得出現真實人名、Sheet ID、個人絕對路徑。測試資料用 `測試員A`、`TEST-A100` 這類假資料。
6. 寫檔用 Edit／Write 工具或絕對路徑。
7. 不結束任何不是自己啟動的程式。自己啟動的本機伺服器，交工前一定要關掉。
8. 除 §1 指定的 `docs/spec.md` 一處外，不修改 `docs/spec.md`、`docs/HANDOFF.md`、`docs/adr/`；發現規格問題寫在交工報告。
9. 不改 `gas/`（`gas/Logic.gs` 只能由 build 產生且本期應無變化）。
10. 不得對測試 Web App 送出任何資料（真實後端的實測由主 session 做）。本機預覽可以呼叫 `init`。

## 9. 完成標準

- **L1（Haiku，每輪）**：在 worktree 執行 `npm run verify`：exit code 0；最後一行 JSON `pass: true`、`tests.fail = 0`、`tests.pass ≥ 160`、四項檢查都是 `pass`。
- **L2（Sonnet，期末，每次換新的）**：
  1. 突變測試（只改 worktree 內追蹤檔，測完 `git checkout -- .` 還原），以下每項都必須讓測試失敗：
     - `classifyResponse` 把「不帶 errors 的 ok:false」改成 `rejected`；
     - 網路錯誤時不加入佇列；
     - `flushQueue` 拿掉並行保護；
     - `duplicate` 回應不從佇列移除；
     - `resetForNext` 保留品名，或不換 `recordId`；
     - `missingFields` 忽略判定；
     - `app.js` 改用 `innerHTML` 放品名；
     - repo-scan 例外放寬到 config.js 內任何長字串。
  2. 邊角情境：壞 JSON 快取、佇列中途失敗、逾時、`formUrl` 為 `javascript:`、品名含 `<img onerror>`、機台參數 `?m=h2`／`?m=Ｈ２`／`?m=../`、平板寬度。
  3. 逐條對照本簡報 §2、ADR-0002、規格 A1–A11，列出符合與不符合。
- **交工報告**（協調者）：完成項目、`npm run verify` 最後一行、未完成或偏離簡報之處及理由、發現的規格問題。
