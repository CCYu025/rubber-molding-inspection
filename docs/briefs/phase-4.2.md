# 4.2 期簡報：查閱網頁

讓主管與現場用手機或電腦查閱檢查紀錄：輸入查閱密碼 → 看列表（新到舊、可篩選）→ 點一筆看詳細。資料來自 4.1 的查閱後端（只讀「紀錄副本」）。後端 API 見 `docs/spec.md` §13；架構見 `docs/adr/0004-查閱用紀錄副本.md`。

這一期**只改前端**（`web/`、`scripts/build-web.mjs` 與測試、文件），**不改** `gas/`、`viewer-gas/`、`shared/viewer-logic.js` 的行為。

## 決定

| # | 決定 | 來源 |
|---|---|---|
| W1 | 查閱網頁是**獨立頁面** `web/view.html`＋`web/view.js`（共用 `style.css`），不併進 `app.js`。填寫頁的程式與流程不動，只在登入畫面加入口 | 主 session（降低填寫頁回歸風險） |
| W2 | 入口：填寫頁登入畫面「進入填寫」按鈕**下方**一個次要樣式的連結「查閱紀錄」，連到 `view.html`。`config.js` 的查閱網址為空時**不顯示入口**（正式查閱後端 12/18 後才部署，在那之前正式網址不出現入口） | 使用者（入口位置 B）、主 session |
| W3 | `config.js` 新增 `viewerUrl`：本機（127.0.0.1／localhost）用測試查閱後端網址；正式為空字串，正式部署時再填。`view.html` 直接開啟但 `viewerUrl` 為空時，顯示「查閱功能尚未開放」 | 主 session |
| W4 | 密碼畫面：一個密碼欄（`type=password`、`autocomplete=current-password`）、「記住這台裝置（7 天）」勾選框（**預設不勾**）、「進入查閱」按鈕。錯誤顯示後端的中文訊息；節流時顯示「嘗試太多次，請 N 分鐘後再試」（由 `retryAfterSec` 無條件進位成分鐘），倒數期間按鈕停用。表單另放一個隱藏的 `username` 欄（固定值「查閱」，`autocomplete=username`），讓密碼管理工具正確對應 | 4.1 V9、V10 |
| W5 | 通行證：勾「記住」存 `localStorage`，不勾存 `sessionStorage`；同時存 `expiresAt`，過期就當沒有（本機到期只用來提早清除，是否有效以後端為準）。登入時勾「記住」就清掉 `sessionStorage` 那份，不勾就清掉 `localStorage` 那份；登出兩處都清。**絕不放網址**。只存通行證，**不存密碼、不存任何紀錄資料**（列表只在記憶體） | 4.1 V3、V9、隱私 |
| W6 | 收到 `code:"AUTH"`：第一次先用原通行證**重試同一請求一次**；再收到 `AUTH` 才清掉通行證、回密碼畫面，並提示「請重新輸入查閱密碼」 | 4.1 L2、HANDOFF §0.24 |
| W7 | 列表頂部狀態列：「資料更新：M/D HH:mm」（`lastSync`，台灣時間）與總筆數，以及目前篩選摘要（例如「近 7 天・全部機台」）和「清除條件」按鈕；`stale:true` 時顯示黃色警示「資料超過 1 小時沒有更新，可能不是最新」 | ADR-0004 後果 |
| W8 | 篩選：日期（今天／近 7 天／近 30 天／全部，預設**近 7 天**；`dateTo` 為今天的台灣日期，近 N 天的 `dateFrom` 為今天往前 N−1 天，含首尾）、機台（下拉，選項來自 `meta.machines`，含「全部」）、檢驗類別（全部＋`logic.js` 的 `CATEGORIES`，不從列表資料推算）、「只看 NG」開關、搜尋框「模號或品名」（≤ 50 字，停止輸入 400 ms 後自動查詢。`compositionstart` 取消已排程的查詢，**注音等輸入法組字中**或 `input` 事件的 `isComposing` 為真時不排程查詢，`compositionend` 後開始 400 ms 倒數。搜尋框失焦解除組字狀態，按「搜尋」即送出目前值。送出前 trim，空字串視為不篩選）。改任何條件就從第一頁重查；舊請求的回應若晚到要丟棄（以請求序號判斷）。登入後直接打 `list`，用它回傳的 `meta`，不另打 `meta`。查詢中顯示明顯的「讀取中」，並停用「載入更多」防重複點擊 | 主 session |
| W9 | 列表每筆一張卡片：日期時間（伺服器時間，台灣 M/D HH:mm）、機台、檢驗類別、模號、品名、檢查人員、判定（NG 用紅色標記）；符合 W10 的加小標「超出規格」。底部「載入更多」按鈕（有 `nextCursor` 才顯示）；回應 `reset:true` 時清空列表重載第一頁並提示「資料剛更新，已重新整理」；**累計沒有任何資料且 `nextCursor` 為 `null` 時**才顯示「沒有符合條件的紀錄」；`rows` 為空但還有游標（後端掃滿一萬列仍未找到）時，顯示「這段期間沒找到，繼續往前找」與「繼續找」按鈕 | 主 session |
| W10 | 「超出規格」小標（使用者 2026-12-11 依建議同意）：**逐一比較**：`厚度最小值 < 厚度下限`、`厚度最大值 > 厚度上限`、`防爆膜最小值 < 防爆膜下限`、`防爆膜最大值 > 防爆膜上限` 四組，每組只在**該組兩個值都是有效數字**時判斷（所以只有上限的規格也會判斷上限），任一組成立就標。「有效數字」：數字型別且有限；或字串先 NFKC（全形轉半形）、trim 後非空字串，且 `Number()` 為有限值。空字串、空白、`null`、非數字一律不是有效數字（**不得**用 `Number("")`、`Number(" ")` 得到 0）。比較前四捨五入到小數 3 位（避免浮點誤差）。等於界線不算超出。小標文字固定「超出規格」，中性灰底，不寫「判錯」，不改變判定顯示 | 使用者、主 session |
| W11 | 詳細畫面：點卡片開啟，顯示該筆全部欄位（依 `RECORD_HEADERS` 順序、中文欄名；空值顯示「—」；時間轉台灣時間，無法解析的時間字串原樣顯示（不得出現 `NaN`）；防爆膜四欄全空（3.7 期以前的舊紀錄）時整組不顯示；`紀錄ID` 與 `用戶端時間` 放最下方、小字）。超出規格的那一組數字旁標「超出規格」。用列表已有的資料直接顯示；資料不全時才呼叫 `detail`。「‹ 回列表」回到原本捲動位置，篩選與已載入的列表保留 | 主 session |
| W12 | 返回鍵：用 `history.pushState`／`popstate`，`history.state` 只放 `{view:'detail'}`（不放紀錄 ID 或資料）；登入成功用 `replaceState`，返回鍵不會回到密碼畫面；手機實體返回鍵在詳細頁回列表、在列表頁離開網頁（或回上一頁），**不得**把通行證或紀錄 ID 放進網址 | 主 session |
| W13 | 「登出這台裝置」按鈕（列表頁右上或底部）：只清本機通行證，回密碼畫面；不呼叫後端 | 主 session |
| W14 | 所有資料一律用 `textContent`／`createElement` 顯示，**禁止** `innerHTML`、`outerHTML`、`insertAdjacentHTML`、`document.write` 放入任何變數，也不用後端資料組 `href`、`src`。`view.html` 加 `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src https://script.google.com https://script.googleusercontent.com; object-src 'none'; base-uri 'none'; form-action 'none'">` 與 `<meta name="referrer" content="no-referrer">`，因此 `view.html` 不得有內嵌 script 或 style 屬性（實機確認 GAS 轉址後的連線不被 CSP 擋） | 安全 |
| W15 | 網路：沿用 `config.js` 的 `requestTimeoutMs` 逾時；`POST`＋`Content-Type: text/plain`＋JSON 內文（不觸發 CORS 預檢）。逾時或離線顯示「連不上，請確認網路後再試」與「重試」按鈕。Service worker：`view.html`、`view.js` 加入 shell 快取（離線能開頁、顯示需連線），查閱 API 不快取（SW 只處理同源 GET；查閱 API 是跨來源 POST，不攔截、不 `cache.put`）。離線導覽 `view.html` 時必須回 `view.html`，不得用 `index.html` 頂替 | 主 session |
| W16 | 樣式：沿用填寫頁色彩與元件（`.btn`、`.ctl`、`.sec` 等），手機 375px 為主、電腦可用；按鈕觸控高度 ≥ 44px；頁首標題「查閱檢查紀錄」 | 主 session |
| W18 | 所有台灣日期與時間一律用 `Intl.DateTimeFormat` 搭配 `timeZone:'Asia/Taipei'`（或固定 UTC+8 計算），**不得依賴裝置時區**（不用 `getDate()`、`getHours()` 等本地方法） | 顧問 |
| W17 | 可測試性：純函式（超出規格判斷、日期範圍計算、時間格式、通行證存取與到期、`retryAfterSec` 進位、AUTH 重試狀態、篩選轉 API 內文）放 `web/view-core.js`（或 `view.js` 內以 UMD 匯出），用 node 測試；DOM 流程照現有 `test/*-web-*.test.mjs` 的做法測主要路徑 | 主 session |

## 檔案

- 新增：`web/view.html`、`web/view.js`、（可選）`web/view-core.js`；`test/viewer-web-42.test.mjs`。
- 修改：`web/index.html`（入口連結）、必要時 `web/app.js`（依 `viewerUrl` 顯示入口，**只加這一段**）、`web/style.css`（查閱頁樣式）、`web/config.js`（`viewerUrl`）、`scripts/build-web.mjs`（`view.html` 的 `?v=` 注入與 SW SHELL 清單）、`web/sw.js`（由建置產生）。
- 文件：`docs/spec.md` 新增 §14 查閱網頁；`docs/deploy-web.md` 補「正式查閱後端部署後填 `viewerUrl`」；`docs/HANDOFF.md` 里程碑 4.2 與 §0.25。
- 測試查閱後端網址：見 scratchpad 提供的值（寫進 `config.js` 的 `TEST` 區，和 `apiUrl` 的寫法一致）。不得寫入任何密碼、試算表 ID。

## 完成標準

### L1（每輪，Haiku）
1. `npm run verify` 全過（`pass:true`），測試總數 > 909，0 失敗。
2. `git diff --stat origin/main -- gas viewer-gas shared` 為空。
3. `web/view.js`、`web/view-core.js` 與 `web/app.js` 本期新增的程式碼，不出現 `innerHTML|outerHTML|insertAdjacentHTML|document\.write`（出現時只能指派常數字串）。
4. `web/config.js` 正式分支的 `viewerUrl` 為空字串。
5. repo-scan pass（無密碼、無個人路徑、無試算表 ID）。
6. `web/sw.js` 的 SHELL 含 `view.html` 與帶 `?v=` 的 `view.js`（有 `view-core.js` 也要含）；`view.html` 的資源引用都帶 `?v=`。
7. shell-cache 測試涵蓋「離線導覽 `view.html` 回 `view.html`」。
8. 時區相關純函式測試在 `TZ=UTC` 與 `TZ=America/Los_Angeles` 下也通過（verify 內建或另列指令）。

### L2（期末，Sonnet，逐條改壞要被測試抓到）
1. 超出規格：`<` 改 `<=`；不四捨五入；空白當 0；只檢查厚度不檢查防爆膜；「只有上限、超出」要標；值為 `""` 或 `" "` 不標。
2. 通行證：不勾記住卻存 `localStorage`；過期仍使用；通行證與紀錄 ID 不得出現在 `location.href` 或 `history.state`；登入時未清另一處的舊通行證。
3. AUTH：不重試直接登出；重試無限次；重試時換了請求內容。
4. 篩選：改條件不從第一頁重查；舊請求回應覆蓋新條件結果；近 7 天日期算錯一天；在 `TZ=UTC`、`TZ=America/Los_Angeles` 下測台灣 00:30（UTC 前一天 16:30）與 23:30 的邊界；組字中的 input 事件不得發出請求。
5. `reset:true` 被忽略；`nextCursor` 為 `null` 仍顯示「載入更多」；空頁帶游標時不得顯示「沒有符合條件的紀錄」。
6. 用 HTML 方式顯示紀錄文字：模號、品名、異常內容、改善處置措施各放 `<img src=x onerror=...>`，列表與詳細都要測，不得產生元素。
7. `viewerUrl` 為空時仍顯示入口。
8. 節流倒數：`retryAfterSec` 進位錯誤；倒數中按鈕仍可按。
9. 存了密碼或紀錄資料到 storage。
10. SW 遇到 POST 或跨來源請求時呼叫 `cache.put`；離線導覽 `view.html` 回了 `index.html`。
11. 無法解析的時間字串顯示成 `NaN`。

### 實機（主 session）
- 使用者用注音搜尋品名（使用者實測項目）。
- 本機 `npm run serve:web` 開 `view.html`，連測試查閱後端：密碼由使用者本人輸入（主 session 不代輸密碼）；登入後主 session 接手走列表、篩選、列表、篩選、載入更多、詳細、返回鍵、登出、離線。
- R1 固定驗收（`docs/briefs/phase-3.5.md` §5.3）：填寫頁「管理品名規格」可進入、可返回，登入畫面「查閱紀錄」入口在本機顯示、在正式設定下不顯示。
- 手機 375px 截圖給顧問與使用者看。

## 已知風險（本期不處理）

- 登入節流是全域計數，查閱網址公開，有人故意連續輸錯可讓所有人暫時無法登入（最長約 10 分鐘）；持有通行證者不受影響，「記住 7 天」可減輕。必要時日後改為依裝置或加長通行證。
- 測試查閱後端讀的是測試副本（範例資料），網址寫在公開的 `config.js`。
