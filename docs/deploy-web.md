# 前端部署與切換後端（GitHub Pages）

## 網址格式

push 到 main 且 `web/**` 有變更時，`.github/workflows/pages.yml` 會把 `web/` 部署到 GitHub Pages。網址：

`https://<帳號>.github.io/<repo>/?m=<機台號碼>`，例如 `?m=H2`。

第一次使用前，在 repo 的 Settings → Pages，把 Source 設為「GitHub Actions」。

## 切換後端網址

填寫後端的 Web App 網址寫在 `web/config.js` 的 `apiUrl`，查閱後端網址寫在同檔案的 `viewerUrl`。網址依主機名稱選擇，本機 `127.0.0.1` 與 `localhost` 使用測試設定。

- 網址格式必須是 `https://script.google.com/macros/s/<部署ID>/exec`（`repo-scan` 只放行 `web/config.js` 內這個格式）。
- Sheet ID 與其他 Google 檔案 ID 一律不得進 repo。
- 正式查閱後端部署完成後，將 `web/config.js` 的 `PROD_VIEWER_URL` 填為正式副本的 Web App `/exec` 網址。空字串會隱藏正式填寫頁的「查閱紀錄」入口，直接開 `/view.html` 則顯示「查閱功能尚未開放」。改完執行 `npm run build:web` 與 `npm run verify`，經 PR 合併到 main 後即自動部署。

## 更新後手機如何拿到新版

- Service worker 採「網路優先」：有網路時每次開頁面都以 no-cache 向伺服器驗證（不吃瀏覽器 HTTP 快取），並更新離線快取；沒網路或 4 秒內連不上才用快取。
- 離線導覽可忽略查詢字串，填寫頁取 `index.html`，查閱頁取 `view.html`。JS、CSS 依完整網址（含 `?v=`）比對。查閱資料需要連線，查閱 API 不進快取。
- 修改 `web/` 內的畫面檔案後執行 `npm run build:web`。建置將各資源檔的內容 hash 寫進 `index.html` 和 `view.html` 的 `?v=`，並更新 `sw.js` 的 SHELL 與 VERSION。啟用時會刪掉舊版快取。
- 手機若仍看到舊版：完整關閉瀏覽器分頁後重開；仍不行就在瀏覽器設定清除此網站的資料（注意：會一併清掉尚未送出的待送紀錄，清除前請先確認待送筆數為 0）。

## 離線與待送

- 離線時畫面頂端顯示「離線・使用離線資料」；紀錄先存在手機本機，連線後自動補送，重複送出不會產生重複紀錄。
- 若頁首出現「N 筆被退回」，代表後端拒絕該紀錄（例如人員已停用），點開可看原因並刪除本機紀錄。

## 部署後自動檢查（3.5 期）

`.github/workflows/pages.yml` 在 deploy 之後有 `verify` job，執行 `node scripts/check-deploy.mjs "$PAGE_URL"`（網址取自 Pages 的 `page_url` 輸出，不寫死；只用 curl 與 node）：

- 抓正式網址的 `index.html`（加不重複的查詢字串避開快取），取出所有 `?v=` 引用，逐一下載並比對內容 hash，也要和 repo 的 build 結果（`npm run build:web`）一致。
- `sw.js` 的 `VERSION` 要與 repo 的 build 結果一致。
- Pages 生效有延遲：每 15 秒重試、最多 12 次（約 3 分鐘）；仍不符就讓工作流程失敗。
- 手動檢查：`node scripts/check-deploy.mjs <正式網址>`（需在 repo 內、且 `web/` 已 build）。
- 這是「告警」，不是「擋下」：`verify` job 在 deploy 之後執行，失敗時網站已經部署出去了，要人工處理（重新執行 workflow，或修正後再合併）。
- 使用 ubuntu runner 內建的 node 與 curl，不安裝任何套件。
