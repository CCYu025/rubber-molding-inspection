# 2.4 期簡報：完成畫面移除「再填一筆」

> 撰寫：主 session（設計師），2026-12-05
> 依據：使用者 iPhone 實測回饋（2026-12-05）
> 工作位置：worktree `C:\dev\wt\rubber-24`，分支 `feat/phase-2.4`。**只在這個 worktree 內寫檔。**

## 0. 已定決策

| # | 決策 | 誰、何時 |
|---|---|---|
| D1 | 完成畫面移除「同機台另一副模具，再填一筆」按鈕：每台設備當下只有一種模具，一次巡檢一筆。要再填就重新掃機台 QR 碼（重新載入頁面） | 使用者，2026-12-05 |
| D2 | 表單上 5 分鐘提醒的說明「首模、另一副模具或補記，可直接填寫。」改為「首模或補記，可直接填寫。」 | 主 session（與 D1 一致） |

## 1. 變更

| 路徑 | 變更 |
|---|---|
| `web/index.html` | 刪除 `#btn-again`；改 `.recent-note` 文字（D2） |
| `web/app.js` | 刪除 `onAgain` 與其事件綁定，以及只為它存在的程式（例如聚焦並選取模號）。送出成功後仍要照常：記住溫度與人員、記錄本機最近紀錄、刪草稿、顯示完成畫面 |
| `web/core.js` | 只服務「再填一筆」、已無呼叫者的函式或回傳欄位可刪；仍被使用的保留，只改註解。不要改動 `afterSuccess` 中寫入 localStorage 的行為 |
| `web/style.css` | 若有只給 `#btn-again`／`.btn-outline` 用的樣式且已無人使用，刪除 |
| `test/*.test.mjs` | 更新：web-lint 改為斷言 `btn-again` 與「再填一筆」「另一副模具」字串**不存在**於 `index.html`、`app.js`；刪除或改寫只測已刪函式的測試；`.recent-note` 新文字 |

`docs/` 由主 session 修改，協調者**不改**。

## 2. 不得改變

- 送出、佇列、草稿、5 分鐘提醒的判斷、新增品名、品名選單的行為。
- 完成畫面其他內容（狀態、摘要、「H2 本次巡檢已記錄／下次巡檢時再掃機台 QR 碼」）。
- 重新掃 QR（重新載入）後：人員仍帶上次選擇、溫度仍顯示「上一筆」、5 分鐘提醒照常。

## 3. 紅線

沿用 2.2 期簡報 §7。commit：`git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit -F -`，結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## 4. 完成標準

- **L1（Haiku）**：`npm run verify` exit 0；`pass: true`、`tests.fail = 0`、`tests.pass ≥ 400`、四項檢查皆 `pass`；trailer 皆為 Opus 5.5。
- **L2（Sonnet）**：
  1. 突變：把 `#btn-again` 加回 `index.html`；`.recent-note` 改回舊字；`afterSuccess` 不再刪草稿；送出成功後不記住人員。每項須讓測試失敗（後兩項若原本就有測試覆蓋即可）。
  2. 邊角：完成畫面沒有任何會回到表單的按鈕；重新載入後表單正常（人員、上一筆溫度、提醒）；離線送出（進佇列）的完成畫面；`grep` 確認沒有殘留的死碼引用。
  3. 對照本簡報 §1、§2。
- **交工報告**：完成項目、`npm run verify` 最後一行、刪除了哪些函式與測試、偏離之處。
