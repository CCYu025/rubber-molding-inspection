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
  for (const id of ['recent-box', 'spec-add', 'done-stamp', 'done-summary', 'done-headline', 'btn-again', 'toast', 'toast-retry']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /id="spec-add"[^>]*rel="noopener noreferrer"/);
  assert.match(html, /id="spec-add"[^>]*target="_blank"/);
  assert.match(html, /id="done-stamp"[^>]*tabindex="-1"/);
  assert.match(html, /同機台另一副模具，再填一筆/);
});
test('2.1 app.js：常駐連結與「找不到品名」連結都在 click、auxclick 設 pendingSpecRefresh', () => {
  const js = read('app.js');
  assert.equal((js.match(/S\.pendingSpecRefresh = true/g) || []).length, 2);
  assert.equal((js.match(/\['click', 'auxclick'\]\.forEach/g) || []).length, 2);
  const none = js.slice(js.indexOf('function renderNoProduct'), js.indexOf('function chooseProduct'));
  assert.match(none, /auxclick[\s\S]*pendingSpecRefresh = true/);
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
