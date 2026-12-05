# 2.3 期簡報：品名改為全螢幕選單

> 撰寫：主 session（設計師），2026-12-05
> 依據：使用者 2.2 期 iPhone 實測回饋（2026-12-05）、[spec.md](../spec.md)、[ADR-0002](../adr/0002-前端視覺風格.md)
> 草圖：顧問審查「修改後通過」，9 項必改已全部寫進本簡報。**畫面以本簡報文字為準**。
> 工作位置：worktree `C:\dev\wt\rubber-23`，分支 `feat/phase-2.3`。**只在這個 worktree 內寫檔。**

## 0. 已定決策

| # | 決策 | 誰、何時 |
|---|---|---|
| D1 | 品名欄改為按鈕，點了開「全螢幕選單」；不再是文字輸入＋浮動清單（iPhone 上清單被鍵盤和底部送出列夾住，最底下的品名看不到也點不到） | 使用者回饋並同意方案 B，2026-12-05 |
| D2 | 選單開啟時**不跳鍵盤**：先看到完整清單可直接滑選；要縮小範圍才點搜尋框 | 主 session，顧問同意 |
| D3 | 不依品名數量切換原生 select 與選單（同一欄兩種操作會困惑） | 顧問，2026-12-05 |
| D4 | 選單頂端「這台機台最近用過」，最多 3 筆；資料合併後端 `init.recentProducts` 與本機紀錄 | 顧問建議，主 session 採用 |
| D5 | 搜尋框按 Enter 只收鍵盤，**不**自動選唯一結果 | 顧問必改 |

## 1. 產出檔案

| 路徑 | 變更 |
|---|---|
| `shared/logic.js` | `recentProducts(rows, machine, limit)`；`naturalCompare(a, b)`。重新產生 `gas/Logic.gs`、`web/logic.js` |
| `gas/Code.gs` | `init` 回傳加 `recentProducts`（§2.6）。其餘不動 |
| `web/core.js` | §3 新函式 |
| `web/app.js`、`web/index.html`、`web/style.css` | §2.1–2.5；移除舊 combobox（`#product-list`、`openCombo`／`closeCombo`／`moveCombo` 與相關樣式） |
| `test/*.test.mjs` | §6 |

`docs/spec.md`、`docs/adr/`、`docs/HANDOFF.md`、`docs/briefs/` 由主 session 修改，協調者**不改**。

## 2. 行為

### 2.1 表單上的品名欄

- `<button type="button" id="f-product" class="ctl pick" aria-haspopup="dialog" aria-expanded="false">`，外觀與「檢查人員」select 一致（同高、同框、右側 ▾）。
- 未選：灰色提示「點此選擇品名」。已選：品名（等寬字）。
- 草稿還原或「再填一筆」後，品名若不在目前清單：按鈕顯示「XXX（已不在清單）」、`S.form.product` 為空、算缺漏。
- 「＋新增品名規格」連結命中區加大到高 ≥ 44px（padding，不改字級）。
- `focusField('product')`（驗證失敗、尚缺跳轉）只捲到並聚焦按鈕，**不**自動開選單。
- 「再填一筆」清空品名後按鈕回到提示文字；焦點仍放模號（同現狀）。

### 2.2 選單畫面

- 新的 `<section id="screen-product" role="dialog" aria-modal="true" aria-labelledby="pp-title" hidden>`，蓋住整個畫面（含底部送出列，選單開著時送出列隱藏）。開啟時表單其他區域設 `inert`。
- 結構由上而下：
  1. 標題列（深色，同頁首）：「選擇品名」＋右側「✕」關閉鈕（56×56，`aria-label="關閉"`）。
  2. 搜尋框：`type="search"`、`enterkeyhint="search"`、`autocomplete="off"`、`autocorrect="off"`、`autocapitalize="off"`、`spellcheck="false"`、字級 ≥ 16px（避免 iOS 放大）、提示「輸入文字縮小範圍」。按 Enter：`blur()` 收鍵盤，不選。
  3. 清單（`role="listbox"`，每列 `role="option"`，高 ≥ 60px）：
     - 無搜尋字時：分組標題「這台機台最近用過」（D4，沒有就整組不顯示），接著「全部品名（共 N 筆）」，全部品名用 `naturalCompare` 排序（`A20` 在 `A100` 前）。最近用過的品名在全部清單中照常出現，兩處標示一致。
     - 有搜尋字時：只顯示「找到 N 筆」與結果（沿用 `Core.searchProducts` 的比對規則；排序用 `naturalCompare`），不顯示最近用過組；無結果顯示「找不到 XXX」。
     - 每列左邊品名（等寬），右邊小字規格「1.20–1.40」；規格無效者顯示「規格有誤」。
     - 目前已選的品名：藍底白字＋「✓ 」，`aria-selected="true"`；開啟時捲到可見位置。
  4. 清單下方固定「找不到？＋新增品名規格」（高 ≥ 56px）。離線時沿用現有新增畫面的離線處理，不要隱藏按鈕。
- 開啟時焦點放在標題（`tabindex="-1"`）或「✕」，**不**放搜尋框。每次開啟清空搜尋字。
- 點一列 → `chooseProduct(name)`（帶入規格、清錯誤、存草稿，沿用現有），關閉選單，焦點回品名按鈕。
- 關閉（✕、返回鍵、Esc）→ 不改選，焦點回品名按鈕。

### 2.3 版面與 iOS 鍵盤

- 開啟時記住 `window.scrollY`，鎖住 body 捲動（`overflow:hidden` 或 `position:fixed` 皆可，關閉時還原捲動位置）。
- 選單容器高度＝`visualViewport.height`，頂端位移＝`visualViewport.offsetTop`；監聽 `visualViewport` 的 `resize` 與 `scroll`，鍵盤收起後恢復全高。不支援 `visualViewport` 時用 `100dvh`／`innerHeight`。
- 清單區 `flex:1; overflow-y:auto; overscroll-behavior:contain`，保證最後一列能捲到並點到（鍵盤開著時亦然）。

### 2.4 歷史堆疊（與 2.2 期新增畫面共用）

- 開啟選單：`history.pushState({screen:'productPick'}, '')`。
- 程式關閉（選了一列、按 ✕）：比照 `leaveSpecByCode` 的旗標＋`history.back()`＋保險 fallback，且有重入防護。
- 使用者返回鍵：`popstate` 時若在選單 → 直接關閉（無內容需確認）。
- 「前進」回到 `productPick` 狀態：**不**重新開啟選單（以 `replaceState(null)` 清掉或忽略）。
- 啟動時若 `history.state` 是 `productPick` 或 `specAdd`（重新整理過）：`replaceState(null, '')` 清掉。
- 從選單點「＋新增品名規格」：用 `history.replaceState({screen:'specAdd'}, '')` 把選單這層換成新增畫面（**不再** push），新增畫面的關鍵字取**選單搜尋框**的文字。新增畫面儲存成功或取消後，`leaveSpecByCode` 的一次 `history.back()` 直接回表單。
- 從表單品名旁的「＋新增品名規格」進入：行為同 2.2 期，預填關鍵字改為空（品名欄已不能打字）。
- 新增成功後：回表單、自動選取新品名（同 2.2 期）、焦點放品名按鈕。

### 2.5 「這台機台最近用過」（D4）

- 來源合併：`init.recentProducts`（後端，見 §2.6）＋本機（本機已送出或待送紀錄中這台機台的品名，依時間新到舊）。
- 去重用 `normalizeText`；排除不在目前規格清單中的品名；最多 3 筆；本機較新的排前面（依時間戳記合併排序，無時間者排後）。
- 純函式在 core（§3），app 只負責呼叫與顯示。

### 2.6 後端 `init.recentProducts`

- `readRecent_` 已讀最後 300 列；同一批資料另以 `Logic.recentProducts(rows, machine, 3)` 產生 `[{product, timestamp}]`：這台機台（`normalizeText` 比對）最近的不重複品名，新到舊，不限 5 分鐘。
- 讀取失敗回 `[]`，不影響 `init` 其他欄位。

## 3. `web/core.js` 新函式（不碰 DOM）

| 函式 | 說明 |
|---|---|
| `pickerItems(specs, query, recent)` | 回 `{groups:[{title, items:[{product, specText, invalid}]}], count, empty}`：無搜尋字 → 最近用過組（可無）＋全部組；有搜尋字 → 單一結果組 |
| `mergeRecentProducts(server, local, specs, limit)` | §2.5 |
| `productButtonText(product, specs)` | 回 `{text, placeholder:boolean, missing:boolean}`；空 → 提示；不在清單 → 「（已不在清單）」 |
| `pickNavOnPop(state)`／`pickNavLeave(state)` | 比照 `specNavOnPop`／`specNavLeave`，含重入防護 |

本機最近品名的讀取若需新的 localStorage 鍵，用 `rmi:` 前綴；可沿用既有 `rmi:recent:*` 資料則不新增。

## 4. 視覺

依 ADR-0002（含修訂 1、2）。藍色只用於選取。選單標題列同頁首深色。所有按鈕高 ≥ 56，清單列 ≥ 60，連結命中區 ≥ 44。320px 寬不得水平捲動；長品名換行（`overflow-wrap:anywhere`），規格小字不被擠掉。

## 5. 測試環境（主 session 負責）

主 session 部署測試後端版本 4。協調者不得對測試 Web App 送資料。

## 6. 測試（最低要求）

- `recentProducts`：只取該機台；機台大小寫／全形正規化；不重複；新到舊；超過 limit 截斷；空資料。
- `naturalCompare`：`A20` < `A100`；`TEST` < `TEST-A100`；大小寫不影響；純字母。
- 後端：`init` 含 `recentProducts`；讀取例外時為 `[]` 且 `init` 仍成功。
- core：`pickerItems` 各情境（無字有最近、無字無最近、有字有結果、有字無結果、規格無效）；`mergeRecentProducts`（去重、排除不在清單、本機較新在前、limit）；`productButtonText` 三種狀態；`pickNavOnPop`／`pickNavLeave`（程式關閉一次 back、連呼三次只 back 一次、返回鍵直接關、前進不重開）。
- `web-lint`：`#f-product` 是 `button` 且有 `aria-haspopup="dialog"`；`#screen-product` 有 `role="dialog"`、`aria-modal`；搜尋框有 `autocorrect="off"`、`autocapitalize="off"`、`spellcheck="false"`、`enterkeyhint`；舊 `#product-list` 與 `role="combobox"` 已移除；從選單進新增畫面使用 `replaceState`；介面仍無「更正」。

## 7. 紅線

沿用 2.2 期簡報 §7。另外：`submit` 的驗證與寫入行為不得改變；新增品名（`addSpec`）後端行為不得改變。

commit：`git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit -F -`，訊息由 stdin 傳入，結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## 8. 完成標準

- **L1（Haiku，每輪）**：`npm run verify` exit 0；最後一行 `pass: true`、`tests.fail = 0`、`tests.pass ≥ 400`、四項檢查皆 `pass`；commit trailer 皆為 Opus 5.5。
- **L2（Sonnet，期末，換新的）**：
  1. 突變（每項都必須讓測試失敗）：`naturalCompare` 改成字串比較；`recentProducts` 不過濾機台；`mergeRecentProducts` 不排除已不在清單的品名；`productButtonText` 對不在清單的品名回 `missing:false`；`pickNavLeave` 拿掉重入防護；從選單進新增畫面改用 `pushState`；搜尋框拿掉 `autocorrect="off"`；Enter 改成選第一筆。
  2. 邊角：選單開著按返回鍵→回表單且整頁不離開；選單→新增→儲存→回表單（不回選單）、再按返回鍵不出現選單；選單→新增→取消；開選單後重新整理；前進鍵；300 筆品名的捲動與最後一筆可點；320px 寬；長品名；離線開選單並選取；草稿裡的品名已被刪除；驗證失敗跳到品名不開選單；連點清單列。
  3. 逐條對照本簡報 §2、ADR-0002、spec。
- **交工報告**：完成項目、`npm run verify` 最後一行、偏離簡報之處、發現的規格問題。
