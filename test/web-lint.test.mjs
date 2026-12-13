import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { outsideCorrect } from './fakes/correct-region.mjs';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => readFileSync(join(webDir, f), 'utf8');
const jsFiles = readdirSync(webDir).filter((f) => f.endsWith('.js') && f !== 'logic.js');

const BANNED = [
  ['innerHTML', /\binnerHTML\b/],
  ['outerHTML', /\bouterHTML\b/],
  ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
  ['document.write', /\bdocument\s*\.\s*write(ln)?\b/],
  ['eval', /\beval\s*\(/],
  ['new Function', /\bnew\s+Function\b/],
  ['Function(', /(^|[^.\w])Function\s*\(/],
];

test('A-lint：有 web/*.js 可檢查', () => {
  for (const f of ['app.js', 'core.js', 'sw.js', 'config.js']) assert.ok(jsFiles.includes(f), f);
});
for (const [name, re] of BANNED) {
  test('A-lint：web/*.js（logic.js 除外）不得出現 ' + name, () => {
    for (const f of jsFiles) assert.ok(!re.test(read(f)), f + ' 含 ' + name);
  });
}
test('A-lint：view*.js 不得使用 Object.hasOwn', () => {
  const hasOwn = /\bObject\s*(?:\??\.\s*hasOwn\b|(?:\?\.\s*)?\[\s*['"]hasOwn['"]\s*\])/;
  for (const file of jsFiles.filter((name) => name.startsWith('view'))) {
    assert.doesNotMatch(read(file), hasOwn, file);
  }
});
test('A-lint：app.js 以 textContent 放入文字（確認有使用）', () => {
  assert.match(read('app.js'), /textContent/);
});
test('A-lint：index.html 不引用任何外部網址', () => {
  const html = read('index.html');
  assert.ok(!/https?:\/\//i.test(html), 'index.html 含 http(s):// 網址');
  for (const m of html.matchAll(/\b(?:src|href|action|poster|data)\s*=\s*["']([^"']*)["']/gi)) {
    assert.ok(!/^\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(m[1]), '外部參照：' + m[1]);
    assert.ok(!/^\s*javascript:/i.test(m[1]), 'javascript: 參照：' + m[1]);
  }
});
test('A-lint：index.html 沒有行內事件處理器或行內 script', () => {
  const html = read('index.html');
  assert.ok(!/\son[a-z]+\s*=/i.test(html));
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html));
});
test('A-lint：style.css 不載入外部資源', () => {
  const css = read('style.css');
  assert.ok(!/@import/i.test(css));
  assert.ok(!/https?:\/\//i.test(css));
  assert.ok(!/url\(/i.test(css));
});
test('A-lint：web/*.js 中除 config.js 外不含網址字面值', () => {
  for (const f of jsFiles.filter((x) => x !== 'config.js')) {
    assert.ok(!/https?:\/\/[a-z]/i.test(read(f).replace(/\/\*[\s\S]*?\*\//g, '')), f);
  }
});
const runConfig = (hostname) => {
  const window = {};
  vm.runInNewContext(read('config.js'), { window, location: { hostname } });
  return window.APP_CONFIG;
};
test('A-lint：config.js 的 apiUrl 是 https 的 Web App 網址，另有 requestTimeoutMs', () => {
  for (const h of ['127.0.0.1', 'localhost', 'ccyu025.github.io']) {
    const c = runConfig(h);
    assert.match(c.apiUrl, /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/);
    assert.equal(c.requestTimeoutMs, 15000);
  }
});
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const TEST_HASH = '8c273c1dc4493268';
const PROD_HASH = '899d961a3d9eec00';
test('A-lint：config.js 本機 hostname 選測試網址、其餘（含偽裝）選正式網址（以雜湊釘住）', () => {
  for (const h of ['127.0.0.1', 'localhost']) assert.equal(sha(runConfig(h).apiUrl), TEST_HASH, h);
  for (const h of ['ccyu025.github.io', '', 'localhost.evil.com', '127.0.0.1.evil.com', 'evil-localhost']) {
    assert.equal(sha(runConfig(h).apiUrl), PROD_HASH, JSON.stringify(h));
  }
});
test('A-lint：config.js 的 apiUrl 依 hostname 從兩個不同的 /exec 網址選擇', () => {
  const urls = [...read('config.js').matchAll(/var (?:TEST|PROD)_URL = "(https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec)"/g)].map((m) => m[1]);
  assert.equal(new Set(urls).size, 2);
  assert.match(read('config.js'), /location\.hostname/);
  const a = runConfig('127.0.0.1').apiUrl;
  const b = runConfig('localhost').apiUrl;
  const c = runConfig('ccyu025.github.io').apiUrl;
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(urls.includes(a) && urls.includes(c));
  assert.equal(runConfig('').apiUrl, c);
});
test('A-lint：index.html 載入順序 config、logic、core、app；viewport 與 lang 設定', () => {
  const html = read('index.html');
  const order = ['config.js', 'logic.js', 'core.js', 'app.js'].map((f) => html.indexOf('src="' + f + '?v='));
  assert.ok(order.every((i) => i >= 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /name="viewport"/);
  assert.match(html, /<html lang="zh-Hant">/);
});
test('A11 style.css：寬度上限 560px、底部列 76px、安全區、焦點框、無寬度溢位設定', () => {
  const css = read('style.css');
  assert.match(css, /max-width:\s*560px/);
  assert.match(css, /--bar-h:\s*76px/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /position:\s*fixed/);
  assert.match(css, /outline:\s*3px solid var\(--text\)/);
  assert.match(css, /overflow-x:\s*hidden/);
});
test('ADR-0002：藍色 #1F4F8A 只用在選取（變數定義 + 選取狀態）', () => {
  const css = read('style.css');
  const uses = css.split('\n').filter((l) => /var\(--select\)|#1F4F8A/i.test(l) && !/^\s*--select:/.test(l));
  assert.ok(uses.length > 0);
  for (const l of uses) assert.match(l, /aria-(checked|pressed|selected)|\.tog\[/, l);
});
test('A-sw：sw.js 不快取 API（跨來源直接放行）、快取名稱帶版本並清舊版', () => {
  const sw = read('sw.js');
  assert.match(sw, /^var VERSION = '[0-9a-f]{10}';$/m);
  assert.match(sw, /'rmi-shell-' \+ VERSION/);
  assert.match(sw, /url\.origin !== self\.location\.origin\) return/);
  assert.match(sw, /caches\.delete/);
  assert.match(sw, /req\.method !== 'GET'\) return/);
});
test('A-sw：app shell 清單涵蓋 index.html 載入的所有本地檔案', () => {
  const sw = read('sw.js');
  const html = read('index.html');
  const shell = sw.match(/var SHELL = \[([^\]]*)\]/)[1];
  const refs = [...html.matchAll(/\b(?:src|href)="([^"#]+)"/g)].map((m) => m[1]).filter((u) => !/^https?:/.test(u));
  assert.ok(refs.length >= 5);
  for (const r of refs) assert.ok(shell.includes("'" + r + "'"), r + ' 不在 SHELL');
});

test('2.1 介面文字不得出現「更正」（index.html、app.js、core.js）', () => {
  for (const f of ['index.html', 'app.js', 'core.js']) assert.ok(!outsideCorrect(read(f)).includes('更正'), f);
});
test('2.1 index.html 有完成畫面、提醒、新增品名連結與浮動提示的元件', () => {
  const html = read('index.html');
  for (const id of ['recent-box', 'spec-add', 'done-stamp', 'done-summary', 'done-headline', 'toast']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /id="done-stamp"[^>]*tabindex="-1"/);
});
test('2.4 完成畫面沒有「再填一筆」：btn-again、onAgain 與相關文字不存在；提醒說明為新文字', () => {
  const html = read('index.html');
  const app = read('app.js');
  for (const [name, t] of [['index.html', html], ['app.js', app]]) {
    assert.ok(!t.includes('btn-again'), name + ' 含 btn-again');
    assert.ok(!t.includes('再填一筆'), name + ' 含「再填一筆」');
    assert.ok(!t.includes('另一副模具'), name + ' 含「另一副模具」');
    assert.ok(!t.includes('onAgain'), name + ' 含 onAgain');
  }
  assert.ok(!read('style.css').includes('btn-outline'), 'style.css 仍有 btn-outline');
  assert.ok(!html.includes('可直接填寫'), 'index.html 仍含「可直接填寫」');
  assert.match(html, /id="s-existing-note"/);
  assert.match(html, /id="recent-box"/);
});
test('2.4 app.js 送出成功路徑呼叫 Core.afterSuccess(', () => {
  assert.ok(read('app.js').includes('Core.afterSuccess('));
});
test('2.4 #screen-done 內沒有 button、a 元素，app.js 沒有對完成畫面元件綁 click', () => {
  const m = read('index.html').match(/<section id="screen-done"[\s\S]*?<\/section>/);
  assert.ok(m, '找不到 #screen-done');
  assert.ok(!/<button/i.test(m[0]), '#screen-done 含 <button');
  assert.ok(!/<a[\s>]/i.test(m[0]), '#screen-done 含 <a');
  for (const line of read('app.js').split('\n')) {
    if (!line.includes("addEventListener('click'")) continue;
    for (const id of ['done-stamp', 'done-summary', 'done-headline', 'done-small']) {
      assert.ok(!line.includes(id), id + ' 綁了 click：' + line.trim());
    }
  }
});
test('2.1 style.css：完成畫面（無底部列）的浮動提示貼近底部且保留 safe-area', () => {
  assert.match(read('style.css'), /\.toast\.no-bar\s*\{[^}]*bottom:\s*calc\(8px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(read('app.js'), /classList\.toggle\('no-bar'/);
});
test('2.1 style.css：提醒不用藍紅黃；浮動提示 fixed', () => {
  const css = read('style.css');
  const recent = css.match(/\.recent\s*\{[^}]*\}/)[0];
  assert.ok(!/--select|--ng|--offline/.test(recent));
  assert.match(css, /\.toast\s*\{[^}]*position:\s*fixed/);
});

// ---------- 2.2 期 ----------
test('2.2 index.html、app.js 不得出現 target="_blank"、Google 表單網址', () => {
  for (const f of ['index.html', 'app.js']) {
    const t = read(f);
    assert.ok(!/target\s*=\s*["']?_blank/i.test(t), f + ' 含 target=_blank');
    assert.ok(!t.includes('forms.google.com'), f + ' 含 forms.google.com');
    assert.ok(!t.includes('docs.google.com/forms'), f + ' 含 docs.google.com/forms');
    assert.ok(!/\bformUrl\b/.test(t), f + ' 仍使用 formUrl');
  }
});
test('2.2 已移除 2.1 期的回到頁面重抓品名（app.js、core.js、index.html、style.css）', () => {
  for (const f of ['app.js', 'core.js']) {
    const t = read(f);
    for (const w of ['pendingSpecRefresh', 'refreshSpecs', 'diffProducts', 'refreshMessage', 'safeFormUrl']) {
      assert.ok(!t.includes(w), f + ' 含 ' + w);
    }
  }
  assert.ok(!read('app.js').includes("visibilityState === 'visible'"));
  assert.ok(!read('index.html').includes('toast-retry'));
  assert.ok(!read('style.css').includes('toast-retry'));
  assert.ok(!/還沒看到新品名|無法更新清單/.test(read('app.js') + read('core.js')));
});
test('2.2 index.html：常駐新增品名連結是站內 <button>，文字「＋新增品名規格」且無 ↗（2.3 起選單內也有一顆）', () => {
  const html = read('index.html');
  assert.match(html, /<button[^>]*id="spec-add"[^>]*>＋新增品名規格<\/button>/);
  assert.match(html, /<button[^>]*id="pp-add"[^>]*>＋新增品名規格<\/button>/);
  assert.ok(!html.includes('↗'));
  assert.ok(!/<a\b[^>]*id="(spec-add|pp-add)/.test(html));
});
test('2.2 index.html：新增畫面元件都存在', () => {
  const html = read('index.html');
  for (const id of ['screen-spec', 'spec-offline', 'nav-title', 's-product', 's-product-as', 's-existing',
    's-confirm', 's-warn', 's-lower', 's-upper', 's-registrant', 'spec-retry-msg', 'spec-err', 'spec-bar',
    'btn-spec-save', 'spec-discard', 'btn-spec-discard', 'btn-spec-keep']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /需要連線才能新增品名規格/);
  assert.match(html, /回填寫/);
  assert.match(html, /儲存後立即可選。品名儲存前自動轉大寫、全形轉半形。/);
  assert.match(html, /確認更新這個品名的規格/);
  assert.match(html, /變動超過 20%，請再確認數值/);
  assert.match(html, /不確定是否已儲存，請按重試（不會重複新增）/);
  assert.match(html, /放棄修改？/);
  assert.match(html, /id="s-lower"[^>]*inputmode="decimal"/);
  assert.match(html, /id="s-upper"[^>]*inputmode="decimal"/);
  assert.match(html, /id="s-confirm"[^>]*role="checkbox"/);
  assert.match(html, /<button[^>]*id="btn-spec-save"[^>]*>儲存品名規格<\/button>/);
});
test('2.2 app.js：popstate、pushState、旗標流程與不用 confirm()', () => {
  const js = read('app.js');
  assert.match(js, /addEventListener\('popstate'/);
  assert.match(js, /pushState\(\{ screen: 'specAdd' \}/);
  assert.match(js, /Core\.specNavOnPop/);
  assert.match(js, /Core\.specNavLeave/);
  assert.match(js, /history\.back\(\)/);
  assert.ok(!/\b(window\.)?confirm\s*\(/.test(js), '不得使用 confirm()');
  assert.ok(!/\balert\s*\(/.test(js));
});
test('2.2 app.js：儲存成功用程式離開（leaveSpecByCode），不是直接 history.back 或確認列', () => {
  const js = read('app.js');
  const save = js.slice(js.indexOf('async function onSpecSave'), js.indexOf('// ---------- 3.3 期'));
  assert.match(save, /kind === 'ok'[\s\S]*leaveSpecByCode\(\)/);
  assert.ok(!/history\.back/.test(save));
});
test('2.2 style.css：新增畫面的尺寸（按鈕 56、取消寬 120、勾選方框 32、上下限欄 64）與藍色只用於勾選', () => {
  const css = read('style.css');
  assert.match(css, /\.bar-cancel\s*\{[^}]*width:\s*120px[^}]*height:\s*56px/);
  assert.match(css, /\.chk\s*\{[^}]*min-height:\s*56px/);
  assert.match(css, /\.chk-box\s*\{[^}]*width:\s*32px;\s*height:\s*32px/);
  assert.match(css, /\.ctl-spec\s*\{[^}]*height:\s*64px/);
  assert.match(css, /\.spec-add\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.chk\[aria-checked="true"\] \.chk-box\s*\{[^}]*var\(--select\)/);
  assert.match(css, /\.spec-existing|\.recent\s*\{/); // 已存在提示沿用提醒樣式（.recent）
  assert.match(read('index.html'), /class="recent spec-existing"/);
});
test('2.2 介面仍無「更正」（含新增畫面文字）', () => {
  for (const f of ['index.html', 'app.js', 'core.js']) assert.ok(!outsideCorrect(read(f)).includes('更正'), f);
});
test('2.2 sw.js 的 app shell 不含外部網址（新增畫面不需要新檔案）', () => {
  assert.ok(!/https?:\/\//.test(read('sw.js').replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('2.2 app.js：leaveSpecByCode 只在 act.back 為真時 history.back()；放棄後成功不改選', () => {
  const js = read('app.js');
  const leave = js.slice(js.indexOf('function leaveSpecByCode'), js.indexOf('function onPopState'));
  assert.match(leave, /if \(act\.back\) history\.back\(\)/);
  assert.equal((leave.match(/history\.back\(\)/g) || []).length, 1);
  assert.match(js, /Core\.applySpecResult\(S\.init, S\.form\.product, res, payload, onScreen\)/);
  assert.match(js, /var here = S\.spec === sp && S\.screen === 'screen-spec' && !sp\.leavingByCode/);
  assert.match(js, /Core\.specAddCheck\(S\.spec\.draft, specSpecs\(\), S\.ctx\.inspectors, S\.spec\.existingFromServer\)/);
});

// ---------- 2.3 期：品名全螢幕選單 ----------
function tag(html, id) {
  const m = html.match(new RegExp('<(button|input|section|div|h2)\\b[^>]*\\bid="' + id + '"[^>]*>'));
  assert.ok(m, id + ' 不存在');
  return m[0];
}
test('2.3 index.html：#f-product 是 button 且有 aria-haspopup=dialog；舊 combobox 與 #product-list 已移除', () => {
  const html = read('index.html');
  const t = tag(html, 'f-product');
  assert.match(t, /^<button\b/);
  assert.match(t, /type="button"/);
  assert.match(t, /aria-haspopup="dialog"/);
  assert.match(t, /aria-expanded="false"/);
  assert.ok(!html.includes('product-list'));
  assert.ok(!html.includes('role="combobox"'));
  assert.ok(!html.includes('product-none'));
  assert.ok(!html.includes('spec-add-none'));
  assert.ok(!/<label[^>]*for="f-product"/.test(html));
  assert.match(html, /點此選擇品名/);
});
test('2.3 index.html：#screen-product 是 dialog、aria-modal、有標題與關閉鈕', () => {
  const html = read('index.html');
  const t = tag(html, 'screen-product');
  assert.match(t, /role="dialog"/);
  assert.match(t, /aria-modal="true"/);
  assert.match(t, /aria-labelledby="pp-title"/);
  assert.match(t, /\bhidden\b/);
  assert.match(tag(html, 'pp-title'), /tabindex="-1"/);
  const close = tag(html, 'pp-close');
  assert.match(close, /aria-label="關閉"/);
  assert.match(html, /選擇品名/);
  assert.match(tag(html, 'pp-list'), /role="listbox"/);
  assert.match(html, /找不到？/);
  assert.match(html, /id="main-wrap"/);
});
test('2.3 index.html：搜尋框 type=search 且關閉自動修正、大寫、拼字檢查，enterkeyhint 有設', () => {
  const t = tag(read('index.html'), 'pp-q');
  assert.match(t, /type="search"/);
  assert.match(t, /enterkeyhint="search"/);
  assert.match(t, /autocomplete="off"/);
  assert.match(t, /autocorrect="off"/);
  assert.match(t, /autocapitalize="off"/);
  assert.match(t, /spellcheck="false"/);
  assert.match(t, /placeholder="輸入文字縮小範圍"/);
});
test('2.3 app.js：從選單進新增畫面用 replaceState（不 push）；選單開啟才 push productPick', () => {
  const js = read('app.js');
  assert.match(js, /history\.replaceState\(\{ screen: 'specAdd' \}/);
  const add = js.slice(js.indexOf('function onPickAdd'), js.indexOf('function bindPicker'));
  assert.match(add, /enterSpecAdd\(false, kw, true\)/);
  assert.ok(!/pushState/.test(add));
  assert.match(js, /pushState\(\{ screen: Core\.PICK_SCREEN \}/);
  assert.match(js, /if \(replace === true\) replaceSpecState\(\); else pushSpecState\(\)/);
});
test('2.3 app.js：程式關閉選單只在 act.back 為真時 history.back()；popstate 與 Core.pickNav* 串接', () => {
  const js = read('app.js');
  const leave = js.slice(js.indexOf('function leavePickByCode'), js.indexOf('function onPickRow'));
  assert.match(leave, /Core\.pickNavLeave/);
  assert.match(leave, /if \(act\.back\) history\.back\(\)/);
  assert.equal((leave.match(/history\.back\(\)/g) || []).length, 1);
  assert.match(js, /Core\.pickNavOnPop\(\{ open: true/);
  assert.match(js, /Core\.isStaleNavState\(history\.state\)/);
});
test('2.3 app.js：Enter 只 blur 不選；開啟時焦點不放搜尋框；不自動開選單；舊 combobox 函式已移除', () => {
  const js = read('app.js');
  const bind = js.slice(js.indexOf('function bindPicker'));
  assert.match(bind, /ev\.key === 'Enter'[\s\S]*\$\('pp-q'\)\.blur\(\)/);
  const open = js.slice(js.indexOf('function openPicker'), js.indexOf('function closePicker'));
  assert.ok(!/pp-q'\)\.focus/.test(open));
  assert.match(open, /pp-title'\)\.focus/);
  assert.match(open, /\$\('pp-q'\)\.value = ''/);
  const focus = js.slice(js.indexOf('function focusField'), js.indexOf('// 顯示一批錯誤'));
  assert.ok(!/openPicker/.test(focus));
  for (const w of ['openCombo', 'closeCombo', 'moveCombo', 'bindCombo', 'comboIndex', 'product-list']) {
    assert.ok(!js.includes(w), 'app.js 仍含 ' + w);
  }
});
test('2.3 app.js：鎖住 body 捲動並還原；visualViewport resize／scroll；inert', () => {
  const js = read('app.js');
  assert.match(js, /document\.body\.style\.position = 'fixed'/);
  assert.match(js, /window\.scrollTo\(0, p\.scrollY\)/);
  assert.match(js, /visualViewport\.addEventListener\('resize'/);
  assert.match(js, /visualViewport\.addEventListener\('scroll'/);
  assert.match(js, /vv\.offsetTop/);
  assert.match(js, /setAttribute\('inert'/);
});
test('2.3 style.css：選單全螢幕、清單捲動、列高 60、關閉鈕 56、搜尋字級 ≥ 16、命中區', () => {
  const css = read('style.css');
  assert.match(css, /\.pp\s*\{[^}]*position:\s*fixed[^}]*height:\s*100dvh/);
  assert.match(css, /\.pp-list\s*\{[^}]*flex:\s*1[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*contain/);
  assert.match(css, /\.pp-row\s*\{[^}]*min-height:\s*60px/);
  assert.match(css, /\.pp-close\s*\{[^}]*width:\s*56px;\s*height:\s*56px/);
  const q = css.match(/\.pp-q\s*\{[^}]*\}/)[0];
  assert.ok(Number(q.match(/font-size:\s*(\d+)px/)[1]) >= 16);
  assert.match(css, /\.pp-add\s*\{[^}]*min-height:\s*56px/);
  assert.match(css, /\.pp-row\[aria-selected="true"\]\s*\{[^}]*var\(--select\)/);
  assert.match(css, /\.pp-name\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.spec-add\s*\{[^}]*min-height:\s*44px/);
  assert.ok(!css.includes('.combo'));
});
test('2.3 介面仍無「更正」', () => {
  for (const f of ['index.html', 'app.js', 'core.js']) assert.ok(!outsideCorrect(read(f)).includes('更正'), f);
});

test('2.3 style.css：已不在清單（.missing）時按鈕文字可換行、按鈕可長高；app.js 套用該 class', () => {
  const css = read('style.css');
  assert.match(css, /\.pick\.stale\s*\{[^}]*height:\s*auto[^}]*min-height:\s*56px/);
  const m = css.match(/\.pick-text\.missing\s*\{[^}]*\}/)[0];
  assert.match(m, /white-space:\s*normal/);
  assert.match(m, /overflow-wrap:\s*anywhere/);
  assert.ok(!/nowrap|ellipsis/.test(m.replace('text-overflow: clip', '')));
  const js = read('app.js');
  assert.match(js, /classList\.toggle\('missing', info\.missing\)/);
  assert.match(js, /classList\.toggle\('stale', info\.missing\)/);
  assert.match(js, /Core\.reconcileProduct\(S\.form\.product, S\.staleProduct, S\.init\.specs\)/);
});

// ---------- 3.2 期：下模溫度 3 點、厚度最小值／最大值 ----------
test('3.2 index.html：下模溫度 3 點、厚度最小值／最大值的元素與 aria-label 存在', () => {
  const html = read('index.html');
  for (const id of ['f-tempLower1', 'f-tempLower2', 'f-tempLower3', 'f-thicknessMin', 'f-thicknessMax', 'f-tempUpper']) {
    assert.match(html, new RegExp('id="' + id + '"'), id);
  }
  for (const i of [1, 2, 3]) {
    assert.match(html, new RegExp('aria-label="下模溫度 ' + i + ' 減 1"'));
    assert.match(html, new RegExp('aria-label="下模溫度 ' + i + ' 加 1"'));
    assert.match(html, new RegExp('id="f-tempLower' + i + '"[^>]*aria-label="下模溫度 ' + i + '"'));
    assert.match(html, new RegExp('data-target="tempLower' + i + '"[^>]*>', 'g'));
    assert.match(html, new RegExp('data-field="tempLower' + i + '"'));
  }
  assert.match(html, /data-field="thicknessMin"/);
  assert.match(html, /data-field="thicknessMax"/);
  assert.match(html, /3 個點/);
  assert.match(html, /for="f-thicknessMin"[^>]*>最小值</);
  assert.match(html, /for="f-thicknessMax"[^>]*>最大值</);
  for (const id of ['f-thicknessMin', 'f-thicknessMax']) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*inputmode="decimal"'));
  }
});
test('3.2 index.html／app.js：舊的 f-tempLower、f-thickness、data-field 不存在', () => {
  const html = read('index.html');
  assert.ok(!/id="f-tempLower"/.test(html));
  assert.ok(!/id="f-thickness"/.test(html));
  assert.ok(!/data-field="tempLower"/.test(html));
  assert.ok(!/data-field="thickness"/.test(html));
  assert.ok(!/data-target="tempLower"/.test(html));
  const app = read('app.js');
  assert.ok(!/f-tempLower['"](?!\s*\+)/.test(app));
  assert.ok(!/f-thickness['"]/.test(app));
});
test('3.2 app.js 用到的 f- 元素 id 都在 index.html 裡（含動態組出的 f-tempLower1..3）', () => {
  const html = read('index.html');
  const app = read('app.js');
  const ids = new Set([...app.matchAll(/\$\('(f-[A-Za-z0-9-]+)'\)/g)].map((m) => m[1]));
  ['f-tempLower1', 'f-tempLower2', 'f-tempLower3'].forEach((i) => ids.add(i));
  for (const id of ids) assert.match(html, new RegExp('id="' + id + '"'), id);
});
test('3.2 index.html 的 data-field 都在 core 的 FIELD_ORDER（錯誤、尚缺計數、焦點才找得到）', () => {
  const html = read('index.html');
  const core = read('core.js');
  const order = core.match(/var FIELD_ORDER = \[([\s\S]*?)\];/)[1];
  for (const m of html.matchAll(/class="field[^"]*" data-field="([A-Za-z0-9]+)"/g)) {
    assert.match(order, new RegExp("'" + m[1] + "'"), m[1]);
  }
});

// ---------- 3.3 期：選人員登入 ----------
test('3.3 index.html：登入頁、切換、草稿提示、切換面板的元件都存在；填寫頁沒有「檢查人員」下拉', () => {
  const html = read('index.html');
  for (const id of ['screen-login', 'l-inspector', 'l-last', 'l-err', 'btn-login', 'hdr-user', 'hdr-user-name', 'btn-switch',
    'draft-box', 'draft-title', 'btn-draft-clear', 'btn-draft-keep', 'switch-bar', 'switch-msg', 'btn-switch-clear',
    'btn-switch-keep', 'btn-switch-cancel', 'btn-submit-main', 'btn-submit-sub']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.ok(!html.includes('f-inspector'));
  assert.ok(!html.includes('<select id="s-registrant"'));
  assert.match(html, /請選擇檢查人員/);
  assert.match(html, /<select id="l-inspector"/);
  assert.match(html, />進入填寫</);
  assert.match(html, />切換</);
  for (const t of ['清空，重新填', '保留給新人員', '取消，不切換', '接著填']) assert.ok(html.includes(t), t);
});
test('3.3 切換面板：沒有任何按鈕帶 autofocus；app.js 不對三個按鈕呼叫 focus()', () => {
  const html = read('index.html');
  assert.ok(!/autofocus/.test(html));
  const js = read('app.js');
  assert.ok(!/btn-switch-(clear|keep|cancel)'\)\.focus/.test(js));
});
test('3.3 style.css：切換、進入填寫、面板按鈕的觸控區至少 44px；人員名稱至少 20px 粗體', () => {
  const css = read('style.css');
  assert.match(css, /\.hdr-switch\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(css, /\.switch-btn\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(css, /\.btn-primary\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d|\d{3})px/);
  assert.match(css, /\.ctl-login\s*\{[^}]*height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(css, /\.hdr-user-name\s*\{[^}]*font-size:\s*(2\d|[3-9]\d)px;\s*font-weight:\s*700/);
});
test('3.3 app.js：送出前把 inspector 設為登入人員；新增品名規格取登入人員；被退回走 relogin；返回鍵走切換', () => {
  const js = read('app.js');
  assert.match(js, /S\.form\.inspector = S\.session\.inspector;\s*\/\/ 記在登入人員名下/);
  assert.match(js, /Core\.newSpecDraft\(keyword, S\.session\.inspector\)/);
  assert.match(js, /d\.registrant = S\.session\.inspector/);
  assert.match(js, /var rejKind = Core\.classifySubmitRejection\(r\.errors, r\.info\);\s*if \(rejKind === 'relogin'\) \{ reloginAfterRejection\(\); return; \}/);
  assert.match(js, /pushState\(\{ screen: Core\.FORM_SCREEN \}/);
  assert.match(js, /Core\.switchPlan\(S\.form\)/);
  assert.match(js, /Core\.draftOwnership\(owner, S\.session\.inspector\)/);
  assert.match(js, /if \(S\.draftUndecided\) return;/);
  assert.ok(!js.includes("$('f-inspector')"));
  assert.ok(!js.includes("$('s-registrant').value"));
});
test('3.3 app.js：不用 localStorage 記住「已登入」（每次開頁都先出現登入頁）', () => {
  const js = read('app.js');
  assert.match(js, /S\.firstRecent = \{ recent: res\.recent, online: true \};\s*showLogin\(\);/);
  assert.match(js, /applyInit\(cached\.init, true, cached\.savedAt\);\s*S\.firstRecent = \{ recent: null, online: false \};\s*showLogin\(\);/);
  assert.ok(!/showScreen\('screen-form'\);\s*\}\s*else \{\s*var cached/.test(js));
});

test('3.3 L2 修正：完成畫面清 formHist；等待名單期間 inert；沒有登入人員不送；名單空停用進入', () => {
  const js = read('app.js');
  assert.match(js, /function showDone\(payload, queued, atMs\) \{\s*S\.formHist = false;/);
  const re = js.slice(js.indexOf('async function reloginAfterRejection'));
  assert.match(re, /setAttribute\('inert', ''\)[\s\S]*await Core\.fetchInit[\s\S]*finally[\s\S]*removeAttribute\('inert'\)/);
  assert.match(js, /if \(S\.session\.inspector === ''\) \{[^}]*leaveToLogin\(\);\s*return;/);
  assert.match(js, /\$\('btn-login'\)\.disabled = empty;/);
  assert.match(read('index.html'), /id="l-empty"[^>]*>人員名單是空的，請通知管理者</);
});

test('3.7.2 app.js：人員名稱後不再有「（登入人員）」，五處前綴文字仍在', () => {
  const js = read('app.js');
  assert.ok(!js.includes('（登入人員）'));
  assert.match(js, /\$\('s-registrant'\)\.textContent = '登錄人員：' \+ S\.session\.inspector;/);
  assert.match(js, /\$\('md-registrant'\)\.textContent = \(off \? '登錄人員：' : '修改人：'\) \+ S\.session\.inspector;/);
  assert.match(js, /\$\('mgr-panel-sub'\)\.textContent = '修改人：' \+ name;/);
  assert.match(js, /之後可以重新啟用。停用人員：' \+ name;/);
  assert.match(js, /\$\('mcf-who'\)\.textContent = '更正人員：' \+ S\.session\.inspector \+ '。每次更正/);
});
