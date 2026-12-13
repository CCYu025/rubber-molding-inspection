import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import FillCore from '../web/core.js';
import ViewerCore from '../web/view-core.js';

const { NAV_TABLE } = FillCore;
const { VIEW_NAV_TABLE } = ViewerCore;

const web = new URL('../web/', import.meta.url);
const read = (file) => readFileSync(new URL(file, web), 'utf8');
const css = read('style.css');
const pages = [read('index.html'), read('view.html')];
const scripts = readdirSync(web).filter((file) => file.endsWith('.js')).map(read);
const baseFile = new URL('fixtures/style-base-43.json', import.meta.url);
const viewSelector = /\.view-[\w-]+/;
const color = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b|\b(?:rgba?|hsla?)\s*\(/i;

// 讀取本專案的規則及 @media 等區塊。保留順序與重複宣告，並略過字串和函式內的分隔符號。
function cssRules(source) {
  const rules = [];
  const stack = [];
  let field = '';
  let start = 0;
  let parens = 0;
  const tokens = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};()]/g;
  for (const match of source.matchAll(tokens)) {
    const [token] = match;
    field += source.slice(start, match.index);
    start = match.index + token.length;
    if (token.startsWith('/*')) continue;
    if (token === '(') ++parens;
    if (token === ')') --parens;
    if (parens || !['{', '}', ';'].includes(token)) {
      field += token;
      continue;
    }
    const text = field.trim();
    field = '';
    if (token === '{') {
      stack.push({ selector: text.replace(/\s+/g, ' '), declarations: [] });
      continue;
    }
    const rule = stack.at(-1);
    if (rule && text) {
      const colon = text.indexOf(':');
      assert.notEqual(colon, -1, text);
      rule.declarations.push([text.slice(0, colon).trim(), text.slice(colon + 1).trim()]);
    }
    if (token === '}') {
      stack.pop();
      if (rule.declarations.length) rules.push({ ...rule, group: stack.map(({ selector }) => selector) });
    }
  }
  assert.equal(stack.length, 0, 'CSS 區塊未關閉');
  return rules;
}

function attributes(html) {
  return Array.from(html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<[a-z][\w-]*\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi),
    ([, tail]) => Array.from(tail.matchAll(/([^\s/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g),
      ([, name, double, single, plain]) => [name.toLowerCase(), double ?? single ?? plain]));
}

function checkColors(source, html, js) {
  for (const { selector, declarations } of cssRules(source)) {
    if (selector === ':root') continue;
    for (const [property, value] of declarations) assert.doesNotMatch(value, color, selector + ' ' + property);
  }
  for (const page of html) {
    for (const attrs of attributes(page)) assert.ok(attrs.every(([name]) => name !== 'style'), 'HTML 有 style 屬性');
  }
  const writes = /(?:\.style\b[^\r\n;]*?(?:=(?!=)|\.setProperty\()|\.setAttribute\(\s*['"]style['"]\s*,)\s*/g;
  const expression = /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^;"'`\r\n])+/;
  for (const script of js) for (const match of script.matchAll(writes)) {
    const value = expression.exec(script.slice(match.index + match[0].length));
    if (value) assert.doesNotMatch(value[0], color);
  }
}

function checkViewLayout(source) {
  const layout = /^(?:align-|justify-|place-|grid-|flex-|margin-|padding-|inset-|overflow-)|^(?:display|flex|grid|gap|row-gap|column-gap|order|margin|padding|position|inset|top|right|bottom|left|width|min-width|max-width|white-space|overflow|word-break|table-layout)$/;
  for (const { selector, declarations } of cssRules(source)) {
    if (!viewSelector.test(selector)) continue;
    for (const [property] of declarations) assert.match(property, layout, selector + ' ' + property);
  }
}

function checkNavigation(html, fill, view) {
  const classes = attributes(html).flatMap((attrs) => attrs.filter(([name]) => name === 'class')
    .flatMap(([, value]) => value.split(/\s+/)));
  for (const name of ['nav', 'nav-back']) assert.ok(classes.includes(name), name);
  for (const name of ['hdr', 'view-title', 'view-secondary', 'view-back']) assert.ok(!classes.includes(name), name);

  const fillRows = Object.fromEntries(Object.entries(fill).map(([key, { title, backText, backTo }]) =>
    [key, [title, backText, backTo]]));
  assert.deepEqual(fillRows, {
    'mgr-list': ['品名規格管理', '‹ 回填寫', 'form'],
    'mgr-offline': ['品名規格管理', '‹ 回填寫', 'form'],
    'mgr-detail': ['', '‹ 清單', 'mgr-list'],
    'mgr-correct': ['更正品名', '‹ 返回', 'mgr-detail'],
    'mgr-confirm': ['確認更正', '‹ 返回', 'mgr-correct'],
    'spec-form': ['', '‹ 回填寫', 'form'],
    'spec-mgr': ['', '‹ 清單', 'mgr-list'],
  });
  const sample = { 伺服器時間: '2026-12-13T00:45:00Z' };
  const viewRows = Object.fromEntries(Object.entries(view).map(([key, { title, backText, target }]) =>
    [key, [typeof title === 'function' ? title(sample) : title, backText, target]]));
  assert.deepEqual(viewRows, {
    closed: ['查閱紀錄', '‹ 回選人員', 'index'],
    login: ['查閱紀錄', '‹ 回選人員', 'index'],
    list: ['查閱紀錄', '‹ 回選人員', 'index'],
    detail: ['12/13 08:45', '‹ 清單', 'list'],
  });
}

function pixels(value) {
  const size = value.match(/^(-?(?:\d+(?:\.\d+)?|\.\d+))(px)?(?:\s*!important)?$/i);
  return size && (size[2] || Number(size[1]) === 0) ? Number(size[1]) : undefined;
}

function checkTouchHeight(source) {
  const rules = cssRules(source);
  const vars = variables(rules);
  const minimums = { '.btn': 64, '.btn-sm': 56, '.nav-back': 56, '.ctl': 56, '.mgr-row': 60, '.chk': 44 };
  for (const [selector, minimum] of Object.entries(minimums)) {
    const sizing = rules.filter((rule) => !rule.group.length && rule.selector === selector)
      .flatMap(({ declarations }) => declarations)
      .filter(([name]) => name === 'height' || name === 'min-height');
    assert.ok(sizing.some(([, value]) => pixels(expand(value, vars)) >= minimum), selector + ' 基準高度');
  }
  for (const { selector, declarations } of rules) {
    const subjects = selector.replace(/\[[^\]]*\]/g, '').split(',').map((part) => part.trim().split(/[\s>+~]+/).at(-1));
    if (!subjects.some((part) => /\.(?:btn|btn-sm|nav-back|ctl|mgr-row|chk)(?![\w-])/.test(part) && !part.includes('::'))) continue;
    for (const [property, value] of declarations) {
      if (!/^(?:(?:min|max)-)?(?:height|block-size)$/.test(property)) continue;
      const height = pixels(expand(value, vars));
      assert.ok(height === undefined || height >= 44, selector + ' ' + property + ': ' + value);
    }
  }
}

function checkDialogs(js) {
  for (const script of js) assert.doesNotMatch(script, /(^|[^.\w])(alert|confirm|prompt)\s*\(/);
}

function variables(rules) {
  return new Map(rules.filter(({ selector, group }) => selector === ':root' && group.length === 0)
    .flatMap(({ declarations }) => declarations));
}

function expand(value, vars, seen = []) {
  const match = /var\(\s*(--[\w-]+)\s*/.exec(value);
  if (!match) return value;
  const [prefix, variable] = match;
  const start = match.index + prefix.length;
  let depth = 1;
  let end = start;
  while (end < value.length && depth) {
    if (value[end] === '(') ++depth;
    if (value[end] === ')') --depth;
    ++end;
  }
  assert.equal(depth, 0, value);
  const fallback = value[start] === ',' ? value.slice(start + 1, end - 1).trim() : undefined;
  const replacement = vars.get(variable) ?? fallback;
  assert.ok(replacement !== undefined && !seen.includes(variable), '無法展開 ' + variable);
  return value.slice(0, match.index) + expand(replacement, vars, [...seen, variable]) + expand(value.slice(end), vars, seen);
}

const newSelectors = new Set(['a.btn', '.summary.summary-text td', '.mark', '.mark-ng', '.mark-warn']);
const colorHex = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b/gi;

function snapshot(source, isBase = false) {
  const rules = cssRules(source);
  const vars = variables(rules);
  const entries = [];
  for (const { selector, declarations, group } of rules) {
    if (selector === ':root' || viewSelector.test(selector) || newSelectors.has(selector)) continue;
    const values = declarations.map(([name, value]) => [name,
      expand(value, vars).replace(colorHex, (hex) => {
        const digits = hex.slice(1).toLowerCase();
        return '#' + (digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits);
      })]);
    const record = (name, pairs) => entries.push([
      [...group, name].join(' { '), pairs.map(([property, value]) => property + ': ' + value).join('; '),
    ]);
    if (isBase && selector === '.btn-login') {
      record('.btn-primary', values.filter(([name]) => name !== 'margin-top'));
      record('.login .btn-primary', values.filter(([name]) => name === 'margin-top'));
    } else {
      record(isBase && selector === '.mgr-warn, .mc-warn' ? '.notice-warn' : selector, values);
    }
  }
  return entries;
}

// 基準輸入採 4.3 變更前的 origin/main:web/style.css，測試執行時只讀本機 JSON。
export const snapshotForBase = (source) => snapshot(source, true);

test('4.3 查閱入口是整塊可按的小按鈕，文字置中並去除底線', () => {
  const entry = attributes(pages[0]).map((attrs) => Object.fromEntries(attrs)).find(({ id }) => id === 'view-entry');
  assert.match(pages[0], /<a\b[^>]*\bid="view-entry"/);
  assert.equal(entry.href, 'view.html');
  assert.deepEqual(entry.class.split(/\s+/), ['btn', 'btn-sm', 'view-entry']);
  const rules = cssRules(css);
  const declarations = (selector) => Object.fromEntries(rules.find((rule) => rule.selector === selector).declarations);
  assert.equal(declarations('.btn').width, '100%');
  assert.equal(declarations('.btn-sm')['min-height'], '56px');
  const anchor = declarations('a.btn');
  assert.equal(anchor.display, 'flex');
  assert.equal(anchor['align-items'], 'center');
  assert.equal(anchor['justify-content'], 'center');
  assert.equal(anchor['text-decoration'], 'none');
});

test('4.3 查閱明細的預設字型沿用內文字型，填寫摘要沿用原樣式', () => {
  assert.match(pages[1], /<table class="summary summary-text"/);
  assert.doesNotMatch(pages[0], /summary-text/);
  const rule = cssRules(css).find(({ selector }) => selector === '.summary.summary-text td');
  assert.deepEqual(rule.declarations, [['font-family', 'inherit']]);
});

test('設計語言 §10.1：色碼集中在 :root，HTML 不使用 style 屬性', () => checkColors(css, pages, scripts));
test('設計語言 §10.1 自我測試：抓出 CSS、HTML 和 JS 寫死的樣式', () => {
  checkColors(':root { --tone: #fff } .ok { color: var(--tone) }', ['<meta name="theme-color" content="#fff">'], []);
  assert.throws(() => checkColors('.test {color:#123456}', [], []));
  assert.throws(() => checkColors('@media (max-width: 360px) { .test { color: hsl(0 0% 50%); } }', [], []));
  assert.throws(() => checkColors('', ["<div STYLE = 'display:block'></div>"], []));
  assert.throws(() => checkColors('', [], ["element.style.color = '#fff';"]));
  assert.throws(() => checkColors('', [], ["element.style.cssText = 'width: 10px; color: #fff';"]));
  assert.throws(() => checkColors('', [], ["element.style.setProperty('color', 'rgb(0 0 0)');"]));
});

test('設計語言 §10.2：查閱頁專屬規則只能安排版面及間距', () => checkViewLayout(css));
test('設計語言 §10.2 自我測試：抓出查閱頁專屬的外觀規則', () => {
  checkViewLayout('.view-test .btn { width: auto; margin-top: 8px; }');
  for (const declaration of ['color: var(--text)', 'height: 56px', 'border-color: var(--in-line)']) {
    assert.throws(() => checkViewLayout('.view-test .btn { ' + declaration + ' }'));
  }
});

test('設計語言 §10.3：查閱頁使用共用導覽骨架，兩張導覽表逐項比對', () => {
  checkNavigation(pages[1], NAV_TABLE, VIEW_NAV_TABLE);
});
test('設計語言 §10.3 自我測試：抓出缺少導覽列和被改動的每筆導覽文字', () => {
  assert.throws(() => checkNavigation('<header class="hdr"><button class="nav-back"></button></header>', NAV_TABLE, VIEW_NAV_TABLE));
  for (const [key, entry] of Object.entries(VIEW_NAV_TABLE)) {
    assert.throws(() => checkNavigation(pages[1], NAV_TABLE, { ...VIEW_NAV_TABLE, [key]: { ...entry, title: '錯誤標題' } }));
    assert.throws(() => checkNavigation(pages[1], NAV_TABLE, { ...VIEW_NAV_TABLE, [key]: { ...entry, backText: '返回' } }));
  }
  assert.throws(() => checkNavigation(pages[1], { ...NAV_TABLE, 'mgr-list': { ...NAV_TABLE['mgr-list'], backText: '返回' } }, VIEW_NAV_TABLE));
});

test('設計語言 §10.4：共用觸控元件符合高度基準', () => checkTouchHeight(css));
test('設計語言 §10.4 自我測試：抓出高度變成 40px 的小按鈕及複合選擇器', () => {
  assert.throws(() => checkTouchHeight(css.replace(/(\.btn-sm\s*\{\s*min-height:\s*)56px/, (_, start) => start + '40px')));
  assert.throws(() => checkTouchHeight(css + '@media (max-width: 360px) { .view-wrap .btn.btn-sm { height: 40px; } }'));
});

test('設計語言 §10.5：前端不呼叫瀏覽器對話框', () => checkDialogs(scripts));
test('設計語言 §10.5 自我測試：抓出全域對話框呼叫', () => {
  for (const name of ['alert', 'confirm', 'prompt']) assert.throws(() => checkDialogs(['if (' + name + '("測試")) {}']));
  checkDialogs(['panel.confirm()']);
});

test('設計語言 §10.6：填寫頁宣告展開後與修改前快照相同', () => {
  assert.deepEqual(snapshot(css), JSON.parse(readFileSync(baseFile, 'utf8')));
});
test('設計語言 §10.6 自我測試：色值改一位就能抓出', () => {
  const base = ':root { --theme: #3A3E43 } .btn-login { margin-top: 20px; color: var(--theme, #3A3E43); }';
  const current = ':root { --theme: #3A3E43 } .btn-primary { color: var(--theme); } .login .btn-primary { margin-top: 20px; }';
  assert.deepEqual(snapshot(current), snapshotForBase(base));
  assert.throws(() => assert.deepEqual(snapshot(current.replace('#3A3E43', '#3A3E42')), snapshotForBase(base)));
  assert.throws(() => assert.deepEqual(snapshot(css.replace('#3A3E43', '#3A3E42')), JSON.parse(readFileSync(baseFile, 'utf8'))));
});
