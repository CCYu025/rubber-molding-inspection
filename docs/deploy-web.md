# 前端部署與切換後端（GitHub Pages）

## 網址格式

push 到 main 且 `web/**` 有變更時，`.github/workflows/pages.yml` 會把 `web/` 部署到 GitHub Pages。網址：

`https://<帳號>.github.io/<repo>/?m=<機台號碼>`，例如 `?m=H2`。

第一次使用前，在 repo 的 Settings → Pages，把 Source 設為「GitHub Actions」。

## 切換後端網址

後端 Web App 網址只寫在 `web/config.js` 的 `apiUrl`。要改測試或正式後端，只改這一個檔案，經 PR 合併到 main 後即自動部署。

- 網址格式必須是 `https://script.google.com/macros/s/<部署ID>/exec`（`repo-scan` 只放行 `web/config.js` 內這個格式）。
- Sheet ID 與其他 Google 檔案 ID 一律不得進 repo。

## 更新後手機如何拿到新版

- Service worker 採「網路優先」：有網路時每次開頁面都會取得最新檔案，並更新離線快取；沒網路或 4 秒內連不上才用快取。
- 修改 `web/` 內的畫面檔案後，把 `web/sw.js` 的 `VERSION` 加一，啟用時會刪掉舊版快取。
- 手機若仍看到舊版：完整關閉瀏覽器分頁後重開；仍不行就在瀏覽器設定清除此網站的資料（注意：會一併清掉尚未送出的待送紀錄，清除前請先確認待送筆數為 0）。

## 離線與待送

- 離線時畫面頂端顯示「離線・使用離線資料」；紀錄先存在手機本機，連線後自動補送，重複送出不會產生重複紀錄。
- 若頁首出現「N 筆被退回」，代表後端拒絕該紀錄（例如人員已停用），點開可看原因並刪除本機紀錄。
