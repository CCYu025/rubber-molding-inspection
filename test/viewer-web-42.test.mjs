import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import Core from '../web/view-core.js';
import Logic from '../web/logic.js';

const read = (file) => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8');
const html = read('view.html');
const NOW = Date.parse('2026-12-11T16:30:00Z');
const PASS = { token: 'sample-viewer-pass', expiresAt: '2026-12-13T00:00:00Z' };
const KEY = 'rmi:viewer-token';
const SAMPLE_RECORD = 'sample-record';
const SAMPLE_PASSWORD = 'sample-form-input';
const FIRST_PAGE = { filter: { dateFrom: '2026-12-06', dateTo: '2026-12-12' }, limit: 30 };
const NETWORK_ERROR = '連不上，請確認網路後再試';
const FORMAT_ERROR = '資料格式不正確，請稍後再試';
const AUTH = { ok: false, code: 'AUTH', error: '通行證無效' };
const META = { count: 4, lastSync: '2026-12-11T16:30:00Z', stale: true, machines: ['H2', 'H3'] };
const row = (overrides = {}) => ({
  ...Object.fromEntries(Logic.RECORD_HEADERS.map((field) => [field, ''])),
  紀錄ID: SAMPLE_RECORD, 伺服器時間: '2026-12-11T16:30:00Z', 機台: 'H2', 檢驗類別: '首模',
  品名: '範例品名', 模號: 'M1', 檢查人員: '測試員甲', 判定: 'NG',
  ...overrides,
});
const page = (rows = [], nextCursor = null, overrides = {}) => ({ ok: true, rows, nextCursor, meta: META, ...overrides });
const letRequestsFinish = () => setImmediate();

function fakeStorage(entries = {}) {
  const data = new Map(Object.entries(entries));
  return {
    data, getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

class Element {
  constructor(tag, properties = {}) {
    this.tag = tag;
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.hidden = false;
    this.value = '';
    this.disabled = false;
    this.text = '';
    Object.assign(this, properties);
  }
  get textContent() { return this.text + this.children.map((el) => el.textContent).join(''); }
  set textContent(text) { this.text = String(text); this.children = []; }
  get selectedOptions() { return this.children.filter((el) => el.value === this.value); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.text = ''; this.children = children; }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  dispatch(type, fields = {}) {
    return this.listeners.get(type)?.({ preventDefault() {}, ...fields });
  }
  click() { if (!this.disabled) return this.dispatch('click'); }
  focus() { this.focused = true; }
  descendants() { return this.children.flatMap((el) => [el, ...el.descendants()]); }
  // 測試突變若使用 HTML 寫入，將標籤視為元素，使安全測試能辨識。
  set innerHTML(text) {
    this.textContent = text.replace(/<[^>]*>/g, '');
    for (const match of text.matchAll(/<([a-z]+)\b[^>]*>/gi)) this.append(new Element(match[1]));
  }
}

function viewHarness({ respond = () => page(), warm = async () => undefined, local = fakeStorage(), session = fakeStorage(),
  viewerUrl = 'https://viewer.test/exec', online = true, initialDetail = false, initialState = null, search = '' } = {}) {
  const elements = new Map();
  for (const match of html.matchAll(/<(\w+)\b([^>]*\bid="view-([^"]+)"[^>]*)>/g)) {
    const [, tag, attributes, id] = match;
    const element = new Element(tag);
    for (const [, name, double, single, plain] of attributes.matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      element.setAttribute(name.toLowerCase(), double ?? single ?? plain ?? '');
    }
    element.hidden = element.getAttribute('hidden') !== null;
    element.disabled = element.getAttribute('disabled') !== null;
    element.className = element.getAttribute('class') || '';
    elements.set(id, element);
  }
  const get = (id) => elements.get(id);
  for (const [, value, selected, label] of html.match(/<select[^>]*id="view-date"[^>]*>[\s\S]*?<\/select>/)[0]
    .matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)) {
    get('date').append(new Element('option', { value, text: label }));
    if (selected) get('date').value = value;
  }
  get('login').reportValidity = () => get('password').value !== '';

  const requests = [];
  const warmups = [];
  const events = new Map();
  const registrations = [];
  const location = new URL('https://viewer.test/app/view.html' + search);
  const entries = [{ state: null, url: 'https://viewer.test/app/index.html?m=H2' }, { state: initialState, url: location.href }];
  if (initialDetail) entries.push({ state: { ...initialState, view: 'detail' }, url: location.href });
  let index = entries.length - 1;
  location.replace = (url) => {
    location.href = new URL(url, location.href).href;
    entries[index] = { state: null, url: location.href };
  };
  const history = {
    get state() { return entries[index].state; },
    pushState(state, unused, url) {
      if (url) location.href = new URL(url, location.href).href;
      entries.splice(++index, Infinity, { state, url: location.href });
    },
    replaceState(state, unused, url) {
      if (url) location.href = new URL(url, location.href).href;
      entries[index] = { state, url: location.href };
    },
    go(delta) {
      index += delta;
      location.href = entries[index].url;
      events.get('popstate')?.({ state: this.state });
    },
    back() { this.go(-1); },
    forward() { this.go(1); },
  };
  let now = NOW;
  let timerId = 0;
  const timers = new Map();
  function advance(ms) {
    const end = now + ms;
    let pending;
    while ((pending = [...timers].filter(([, timer]) => timer.when <= end).sort((a, b) => a[1].when - b[1].when)[0])) {
      const [id, timer] = pending;
      timers.delete(id);
      now = timer.when;
      timer.fn();
    }
    now = end;
  }
  const context = {
    APP_CONFIG: { viewerUrl, requestTimeoutMs: 15000 }, InspectionLogic: Logic,
    localStorage: local, sessionStorage: session, location, history, scrollY: 0, AbortController, URLSearchParams,
    navigator: { onLine: online, serviceWorker: { register: async (url) => { registrations.push(url); } } },
    document: { getElementById: (id) => get(id.slice(5)), createElement: (tag) => new Element(tag) },
    addEventListener: (type, listener) => events.set(type, listener),
    scrollTo: (x, y) => { context.scrollY = y; },
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(++timerId, { fn, when: now + ms }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
    async fetch(url, options) {
      if (options.method !== 'POST') {
        const request = { url, options };
        warmups.push(request);
        return warm(request);
      }
      const request = { url, options, body: JSON.parse(options.body) };
      requests.push(request);
      const result = await respond(request, requests.length);
      return { ok: true, json: async () => result };
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext('delete Object.hasOwn;', context);
  vm.runInContext(read('view-core.js'), context);
  vm.runInContext(read('view.js'), context);
  return {
    get, history, location, entries, advance, requests, warmups, registrations, local, session,
    rowButton: (i = 0) => get('rows').children[i].children[0],
    setOnline(connected) {
      context.navigator.onLine = connected;
      events.get(connected ? 'online' : 'offline')?.();
    },
    get scrollY() { return context.scrollY; },
    scrollTo: (y) => { context.scrollY = y; },
    async login(remember = false) {
      if (remember !== (get('remember').getAttribute('aria-checked') === 'true')) get('remember').click();
      get('password').value = SAMPLE_PASSWORD;
      await get('login').dispatch('submit');
      await letRequestsFinish();
    },
  };
}

const loggedIn = (opts = {}) => viewHarness({ session: fakeStorage({ [KEY]: JSON.stringify(PASS) }), ...opts });
const loginThenList = ({ body }) => body.action === 'login' ? { ok: true, ...PASS, ignored: '範例回應' } : page([row()]);

test('L2.1 四組分別比較，等於界線不標，只有上限也能標', () => {
  for (const [name, min, max] of [['厚度', 1.5, 2], ['防爆膜', 0.2, 0.4]]) {
    const minimum = name + '最小值';
    const maximum = name + '最大值';
    const lower = name + '下限';
    const upper = name + '上限';
    assert.deepEqual(Core.outOfSpec({ [minimum]: min, [lower]: min, [maximum]: max, [upper]: max }), []);
    assert.deepEqual(Core.outOfSpec({ [minimum]: min - 0.01, [lower]: min }), [minimum]);
    assert.deepEqual(Core.outOfSpec({ [maximum]: max + 0.01, [upper]: max }), [maximum]);
    assert.deepEqual(Core.outOfSpec({ [maximum]: max + 0.01, [lower]: '', [upper]: max }), [maximum]);
  }
});

test('L2.1 比較前正規化、四捨五入，空值與無效數字不得被當作 0', () => {
  assert.deepEqual(Core.outOfSpec({ 厚度最小值: '　１．４９９９９９　', 厚度下限: 1.5, 厚度最大值: 2.0004, 厚度上限: 2 }), []);
  assert.deepEqual(Core.outOfSpec({ 厚度最小值: '　１．４９９４　', 厚度下限: 1.5, 厚度最大值: 2.0005, 厚度上限: 2 }), ['厚度最小值', '厚度最大值']);
  assert.deepEqual(Core.outOfSpec({ 厚度最小值: -0.5005, 厚度下限: -0.5, 厚度最大值: 0.5005, 厚度上限: 0.5 }), ['厚度最小值', '厚度最大值']);
  for (const value of ['', ' ', '　', null, undefined, true, NaN, Infinity, 'Infinity', '數字']) {
    assert.deepEqual(Core.outOfSpec({ 厚度最小值: value, 厚度下限: 1, 厚度最大值: 1, 厚度上限: value }), [], String(value));
  }
  assert.deepEqual(Core.outOfSpec({ 厚度最小值: 0, 厚度下限: 1 }), ['厚度最小值']);
});

for (const tz of ['UTC', 'America/Los_Angeles']) {
  test('L1.8／L2.4 子行程時區 ' + tz + '，台灣跨日、跨年與兩端時間', () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', [
      "import assert from 'node:assert/strict';",
      'import Core from ' + JSON.stringify(new URL('../web/view-core.js', import.meta.url).href) + ';',
      'assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, process.env.TZ);',
      "for (const [iso, clock] of [['2026-12-31T16:30:00Z', '00:30'], ['2027-01-01T15:30:00Z', '23:30']]) {",
      '  const ms = Date.parse(iso);',
      "  assert.deepEqual(Core.dateRange('7', ms), { dateFrom: '2026-12-26', dateTo: '2027-01-01' });",
      "  assert.deepEqual(Core.dateRange('1', ms), { dateFrom: '2027-01-01', dateTo: '2027-01-01' });",
      "  assert.deepEqual(Core.dateRange('30', ms), { dateFrom: '2026-12-03', dateTo: '2027-01-01' });",
      "  assert.equal(Core.formatTime(iso), '1/1 ' + clock);",
      '}',
      "assert.deepEqual(Core.dateRange('all'), {});",
      "assert.equal(Core.formatTime('2027-01-01 00:30:00'), '1/1 00:30');",
      "assert.equal(Core.formatTime('2026-12-31T08:30:00-08:00'), '1/1 00:30');",
    ].join('\n')], { encoding: 'utf8', env: { ...process.env, TZ: tz } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

test('W8 篩選內文省略預設欄、trim 搜尋並限制長度', () => {
  const empty = { days: 'all', machine: '', category: '', ngOnly: false, q: '　 ' };
  assert.deepEqual(Core.listRequest(PASS.token, empty, null, NOW), { action: 'list', token: PASS.token, filter: {}, limit: 30 });
  assert.deepEqual(Core.listRequest(PASS.token, { ...empty, days: '7', machine: 'H2', category: '巡檢', ngOnly: true, q: ' ' + '模'.repeat(51) }, 'older', NOW), {
    action: 'list', token: PASS.token, filter: { dateFrom: '2026-12-06', dateTo: '2026-12-12', machine: 'H2', category: '巡檢', ngOnly: true, q: '模'.repeat(50) }, limit: 30, cursor: 'older',
  });
});

test('L2.2／L2.9 登入只存通行證與到期，未記住使用 sessionStorage，登入清另一處舊通行證', async () => {
  for (const remember of [false, true]) {
    const app = viewHarness({ respond: loginThenList });
    assert.equal(app.get('remember').tag, 'button');
    assert.equal(app.get('remember').getAttribute('type'), 'button');
    assert.equal(app.get('remember').getAttribute('role'), 'checkbox');
    assert.equal(app.get('remember').getAttribute('aria-checked'), 'false');
    const target = remember ? app.local : app.session;
    const other = remember ? app.session : app.local;
    other.setItem(KEY, JSON.stringify({ ...PASS, token: 'old-pass' }));
    await app.login(remember);
    assert.deepEqual(app.requests.map(({ body }) => body.action), ['login', 'list']);
    assert.deepEqual(app.requests[0].body, { action: 'login', password: SAMPLE_PASSWORD, remember, list: FIRST_PAGE });
    assert.deepEqual([...target.data], [[KEY, JSON.stringify(PASS)]]);
    assert.deepEqual([...other.data], []);
    assert.equal(app.get('password').value, '');
    assert.equal(app.get('login').hidden, true);
    assert.equal(app.get('list').hidden, false);
    assert.equal(app.get('sync').textContent, '資料更新：12/12 00:30');
    assert.equal(app.get('count').textContent, '共 4 筆');
    assert.equal(app.get('stale').hidden, false);
    app.rowButton().click();
    assert.deepEqual([...target.data], [[KEY, JSON.stringify(PASS)]]);
    assert.deepEqual([...other.data], []);
    app.history.back();
    app.get('password').value = SAMPLE_PASSWORD;
    app.get('logout').click();
    assert.deepEqual([...target.data], []);
    assert.equal(app.get('login').hidden, false);
    assert.equal(app.get('remember').getAttribute('aria-checked'), 'false');
    assert.equal(app.get('password').value, '');
    assert.equal(app.get('rows').children.length, 0);
    assert.equal(app.requests.length, 2);
  }
});

test('4.4 登入直接顯示附帶首頁及中繼資料，並用原有游標與篩選處理續頁及 reset', async () => {
  const app = viewHarness({ respond: ({ body }) => {
    if (body.action === 'login') return { ok: true, ...PASS, list: page([row({ 模號: '首頁' })], 'older') };
    if (body.cursor === 'older') return page([row({ 模號: '續頁' })], 'reset-cursor');
    if (body.cursor === 'reset-cursor') return page([], null, { reset: true });
    return page([row({ 模號: '重整首頁' })]);
  } });
  await app.login();
  assert.deepEqual(app.requests.map(({ body }) => body.action), ['login']);
  assert.deepEqual(app.requests[0].body.list, FIRST_PAGE);
  assert.equal(app.get('rows').children.length, 1);
  assert.match(app.get('rows').textContent, /首頁/);
  assert.equal(app.get('summary').textContent, app.get('date').selectedOptions[0].textContent + '・全部機台');
  assert.equal(app.get('sync').textContent, '資料更新：12/12 00:30');
  assert.equal(app.get('count').textContent, '共 4 筆');
  assert.equal(app.get('stale').hidden, false);
  assert.equal(app.get('list-status').hidden, true);
  assert.equal(app.get('more').hidden, false);
  assert.equal(app.get('more').disabled, false);

  app.get('more').click();
  await letRequestsFinish();
  const first = { action: 'list', token: PASS.token, ...FIRST_PAGE };
  assert.deepEqual(app.requests[1].body, { ...first, cursor: 'older' });
  assert.equal(app.get('rows').children.length, 2);
  assert.match(app.get('rows').textContent, /首頁.*續頁/);
  app.get('more').click();
  await letRequestsFinish();
  assert.deepEqual(app.requests.slice(2).map(({ body }) => body), [{ ...first, cursor: 'reset-cursor' }, first]);
  assert.equal(app.get('rows').children.length, 1);
  assert.match(app.get('rows').textContent, /重整首頁/);
  assert.equal(app.get('refresh').hidden, false);
  assert.equal(app.get('more').hidden, true);
});

test('4.4 F17 登出後留下非預設篩選，再登入時請求與畫面皆回到預設', async () => {
  const app = loggedIn({ respond: ({ body }) =>
    body.action === 'login' ? { ok: true, ...PASS, list: page([row()]) } : page([row()]),
  });
  await letRequestsFinish();
  const machine = app.get('machine');
  const staleOption = machine.children.find(option => option.value === 'H2');
  app.get('logout').click();
  assert.equal(app.get('login').hidden, false);
  machine.append(staleOption);
  machine.value = 'H2';
  app.get('date').value = 'all';
  app.get('category').value = '首模';
  app.get('ng').click();
  app.get('query').value = 'M1';
  assert.equal(app.get('ng').getAttribute('aria-checked'), 'true');

  await app.login();
  assert.deepEqual(app.requests.map(({ body }) => body.action), ['list', 'login']);
  assert.deepEqual(app.requests[1].body.list.filter, FIRST_PAGE.filter);
  assert.equal(app.get('list').hidden, false);
  assert.equal(app.get('date').value, '7');
  assert.equal(machine.value, '');
  assert.equal(app.get('category').value, '');
  assert.equal(app.get('ng').getAttribute('aria-checked'), 'false');
  assert.equal(app.get('query').value, '');
  assert.equal(app.get('summary').textContent, '近 7 天・全部機台');
});

test('4.4 F5 登入回應到達時通行證已過期，回登入畫面且不顯示附帶清單', async () => {
  let finishLogin;
  const app = viewHarness({ respond: () => new Promise((resolve) => { finishLogin = resolve; }) });
  const login = app.login(true);
  const expiresAt = new Date(NOW + 1000).toISOString();
  app.advance(1001);
  finishLogin({ ok: true, ...PASS, expiresAt, list: page([row()], 'older') });
  await login;

  assert.deepEqual(app.requests.map(({ body }) => body.action), ['login']);
  assert.equal(app.get('list').hidden, true);
  assert.equal(app.get('rows').hidden, true);
  assert.equal(app.get('rows').children.length, 0);
  assert.equal(app.get('meta').hidden, true);
  assert.equal(app.get('login').hidden, false);
  assert.equal(app.get('login-error').hidden, false);
  assert.equal(app.get('login-error').textContent, '請重新輸入查閱密碼');
  assert.equal(app.get('login-submit').disabled, false);
  assert.equal(app.local.getItem(KEY), null);
  assert.equal(app.session.getItem(KEY), null);
});

for (const [label, listField] of [
  ['舊後端省略附帶清單', {}],
  ['附帶清單失敗', { list: { ok: false, error: '附帶查詢失敗', rows: [row({ 模號: '不得顯示' })] } }],
  ['附帶清單格式錯誤', { list: page([row({ 模號: '不得顯示' })], 123) }],
]) {
  test('4.4 ' + label + '時以相同條件補抓一次，只顯示補抓結果', async () => {
    let finishList;
    const app = viewHarness({ respond: ({ body }) => {
      if (body.action === 'login') return { ok: true, ...PASS, ...listField };
      return new Promise((resolve) => { finishList = resolve; });
    } });
    await app.login();
    assert.deepEqual(app.requests.map(({ body }) => body.action), ['login', 'list']);
    assert.deepEqual(app.requests[0].body.list, FIRST_PAGE);
    assert.deepEqual(app.requests[1].body, { action: 'list', token: PASS.token, ...FIRST_PAGE });
    assert.equal(app.get('list-status').textContent, '讀取中');
    assert.equal(app.get('rows').children.length, 0);
    finishList(page([row({ 模號: '補抓結果' })]));
    await letRequestsFinish();
    assert.equal(app.get('rows').children.length, 1);
    assert.match(app.get('rows').textContent, /補抓結果/);
    assert.equal(app.get('list-status').hidden, true);
    assert.equal(app.requests.length, 2);
  });
}

test('4.4 登入畫面最多暖機一次，GET 不帶任何憑證或查詢參數且不讀回應', async () => {
  let reads = 0;
  const app = viewHarness({ respond: loginThenList, search: '?m=H2', warm: async () => ({
    get ok() { reads++; return true; },
    json() { reads++; },
    text() { reads++; },
  }) });
  assert.equal(app.get('login').hidden, false);
  assert.equal(app.requests.length, 0);
  assert.equal(app.warmups.length, 1);
  const { url, options } = app.warmups[0];
  assert.equal(url, 'https://viewer.test/exec');
  assert.deepEqual({ ...options }, { method: 'GET', credentials: 'omit', cache: 'no-store', mode: 'no-cors' });
  await app.login(true);
  app.get('logout').click();
  await app.login();
  assert.equal(app.get('list').hidden, false);
  assert.equal(app.warmups.length, 1);
  assert.equal(reads, 0);
});

test('4.4 離線、未開放或有有效通行證直接進清單時均不暖機', async () => {
  const offline = viewHarness({ online: false });
  assert.equal(offline.get('login').hidden, false);
  assert.equal(offline.warmups.length, 0);
  assert.equal(viewHarness({ viewerUrl: '' }).warmups.length, 0);
  for (const store of ['local', 'session']) {
    const app = viewHarness({ [store]: fakeStorage({ [KEY]: JSON.stringify(PASS) }) });
    await letRequestsFinish();
    assert.equal(app.warmups.length, 0);
    assert.equal(app.get('list').hidden, false);
    assert.deepEqual(app.requests.map(({ body }) => body.action), ['list']);
  }
});

test('4.4 暖機未完成或拒絕時，照常登入且不改按鈕與錯誤訊息', async () => {
  let failWarmup;
  const app = viewHarness({
    warm: () => new Promise((resolve, reject) => { failWarmup = reject; }),
    respond: loginThenList,
  });
  assert.equal(app.get('login-submit').disabled, false);
  assert.equal(app.get('login-error').hidden, true);
  await app.login();
  assert.equal(app.get('list').hidden, false);
  failWarmup(new Error('範例暖機錯誤'));
  await letRequestsFinish();
  assert.equal(app.get('login-submit').disabled, false);
  assert.equal(app.get('login-error').hidden, true);
  app.get('logout').click();
  assert.equal(app.warmups.length, 1);
});

test('L2.2 過期或壞通行證不會使用，啟動時會清除', () => {
  const old = JSON.stringify({ ...PASS, expiresAt: new Date(NOW).toISOString() });
  const app = viewHarness({ local: fakeStorage({ [KEY]: '{' }), session: fakeStorage({ [KEY]: old }) });
  assert.equal(app.requests.length, 0);
  assert.equal(app.get('login').hidden, false);
  assert.deepEqual([...app.local.data, ...app.session.data], []);
});

test('L2.2 查閱頁開啟期間到期後，查詢前清除通行證並要求重新登入', async () => {
  const app = loggedIn({ session: fakeStorage({ [KEY]: JSON.stringify({ ...PASS, expiresAt: new Date(NOW + 1000).toISOString() }) }) });
  await letRequestsFinish();
  app.advance(1000);
  app.get('date').value = '1';
  app.get('date').dispatch('change');
  await letRequestsFinish();
  assert.equal(app.requests.length, 1);
  assert.equal(app.get('login').hidden, false);
  assert.equal(app.get('login-error').textContent, '請重新輸入查閱密碼');
  assert.equal(app.session.data.has(KEY), false);
});

test('L2.2／W12 詳細的歷史狀態只有 view，網址無憑證、ID；返回還原列表位置', async () => {
  const app = viewHarness({ respond: loginThenList });
  await app.login();
  assert.equal(app.entries.length, 2);
  assert.equal(app.history.state, null);
  assert.equal(app.location.href, 'https://viewer.test/app/view.html');
  const first = app.rowButton();
  app.scrollTo(245);
  first.click();
  assert.equal(app.get('detail').hidden, false);
  assert.equal(app.scrollY, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(app.history.state)), { view: 'detail' });
  assert.equal(app.location.href, 'https://viewer.test/app/view.html');
  app.get('nav-back').click();
  assert.equal(app.get('list').hidden, false);
  assert.equal(app.rowButton(), first);
  assert.equal(app.scrollY, 245);
  app.history.forward();
  assert.equal(app.get('detail').hidden, false);
  app.history.back();
  app.history.back();
  assert.match(app.location.href, /index\.html\?m=H2$/);
  assert.equal(app.requests.length, 2);
});

test('W12 詳細頁重新載入後回列表，下一次實體返回離開查閱頁', async () => {
  const app = loggedIn({ initialDetail: true });
  await letRequestsFinish();
  assert.equal(app.history.state, null);
  assert.equal(app.get('list').hidden, false);
  app.history.back();
  assert.match(app.location.href, /index\.html/);
});

test('L2.3 AUTH 用相同 URL 和內文重試一次，成功保留通行證', async () => {
  const app = loggedIn({ respond: (_, requestNumber) => requestNumber === 1 ? AUTH : page([row()]) });
  await letRequestsFinish();
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].options.body, app.requests[0].options.body);
  assert.equal(app.requests[1].url, app.requests[0].url);
  assert.equal(app.get('rows').children.length, 1);
  assert.ok(app.session.data.has(KEY));
});

test('L2.3 第二次 AUTH 清兩處通行證，回密碼畫面', async () => {
  const app = loggedIn({
    local: fakeStorage({ [KEY]: JSON.stringify(PASS) }),
    respond: (_, requestNumber) => requestNumber <= 3 ? AUTH : page([row()]),
  });
  await letRequestsFinish();
  assert.equal(app.requests.length, 2);
  assert.equal(app.get('login').hidden, false);
  assert.equal(app.get('login-error').textContent, '請重新輸入查閱密碼');
  assert.deepEqual([...app.local.data, ...app.session.data], []);
});

test('L2.4 換條件重查第一頁，保留條件與分頁直到改動或清除', async () => {
  const app = loggedIn({ respond: ({ body }) => page([row({ 品名: body.cursor ? '較舊紀錄' : '最新紀錄' })], body.cursor ? null : 'older') });
  await letRequestsFinish();
  assert.deepEqual(app.get('machine').children.map((el) => el.textContent), ['全部', 'H2', 'H3']);
  assert.deepEqual(app.get('category').children.map((el) => el.textContent), ['全部', ...Logic.CATEGORIES]);
  assert.equal(app.get('summary').textContent, '近 7 天・全部機台');
  app.get('more').click();
  assert.equal(app.get('more').disabled, true);
  assert.equal(app.get('list-status').textContent, '讀取中');
  app.get('more').click();
  await letRequestsFinish();
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].body.cursor, 'older');
  assert.deepEqual(app.requests[1].body.filter, app.requests[0].body.filter);
  assert.match(app.get('rows').children[0].textContent, /最新紀錄/);
  assert.match(app.get('rows').children[1].textContent, /較舊紀錄/);
  app.rowButton().click();
  app.history.back();
  assert.equal(app.get('rows').children.length, 2);
  app.get('machine').value = 'H2';
  app.get('machine').dispatch('change');
  await letRequestsFinish();
  assert.equal(app.get('rows').children.length, 1);
  assert.equal(app.requests[2].body.cursor, undefined);
  assert.equal(app.requests[2].body.filter.machine, 'H2');
  app.get('ng').click();
  app.get('category').value = '巡檢';
  app.get('category').dispatch('change');
  app.get('date').value = 'all';
  app.get('date').dispatch('change');
  await letRequestsFinish();
  assert.equal(app.requests.at(-1).body.cursor, undefined);
  assert.deepEqual(app.requests.at(-1).body.filter, { machine: 'H2', category: '巡檢', ngOnly: true });
  assert.equal(app.get('summary').textContent, '全部・H2・巡檢・只看 NG');
  app.get('clear').click();
  await letRequestsFinish();
  assert.equal(app.get('summary').textContent, '近 7 天・全部機台');
  assert.deepEqual(app.requests.at(-1).body.filter, app.requests[0].body.filter);
});

test('L2.4 晚到的舊請求不可覆蓋新查詢結果，也不可重試過時的 AUTH', async () => {
  for (const late of [page([row({ 品名: '舊結果' })]), AUTH]) {
    let resolveOld;
    const old = new Promise((resolve) => { resolveOld = resolve; });
    const app = loggedIn({ respond: (_, n) => n === 1 ? old : page([row({ 品名: '新結果' })]) });
    app.get('ng').click();
    await letRequestsFinish();
    resolveOld(late);
    await letRequestsFinish();
    assert.equal(app.requests.length, 2);
    assert.equal(app.get('rows').children.length, 1);
    assert.match(app.get('rows').textContent, /新結果/);
  }
});

test('L2.4 組字不查詢，compositionend 後 400 ms 送出；送出表單立即查詢', async () => {
  const app = loggedIn();
  const query = app.get('query');
  query.dispatch('compositionstart');
  query.value = 'ㄇ';
  query.dispatch('input');
  app.advance(500);
  assert.equal(app.requests.length, 1);
  query.dispatch('compositionend');
  query.dispatch('input', { isComposing: true });
  query.value = ' 模具 ';
  app.advance(399);
  assert.equal(app.requests.length, 1);
  app.advance(1);
  assert.equal(app.requests[1].body.filter.q, '模具');
  query.value = 'ㄐ';
  query.dispatch('input', { isComposing: true });
  app.advance(500);
  assert.equal(app.requests.length, 2);
  query.value = '  品名 ';
  query.dispatch('input');
  app.get('filters').dispatch('submit');
  app.advance(500);
  assert.equal(app.requests.length, 3);
  assert.equal(app.requests[2].body.filter.q, '品名');
  await letRequestsFinish();
});

test('L2 複驗：compositionstart 取消已排程查詢，組字時其他篩選沿用完成的搜尋值', async () => {
  const app = loggedIn();
  const query = app.get('query');
  query.value = '舊品名';
  app.get('filters').dispatch('submit');
  await letRequestsFinish();
  query.value = '新';
  query.dispatch('input');
  app.advance(200);
  query.dispatch('compositionstart');
  query.value = '新ㄨ';
  query.dispatch('input', { isComposing: true });
  app.advance(600);
  assert.equal(app.requests.length, 2, '組字前排程的 timer 已取消');

  app.get('ng').click();
  assert.equal(app.requests[2].body.filter.q, '舊品名', '組字半成品不會送出');

  query.value = '新品名';
  query.dispatch('compositionend');
  app.advance(399);
  assert.equal(app.requests.length, 3);
  app.advance(1);
  assert.equal(app.requests[3].body.filter.q, '新品名');
  await letRequestsFinish();
});

test('L2 複驗：blur 後即使沒收到 compositionend，後續輸入仍會查詢', async () => {
  const app = loggedIn();
  const query = app.get('query');
  query.dispatch('compositionstart');
  query.value = '半成品';
  query.dispatch('input', { isComposing: true });
  query.dispatch('blur');
  app.advance(500);
  assert.equal(app.requests.length, 1);
  query.value = '完成品名';
  query.dispatch('input');
  app.advance(400);
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].body.filter.q, '完成品名');
  await letRequestsFinish();
});

test('L2 複驗：組字狀態卡住時，搜尋表單仍立即送出目前的輸入值', async () => {
  const app = loggedIn();
  const query = app.get('query');
  query.dispatch('compositionstart');
  query.value = ' 手動查詢 ';
  query.dispatch('input', { isComposing: true });
  app.get('filters').dispatch('submit');
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].body.filter.q, '手動查詢');
  app.advance(400);
  assert.equal(app.requests.length, 2);
  await letRequestsFinish();
});

test('L2.5 reset 清空已載入記錄、重查首頁並顯示已重新整理', async () => {
  const app = loggedIn({ respond: (_, n) => {
    if (n === 1) return page([row({ 模號: '原本首頁' })], 'older');
    if (n === 2) return page([row({ 模號: '重設回應' })], 'newer', { reset: true });
    return page([row({ 模號: '重載首頁' })]);
  } });
  await letRequestsFinish();
  app.get('more').click();
  await letRequestsFinish();
  assert.deepEqual(app.requests.map(({ body }) => body.cursor), [undefined, 'older', undefined]);
  assert.equal(app.get('rows').children.length, 1);
  assert.match(app.get('rows').textContent, /重載首頁/);
  assert.equal(app.get('refresh').hidden, false);
  assert.equal(app.get('refresh').className, 'toast no-bar');
  assert.equal(app.get('more').hidden, true);
  app.advance(3999);
  assert.equal(app.get('refresh').hidden, false);
  app.advance(1);
  assert.equal(app.get('refresh').hidden, true);
});

test('L2.5 空頁有游標繼續找，空頁無游標才顯示沒有符合條件，末頁隱藏更多', async () => {
  const app = loggedIn({ respond: (_, n) => n === 1 ? page([], 'scan-boundary') : page() });
  await letRequestsFinish();
  assert.equal(app.get('list-status').textContent, '這段期間沒找到，繼續往前找');
  assert.equal(app.get('more').textContent, '繼續找');
  assert.equal(app.get('more').hidden, false);
  app.get('more').click();
  await letRequestsFinish();
  assert.equal(app.requests[1].body.cursor, 'scan-boundary');
  assert.equal(app.get('list-status').textContent, '沒有符合條件的紀錄');
  assert.equal(app.get('more').hidden, true);
});

test('L2 複驗：末頁沒有新紀錄但先前有命中，保留列表且不顯示沒有符合條件', async () => {
  const app = loggedIn({ respond: (_, n) => n === 1 ? page([row()], 'older') : page() });
  await letRequestsFinish();
  const firstCard = app.get('rows').children[0];
  app.get('more').click();
  await letRequestsFinish();
  assert.deepEqual(app.get('rows').children, [firstCard]);
  assert.equal(app.get('list-status').hidden, true);
  assert.equal(app.get('more').hidden, true);
});

test('L2 複驗：列表成功回應缺欄或型別錯誤時，結束讀取並可重試', async () => {
  const badPages = [
    ['缺 meta', { meta: undefined }],
    ['meta 型別錯誤', { meta: [] }],
    ['缺 machines', { meta: { ...META, machines: undefined } }],
    ['machines 型別錯誤', { meta: { ...META, machines: 'H2' } }],
    ['機台代碼型別錯誤', { meta: { ...META, machines: [5] } }],
    ['筆數型別錯誤', { meta: { ...META, count: '4' } }],
    ['延遲標記型別錯誤', { meta: { ...META, stale: 1 } }],
    ['同步時間型別錯誤', { meta: { ...META, lastSync: 0 } }],
    ['缺 rows', { rows: undefined }],
    ['rows 型別錯誤', { rows: 'rows' }],
    ['紀錄型別錯誤', { rows: [42] }],
    ['游標型別錯誤', { nextCursor: 42 }],
  ];
  for (const [label, bad] of badPages) {
    const app = loggedIn({ respond: (_, n) => n === 1 ? page([], null, bad) : page([row()]) });
    assert.equal(app.get('list-status').textContent, '讀取中', label);
    await letRequestsFinish();
    assert.equal(app.get('list-status').textContent, FORMAT_ERROR, label);
    assert.equal(app.get('rows').children.length, 0, label);
    assert.equal(app.get('list-retry').hidden, false, label);
    assert.equal(app.get('more').disabled, false, label);
    await app.get('list-retry').click();
    assert.equal(app.requests[1].options.body, app.requests[0].options.body, label);
    assert.equal(app.get('rows').children.length, 1, label);
    assert.equal(app.get('list-status').hidden, true, label);
    assert.equal(app.get('list-retry').hidden, true, label);
  }
});

test('L2 複驗：更多頁面的渲染失敗時保留舊卡片，還原按鈕並重試原游標', async () => {
  const app = loggedIn({ respond: (_, n) => {
    if (n === 1) return page([row()], 'older');
    if (n === 2) return page([row({ 模號: '同頁第一筆' }), row({ 品名: { toString: null } })]);
    return page([row({ 模號: '同頁第一筆' })]);
  } });
  await letRequestsFinish();
  const first = app.get('rows').children[0];
  await app.get('more').click();
  await letRequestsFinish();
  assert.equal(app.get('list-status').textContent, FORMAT_ERROR);
  assert.equal(app.get('rows').children.length, 1);
  assert.equal(app.get('rows').children[0], first);
  assert.equal(app.get('more').disabled, false);
  assert.equal(app.get('more').hidden, false);
  assert.equal(app.get('list-retry').hidden, false);
  await app.get('list-retry').click();
  assert.equal(app.requests[2].options.body, app.requests[1].options.body);
  assert.equal(app.requests[2].body.cursor, 'older');
  assert.equal(app.get('rows').children.length, 2);
  assert.equal(app.get('list-status').hidden, true);
});

test('L2.6 模號、品名、異常內容與改善處置措施以純文字呈現', async () => {
  const samples = Object.fromEntries(['模號', '品名', '異常內容', '改善處置措施'].map((field, n) => [field, '<img src=x onerror=alert(' + n + ')>']));
  const app = loggedIn({ respond: () => page([row(samples)]) });
  await letRequestsFinish();
  const cards = app.get('rows');
  for (const field of ['模號', '品名']) assert.ok(cards.textContent.includes(samples[field]), field);
  assert.ok(cards.descendants().every((el) => el.tag !== 'img'));
  app.rowButton().click();
  for (const [field, text] of Object.entries(samples)) {
    const line = app.get('detail-rows').children.find((el) => el.children[0].textContent === field);
    assert.equal(line.children[1].textContent, text);
  }
  assert.ok(app.get('detail-rows').descendants().every((el) => el.tag !== 'img'));
});

test('W11／L2.11 完整資料直接顯示、依欄序、舊防爆膜組略過、壞時間原樣顯示', async () => {
  const app = loggedIn({ respond: () => page([row({ 伺服器時間: '原始日期文字', 規格時間戳記: '無法解析', 用戶端時間: '2026-12-11 23:30:00', 厚度最大值: 2.4, 厚度上限: 2 })]) });
  await letRequestsFinish();
  const card = app.rowButton();
  assert.match(card.textContent, /原始日期文字/);
  assert.ok(card.descendants().some((el) => el.className?.includes('mark-ng')));
  assert.match(card.textContent, /超出規格/);
  card.click();
  const lines = app.get('detail-rows').children;
  const footer = ['紀錄ID', '用戶端時間'];
  const headers = Logic.RECORD_HEADERS.filter((key) => !footer.includes(key) && !key.startsWith('防爆膜'));
  assert.deepEqual(lines.map((line) => line.children[0].textContent), headers);
  assert.equal(lines[0].children[1].textContent, '原始日期文字');
  assert.equal(lines.find((line) => line.children[0].textContent === '規格時間戳記').children[1].textContent, '無法解析');
  assert.equal(lines.find((line) => line.children[0].textContent === '上模溫度').children[1].textContent, '—');
  assert.match(lines.find((line) => line.children[0].textContent === '厚度最大值').children[1].textContent, /超出規格/);
  assert.deepEqual(app.get('detail-footer').children.map((line) => line.textContent), ['紀錄ID：' + SAMPLE_RECORD, '用戶端時間：12/11 23:30']);
  assert.equal(app.requests.length, 1);
});

test('W11 缺欄才取 detail，防爆膜有一欄即顯示整組並標示超出數值', async () => {
  const complete = row({ 防爆膜最大值: '0.5', 防爆膜上限: '0.4' });
  const partial = { ...complete };
  delete partial['外觀檢查'];
  const app = loggedIn({ respond: ({ body }) => body.action === 'detail' ? { ok: true, row: complete } : page([partial]) });
  await letRequestsFinish();
  app.rowButton().click();
  assert.equal(app.get('detail-status').textContent, '讀取中');
  await letRequestsFinish();
  assert.deepEqual(app.requests[1].body, { action: 'detail', token: PASS.token, recordId: SAMPLE_RECORD });
  const membranes = app.get('detail-rows').children.filter((line) => line.children[0].textContent.startsWith('防爆膜'));
  assert.equal(membranes.length, 4);
  assert.equal(membranes[0].children[1].textContent, '—');
  assert.match(membranes[1].children[1].textContent, /超出規格/);
});

test('L2 複驗：空時間欄與 lastSync:null 都顯示破折號', async () => {
  const missingTimes = row({ 伺服器時間: '', 規格時間戳記: null, 用戶端時間: ' ' });
  const app = loggedIn({ respond: () => page([missingTimes], null, { meta: { ...META, lastSync: null } }) });
  await letRequestsFinish();
  assert.equal(app.get('sync').textContent, '資料更新：—');
  const card = app.rowButton();
  assert.match(card.children[0].children[0].textContent, /^—/);
  card.click();
  for (const field of ['伺服器時間', '規格時間戳記']) {
    const line = app.get('detail-rows').children.find((item) => item.children[0].textContent === field);
    assert.equal(line.children[1].textContent, '—', field);
  }
  assert.equal(app.get('detail-footer').children[1].textContent, '用戶端時間：—');
});

test('L2 複驗：詳細成功回應缺欄、型別錯誤或渲染失敗時可重試', async () => {
  const partial = row();
  delete partial['外觀檢查'];
  const badRows = [undefined, 'row', [], partial, row({ 異常內容: { toString: null } })];
  for (const badRow of badRows) {
    const app = loggedIn({ respond: (_, n) => {
      if (n === 1) return page([partial]);
      return { ok: true, row: n === 2 ? badRow : row() };
    } });
    await letRequestsFinish();
    app.rowButton().click();
    assert.equal(app.get('detail-status').textContent, '讀取中');
    await letRequestsFinish();
    assert.equal(app.get('detail-status').textContent, FORMAT_ERROR);
    assert.equal(app.get('detail-retry').hidden, false);
    assert.equal(app.get('nav-back').disabled, false);
    assert.equal(app.get('detail-content').hidden, true);
    await app.get('detail-retry').click();
    assert.equal(app.requests[2].options.body, app.requests[1].options.body);
    assert.equal(app.get('detail-status').hidden, true);
    assert.equal(app.get('detail-content').hidden, false);
  }
});

test('L2 複驗：詳細直接渲染失敗後，重試改向後端取回紀錄', async () => {
  const invalid = row({ 異常內容: { toString: null } });
  const app = loggedIn({ respond: ({ body }) => body.action === 'list' ? page([invalid]) : { ok: true, row: row() } });
  await letRequestsFinish();
  app.rowButton().click();
  assert.equal(app.requests.length, 1);
  assert.equal(app.get('detail-status').textContent, FORMAT_ERROR);
  assert.equal(app.get('detail-retry').hidden, false);
  await app.get('detail-retry').click();
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].body.recordId, SAMPLE_RECORD);
  assert.equal(app.get('detail-content').hidden, false);
});

function runFillLogin(cfg, hasEntry = true, machine = null) {
  const app = read('app.js');
  const show = app.slice(app.indexOf('  function showLogin()'), app.indexOf('  function showLoginError'));
  const bind = app.slice(app.indexOf('  function bindLogin()'), app.indexOf('  function onLogin()'));
  const fields = new Map();
  const session = fakeStorage();
  let screen;
  const $ = (id) => {
    if (id === 'view-entry' && !hasEntry) return null;
    if (!fields.has(id)) {
      fields.set(id, new Element(id === 'view-entry' ? 'a' : 'div', { closest: () => ({ classList: { remove() {} } }) }));
    }
    return fields.get(id);
  };
  vm.runInNewContext(show + bind + '\nbindLogin(); showLogin();', {
    $, cfg, Core: { loadInspectorRecord: () => ({ name: '' }) }, store: {},
    Date: class extends Date { static now() { return NOW; } },
    S: { machine, session: { inspector: '' }, init: { inspectors: [] } }, renderLoginOptions() {},
    window: { sessionStorage: session }, onLogin() {}, bindDraftBox() {},
    showScreen: (id) => { screen = id; },
  });
  return { entry: $('view-entry'), screen, session };
}

test('L2.7 設定為空則填寫頁入口隱藏，直接開查閱頁顯示尚未開放', () => {
  const config = (hostname) => {
    const window = {};
    vm.runInNewContext(read('config.js'), { window, location: { hostname } });
    return window.APP_CONFIG;
  };
  assert.match(read('index.html'), /id="btn-login">進入填寫<\/button>\s*<a [^>]*id="view-entry" href="view.html" hidden>查閱紀錄<\/a>/);
  for (const host of ['localhost', '127.0.0.1', 'site.test']) {
    const cfg = config(host);
    if (host === 'site.test') cfg.viewerUrl = '';
    else assert.match(cfg.viewerUrl, /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/);
    assert.equal(runFillLogin(cfg).entry.hidden, host === 'site.test');
  }
  const closed = viewHarness({ viewerUrl: '' });
  assert.equal(closed.get('closed').hidden, false);
  assert.equal(closed.get('login').hidden, true);
  assert.equal(closed.requests.length, 0);
});

test('L2 複驗：舊填寫頁沒有查閱連結時仍可顯示登入畫面', () => {
  const cfg = { viewerUrl: 'https://viewer.test/exec' };
  assert.doesNotThrow(() => assert.equal(runFillLogin(cfg, false).screen, 'screen-login'));
});

test('4.3 填寫頁入口傳遞機台；查閱登入、明細與重整保留來源，連點只退一層', async () => {
  const cfg = { viewerUrl: 'https://viewer.test/exec' };
  assert.equal(runFillLogin(cfg).entry.href, 'view.html');
  const fill = runFillLogin(cfg, true, 'H2');
  assert.equal(fill.entry.href, 'view.html?m=H2');
  fill.entry.dispatch('click', { ctrlKey: true });
  assert.equal(fill.session.getItem('viewFromIndex'), null);
  fill.entry.click();
  assert.equal(fill.session.getItem('viewFromIndex'), String(NOW));
  const app = viewHarness({ session: fill.session, respond: loginThenList, search: '?m=H2' });
  assert.equal(fill.session.getItem('viewFromIndex'), null);
  assert.deepEqual({ ...app.history.state }, { fromIndex: true });
  await app.login();
  assert.deepEqual({ ...app.history.state }, { fromIndex: true });
  app.scrollTo(240);
  app.rowButton().click();
  assert.deepEqual({ ...app.history.state }, { view: 'detail', fromIndex: true });
  assert.equal(app.location.search, '?m=H2');
  app.get('nav-back').click();
  app.advance(599);
  app.get('nav-back').click();
  assert.equal(app.location.pathname, '/app/view.html');
  assert.equal(app.scrollY, 240);
  app.history.forward();
  app.history.back();
  assert.equal(app.scrollY, 240);
  assert.ok(app.rowButton().focused);
  app.advance(1);
  app.get('nav-back').click();
  assert.equal(app.location.pathname + app.location.search, '/app/index.html?m=H2');
  const refreshed = loggedIn({ search: '?m=H2', initialState: { fromIndex: true }, initialDetail: true });
  await letRequestsFinish();
  assert.deepEqual({ ...refreshed.history.state }, { fromIndex: true });
  const length = refreshed.entries.length;
  refreshed.get('nav-back').click();
  assert.equal(refreshed.location.pathname + refreshed.location.search, '/app/index.html?m=H2');
  assert.equal(refreshed.entries.length, length);
});

test('4.3 來源記號只接受最近 60 秒的毫秒時間戳，讀取後一律清除', () => {
  for (const [mark, accepted] of [
    [String(NOW - 60_000), true], [String(NOW - 60_001), false], [String(NOW + 1), false],
    [String(NOW) + '.5', false], [' ' + NOW, false], ['不是時間戳', false], ['1', false], ['', false],
  ]) {
    const session = fakeStorage({ viewFromIndex: mark });
    const app = viewHarness({ session, search: '?m=61' });
    assert.equal(session.getItem('viewFromIndex'), null, mark);
    assert.equal(app.history.state?.fromIndex === true, accepted, mark);
    app.get('nav-back').click();
    assert.equal(app.location.search, accepted ? '?m=H2' : '?m=61', mark);
  }
});

test('4.3 轉存來源記號保留歷史上原有的欄位與明細旗標', () => {
  const existing = { navigation: { tab: 'records' }, position: 2 };
  for (const initialDetail of [false, true]) {
    const session = fakeStorage({ viewFromIndex: String(NOW) });
    const app = viewHarness({ session, initialState: existing, initialDetail });
    const expected = { ...existing, fromIndex: true };
    if (initialDetail) expected.view = 'detail';
    assert.deepEqual({ ...app.entries.at(-1).state }, expected);
    assert.equal(session.getItem('viewFromIndex'), null);
  }
});

test('4.3 直接開查閱網址以 replace 返回，機台先正規化與驗證', async () => {
  for (const [search, expected, mode] of [
    ['?m=61', '?m=61', 'closed'], ['?m=%EF%BC%96%EF%BC%91', '?m=61', 'list'],
    ['', '', 'login'], ['?m=%3Cscript%3E', '', 'login'], ['?m=../x', '', 'login']
  ]) {
    const app = mode === 'list' ? loggedIn({ search }) : viewHarness({ search, viewerUrl: mode === 'closed' ? '' : undefined });
    await letRequestsFinish();
    assert.equal(app.get(mode).hidden, false);
    assert.equal(app.get('nav-title').textContent, '查閱紀錄');
    assert.equal(app.get('nav-back').textContent, '‹ 回選人員');
    app.get('nav-back').click();
    assert.equal(app.location.pathname + app.location.search, '/app/index.html' + expected);
    assert.equal(app.entries.length, 2);
    assert.equal(app.entries[1].url, app.location.href);
  }
});

test('4.3 只在登入請求期間鎖定返回鈕，清單與明細讀取中仍可返回', async () => {
  let finishLogin;
  let finishList;
  const app = viewHarness({ respond: ({ body }) => new Promise((resolve) => {
    if (body.action === 'login') finishLogin = resolve;
    else finishList = resolve;
  }) });
  const login = app.login();
  assert.equal(app.get('nav-back').disabled, true);
  app.get('nav-back').dispatch('click');
  assert.equal(app.location.pathname, '/app/view.html');
  finishLogin({ ok: true, ...PASS });
  await login;
  assert.equal(app.get('nav-back').disabled, false);
  assert.equal(app.get('list-status').className, 'mgr-status view-feedback');
  const partial = row();
  delete partial['外觀檢查'];
  finishList(page([partial]));
  await letRequestsFinish();
  app.rowButton().click();
  assert.equal(app.get('detail-status').textContent, '讀取中');
  assert.equal(app.get('nav-back').disabled, false);
  app.get('nav-back').click();
  assert.equal(app.get('list').hidden, false);
  finishList({ ok: true, row: row() });
  await letRequestsFinish();
  assert.equal(app.get('list').hidden, false);
});

test('4.4 F16 登入等待期間，popstate 不切換畫面或改動瀏覽器歷史', async () => {
  let finishLogin;
  const app = loggedIn({ respond: ({ body }) => {
    if (body.action === 'login') return new Promise((resolve) => { finishLogin = resolve; });
    return page([row()]);
  } });
  await letRequestsFinish();
  app.rowButton().click();
  assert.equal(app.get('detail').hidden, false);
  const detailState = app.history.state;
  app.history.back();
  app.get('logout').click();

  const login = app.login();
  assert.equal(app.get('login-submit').disabled, true);
  const entries = JSON.stringify(app.entries);
  app.history.forward();
  assert.equal(app.history.state, detailState);
  assert.equal(JSON.stringify(app.entries), entries);
  assert.equal(app.location.pathname, '/app/view.html');
  assert.equal(app.get('login').hidden, false);
  assert.equal(app.get('list').hidden, true);
  assert.equal(app.get('detail').hidden, true);

  finishLogin({ ok: false, error: '測試登入失敗' });
  await login;
});

test('4.3 清單與明細用共用樣式，詳情導覽列取該筆日期時間', async () => {
  const app = loggedIn({ respond: () => page([row({ 厚度最大值: 2.4, 厚度上限: 2, 防爆膜最小值: 0.2 })]) });
  await letRequestsFinish();
  assert.equal(app.get('rows').tag, 'ul');
  assert.match(app.get('rows').className, /\bmgr-list\b/);
  assert.equal(app.get('rows').children[0].tag, 'li');
  const card = app.rowButton();
  assert.equal(card.className, 'mgr-row');
  const [headline] = card.children[0].children;
  assert.equal(headline.tag, 'strong');
  assert.equal(headline.className, '');
  assert.match(headline.textContent, /12\/12 00:30.*機台 H2.*模號 M1/);
  assert.deepEqual(headline.descendants().filter((item) => item.className === 'mono').map((item) => item.textContent),
    ['12/12 00:30', 'H2', 'M1']);
  assert.ok(headline.children.slice(1).every((item) => item.className === ''));
  assert.equal(card.children[1].textContent, '›');
  assert.ok(card.descendants().some((item) => item.className === 'mark mark-warn'));
  card.click();
  assert.equal(app.get('nav-title').textContent, '12/12 00:30');
  assert.equal(app.get('nav-title').className, 'nav-title mono');
  assert.equal(app.get('nav-back').textContent, '‹ 清單');
  const lines = app.get('detail-rows').children;
  assert.ok(lines.every((line) => line.tag === 'tr' && line.children[0].tag === 'th' && line.children[1].tag === 'td'));
  assert.equal(lines.find((line) => line.children[0].textContent === '判定').children[1].className, 'ng');
  assert.ok(lines.some((line) => line.children[1].children.some((item) => item.className === 'mark mark-warn')));
  const textFields = ['品名', '檢查人員', '檢驗類別', '外觀檢查', '判定', '異常內容', '改善處置措施'];
  for (const [label, value] of lines.map((line) => line.children)) {
    assert.equal(label.className, '', label.textContent);
    const mono = value.children.filter((item) => item.className === 'mono');
    assert.equal(mono.length, textFields.includes(label.textContent) ? 0 : 1, label.textContent);
  }
  for (const item of app.get('detail-footer').children) {
    assert.equal(item.className, 'hint');
    assert.equal(item.children[0].className, 'mono');
  }
});

test('4.3 兩個勾選項可聚焦，原生按鈕的空白鍵與 Enter 各切換一次', async () => {
  const login = viewHarness();
  const list = loggedIn();
  await letRequestsFinish();
  for (const checkbox of [login.get('remember'), list.get('ng')]) {
    assert.equal(checkbox.tag, 'button');
    assert.equal(checkbox.getAttribute('type'), 'button');
    assert.equal(checkbox.getAttribute('role'), 'checkbox');
    assert.equal(checkbox.getAttribute('disabled'), null);
    assert.equal(checkbox.disabled, false);
    assert.ok(Number(checkbox.getAttribute('tabindex')) >= 0);
    checkbox.focus();
    assert.equal(checkbox.getAttribute('aria-checked'), 'false');
    for (const [key, checked] of [[' ', 'true'], ['Enter', 'false']]) {
      // 模擬原生按鈕預設行為，Enter 在 keydown、空白鍵在 keyup 產生 click。
      let prevented = false;
      const event = { key, preventDefault() { prevented = true; } };
      checkbox.dispatch('keydown', event);
      if (key === 'Enter' && !prevented) checkbox.click();
      checkbox.dispatch('keyup', event);
      if (key === ' ' && !prevented) checkbox.click();
      assert.equal(checkbox.getAttribute('aria-checked'), checked, key);
    }
  }
  assert.deepEqual(list.requests.map(({ body }) => body.filter.ngOnly), [undefined, true, undefined]);
  await letRequestsFinish();
});

test('4.3 節流以外的連線狀態用離線列，登入和查詢的錯誤保留原文', async () => {
  const app = viewHarness({ online: false, respond: async ({ body }) => {
    if (body.action === 'login') return { ok: true, ...PASS };
    throw new Error('offline');
  } });
  assert.equal(app.get('offline').hidden, false);
  app.setOnline(true);
  assert.equal(app.get('offline').hidden, true);
  app.setOnline(false);
  assert.equal(app.get('offline').hidden, false);
  assert.equal(app.get('login-error').className, 'form-err');
  await app.login();
  assert.equal(app.get('list-status').className, 'form-err view-feedback');
  assert.equal(app.get('list-status').textContent, NETWORK_ERROR);
});

test('L2.8 節流秒數無條件進位，倒數內按鈕停用並拒絕表單送出', async () => {
  assert.deepEqual([1, 59, 60, 61, 121].map(Core.retryMinutes), [1, 1, 1, 2, 3]);
  const app = viewHarness({ respond: () => ({ ok: false, retryAfterSec: 61, error: '後端節流' }) });
  await app.login();
  assert.equal(app.get('login-error').textContent, '嘗試太多次，請 2 分鐘後再試');
  assert.equal(app.get('login-submit').disabled, true);
  await app.login();
  assert.equal(app.requests.length, 1);
  app.advance(1000);
  assert.equal(app.get('login-error').textContent, '嘗試太多次，請 1 分鐘後再試');
  assert.equal(app.get('login-submit').disabled, true);
  app.advance(59999);
  assert.equal(app.get('login-submit').disabled, true);
  app.advance(1);
  assert.equal(app.get('login-submit').disabled, false);
});

test('L2 複驗：登入遭拒且後端沒有錯誤文字時顯示預設訊息', async () => {
  for (const response of [{ ok: false }, { ok: false, error: '' }]) {
    const app = viewHarness({ respond: () => response });
    await app.login();
    assert.equal(app.get('login-error').textContent, '登入失敗，請再試一次');
    assert.equal(app.get('login-error').hidden, false);
    assert.equal(app.get('login-submit').disabled, false);
  }
});

test('W4／W14 密碼管理欄、CSP、referrer 與同源版本化資源', () => {
  assert.match(html, /name="username" value="查閱" autocomplete="username" hidden/);
  assert.match(html, /type="password" autocomplete="current-password"/);
  assert.match(html, /<input[^>]*id="view-query"[^>]*maxlength="50"/);
  const policy = "default-src 'self'; connect-src https://script.google.com https://script.googleusercontent.com; object-src 'none'; base-uri 'none'; form-action 'none'";
  assert.ok(html.includes('http-equiv="Content-Security-Policy" content="' + policy + '"'));
  for (const file of ['spec.md', 'briefs/phase-4.2.md']) {
    const doc = readFileSync(new URL('../docs/' + file, import.meta.url), 'utf8');
    assert.ok(doc.includes(policy), file);
  }
  assert.match(html, /name="referrer" content="no-referrer"/);
  assert.doesNotMatch(html, /\s(?:style|on[a-z]+)=|<style\b|<script(?![^>]*\bsrc=)[^>]*>/i);
});

test('W15 登入與列表使用 text/plain POST，網路失敗時顯示重試，後端錯誤原樣顯示', async () => {
  const app = viewHarness({ online: false, respond: ({ body }, n) => {
    if (n === 1 || n === 4) throw new Error('offline');
    if (n === 2) return { ok: false, error: '查閱密碼不正確' };
    return loginThenList({ body });
  } });
  assert.equal(app.get('login-error').textContent, NETWORK_ERROR);
  await app.login();
  assert.equal(app.get('login-retry').hidden, false);
  assert.equal(app.get('login-error').textContent, NETWORK_ERROR);
  await app.get('login-retry').click();
  assert.equal(app.get('login-error').textContent, '查閱密碼不正確');
  assert.equal(app.get('login-retry').hidden, true);
  await app.login();
  assert.equal(app.get('list-status').textContent, NETWORK_ERROR);
  assert.equal(app.get('list-retry').hidden, false);
  await app.get('list-retry').click();
  await letRequestsFinish();
  assert.equal(app.get('list-retry').hidden, true);
  assert.equal(app.get('rows').children.length, 1);
  assert.deepEqual(app.registrations, ['sw.js']);
  for (const request of app.requests) {
    assert.equal(request.url, 'https://viewer.test/exec');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['Content-Type'], 'text/plain');
    assert.equal(request.options.cache, 'no-store');
    assert.equal(request.options.credentials, 'omit');
  }
});

test('W15 逾時會中止請求，顯示重試且只重送原本的查詢', async () => {
  const app = loggedIn({ respond: ({ options }, n) => {
    if (n > 1) return page();
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('timeout'))));
  } });
  app.advance(14999);
  assert.equal(app.requests[0].options.signal.aborted, false);
  app.advance(1);
  await letRequestsFinish();
  assert.equal(app.requests[0].options.signal.aborted, true);
  assert.equal(app.get('list-status').textContent, NETWORK_ERROR);
  app.get('list-retry').click();
  await letRequestsFinish();
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].options.body, app.requests[0].options.body);
});
