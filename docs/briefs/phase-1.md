# 第一期簡報：共用邏輯、一鍵驗證、Apps Script 後端

> 撰寫：主 session（設計師），2026-12-04
> 依據：[spec.md](../spec.md)（以下稱「規格」）、[HANDOFF.md](../HANDOFF.md)、[ADR-0001](../adr/0001-規格判定與規格建立流程.md)
> 工作位置：worktree `phase1/backend`。**只在這個 worktree 內寫檔。**

## 0. 目標

做出可被自動測試完整驗證的後端：前端（第二期）與 Apps Script 共用同一份邏輯；後端在 Node 內用假的 Google 服務跑完所有情境。本期**不連任何真實 Google Sheet**。

## 1. 產出檔案

| 路徑 | 內容 |
|---|---|
| `shared/logic.js` | 純函式，無外部相依。同一份檔案要能在瀏覽器（全域 `InspectionLogic`）、Node（`module.exports`）、Apps Script（全域）使用 |
| `gas/Code.gs` | Apps Script 進入點：`doGet`、`doPost`、`setupSheets` |
| `gas/Logic.gs` | 由 `scripts/build-gas.mjs` 從 `shared/logic.js` 產生，**不可手改**（檔頭註明） |
| `gas/appsscript.json` | 時區 `Asia/Taipei`、V8 runtime、Web App 設定（執行身分：我；存取：任何人） |
| `scripts/build-gas.mjs` | 產生 `gas/Logic.gs` |
| `scripts/verify.mjs` | 一鍵驗證（見 §5） |
| `test/*.test.mjs` | `node --test` 測試 |
| `test/fakes/` | 假的 `SpreadsheetApp`、`LockService`、`ContentService`、`PropertiesService`、`Utilities` |
| `package.json` | `"scripts": {"verify": "node scripts/verify.mjs", "build:gas": "node scripts/build-gas.mjs"}`，**無 dependencies** |
| `docs/deploy-gas.md` | 給使用者的部署步驟（見 §6） |

## 2. `shared/logic.js` 規格

常數：
- `CATEGORIES = ["首模", "巡檢"]`、`JUDGMENTS = ["OK", "NG"]`
- `DEFECTS`：規格 §4 的 21 項，順序相同
- `RECORD_HEADERS`：規格 §5「檢查紀錄」的 18 欄，順序相同
- `MAX_TEXT = 500`

函式：

| 函式 | 行為 |
|---|---|
| `normalizeText(s)` | 全形英數與符號（U+FF01–FF5E）轉半形、全形空白轉半形、去前後空白、轉大寫。非字串 → `""` |
| `normalizeMachine(s)` | `normalizeText`；須符合 `^[A-Z0-9]{1,8}$`，否則回傳 `null` |
| `parseNumber(s)` | 接受 number 或字串；字串先轉半形、去空白；只接受 `^-?\d+(\.\d+)?$`；其餘（空字串、`1e3`、`NaN`、`Infinity`、`1,5`）回傳 `null` |
| `latestSpecs(rows)` | 輸入規格 Sheet 的資料列 `[時間戳記, 品名, 下限, 上限, ...]`（不含標題列；時間戳記可能是 `Date` 或字串）。品名以 `normalizeText` 為鍵；同一品名取**時間戳記最新**的一筆（時間相同取較後列）。品名空白、上下限非數字、時間戳記無法解析的列 → 略過，並放進回傳的 `skipped`（含列號與原因）。下限 ≥ 上限的列保留但標 `invalid: true`。回傳 `{specs: {品名: {product, lower, upper, timestamp, invalid}}, skipped: [...]}` |
| `validateSubmission(input, ctx)` | `ctx = {machines: Set, inspectors: Set(啟用中), specs}`。依規格 §4 檢查全部欄位，回傳 `{ok, errors: [{field, message}], value}`；`value` 是正規化後的資料。錯誤訊息用中文、指出欄位名稱。規則見下表 |
| `buildRecordRow(value, spec, serverTime)` | 依 `RECORD_HEADERS` 順序產生一列。外觀以「、」連接。**所有字串值若以 `= + - @` 開頭，前面加 `'`**，防止被 Sheet 當成公式 |

`validateSubmission` 欄位規則：

| 欄位 | 規則 |
|---|---|
| `recordId` | UUID v4 格式 |
| `machine` | `normalizeMachine` 後須在 `ctx.machines` |
| `inspector` | 須在 `ctx.inspectors`（完全相符，不正規化） |
| `category` | 須在 `CATEGORIES` |
| `product` | `normalizeText` 後須存在於 `ctx.specs` |
| `mold` | `normalizeText` 後非空，長度 ≤ 50 |
| `tempUpper`、`tempLower` | `parseNumber` 非 `null` |
| `thickness` | `parseNumber` 非 `null` 且 > 0 |
| `defects` | 陣列（可空）；每項須在 `DEFECTS`；不可重複；輸出依 `DEFECTS` 順序排序 |
| `judgment` | 須在 `JUDGMENTS` |
| `abnormal`、`action` | 選填；去前後空白；長度 ≤ `MAX_TEXT` |
| `clientTime` | 可解析的 ISO 8601 字串 |

## 3. `gas/Code.gs` 規格

設定來源：Script Properties `SPEC_SHEET_ID`（規格 Sheet）、`SPEC_SHEET_NAME`（預設 `表單回覆 1`）、`FORM_URL`。紀錄 Sheet = `SpreadsheetApp.getActiveSpreadsheet()`（Apps Script 綁定在紀錄 Sheet）。

| 進入點 | 行為 |
|---|---|
| `setupSheets()` | 建立「檢查紀錄」（寫標題列、凍結第一列）、「機台清單」（標題：機台號碼、區域）。**已存在的分頁一律不動內容**，尤其是「人員」（使用者已填資料）。不存在「人員」時才建立（標題：姓名、啟用）。不刪除「工作表1」。可重複執行 |
| `doGet(e)`，`action=init&m=…` | 回傳 `{ok:true, machine, inspectors:[啟用為 Y 的姓名], specs:[{product, lower, upper, timestamp, invalid}], formUrl}`；機台無效 → `{ok:false, error}` |
| `doPost(e)`，`action=submit` | `JSON.parse(e.postData.contents)`；取得 `LockService.getScriptLock()`（等 10 秒，失敗回錯誤）；重讀機台、人員、規格；`validateSubmission`；若「檢查紀錄」A 欄已有相同 `recordId` → 回 `{ok:true, duplicate:true}` 且**不寫入**；否則 `appendRow(buildRecordRow(...))`，回 `{ok:true, recordId}`。釋放鎖放在 `finally` |
| 其他 | 未知 action、JSON 壞掉 → `{ok:false, error}`；不得丟出未捕捉的例外 |

回應一律 `ContentService.createTextOutput(JSON.stringify(...)).setMimeType(JSON)`。伺服器時間用 `new Date()`。

## 4. 測試要覆蓋的情境（最低要求）

- 規格驗收 A3、A4、A5（後端）、A6、A7、A8、A10 各至少一個測試，測試名稱標上驗收編號。
- `normalizeText`：大小寫、全形、全形空白、前後空白。
- `parseNumber`：`"1.80"`、`"１.８"`、`" 2 "`、`""`、`"1e3"`、`"abc"`、`NaN`、`Infinity`、`-5`。
- `latestSpecs`：同品名多筆取最新（含亂序列）、時間相同取後列、品名大小寫不同視為同一品名、略過壞列並回報、`invalid` 標記、`Date` 與字串時間戳記混用。
- 公式注入：`mold = "=HYPERLINK(...)"`、`abnormal = "+1"` 寫入後以 `'` 開頭。
- `setupSheets` 執行兩次：「人員」既有資料不變、「檢查紀錄」標題列只有一列。
- 鎖取得失敗 → 回錯誤，不寫入。
- `Logic.gs` 與 `shared/logic.js` 同步（由 verify 檢查）。

## 5. `npm run verify`（一鍵驗證）

依序執行，任一失敗則最後 exit code ≠ 0：

1. `gas-sync`：用 build 邏輯在記憶體產生 Logic.gs，與 `gas/Logic.gs` 比對須一致。
2. `tests`：`node --test test/`，統計通過、失敗數。
3. `repo-scan`：掃描所有 git 追蹤的檔案（只排除 `reference/`）：不得出現 Windows 或 macOS 使用者家目錄的絕對路徑、看起來像 Google 檔案 ID 的字串（連續 30 個以上的 `[A-Za-z0-9_-]`；測試用假 ID 請用明顯的 `TEST_` 開頭且少於 30 字元）。
4. 最後一行輸出一行 JSON：`{"pass":true|false,"checks":{"gas-sync":"pass","tests":{"pass":N,"fail":0},"repo-scan":"pass"}}`。

## 6. `docs/deploy-gas.md`

給使用者照做的步驟：在紀錄 Sheet 開啟「擴充功能 → Apps Script」、貼上 `Code.gs`、`Logic.gs`、`appsscript.json`、設定 Script Properties、執行 `setupSheets` 並授權、部署為 Web App（新版本 vs 新部署的差異，見 HANDOFF §4）、在「機台清單」填機台。**文件裡不得出現真實 Sheet ID。**

## 7. 紅線（違反即退件）

1. 只寫 worktree 內的檔案；不得寫入主 checkout `C:\dev\20261204_橡膠成型檢查紀錄表`。
2. 不得執行 `git config`、不得改 `.git/config` 或 hooks。commit 一律：
   `git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit ...`，訊息結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
3. 不新增 npm 套件、不下載任何東西。只用 Node 內建模組。
4. 不連線任何 Google 服務；不得出現真實人名、Sheet ID、個人絕對路徑。
5. 寫檔用 Edit／Write 工具或絕對路徑。
6. 不結束任何不是自己啟動的程式。
7. 不修改 `docs/spec.md`、`docs/HANDOFF.md`、`docs/adr/`；發現規格有問題，寫在交工報告裡。

## 8. 完成標準

- **L1（Haiku）**：在 worktree 執行 `npm run verify`，exit code 0，最後一行 JSON `pass: true`、`tests.fail = 0`、`tests.pass ≥ 40`。
- **L2（Sonnet，期末）**：
  1. 突變測試（只改 worktree 內追蹤檔，測完 `git checkout -- .` 還原）：至少以下 6 項，每項測試都必須失敗：
     - 拿掉公式跳脫；
     - `latestSpecs` 改成取第一筆；
     - 拿掉 `recordId` 重複檢查；
     - `setupSheets` 改成覆寫既有分頁；
     - `parseNumber` 改成用 `parseFloat`；
     - 拿掉 NG 以外的某個必填檢查（例如 `inspector`）。
  2. 邊角情境：自行設計至少 5 個本簡報未列出的情境並回報結果。
  3. 逐條對照規格 §4、§5、§6、§8 與本簡報 §2–§5，列出不符之處。
- **交工報告**（協調者）：改了哪些檔、`npm run verify` 最後一行輸出、自認的風險與未決事項。
