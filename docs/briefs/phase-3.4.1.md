# 3.4.1 期簡報：app shell 新舊版混用修正

## 問題

使用者回報：正式網站上點「管理品名規格」沒有反應。

- 正式網站的檔案與 main 一致；在桌面瀏覽器以手機尺寸、接正式後端，可以正常進入。
- 手機看得到按鈕，表示 `index.html` 是 3.4 版；點了沒反應，表示 `app.js` 是舊版（3.3 版沒有 `pp-manage` 的處理程式）。
- 這種新舊混用有兩個來源：
  1. GitHub Pages 回 `Cache-Control: max-age=600`。SW 的 `fetch(request)` 和 install 時的 `cache.addAll(SHELL)` 都用預設快取模式，會拿瀏覽器 HTTP 快取裡的舊檔。舊檔可能就此存進新版本的 SW 快取。
  2. `networkFirst` 超過 4 秒改用快取時，是一個檔案一個檔案分別決定。結果可能是 `index.html` 拿新的，`app.js` 卻用快取裡的舊的。
- `index.html` 引用 `app.js` 等檔案時不帶版本，瀏覽器無從分辨新舊。

## 決定

- D1：shell 檔案改用帶內容 hash 的網址：`style.css?v=<hash>`、`config.js?v=…`、`logic.js?v=…`、`core.js?v=…`、`app.js?v=…`。
  - hash 是各檔案內容（換行統一成 LF）的 sha256 前 10 碼，由 `scripts/build-web.mjs` 寫進 `index.html`，不手改。
  - 寫入後才計算 `sw.js` 的 VERSION（涵蓋 `index.html`），不會循環。
  - 新的 `index.html` 一定要求新網址，不會撞到 HTTP 快取裡的舊檔。
- D2：SW 安裝時用 `new Request(url, { cache: 'reload' })` 抓 shell，不讀 HTTP 快取。
  - SHELL 清單改成帶版本的網址，同樣由 build 產生，或從同一份 hash 表產生。
- D3：SW 在網路優先時用 `cache: 'no-cache'` 向伺服器驗證（ETag 回 304，成本低），不直接拿 HTTP 快取。
  - 頁面導覽請求（`request.mode === 'navigate'`）不能直接帶 `cache` 選項。請用 `new Request(request.url, { cache: 'no-cache', credentials: … })` 或等效寫法，並確認導覽可以正常運作。
- D4：離線或逾時改用快取時，只有頁面導覽（`index.html?m=…`）才忽略查詢字串。
  - js 和 css 必須以完整網址（含 `?v=`）精確比對。比對不到就回網路錯誤，不要拿其他版本的檔案頂替。
  - 「新頁面配舊程式」比「載不到」更糟：前者看起來能用卻按不動。
- D5：不加新套件；不改任何 UI 文字、版面或後端。

## 驗收（L1：`npm run verify` 全過，另加以下測試）

- C1：`index.html` 引用的每個 shell 檔都帶 `?v=`，且 hash 等於該檔目前內容的 hash。檔案一改，hash 就要跟著變（比照現有 web-sync，不同步時 verify 失敗）。
- C2：`sw.js` 的 SHELL 清單與 `index.html` 引用的網址完全一致，並包含 `./` 與 `index.html`。
- C3：`sw.js` install 時以 `cache: 'reload'` 抓檔；網路優先時以 `no-cache` 驗證。
- C4：快取後援只有導覽請求用 `ignoreSearch`，資源請求不用。
- C5：VERSION 仍依 shell 內容自動更新，現有 sync 測試照樣通過。
- C6：本機瀏覽器（375px，前端接測試後端）：
  - 首次載入、離線重新整理都能開頁（SW 快取生效）；
  - 修改 `app.js` 重建後重新整理，拿到的是新版；
  - 「管理品名規格」可以進入。

## L2（對抗，Sonnet）

- 故意把 `index.html` 某個 `?v=` 改錯、把 install 的 `cache:'reload'` 拿掉、讓資源後援改回 `ignoreSearch`：測試都要抓到。
- 模擬「舊 SW 控制中、新 `index.html` 已上線」：舊 SW 的後援拿不到新網址時，頁面不可以靜默跑舊 `app.js`。
- 確認 GitHub Pages 的子路徑（`/rubber-molding-inspection/`）與 `?m=` 導覽不受影響。
