# 4.3 期簡報：介面統一（查閱頁改用共用設計語言）

使用者 2026-12-13 回報：「進入查閱紀錄頁面後沒辦法返回選擇檢查人員畫面」。並要求「雖然目前功能畫面不多，但還是希望統一介面設計風格語言，以後增加新功能畫面也要相同編排設計」。

**規格來源是 [`docs/design-language.md`](../design-language.md)（以下簡稱「設計語言」）**。這份簡報只補充實作細節。兩者衝突時，先停下來回報，不要自己決定。

範圍：**只改前端**，也就是 `web/`、`scripts/build-web.mjs`、測試和文件。**不得改動** `gas/`、`viewer-gas/`、`shared/`。

## 決定

| # | 決定 |
|---|---|
| U1 | **查閱頁頂端改用導覽列**：`view.html` 改用設計語言附錄的 `.nav` 骨架，刪掉 `.hdr` 與 `.view-title`。<br>• 導覽列標題：未開放、登入、清單三個畫面是「查閱紀錄」；明細畫面是該筆的日期時間（M/D HH:mm）。<br>• `.nav-id` 留空。<br>• 返回鈕的文字：未開放、登入、清單三個畫面是「‹ 回選人員」；明細是「‹ 清單」。<br>• 內容區原本的「‹ 回列表」按鈕刪除。 |
| U2 | **查閱頁導覽表**：在 `view-core.js` 匯出 `VIEW_NAV_TABLE`，比照 `core.js` 的 `NAV_TABLE`。每個畫面一筆，內容有 `{ title, backText, target }`，`target` 是 `'index'` 或 `'list'`。DOM 只能從這張表取文字，測試逐條比對。 |
| U3 | **返回鈕的行為**：一律呼叫 `history.back()`，和系統返回手勢走同一段 `popstate` 處理。0.6 秒內連點只算一次。登入請求進行中時鎖住返回鈕；其他讀取中的狀態不鎖。 |
| U4 | **跨頁返回**：<br>• 填寫頁的入口 `#view-entry`：`app.js` 依目前機台把 `href` 設成 `view.html?m=<機台>`；沒有機台時是 `view.html`。按下時在 `sessionStorage` 寫入 `viewFromIndex=1`。<br>• `view.js` 載入時讀取這個記號，寫進目前這筆歷史的 `history.state.fromIndex=true`（保留原本的 `view` 欄），然後刪掉 `sessionStorage` 裡的記號。往後 `pushState` 出去的明細狀態也要帶 `fromIndex`。<br>• 在清單、登入、未開放畫面按返回：有 `fromIndex` 時用 `history.back()` 回填寫頁；沒有時用 `location.replace(<返回網址>)`。<br>• 返回網址：`?m=` 經過 `Logic.normalizeMachine` 驗證有效時，是 `index.html?m=<encodeURIComponent(正規化值)>`；否則是 `index.html`。<br>• 系統返回手勢在清單畫面離開查閱頁，這是瀏覽器原本的行為，不攔截。<br>• `history.state` 仍然不得放紀錄 ID、資料或通行證（4.2 W12）。 |
| U5 | **按鈕**：<br>• `.view-secondary` 全部改成 `.btn.btn-sm`，包括重試、清除條件、搜尋、登出、載入更多、繼續找。<br>• 「進入查閱」改成 `.btn.btn-primary`。<br>• 填寫頁的 `#view-entry` 改成 `<a class="btn btn-sm view-entry">`，`.view-entry` 只保留間距設定，並保持在「進入填寫」下方。 |
| U6 | **「記住這台裝置（7 天）」改用 `.chk`**：外觀比照新增品名規格畫面的「確認更新」勾選。改成 `role="checkbox"` 加 `aria-checked`，可以用空白鍵或 Enter 切換。id 仍然是 `view-remember`。JS 改讀 `aria-checked`，預設不勾。 |
| U7 | **篩選區**：<br>• 改用 `.sec`，加上區塊標題「篩選」。<br>• 下拉與搜尋框改用標準 `.ctl`，高 56。<br>• 日期、機台、檢驗類別改成兩欄排列，螢幕寬度 ≤ 360px 時改為單欄。<br>• 「只看 NG」改用 `.chk`。<br>• 搜尋框和「搜尋」按鈕並排：按鈕寬 ≥ 96，搜尋框占其餘寬度。 |
| U8 | **清單**：<br>• 改用 `.mgr-list` 和 `<li>` 裡的 `<button class="mgr-row">`，每列右邊有「›」。<br>• 第一行粗體：時間、機台、模號。第二行：品名、類別、檢查人員、判定標記。<br>• 「NG」標記用 `--ng` 4px 內框加 NG 字樣，不用紅底。<br>• 「超出規格」標記用注意色：`--warn-bg` 底、`--warn` 框、`--warn-text` 字。<br>• 只能新增 `.mark`、`.mark-ng`、`.mark-warn` 三個共用 class，同時寫進設計語言 §6「清單與明細」；刪掉 `.view-mark`、`.view-card`。 |
| U9 | **明細**：<br>• 改用 `.sec` 包住 `<table class="summary">`：左欄是欄位名稱 th，右欄是值 td。<br>• 人選了 NG 的判定格用 `.summary td.ng`（現有的 4px 內框）。<br>• 超出規格的數字後面接 `.mark-warn`「超出規格」。<br>• 刪掉 `.view-fields` 和 `.view-field*`。<br>• 「紀錄ID」「用戶端時間」放在表格下方，用 `.hint` 小字。 |
| U10 | **訊息**：<br>• 讀取中、沒有符合條件的紀錄、這段期間沒找到：用 `.mgr-status`。<br>• 錯誤（連不上、讀不到、密碼錯、節流）：用 `.form-err`，需要時下面接「重試」`.btn.btn-sm`。<br>• 資料剛更新，已重新整理：用 `.toast.no-bar`，4 秒後自動消失，不推動版面。<br>• 資料超過 1 小時沒有更新：用 `.notice-warn`。<br>• 「資料更新：…・N 筆」與篩選摘要：放在 `.recent` 提醒框。<br>• 離線：監聽 `online` 和 `offline` 事件，離線時顯示導覽列下方的 `.nav-offline`「離線・需要連線才能查閱」。<br>• 以上所有文字內容沿用 4.2 期的文字，不改。 |
| U11 | **色彩變數化**：<br>• 依設計語言 §2 新增 `--warn`、`--warn-bg`、`--warn-text`、`--warn-mark`、`--paper`、`--on-dark`、`--on-light`。<br>• `:root` 以外所有色碼（含 `#fff`、`#000`，以及 `var(--bar, #3A3E43)` 這類備用值）改成變數，值不變。 |
| U12 | **改名**：<br>• `.btn-login` 改成 `.btn-primary`：id `btn-login` 不變；原本的 `margin-top: 20px` 搬到 `.login .btn-primary`，填寫頁外觀不變。<br>• `.mgr-warn`、`.mc-warn` 改成 `.notice-warn`：保留換行（`white-space: pre-line`）與行高 1.6。<br>• 影響到的 HTML、JS、測試（例如 `web-lint`、`membrane-web-37`、`viewer-web-42`）同步修改。<br>• U11 與 U12 做成獨立的 commit，訊息以「純改名與變數化」開頭，而且不能夾帶查閱頁的修改。 |
| U13 | **刪掉 `.view-*` 裡所有設定外觀的宣告**（`color`、`background`、`border`、`font-size`、`height`、`min-height`），只留下排列與間距。 |
| U14 | **自動檢查**：新增 `test/design-language-43.test.mjs`，實作設計語言 §10 的第 1 到第 6 項。<br>• 第 6 項「外觀不變」：用 `git show origin/main:web/style.css` 或建置時存的快照都可以，但測試不得依賴網路。建議把 base 版本展開後的宣告存成 `test/fixtures/style-base-43.json`。比對範圍是 `.view-` 以外的規則，比對時套用 U12 的改名對應。<br>• 每一項都要附一個「故意改壞就失敗」的自我測試（餵假 CSS 或 HTML 字串）。 |
| U15 | **文件**：<br>• `docs/spec.md` §14：更新查閱網頁中導覽、返回、樣式的描述，並連到設計語言。<br>• `docs/adr/0002-前端視覺風格.md`：加「修訂 5（2026-12-13，4.3 期）」，說明現行做法改以 `docs/design-language.md` 為準。<br>• `docs/design-language.md`：把文件開頭的「草稿」改成「現行版本」，並補上 U8 新增的 `.mark` 系列。<br>• `docs/HANDOFF.md`：在里程碑加一列 4.3。 |

## 不要做

- 不改後端、副本或任何 Apps Script 程式。
- 不改填寫頁的流程與文字。填寫頁只動 U4、U5 的入口連結，以及 U11、U12 的純改名與變數化。
- 不新增套件，不下載任何東西。
- 不用 `innerHTML` 這類寫法顯示資料（4.2 W14 仍然適用）；`view.html` 不得有內嵌 script 或 `style=`。

## 完成標準

### L1（每輪，Haiku）

1. `npm run verify` 全部通過（`pass:true`），0 失敗，測試總數 > 949。
2. `git diff --stat origin/main -- gas viewer-gas shared` 為空。
3. `design-language-43` 的每一項檢查都存在，而且都有通過。
4. `web/view.html` 有 `.nav`、`.nav-back`，沒有 `hdr`、`view-title`、`view-secondary`、`view-back`。
5. `web/style.css` 的 `:root` 以外沒有 `#xxx`、`#xxxxxx`、`rgb(`、`hsl(`。
6. `web/index.html`、`web/view.html` 沒有 `style=` 屬性。
7. repo-scan 通過。

### L2（期末，Sonnet，逐項故意改壞，測試都要抓到）

1. **返回**：
   - 從填寫頁進入，在清單按「‹ 回選人員」，回到選擇檢查人員畫面，機台不變。
   - 直接開 `view.html?m=61` 再按返回，網址變成 `index.html?m=61`，而且歷史紀錄沒有多一層。
   - 開 `view.html` 不帶參數，返回到 `index.html`。
   - 開 `?m=<script>` 或 `?m=../x`，不能帶進返回網址。
   - 在明細按「‹ 清單」和用系統返回手勢的結果相同，捲動位置也相同。
   - 0.6 秒內連點兩次只退一層。
   - 登入請求進行中按返回，不會離開。
2. **歷史狀態**：`history.state`、`location.href` 都不能有紀錄 ID 或通行證；`fromIndex` 在重新整理後仍然有效。
3. **導覽表**：把 `VIEW_NAV_TABLE` 的任何一筆文字改掉，測試要失敗。
4. **自動檢查本身**：逐條做以下改壞，`design-language-43` 都要失敗。
   - 在 `.view-` 規則裡加 `color` 或 `height`；
   - 在 `:root` 以外加 `#123456`；
   - 加 `style=` 屬性；
   - 加 `confirm(`；
   - 把 `.btn-sm` 的高度壓到 40px；
   - 把填寫頁任何一個色值改掉一位。
5. **外觀不變**：用瀏覽器或 headless 擷取填寫頁的選人員、表單、完成、管理清單、規格詳細、新增、更正這些畫面，在 base 和本期各截一次。除了入口按鈕之外，computed style 必須相同（逐元素比對 `color`、`background-color`、`border`、`font-size`、`height`）。
6. **小螢幕與大字**：
   - 320px 寬的情況下，查閱頁的登入、清單、明細都沒有橫向捲動，返回鈕沒有被標題擠壓。
   - 根字級放大到 200% 時，按鈕文字沒有被截掉。
7. **勾選**：
   - 「記住」用鍵盤可以切換。
   - 不勾時通行證存在 `sessionStorage`，勾了存在 `localStorage`（4.2 的規則仍然成立）。
8. **回歸**：4.2 L2 的 1 到 11 項仍然全部成立，特別是 XSS、節流倒數、AUTH 重試、組字中不發出查詢這幾項。
