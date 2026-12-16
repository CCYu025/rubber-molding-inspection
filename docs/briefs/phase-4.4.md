# 4.4 期簡報：查閱登入加速

你是協調者（實作者，子代理），不跑 kickoff。依本簡報實作；交工前自己跑一次 `npm run verify`。

## 背景與量測（2026-12-16）

- 查閱後端每次來回的固定成本約 1.5～2.5 秒（Google 轉址＋執行環境），登入本身約 0.8 秒（雜湊約 0.24 秒）。很久沒人用後的第一次連線約 9 秒（轉址佔 8.5 秒）。
- 現行流程：輸入密碼 → `login` → `list`，兩次來回，約 5 秒。勾「記住」的裝置開頁直接 `list`，一次來回。清單已帶完整欄位，點明細不再連線。
- 顧問（Opus）評估：修改後通過。以下決定已包含顧問的修改要求。

## 決定

| # | 決定 |
|---|---|
| S1 | **login 可附帶第一頁清單**。前端照現在的方式（`Core.listRequest` 與目前的預設篩選、筆數）組好清單請求內容，去掉 `token` 後放在 login 內文的選填欄位 `list`（內容即 `filter`、`limit`，不得有 `cursor`）。後端不自己猜篩選預設。 |
| S2 | **只在密碼正確時跑清單，而且在 `viewerLocked_` 釋放之後**。鎖內不得讀檢查紀錄。實作建議：`viewerLogin_` 維持在鎖內只負責驗密碼與發通行證；`doPost` 拿到成功結果後，在鎖外處理附帶清單。 |
| S3 | **不另寫讀法**。附帶清單用剛發出的通行證，走與 `list` 動作完全相同的路徑：先 `viewerSigning_()` 與 `ViewerLogic.verifyToken(...)`，通過後呼叫 `viewerList_(copy, {filter, limit})`。驗證不過就不附清單（登入結果照常回傳）。 |
| S4 | **清單失敗不影響登入**。回應形狀：`{ok:true, token, expiresAt, list:{...與 list 動作相同的回應...}}`。清單拋例外或回 `ok:false` 時，`list` 為 `{ok:false, error}`，登入仍 `ok:true`。內文沒有 `list` 欄位、或 `list` 格式不合法時，回應不含 `list`，與現在完全相同。 |
| S5 | **其他登入結果一字不改**：密碼錯誤、節流中、尚未設定密碼、鎖忙碌的回應形狀與內容和現在完全一樣，絕不含 `list` 或 `rows`。 |
| S6 | **前端處理附帶清單**：登入成功後若 `result.list` 存在且 `ok:true`，把它當成 `loadList(null)` 的第一頁結果處理——照樣遞增 `listSequence`、經過與一般清單相同的格式檢查（現有的頁面驗證函式）、設定 `nextCursor`、meta、篩選摘要；不再另送 `list`。`list` 缺少、`ok:false`、或格式檢查不過時，改走現在的 `startList()`／`loadList(null)` 補抓。不得重複顯示、不得出現兩次「讀取中」閃爍以外的異常。舊後端（回應沒有 `list`）一律補抓。 |
| S7 | **相容性**：新前端配舊後端、舊前端配新後端都能用（舊前端不送 `list`，新後端行為與現在相同）。 |
| S8 | **暖機**：只在顯示登入畫面且 `navigator.onLine !== false` 時，對 `config.viewerUrl` 送一次 GET（`credentials:'omit'`、`cache:'no-store'`，可用 `mode:'no-cors'`），不讀回應、吞掉所有錯誤、不帶任何密碼或通行證或查詢參數。每次開頁最多 1 次；有有效通行證直接進清單時不送。不影響登入按鈕狀態與錯誤訊息。後端 `doGet` 不改。 |
| S9 | **後端分段計時**：在 `doPost` 用 `console.log` 記錄動作名稱與各段毫秒數（例如 login：鎖＋雜湊、附帶清單；list：讀取），只記數字與動作名，**不得記錄密碼、通行證、紀錄 ID 或任何紀錄內容**。 |
| S10 | **不做**：CacheService 快取清單、降低 PBKDF2 次數、「記住」預設打勾、改 `doGet`、改填寫頁、改正式後端 `gas/`、改副本同步。 |

## 檔案範圍

- `viewer-gas/Viewer.gs`（必要時 `viewer-gas` 的邏輯來源；改了邏輯來源要跑 `npm run build:gas -- --viewer` 更新產物，verify 會比對）
- `web/view.js`、`web/view-core.js`
- `web/sw.js`：快取版本號遞增（沿用既有慣例）
- 測試：`test/viewer-41.test.mjs`、`test/viewer-web-42.test.mjs`，或新增 `test/viewer-speed-44.test.mjs`
- 文件：`docs/spec.md` §13.1（login 新增選填 `list` 與回應）、§14（登入後流程、暖機）；`docs/deploy-gas.md` 新增「4.4 期部署步驟」：先更新測試查閱後端 → 正式查閱後端（管理部署作業 → 編輯 → 新版本，網址不變）→ 最後上線前端；註明暖機「預期改善冷啟動，未實測」。
- 不改 `docs/HANDOFF.md`（主 session 負責）。

## 完成標準

### L1（Haiku 跑 `npm run verify`）
- 全部通過；測試總數不少於 971。
- 新測試至少涵蓋：S4 三種情況（無 `list`、`list` 不合法、清單失敗）、S5 各失敗分支不含 `list`／`rows`、S6 附帶清單直接顯示且不再送 `list`、S6 補抓三種情況、S8 暖機只送一次且不帶憑證、離線不送、有通行證不送。
- `test/design-language-43.test.mjs` 仍通過（不得新增寫死顏色或新外觀）。

### L2（Sonnet 對抗）
1. 錯誤密碼、節流、未設定密碼時回應絕無 `rows`；把清單移進失敗分支，測試要抓到。
2. 清單在鎖外：改成鎖內執行，測試要抓到（例如以 fake 記錄呼叫順序／鎖狀態）。
3. 前端缺 `list`、`list.ok:false`、格式壞掉都補抓且不重複顯示。
4. 附帶結果與登入後手動以預設篩選查詢相同；翻下一頁游標正確、`reset` 照常。
5. 新前端＋舊後端、舊前端＋新後端都能用。
6. `remember` 通行證仍 7 天；換密碼後舊通行證失效；附帶清單用的通行證驗證失敗時不附清單。
7. 暖機只 1 次、不帶憑證、離線不送、失敗不影響登入。
8. 登入途中不能返回或換畫面（`loginBusy` 仍有效）。
9. 計時紀錄不含密碼、通行證、紀錄 ID 或內容。

## 注意

- 沙箱無法建立 `index.lock`，**不要 commit**，主 session 會代為提交。
- 不新增套件、不下載任何東西。提交的檔案不得含個人絕對路徑。
- 回報：改了哪些檔案、各決定如何實作、新增測試清單、`npm run verify` 的結果數字。
