import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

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
test('A-lint：config.js 的 apiUrl 是 https 的 Web App 網址，另有 requestTimeoutMs', () => {
  const sandbox = { window: {} };
  new Function('window', read('config.js'))(sandbox.window);
  const c = sandbox.window.APP_CONFIG;
  assert.match(c.apiUrl, /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/);
  assert.equal(typeof c.requestTimeoutMs, 'number');
});
test('A-lint：index.html 載入順序 config、logic、core、app；viewport 與 lang 設定', () => {
  const html = read('index.html');
  const order = ['config.js', 'logic.js', 'core.js', 'app.js'].map((f) => html.indexOf('src="' + f + '"'));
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
  for (const f of ['index.html', 'app.js', 'core.js']) assert.ok(!read(f).includes('更正'), f);
});
test('2.1 index.html 有完成畫面、提醒、新增品名連結與浮動提示的元件', () => {
  const html = read('index.html');
  for (const id of ['recent-box', 'spec-add', 'done-stamp', 'done-summary', 'done-headline', 'btn-again', 'toast']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /id="done-stamp"[^>]*tabindex="-1"/);
  assert.match(html, /同機台另一副模具，再填一筆/);
});
test('2.1 style.css：完成畫面（無底部列）的浮動提示貼近底部且保留 safe-area', () => {
  assert.match(read('style.css'), /\.toast\.no-bar\s*\{[^}]*bottom:\s*calc\(8px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(read('app.js'), /classList\.toggle\('no-bar'/);
});
test('2.1 style.css：次要按鈕高 56、外框 1px；提醒不用藍紅黃；浮動提示 fixed', () => {
  const css = read('style.css');
  assert.match(css, /\.btn-outline\s*\{[^}]*height:\s*56px[^}]*1px solid var\(--in-line\)/);
  assert.match(css, /\.btn-outline\s*\{[^}]*margin-top:\s*20px/);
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
test('2.2 index.html：常駐與無結果提示都是站內 <button>，文字「＋新增品名規格」且無 ↗', () => {
  const html = read('index.html');
  assert.match(html, /<button[^>]*id="spec-add"[^>]*>＋新增品名規格<\/button>/);
  assert.match(html, /<button[^>]*id="spec-add-none"[^>]*>＋新增品名規格<\/button>/);
  assert.match(html, /找不到品名？/);
  assert.ok(!html.includes('↗'));
  assert.ok(!/<a\b[^>]*id="spec-add/.test(html));
});
test('2.2 index.html：新增畫面元件都存在', () => {
  const html = read('index.html');
  for (const id of ['screen-spec', 'spec-offline', 'btn-spec-offline-back', 'spec-title', 's-product', 's-product-as', 's-existing',
    's-confirm', 's-warn', 's-lower', 's-upper', 's-registrant', 'spec-retry-msg', 'spec-err', 'spec-bar', 'btn-spec-cancel',
    'btn-spec-save', 'spec-discard', 'btn-spec-discard', 'btn-spec-keep']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /需要連線才能新增品名規格/);
  assert.match(html, /返回填寫/);
  assert.match(html, /儲存後立即可選。品名儲存前自動轉大寫、全形轉半形。/);
  assert.match(html, /確認更新這個品名的規格/);
  assert.match(html, /變動超過 20%，請再確認數值/);
  assert.match(html, /不確定是否已儲存，請按重試（不會重複新增）/);
  assert.match(html, /已有內容，確定放棄？/);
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
  const save = js.slice(js.indexOf('async function onSpecSave'));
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
  for (const f of ['index.html', 'app.js', 'core.js']) assert.ok(!read(f).includes('更正'), f);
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
