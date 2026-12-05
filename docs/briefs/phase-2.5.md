# 2.5 期簡報：移除 5 分鐘提醒的說明句

> 撰寫：主 session（設計師），2026-12-05
> 依據：使用者 iPhone 實測回饋（2026-12-05）
> 工作位置：worktree `C:\dev\wt\rubber-25`，分支 `feat/phase-2.5`。**只在這個 worktree 內寫檔。**

## 0. 決策

| # | 決策 | 誰、何時 |
|---|---|---|
| D1 | 表單頂端「H2 在 5 分鐘內已有紀錄」提醒框，刪除最後一行說明「首模或補記，可直接填寫。」；標題與紀錄行保留 | 使用者，2026-12-05 |

## 1. 變更

| 路徑 | 變更 |
|---|---|
| `web/index.html` | 刪除第 52 行附近 `#recent-box` 內的 `<p class="recent-note">首模或補記，可直接填寫。</p>`。**不動**新增品名畫面的 `#s-existing-note`（同樣用 `.recent-note` 樣式，要保留） |
| `web/style.css` | `.recent-note` 仍被 `#s-existing-note` 使用，保留 |
| `test/web-lint.test.mjs` | 原本斷言新文字存在的測試改為斷言 `index.html` 不含「可直接填寫」；並斷言 `#s-existing-note` 仍在 |
| `web/sw.js` | 執行 `npm run build:web` 更新 VERSION |

`docs/` 由主 session 修改，協調者**不改**。

## 2. 不得改變

提醒框的顯示條件、標題、紀錄行內容；其他所有行為。

## 3. 紅線

沿用 2.2 期簡報 §7。commit：`git -c user.name=CCYu025 -c user.email=209191500+CCYu025@users.noreply.github.com commit -F -`，結尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。若 `web/logic.js` 只因換行顯示修改，用 `git checkout -- web/logic.js` 還原。

## 4. 完成標準

- **L1（Haiku）**：`npm run verify` exit 0；`pass: true`、`tests.fail = 0`、`tests.pass ≥ 416`；trailer 皆為 Opus 5.5；工作區乾淨。
- **L2（Sonnet）**：突變：說明句加回；誤刪 `#s-existing-note`；提醒框整個刪掉（`#recent-box`）。每項須讓測試失敗。對照 §1、§2。
