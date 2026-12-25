# 橡膠成型檢查紀錄表：專案規則

本檔給在這個 repo 工作的 Claude 看，本機與雲端 session 都適用。回覆一律用繁體中文，程式碼與專有名詞保留英文。

## 1. 專案簡介

現場檢查人員掃機台 QR code 開啟填寫頁，送出後寫入 Google Sheet；另有用密碼登入的查閱頁。**系統已在現場使用。**

- 前端：`web/`，GitHub Pages，vanilla HTML/JavaScript，無打包工具、無 npm 套件。
- 後端：`gas/`（填寫）與 `viewer-gas/`（查閱），Google Apps Script，資料存 Google Sheet。
- 共用邏輯：`shared/`。

開工先讀：

1. `docs/HANDOFF.md`：先看開頭的狀態、§0.1 里程碑、§0.7 接手檢查清單，以及 §0 編號最大的一節。檔案很長，其餘依需要查。
2. `docs/spec.md`：現行規格。HANDOFF 裡標「已被取代」的內容不要採用。
3. 改畫面前讀 `docs/design-language.md`。

## 2. 紅線

- 不碰正式的試算表、Apps Script 部署與資料；不對正式後端送出測試紀錄。
- 不改 repo 名稱、Pages 網址或 `?m=` 參數格式。QR 已貼在機台上，改了就失效。
- repo 是公開的。人員姓名、試算表 ID、密碼、金鑰、公司資料、個人電腦的絕對路徑，都不得出現在檔案、commit 訊息或 PR。唯一例外是 `web/config.js` 裡的 Web App 網址。
- OK／NG 由人判定。系統只顯示規格與提示，不自動判定。
- 不新增 npm 套件，除非使用者先同意。

## 3. 開發流程

1. 從最新的 `main` 開分支，不直接改 `main`。
2. 改 `shared/` 或 `web/` 後重新產生檔案。`gas/Logic.gs`、`viewer-gas/ViewerLogic.gs`、`web/logic.js` 是產生檔，不可手改：
   - `npm run build:gas`
   - `npm run build:gas -- --viewer`
   - `npm run build:web`
3. 執行 `npm run verify`，最後一行 JSON 必須是 `"pass": true`。CI 用 Node 20，不需要 `npm install`。
4. 開 PR，等 CI 綠燈。
5. **合併前先看改到哪裡：** `web/` 的變更合併到 `main` 後會自動部署到現場使用的網頁，必須先經使用者同意。
6. 每次合併或完成一期，更新 `docs/HANDOFF.md`。

`npm run serve:web` 的本機預覽連的是**測試後端**，送出的資料會寫進測試試算表。只看畫面時不要送出。

## 4. 雲端 session 的限制

- 不能部署 Apps Script。改了 `gas/` 或 `viewer-gas/`，要在 PR 寫明「需要部署後端」，由使用者或本機 session 依 `docs/deploy-gas.md` 處理。前後端都有改時，也要寫明部署順序。
- 讀不到 `reference/`（機台配置圖、QR、測試環境資訊），它只在使用者的電腦上。需要時請使用者提供，不要猜。
- 沒有使用者電腦上的全域 `CLAUDE.md`、自訂 skills（例如 `kickoff`、`codex`）與 Codex 登入。
- 手機實機、注音輸入、掃 QR 只有使用者能測。

## 5. 角色分工

本機 session 依使用者的全域規則。雲端 session 用下表：

| 角色 | 模型 | 職責 |
|---|---|---|
| 主 session | Opus | 寫規格與簡報、派工、審查。不自己寫程式碼 |
| 協調者（實作） | Sonnet | 依簡報實作，交工前自己跑一次 `npm run verify` |
| L1 例行驗證 | Haiku | 每一輪執行 `npm run verify` 並回報數字；失敗或不確定就升級 L2 |
| L2 對抗驗證 | Sonnet，每次換新的 | 每期最後一輪與高風險變更：故意改壞程式看測試抓不抓得到、測邊角情境、逐條對照規格 |
| 顧問 | Opus，另開新的 | 方向與設計的重大判斷 |

- 高風險變更：共用邏輯、輸入處理、刪除與復原、資料寫入、既有使用者會碰到的行為。
- 開始會改檔的新工作前，先提出簡短方案（做法、分工、驗收方式），使用者同意後才開工。一兩行的明顯修改不用。
- 小任務可以簡化分工，寫在方案裡即可。
- 派工時第一行寫明對方的角色。實作者不驗證自己的成果。

## 6. 回覆與交接

- 簡潔，先講結論。完整程式或文件先說明架構，同意後再寫。
- 評估構想時給優缺點與優化建議。
- 要使用者做的事，做成簡單的連結或步驟，並先自己確認可行。
- 使用者說「handoff」：讓工作停在安全點、commit 並推送分支、關掉測試伺服器、更新 `docs/HANDOFF.md`。雲端環境會被回收，沒推送的內容會消失。
