import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHmac, pbkdf2Sync, randomBytes, randomInt, randomUUID } from 'node:crypto';
import vm from 'node:vm';
import inspection from '../shared/logic.js';
import Core from '../web/view-core.js';
import { buildViewerLogicGs } from '../scripts/build-gas.mjs';
import { FakeSheet, FakeSpreadsheet, createFakeGlobals } from './fakes/google.mjs';

const readGas = (name) => readFileSync(new URL('../viewer-gas/' + name, import.meta.url), 'utf8');
const code = readGas('Viewer.gs');
const logic = readGas('ViewerLogic.gs');
const headers = inspection.RECORD_HEADERS;
const markerValue = 'RUBBER_INSPECTION_COPY_V1';
const start = Date.parse('2026-12-11T03:00:00Z');
const hour = 3600000;
const minute = 60000;
const freshPassword = () => randomBytes(16).toString('hex') + '字';
const idOf = (n) => String(n);

const identifier = /[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*/u;
const number = /(?:0x[\da-f_]+|0b[01_]+|0o[0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d[\d_]*)?)n?/i;
const gasToken = new RegExp([
  /\s+|\/\*[^]*?\*\/|\/\/[^\r\n\u2028\u2029]*/,
  /'(?:\\[^]|[^'\\])*'|"(?:\\[^]|[^"\\])*"/,
  /\|\|=|&&=|\?\?=|=>/,
  number, identifier, /./,
].map(re => re.source).join('|'), 'isuy');
const regexLiteral = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[a-z]*/y;
const templatePart = /(?:\\[^]|[^`\\$]|\$(?!\{))*(?:`|\$\{)/y;
const beforeRegex = new Set(['=', '(', '[', '{', ',', ':', ';', '!', '&', '|', '?', '~', '=>',
  'return', 'throw', 'case', 'typeof', 'void', 'yield']);

function gasTokenStreams(source) {
  const streams = [];
  let index = 0;
  function readCode(interpolation = false) {
    const tokens = [];
    streams.push(tokens);
    let braces = 0;
    while (index < source.length) {
      if (interpolation && source[index] === '}' && braces === 0) {
        index++;
        return;
      }
      if (source[index] === '`') {
        tokens.push({ value: '<常值>', index: index++ });
        // 樣板文字略過，每個插值內仍有須掃描的程式碼。
        while (index < source.length) {
          templatePart.lastIndex = index;
          const part = templatePart.exec(source)?.[0];
          if (!part) { index = source.length; break; }
          index += part.length;
          if (part.endsWith('`')) break;
          readCode(true);
        }
        continue;
      }
      gasToken.lastIndex = regexLiteral.lastIndex = index;
      const previous = tokens.at(-1)?.value;
      const regex = source[index] === '/' && !['/', '*'].includes(source[index + 1]) &&
        (!previous || beforeRegex.has(previous)) && regexLiteral.exec(source);
      const value = regex ? regex[0] : gasToken.exec(source)[0];
      const ignored = /^\s|^\/[/\*]/.test(value);
      if (!ignored) {
        const literal = regex || /^['"]/.test(value);
        tokens.push({ value: literal ? '<常值>' : value, index });
        if (value === '{') braces++;
        if (value === '}') braces--;
      }
      index += value.length;
    }
  }
  readCode();
  return streams;
}

function afterGroup(tokens, start) {
  const open = tokens[start].value;
  const close = { '(': ')', '[': ']', '{': '}' }[open];
  let depth = 1;
  for (let i = start + 1; i < tokens.length; i++) {
    if (tokens[i].value === open) depth++;
    if (tokens[i].value === close && --depth === 0) return i + 1;
  }
  return tokens.length;
}

function unsupportedClassMember(tokens, start) {
  let i = start + 1;
  const value = (offset = 0) => tokens[i + offset]?.value;
  if (value() && value() !== 'extends' && /^[$_\p{ID_Start}]/u.test(value())) i++;
  if (value() === 'extends') {
    i++;
    while (value() && value() !== '{') {
      i = value() === '(' || value() === '[' ? afterGroup(tokens, i) : i + 1;
    }
  }
  if (value() !== '{') return null;
  i++;
  while (value() && value() !== '}') {
    if (value() === ';') {
      i++;
      continue;
    }
    const member = tokens[i];
    if (value() === 'static' && value(1) === '{') return [member, '類別靜態區塊'];
    const endOfName = ['(', ';', '}', '='];
    if (value() === 'static' && !endOfName.includes(value(1))) i++;
    if (['get', 'set', 'async'].includes(value()) && !endOfName.includes(value(1))) i++;
    if (value() === '*') i++;
    i = value() === '[' ? afterGroup(tokens, i) : i + 1;
    if (value() !== '(') return [member, '類別欄位宣告'];
    i = afterGroup(tokens, i);
    if (value() !== '{') return null;
    i = afterGroup(tokens, i);
  }
  return null;
}

function unsupportedGasSyntax(source) {
  const findings = [];
  for (const tokens of gasTokenStreams(source)) {
    for (const [i, token] of tokens.entries()) {
      const { value } = token;
      if (['||=', '&&=', '??='].includes(value)) findings.push([token, '邏輯指派 ' + value]);
      if (/^(?:\d|\.\d)/.test(value) && value.includes('_')) findings.push([token, '數字分隔符']);
      if (value === '#') findings.push([token, '類別私有欄位']);
      if (value === 'class' && tokens[i - 1]?.value !== '.') {
        const member = unsupportedClassMember(tokens, i);
        if (member) findings.push(member);
      }
    }
  }
  return findings.map(([token, rule]) => {
    const line = source.slice(0, token.index).split(/\r\n?|\n/).length;
    return line + ' ' + rule;
  });
}

test('Apps Script 語法掃描辨識禁用語法，略過字串、註解與一般方法', () => {
  for (const op of ['||=', '&&=', '??=']) assert.deepEqual(unsupportedGasSyntax('x ' + op + ' y;'), ['1 邏輯指派 ' + op]);
  for (const literal of ['1_000', '0xAB_CD', '0b10_11', '0o1_2', '.1_2', '1e1_2']) {
    assert.deepEqual(unsupportedGasSyntax('const x = ' + literal + ';'), ['1 數字分隔符']);
  }
  assert.ok(unsupportedGasSyntax('class Example { #name; }').includes('1 類別私有欄位'));
  assert.deepEqual(unsupportedGasSyntax('/* 1/2 */x ||= y;'), ['1 邏輯指派 ||=']);
  assert.deepEqual(unsupportedGasSyntax('const text = `1_000 ${{ value: `${x ??= y}` }.value}`;'), ['1 邏輯指派 ??=']);
  assert.deepEqual(unsupportedGasSyntax('class Example { static /* 註解 */ {} }'), ['1 類別靜態區塊']);
  for (const member of ['static value = 0;', 'static value', 'static [key] = 0;', 'static "name" = 0;', 'value = 0;']) {
    assert.deepEqual(unsupportedGasSyntax('class Example extends mixin({}) {\n' + member + '\n}'), ['2 類別欄位宣告']);
  }
  const valid = [
    '// x ||= 1_000; class Example { static x; }',
    '/* x &&= y; #name; */',
    'const a1_000 = "// x ??= 1_000; #name";',
    "const b = 'class Example { static {} }';",
    'const c = `class Example { static x = 1_000; }`;',
    "const re = /^'[#]name|1_000$/; const d = a1_000 / 2;",
    'class Example { static value() {} static get size() { return 1; } [key]() {} async *items() {} }',
    'const obj = { static: 3, class() {} };',
  ].join('\n');
  assert.deepEqual(unsupportedGasSyntax(valid), []);
});

test('gas/*.gs、viewer-gas/*.gs、shared/*.js 通過 Apps Script 語法掃描', () => {
  const findings = [];
  for (const [folder, extension] of [['gas', '.gs'], ['viewer-gas', '.gs'], ['shared', '.js']]) {
    const dir = new URL('../' + folder + '/', import.meta.url);
    const files = readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith(extension));
    assert.ok(files.length, folder + ' 沒有可掃描的 ' + extension + ' 檔');
    for (const { name } of files) {
      const source = readFileSync(new URL(name, dir), 'utf8');
      findings.push(...unsupportedGasSyntax(source).map(hit => folder + '/' + name + ':' + hit));
    }
  }
  assert.deepEqual(findings, []);
});

function record(n, {
  time = new Date(start), client = '2026-12-11 11:00:00', machine = 'G1',
  inspector = '測試甲', category = '巡檢', mold = 'AB-1', product = '測試品名', judgment = 'OK',
} = {}) {
  return [idOf(n), time, machine, inspector, category, mold, product,
    150, '', '', '', 1.5, 1.8, 1, 2, new Date(start - hour), '', judgment, '', '', client];
}

function makeEnv(options = {}) {
  let now = start;
  class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const records = new FakeSheet('檢查紀錄', options.rows ?? [headers, record(1), record(2)]);
  const machines = new FakeSheet('機台清單', [['機台號碼', '區域'], ['G1', '甲'], [61, ''], ['ｇ１', '乙'], ['?', '']]);
  const marker = new FakeSheet('_副本標記', [
    [options.marker ?? markerValue], ['最後同步時間', new Date(start - 2 * hour)],
    ['筆數', options.count ?? 2], ['簽章', randomUUID()], ['最後檢查時間', new Date(start - 5 * minute)],
  ]);
  const other = new FakeSheet('工作表', [['與查閱無關']]);
  const active = options.withoutContainer ? undefined : new FakeSpreadsheet([records, machines, marker, other]);
  const props = {};
  const prompts = [];
  const confirmations = [];
  const fake = createFakeGlobals({ active, props, prompts, confirmations, now: () => now });
  const ctx = vm.createContext({ ...fake.globals, Date: TestDate });
  vm.runInContext(logic, ctx, { filename: 'ViewerLogic.gs' });
  vm.runInContext(code, ctx, { filename: 'Viewer.gs' });
  if (!options.realHash) ctx.VIEWER_HASH_ITERATIONS = 8;
  const post = (body, options = {}) => {
    const { mime = 'text/plain; charset=UTF-8', query, queryString } = options;
    const contents = typeof body === 'string' ? body : JSON.stringify(body);
    fake.log.guard.enforce = true;
    try {
      const reply = ctx.doPost({ postData: { type: mime, contents }, parameter: query, queryString });
      assert.equal(reply.getMimeType(), 'JSON');
      assert.deepEqual(fake.log.guard.violations, []);
      return JSON.parse(reply.getContent());
    } finally {
      fake.log.guard.enforce = false;
    }
  };
  const setPassword = (first, second = first, consent = 'NO') => {
    prompts.push({ button: 'OK', text: first }, { button: 'OK', text: second });
    confirmations.push(consent);
    ctx.setViewerPassword();
    confirmations.length = 0;
  };
  const generatePassword = (consent) => {
    confirmations.push(consent);
    ctx.generateViewerPassword();
    confirmations.length = 0;
  };
  const login = (password, remember = false) => post({ action: 'login', password, remember });
  const password = freshPassword();
  if (options.setup) setPassword(password);
  const credentials = () => JSON.parse(props['viewer.credentials'] ?? 'null');
  return {
    ...fake, ctx, active, records, machines, marker, other, props, prompts, post, setPassword, generatePassword, login,
    password, credentials, advance: (ms) => { now += ms; }, now: () => now,
    settings: () => active.getSheetByName('查閱設定'),
  };
}

function list(env, token, options) {
  return env.post({ action: 'list', token, ...options });
}

const ids = (response) => response.rows.map(row => row['紀錄ID']);
const authError = { ok: false, error: '請重新輸入查閱密碼', code: 'AUTH' };
const queryError = { ok: false, error: '查詢條件不正確' };
const badPassword = { ok: false, error: '密碼不對，請再試一次' };
const limitError = { ok: false, error: '嘗試太多次，請 1 分鐘後再試', retryAfterSec: 600 };
const { filter, limit } = Core.listRequest(undefined, { days: '7', q: '' }, null, start);
const firstPage = { filter, limit };

function recordReads(env) {
  return env.log.guard.events.filter(event => event.sheet === '檢查紀錄');
}

function signedPayload(payload, key) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', Buffer.from(key, 'base64url')).update(encoded).digest('base64url');
  return encoded + '.' + signature;
}

test('查閱 Apps Script manifest 鎖定兩項權限、時區與 Web App 部署方式（L2-13）', () => {
  const manifest = JSON.parse(readGas('appsscript.json'));
  assert.deepEqual(manifest.oauthScopes.sort(), [
    'https://www.googleapis.com/auth/script.container.ui',
    'https://www.googleapis.com/auth/spreadsheets.currentonly',
  ]);
  assert.equal(manifest.timeZone, 'Asia/Taipei');
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.deepEqual(manifest.webapp, { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
});

test('查閱產物同步及紀錄欄名與正式端一致', () => {
  assert.equal(logic.replace(/\r\n/g, '\n'), buildViewerLogicGs());
  assert.deepEqual(Array.from(makeEnv().ctx.ViewerLogic.HEADERS), headers);
});

test('doGet 僅回固定訊息｜網址憑證無效且 POST 只接受純文字 JSON（L2-7、8）', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  env.log.guard.events.length = 0;
  const reply = env.ctx.doGet({ parameter: { action: 'meta', token } });
  assert.deepEqual(JSON.parse(reply.getContent()), { ok: false, error: '請用查閱網頁開啟' });
  assert.deepEqual(env.log.guard.events, []);
  assert.equal(env.post({ action: 'login' }, { query: { password: env.password } }).ok, false);
  assert.equal(env.post({ action: 'meta' }, { query: { token } }).ok, false);
  assert.equal(env.post({ action: 'login' }, { queryString: 'password=' + encodeURIComponent(env.password) }).ok, false);
  assert.equal(env.post({ action: 'meta' }, { queryString: 'token=' + token }).ok, false);
  assert.equal(env.post({ action: 'meta', token }, { mime: 'application/json' }).ok, false);
  assert.equal(env.post({ action: 'meta', token, password: env.password }, { query: { token } }).ok, false);
  assert.equal(env.post('{').ok, false);
  assert.equal(env.post(null).ok, false);
  assert.equal(env.post([]).ok, false);
  assert.equal(env.post({ action: 'meta', token }).ok, true);
});

test('標記缺失或錯誤時全部 API 與選單拒絕，無法取得綁定副本時也拒絕（L2-10）', () => {
  const cases = [
    makeEnv({ marker: '錯誤標記' }),
    makeEnv({ withoutContainer: true }),
    makeEnv({ setup: true }),
  ];
  cases[2].active.sheets = cases[2].active.sheets.filter(sheet => sheet !== cases[2].marker);
  for (const env of cases) {
    env.log.guard.events.length = 0;
    env.log.prompts.length = 0;
    for (const action of ['login', 'meta', 'list', 'detail']) {
      assert.deepEqual(env.post({ action, password: env.password }), { ok: false, error: '這個專案必須綁在紀錄副本' });
    }
    for (const fn of ['onOpen', 'setViewerPassword', 'generateViewerPassword', 'logoutViewerDevices', 'updateViewerStatus']) {
      env.ctx[fn]();
    }
    assert.equal(env.log.menus.length, 0);
    assert.equal(env.log.prompts.length, 0);
    assert.deepEqual(env.log.guard.events.filter(event => event.write || event.op === 'getProperty'), []);
  }
});

test('服務例外只回中文固定訊息且不記錄或回傳密碼、通行證', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  env.log.messages.length = 0;
  env.globals.SpreadsheetApp.getActiveSpreadsheet = () => { throw new Error(token + env.password); };
  assert.deepEqual(env.post({ action: 'meta', token }), { ok: false, error: '系統忙碌，請稍後再試' });
  assert.deepEqual(env.log.errors, []);
  assert.deepEqual(env.log.messages, []);
});

test('4.4 舊前端省略 list 時，登入只回通行證與到期且不讀清單', () => {
  const env = makeEnv({ setup: true });
  const result = env.login(env.password);
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result).sort(), ['expiresAt', 'ok', 'token']);
  assert.deepEqual(recordReads(env), []);
  assert.equal(list(env, result.token, firstPage).ok, true);
});

test('4.4 登入的 list 結構不合法時忽略整個欄位', () => {
  const env = makeEnv({ setup: true });
  const expected = env.login(env.password);
  for (const list of [null, [], true, 'first', {}, { filter: [], limit }, { filter: null, limit },
    { filter, limit: '30' }, { filter, limit: 0 }, { filter, limit: 101 },
    { ...firstPage, cursor: null }, { ...firstPage, cursor: 'older' }, { ...firstPage, token: expected.token }]) {
    assert.deepEqual(env.post({ action: 'login', password: env.password, list }), expected);
  }
  assert.deepEqual(recordReads(env), []);
});

test('4.4 M9 登入附帶的 limit 為 1.5 時忽略整個 list', () => {
  const env = makeEnv({ setup: true });
  const result = env.post({ action: 'login', password: env.password, list: { ...firstPage, limit: 1.5 } });
  assert.deepEqual(result, env.login(env.password));
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result, 'list'), false);
  assert.deepEqual(recordReads(env), []);
});

test('4.4 清單回查詢錯誤或讀取拋例外時，登入照常發通行證', () => {
  const env = makeEnv({ setup: true });
  const expected = env.login(env.password);
  const bundled = (list) => env.post({ action: 'login', password: env.password, list });
  const invalid = { filter: { dateFrom: '2026-02-30' }, limit };
  assert.deepEqual(bundled(invalid), { ...expected, list: queryError });
  assert.deepEqual(recordReads(env), []);
  env.records.rows[0] = ['錯誤欄名'];
  assert.deepEqual(bundled(firstPage), { ...expected, list: { ok: false, error: '系統忙碌，請稍後再試' } });
  assert.ok(recordReads(env).length > 0);
  env.records.rows[0] = headers;
  assert.equal(list(env, expected.token, firstPage).ok, true);
});

test('4.4 M5 附帶清單失敗時只回 ok:false 與 error', () => {
  const env = makeEnv({ setup: true });
  env.ctx.viewerList_ = () => ({ ...queryError, code: 'SAMPLE', rows: [] });
  const result = env.post({ action: 'login', password: env.password, list: firstPage });
  assert.equal(result.ok, true);
  assert.deepEqual(result.list, queryError);
});

test('4.4 密碼錯誤、節流、尚未設定密碼或鎖忙碌時，帶 list 仍維持原回應且不讀紀錄', () => {
  const env = makeEnv();
  const bundled = (password) => env.post({ action: 'login', password, list: firstPage });
  assert.deepEqual(bundled(env.password), { ok: false, error: '管理者尚未設定查閱密碼' });
  env.setPassword(env.password);
  env.state.lockFails = true;
  assert.deepEqual(bundled(env.password), { ...limitError, retryAfterSec: 1 });
  env.state.lockFails = false;
  const wrong = freshPassword();
  for (let i = 0; i < 10; i++) assert.deepEqual(bundled(wrong), badPassword);
  assert.deepEqual(bundled(env.password), limitError);
  assert.deepEqual(recordReads(env), []);
});

test('4.4 附帶首頁解鎖後才讀取，等同預設查詢，支援續頁和游標重設', () => {
  const old = record(34, { time: new Date('2026-12-04T15:59:59Z') });
  const env = makeEnv({ setup: true, rows: [headers, ...Array.from({ length: 33 }, (_, i) => record(i + 1)), old] });
  env.log.guard.events.length = 0;
  const result = env.post({ action: 'login', password: env.password, remember: true, list: firstPage });
  assert.equal(result.ok, true);
  assert.equal(Date.parse(result.expiresAt) - start, 7 * 24 * hour);
  const reads = recordReads(env);
  assert.ok(reads.length > 0);
  assert.ok(reads.every(event => !event.locked));
  const release = env.log.guard.events.findIndex(event => event.op === 'releaseLock');
  assert.ok(release >= 0 && release < env.log.guard.events.indexOf(reads[0]));
  assert.deepEqual(result.list, list(env, result.token, firstPage));
  assert.deepEqual(ids(result.list), Array.from({ length: 30 }, (_, i) => idOf(33 - i)));
  const next = { ...firstPage, cursor: result.list.nextCursor };
  assert.deepEqual(ids(list(env, result.token, next)), ['3', '2', '1']);
  env.records.rows[4] = record(35);
  const reset = list(env, result.token, next);
  assert.equal(reset.reset, true);
  assert.equal(ids(reset).at(-1), idOf(35));
});

test('4.4 M13 有超過 5 筆符合時，limit 5 附帶 5 筆及續頁游標', () => {
  const rows = [headers, ...Array.from({ length: 7 }, (_, i) => record(i + 1))];
  const env = makeEnv({ setup: true, rows });
  const result = env.post({ action: 'login', password: env.password, list: { ...firstPage, limit: 5 } });
  assert.equal(result.ok, true);
  assert.equal(result.list.ok, true);
  assert.deepEqual(ids(result.list), ['7', '6', '5', '4', '3']);
  assert.equal(typeof result.list.nextCursor, 'string');
  assert.ok(result.list.nextCursor.length > 0);
});

test('4.4 發證後、讀清單前換密碼，登入成功但附帶清單略過且舊證失效', () => {
  const env = makeEnv({ setup: true });
  const signing = env.ctx.viewerSigning_;
  const changedPassword = freshPassword();
  env.ctx.viewerSigning_ = () => {
    env.ctx.viewerSigning_ = signing;
    env.setPassword(changedPassword);
    return signing();
  };
  const result = env.post({ action: 'login', password: env.password, list: firstPage });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result).sort(), ['expiresAt', 'ok', 'token']);
  assert.deepEqual(recordReads(env), []);
  assert.deepEqual(list(env, result.token, firstPage), authError);
  assert.equal(env.post({ action: 'login', password: changedPassword, list: firstPage }).list.ok, true);
});

test('4.4 通行證驗證發生例外時仍發通行證並省略附帶清單', () => {
  const env = makeEnv({ setup: true });
  const expected = env.login(env.password);
  env.ctx.viewerSigning_ = () => { throw new Error('讀取查閱簽章失敗'); };
  assert.deepEqual(env.post({ action: 'login', password: env.password, list: firstPage }), expected);
  assert.deepEqual(recordReads(env), []);
});

test('4.4 計時只記動作與各段毫秒，清單失敗也不記憑證或紀錄', () => {
  const env = makeEnv({ setup: true, rows: [headers, record('sample-record-id')] });
  const hash = env.ctx.viewerHash_;
  env.ctx.viewerHash_ = (...args) => {
    env.advance(240);
    return hash(...args);
  };
  const lastRow = env.records.getLastRow.bind(env.records);
  env.records.getLastRow = () => {
    env.advance(350);
    return lastRow();
  };
  const result = env.post({ action: 'login', password: env.password, list: firstPage });
  assert.equal(result.list.ok, true);
  assert.equal(list(env, result.token, firstPage).ok, true);
  env.records.getLastRow = () => {
    env.advance(400);
    throw new Error(env.password + result.token + 'sample-record-id 測試品名');
  };
  assert.equal(env.post({ action: 'login', password: env.password, list: firstPage }).list.ok, false);
  assert.deepEqual(env.log.errors, []);
  assert.deepEqual(env.log.messages, ['login 240 350', 'list 350', 'login 240 400']);
});

test('設定前的登入、選單項目及設定分頁固定格位', () => {
  const env = makeEnv();
  assert.deepEqual(env.login(env.password), { ok: false, error: '管理者尚未設定查閱密碼' });
  assert.equal(env.settings(), null);
  env.ctx.onOpen();
  assert.deepEqual(env.log.menus, [{ name: '查閱設定', items: [
    { label: '設定查閱密碼', handler: 'setViewerPassword' },
    { label: '產生隨機密碼', handler: 'generateViewerPassword' },
    { label: '讓所有裝置登出', handler: 'logoutViewerDevices' },
    { label: '更新狀態', handler: 'updateViewerStatus' },
  ] }]);
  env.ctx.updateViewerStatus();
  assert.deepEqual(env.settings().rows, [
    ['狀態', '尚未設定'], ['密碼強度', ''], ['近 24 小時輸入錯誤', 0],
    ['資料更新', '2026-12-11 10:55，2 筆'], [],
    ['換密碼請用上方選單『查閱設定』。這個分頁看不到密碼。'],
  ]);
  env.setPassword(env.password);
  const [status, strength] = env.settings().rows;
  assert.deepEqual(status, ['狀態', '已設定（2026-12-11 11:00），所有裝置需重新輸入']);
  assert.deepEqual(strength, ['密碼強度', '符合規則']);
  assert.equal(env.log.guard.violations.length, 0);
});

test('設定和登入皆 NFKC，PBKDF2 正確使用隨機鹽與多次迭代（L2-4）', () => {
  const env = makeEnv({ realHash: true });
  const ascii = env.password;
  const fullWidth = ascii.replace(/[!-~]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
  env.setPassword(fullWidth, ascii);
  const state = env.credentials();
  assert.equal(state.algorithm, 'PBKDF2-HMAC-SHA256');
  assert.equal(state.iterations, 600);
  assert.equal(Buffer.from(state.salt, 'base64url').length, 32);
  assert.equal(state.hash, pbkdf2Sync(ascii, Buffer.from(state.salt, 'base64url'), state.iterations, 32, 'sha256')
    .toString('base64url'));
  assert.ok(!JSON.stringify(env.props).includes(ascii));
  const hmacBefore = env.log.hmacCalls;
  assert.equal(env.login(fullWidth).ok, true);
  assert.equal(env.log.hmacCalls - hmacBefore, state.iterations + 1);
  assert.ok(!JSON.stringify(env.settings().rows).includes(state.hash));
  assert.ok(!JSON.stringify(env.settings().rows).includes(state.salt));
  assert.notEqual(state.salt, state.key);
});

test('舊密碼保留 60000 次迭代驗證，換密碼後使用 600 次', () => {
  const env = makeEnv({ realHash: true, setup: true });
  const previous = env.credentials();
  previous.iterations = 60000;
  previous.hash = pbkdf2Sync(env.password, Buffer.from(previous.salt, 'base64url'), previous.iterations, 32, 'sha256')
    .toString('base64url');
  env.props['viewer.credentials'] = JSON.stringify(previous);
  const hmacBefore = env.log.hmacCalls;
  assert.equal(env.login(env.password).ok, true);
  assert.equal(env.log.hmacCalls - hmacBefore, previous.iterations + 1);
  assert.deepEqual(env.credentials(), previous);

  const next = freshPassword();
  env.setPassword(next);
  assert.equal(env.credentials().iterations, 600);
  assert.equal(env.login(next).ok, true);
});

test('兩次輸入不符與取消均不變更密碼；弱密碼須明確批准並顯示紅字（L2-14）', () => {
  const env = makeEnv({ setup: true });
  const previous = env.credentials();
  env.setPassword(env.password, freshPassword());
  assert.deepEqual(env.credentials(), previous);
  env.prompts.push({ button: 'OK', text: freshPassword() }, { button: 'CANCEL' });
  env.ctx.setViewerPassword();
  assert.deepEqual(env.credentials(), previous);
  const weak = String(randomInt(10000000, 99999999));
  env.setPassword(weak);
  assert.match(env.log.alerts.at(-1), /這組密碼太弱/);
  assert.deepEqual(env.credentials(), previous);
  env.setPassword(weak, weak, 'YES');
  assert.equal(env.credentials().weak, true);
  assert.equal(env.settings().fontColors['2,2'], '#ff0000');
  assert.equal(env.settings().rows[1][1], '目前密碼太弱，請盡快更換');
  assert.equal(env.login(weak).ok, true);
  assert.ok(!JSON.stringify(env.settings().rows).includes(weak));
  env.setPassword(env.password);
  assert.equal(env.settings().fontColors['2,2'], '#000000');
});

test('含非數字的密碼 7 碼為弱、8 碼為強', () => {
  const env = makeEnv();
  const seven = env.password.slice(0, 6) + '字';
  env.setPassword(seven, seven, 'YES');
  assert.match(env.log.alerts[0], /這組密碼太弱/);
  assert.equal(env.credentials().weak, true);

  env.log.alerts.length = 0;
  env.setPassword(seven + '字');
  assert.deepEqual(env.log.alerts, ['已設定查閱密碼，所有裝置需重新輸入']);
  assert.equal(env.credentials().weak, false);
});

test('設定查閱密碼拒絕 8 個空白', () => {
  const env = makeEnv({ setup: true });
  const previous = env.credentials();
  env.setPassword(' '.repeat(8));
  assert.equal(env.log.alerts.at(-1), '密碼須含非空白字元，且最多 1024 字');
  assert.deepEqual(env.credentials(), previous);
});

test('隨機金鑰、鹽、密碼使用多組 UUID，產生的密碼只顯示一次且採拒絕取樣（L2-16）', () => {
  const env = makeEnv();
  vm.runInContext('Math.random = () => { throw new Error("不可用 Math.random"); };', env.ctx);
  const digest = env.globals.Utilities.computeDigest;
  let digests = 0;
  env.globals.Utilities.computeDigest = (...args) => {
    digests++;
    if (digests === 1) return Array(32).fill(-1);
    if (digests === 2) return Array(32).fill(49); // 全數字候選，應整組重抽
    if (digests === 3) return [...Array(20).fill(-1), ...Array.from({ length: 12 }, (_, i) => i)];
    return digest(...args);
  };
  env.generatePassword('YES');
  assert.deepEqual(env.log.alerts[0], '產生隨機密碼\n將產生新的查閱密碼並取代目前密碼，所有裝置需重新輸入，確定？');
  assert.equal(env.log.alerts.length, 2);
  const [, shown, notice] = env.log.alerts[1].split('\n');
  assert.match(shown, /^[A-HJ-NP-Za-km-z2-9]{10}$/);
  assert.equal(notice, '請立即抄下，關閉後無法再看到');
  assert.equal(digests, 5);
  assert.equal(env.log.uuidCalls, 20);
  assert.equal(env.credentials().weak, false);
  assert.deepEqual(env.log.messages, []);
  assert.equal(env.login(shown).ok, true);
  assert.ok(!JSON.stringify(env.settings().rows).includes(shown));
  assert.ok(!JSON.stringify(env.props).includes(shown));
  assert.deepEqual(env.log.messages, ['login 0 0']);
  assert.deepEqual(env.log.errors, []);
});

test('確認產生隨機密碼後在鎖內設定強密碼，並撤銷舊通行證', () => {
  const env = makeEnv({ realHash: true });
  const weak = String(randomInt(10000000, 99999999));
  env.setPassword(weak, weak, 'YES');
  const previous = env.credentials();
  const { token } = env.login(weak);
  assert.equal(list(env, token).ok, true);
  const hmac = env.globals.Utilities.computeHmacSha256Signature;
  env.globals.Utilities.computeHmacSha256Signature = (...args) => {
    assert.equal(env.log.guard.held, true);
    return hmac(...args);
  };
  env.log.guard.events.length = 0;
  env.generatePassword('YES');
  env.globals.Utilities.computeHmacSha256Signature = hmac;
  const [, shown] = env.log.alerts.at(-1).split('\n');
  const next = env.credentials();
  assert.equal(next.iterations, 600);
  assert.equal(next.weak, false);
  assert.equal(next.gen, previous.gen + 1);
  assert.notEqual(next.key, previous.key);
  assert.equal(next.hash, pbkdf2Sync(shown, Buffer.from(next.salt, 'base64url'), 600, 32, 'sha256').toString('base64url'));
  const writes = env.log.guard.events.filter(event => event.op === 'setProperty' || (event.write && event.sheet));
  assert.ok(writes.every(event => event.locked));
  assert.equal(env.settings().rows[1][1], '符合規則');
  assert.equal(env.settings().fontColors['2,2'], '#000000');
  assert.deepEqual(list(env, token), authError);
  assert.deepEqual(env.login(weak), badPassword);
  assert.equal(env.login(shown).ok, true);
});

test('拒絕產生隨機密碼或拿不到鎖時不變更設定，也不顯示新密碼', () => {
  const env = makeEnv({ setup: true });
  const previous = env.credentials();
  const { token } = env.login(env.password);
  const previousRows = structuredClone(env.settings().rows);
  const uuidBefore = env.log.uuidCalls;
  env.log.alerts.length = 0;
  env.generatePassword('NO');
  assert.equal(env.log.alerts.length, 1);
  assert.equal(env.log.uuidCalls, uuidBefore);
  assert.deepEqual(env.credentials(), previous);
  assert.deepEqual(env.settings().rows, previousRows);

  env.state.lockFails = true;
  env.log.alerts.length = 0;
  env.generatePassword('YES');
  assert.equal(env.log.alerts.length, 2);
  assert.equal(env.log.alerts.at(-1), '系統忙碌，請稍後再試');
  assert.deepEqual(env.credentials(), previous);
  assert.deepEqual(env.settings().rows, previousRows);
  env.state.lockFails = false;
  assert.equal(list(env, token).ok, true);
});

test('隨機密碼已更換但設定分頁寫入失敗時，仍顯示新密碼與狀態提示', () => {
  const env = makeEnv({ setup: true });
  env.settings().getRange = () => { throw new Error('分頁無法寫入'); };
  env.generatePassword('YES');
  const [, shown, notice, status] = env.log.alerts.at(-1).split('\n');
  assert.equal(notice, '請立即抄下，關閉後無法再看到');
  assert.equal(status, '查閱設定分頁更新失敗，請用「更新狀態」重試。');
  assert.equal(env.login(shown).ok, true);
});

test('拒絕錯誤簽章、解碼錯誤、格式版本不符與未知世代（L2-1）', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  const [payload, signature] = token.split('.');
  const broken = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  const { key, gen } = env.credentials();
  const exp = env.now() + minute;
  for (const invalid of [payload + '.' + broken, 'A.' + signature, payload + '.?', null, 3,
    signedPayload({ v: 2, exp, gen }, key), signedPayload({ v: 1, exp, gen: gen + 1 }, key)]) {
    assert.deepEqual(env.post({ action: 'meta', token: invalid }), authError);
  }
  const malformed = 'A';
  const signedMalformed = createHmac('sha256', Buffer.from(key, 'base64url')).update(malformed).digest('base64url');
  assert.deepEqual(list(env, malformed + '.' + signedMalformed), authError);
  assert.equal(list(env, token).ok, true);
});

test('記住裝置七天、未勾十二小時，拒絕到期或超過七天的通行證（L2-2）', () => {
  const env = makeEnv({ setup: true });
  const session = env.login(env.password, 'true');
  const remember = env.login(env.password, true);
  assert.equal(Date.parse(session.expiresAt) - start, 12 * hour);
  assert.equal(Date.parse(remember.expiresAt) - start, 7 * 24 * hour);
  const { key, gen } = env.credentials();
  const tooFar = signedPayload({ v: 1, exp: start + 7 * 24 * hour + 1, gen }, key);
  assert.deepEqual(list(env, tooFar), authError);
  env.advance(12 * hour - 1);
  assert.equal(list(env, session.token).ok, true);
  env.advance(1);
  assert.deepEqual(list(env, session.token), authError);
  assert.equal(list(env, remember.token).ok, true);
});

test('換密碼與讓所有裝置登出都換金鑰及世代，即使金鑰仍在快取（L2-3）', () => {
  const env = makeEnv({ setup: true });
  const original = env.credentials();
  const oldToken = env.login(env.password).token;
  assert.equal(list(env, oldToken).ok, true);
  const changedPassword = freshPassword();
  env.setPassword(changedPassword);
  const changed = env.credentials();
  assert.equal(changed.gen, original.gen + 1);
  assert.notEqual(changed.key, original.key);
  assert.notEqual(changed.salt, original.salt);
  assert.deepEqual(list(env, oldToken), authError);
  assert.deepEqual(env.login(env.password), badPassword);
  const newToken = env.login(changedPassword).token;
  env.ctx.logoutViewerDevices();
  const revoked = env.credentials();
  assert.equal(revoked.gen, changed.gen + 1);
  assert.notEqual(revoked.key, changed.key);
  assert.equal(revoked.hash, changed.hash);
  assert.equal(revoked.salt, changed.salt);
  assert.deepEqual(list(env, newToken), authError);
  assert.equal(env.login(changedPassword).ok, true);
});

test('第十次錯誤後滑動節流，保留較新的錯誤並按最舊錯誤計算重試時間（L2-5）', () => {
  const env = makeEnv({ setup: true });
  const wrong = freshPassword();
  assert.deepEqual(env.login(wrong), badPassword);
  env.advance(2 * minute);
  for (let i = 1; i < 10; i++) assert.deepEqual(env.login(wrong), badPassword);
  assert.deepEqual(env.login(wrong), { ...limitError, retryAfterSec: 480 });
  env.advance(8 * minute - 1);
  assert.equal(env.login(wrong).retryAfterSec, 1);
  env.advance(1);
  assert.deepEqual(env.login(wrong), badPassword);
  assert.deepEqual(env.login(wrong), { ...limitError, retryAfterSec: 120 });
  env.advance(2 * minute);
  assert.equal(env.login(env.password).ok, true);
});

test('節流在雜湊前執行，正確密碼也擋，但 list 與 detail 仍可使用（L2-6、14b）', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  const wrong = freshPassword();
  for (let i = 0; i < 10; i++) assert.deepEqual(env.login(wrong), badPassword);
  const hmacs = env.log.hmacCalls;
  assert.deepEqual(env.login(env.password), limitError);
  assert.equal(env.log.hmacCalls, hmacs);
  assert.equal(list(env, token).ok, true);
  assert.equal(env.post({ action: 'detail', token, recordId: idOf(1) }).ok, true);
  assert.equal(env.post({ action: 'meta', token }).ok, true);
});

test('拿不到鎖時一律拒絕登入且不計數、不雜湊', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  env.state.lockFails = true;
  const hmacs = env.log.hmacCalls;
  assert.equal(env.login(env.password).ok, false);
  assert.equal(env.login(freshPassword()).ok, false);
  assert.equal(env.log.hmacCalls, hmacs);
  assert.equal(env.settings().rows[2][1], 0);
  assert.equal(list(env, token).ok, true);
});

test('登入允許 1024 字，超過上限時回密碼錯誤且跳過雜湊', () => {
  const env = makeEnv();
  const password = env.password.padEnd(1024, '字');
  env.setPassword(password);
  assert.equal(env.login(password).ok, true);
  const hmacBefore = env.log.hmacCalls;
  assert.deepEqual(env.login(password + '字'), badPassword);
  assert.equal(env.log.hmacCalls, hmacBefore);
});

test('錯誤計數只寫快取，近 24 小時的 B3 每分鐘最多更新一次', () => {
  const env = makeEnv();
  env.setPassword(env.password);
  env.advance(minute);
  const wrong = freshPassword();
  const countWrites = () => env.log.guard.events.filter(event => event.write &&
    event.sheet === '查閱設定' && event.range?.join(',') === '3,2,1,1').length;
  const before = countWrites();
  const snapshot = { ...env.props };
  for (let i = 0; i < 3; i++) assert.deepEqual(env.login(wrong), badPassword);
  assert.equal(countWrites() - before, 1);
  assert.equal(env.settings().rows[2][1], 1);
  env.advance(minute);
  assert.deepEqual(env.login(wrong), badPassword);
  assert.equal(env.settings().rows[2][1], 4);
  for (let i = 0; i < 4; i++) {
    env.advance(5 * hour);
    assert.deepEqual(env.login(wrong), badPassword);
  }
  env.advance(4 * hour);
  assert.deepEqual(env.login(wrong), badPassword);
  assert.equal(env.settings().rows[2][1], 5);
  assert.deepEqual(env.props, snapshot);
  env.advance(7 * hour);
  assert.deepEqual(env.login(wrong), badPassword);
  assert.equal(env.settings().rows[2][1], 1);
});

test('API 和選單只能寫查閱設定，資料與標記保持不變（L2-9）', () => {
  const env = makeEnv();
  const snapshot = structuredClone([env.records.rows, env.machines.rows, env.marker.rows, env.other.rows]);
  env.ctx.onOpen();
  env.generatePassword('YES');
  env.setPassword(env.password);
  env.advance(minute);
  env.login(freshPassword());
  const { token } = env.login(env.password);
  env.post({ action: 'meta', token });
  list(env, token);
  env.post({ action: 'detail', token, recordId: idOf(2) });
  env.ctx.updateViewerStatus();
  env.ctx.logoutViewerDevices();
  const writes = env.log.guard.events.filter(event => event.write && event.sheet);
  assert.ok(writes.length > 0);
  assert.ok(writes.every(event => event.sheet === '查閱設定' && event.locked));
  assert.deepEqual([env.records.rows, env.machines.rows, env.marker.rows, env.other.rows], snapshot);
  assert.deepEqual(env.log.openById, []);
});

test('金鑰與世代快取十分鐘，命中時三種查閱請求不讀寫屬性（L2-15）', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  const propertyCalls = () => env.log.guard.events
    .filter(event => ['getProperty', 'setProperty', 'setProperties'].includes(event.op));
  const readData = () => {
    assert.equal(env.post({ action: 'meta', token }).ok, true);
    assert.equal(list(env, token).ok, true);
    assert.equal(env.post({ action: 'detail', token, recordId: idOf(1) }).ok, true);
  };
  env.log.guard.events.length = 0;
  readData();
  env.advance(10 * minute - 1);
  readData();
  assert.deepEqual(propertyCalls(), []);
  env.advance(1);
  readData();
  assert.deepEqual(propertyCalls().map(event => event.op), ['getProperty']);
  assert.ok(propertyCalls()[0].locked);
});

test('過期警示依 B5，剛好一小時仍有效，meta 與開啟選單刷新 A4（L2-12）', () => {
  const env = makeEnv({ setup: true });
  const { token } = env.login(env.password);
  const meta = () => env.post({ action: 'meta', token });
  assert.deepEqual(meta(), {
    ok: true, lastSync: new Date(start - 2 * hour).toISOString(),
    lastCheck: new Date(start - 5 * minute).toISOString(), count: 2, stale: false, machines: ['G1', '61'],
  });
  env.marker.rows[1][1] = new Date(start);
  env.marker.rows[4][1] = new Date(start - hour);
  assert.equal(meta().stale, false);
  env.advance(1);
  assert.equal(meta().stale, true);
  assert.equal(env.settings().rows[3][1], '2026-12-11 10:00，2 筆');
  env.marker.rows[4][1] = '';
  env.ctx.onOpen();
  assert.equal(env.settings().rows[3][1], '尚未檢查，2 筆');
  assert.equal(meta().lastCheck, null);
  assert.equal(meta().stale, true);
  env.marker.rows[4][1] = new Date(start + minute);
  assert.equal(meta().stale, true);
});

test('列表逆序、跳過空 ID，新增列與同步筆數變化不影響分頁（L2-11）', () => {
  const env = makeEnv({ setup: true, count: 123, rows: [headers, record(1), record(2), ['', new Date(start)],
    record(3), record(4), record(5)] });
  const { token } = env.login(env.password);
  const first = list(env, token, { limit: 2 });
  assert.deepEqual(ids(first), [idOf(5), idOf(4)]);
  env.records.rows.push(record(6));
  env.marker.rows[2][1] = 2;
  const second = list(env, token, { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(ids(second), [idOf(3), idOf(2)]);
  assert.equal(second.meta.count, 2);
  const third = list(env, token, { limit: 2, cursor: second.nextCursor });
  assert.deepEqual(ids(third), [idOf(1)]);
  assert.equal(third.nextCursor, null);
});

test('游標錨點的紀錄 ID 變更會重讀首頁，拒絕格式或起讀列不合法的游標（L2-18）', () => {
  const env = makeEnv({ setup: true, rows: [headers, record(1), record(2), record(3)] });
  const { token } = env.login(env.password);
  const first = list(env, token, { limit: 1 });
  env.records.rows[3] = record(4);
  const reset = list(env, token, { limit: 1, cursor: first.nextCursor });
  assert.equal(reset.reset, true);
  assert.deepEqual(ids(reset), [idOf(4)]);
  for (const cursor of ['', 4, {}, '[]', JSON.stringify([1, 3, idOf(1)]), JSON.stringify([9, 10, idOf(1)])]) {
    assert.deepEqual(list(env, token, { cursor }), queryError);
  }
});

test('日期比較伺服器時間的台灣日界，與其他篩選條件可交集（L2-17）', () => {
  const justIn = new Date('2026-12-10T16:00:00Z');
  const justBefore = new Date(justIn - 1);
  const end = new Date('2026-12-11T15:59:59.999Z');
  const nextDay = new Date('2026-12-11T16:00:00Z');
  const env = makeEnv({ setup: true, rows: [
    headers, record(1, { time: justBefore, judgment: 'NG' }),
    record(2, { time: justIn, judgment: 'NG', mold: 'Ａｂ-1', client: '2026-12-10 08:00:00' }),
    record(3, { time: end, judgment: 'NG', mold: '', product: '測試ａｂ' }),
    record(4, { time: nextDay, judgment: 'NG' }), record(5, { time: justIn }),
    record(6, { time: justIn, machine: 'G2', judgment: 'NG' }),
    record(7, { time: end, inspector: '測試乙', judgment: 'NG' }),
    record(8, { time: end, category: '首件', judgment: 'NG' }),
  ] });
  const { token } = env.login(env.password);
  const filter = { dateFrom: '2026-12-11', dateTo: '2026-12-11', machine: 'ｇ１', inspector: '測試甲',
    category: '巡檢', ngOnly: true, q: 'ＡB' };
  const result = list(env, token, { filter });
  assert.deepEqual(ids(result), [idOf(3), idOf(2)]);
  assert.equal(result.rows[0]['伺服器時間'], end.toISOString());
  assert.equal(result.rows[1]['用戶端時間'], '2026-12-10T00:00:00.000Z');
  assert.equal(result.rows[1]['規格時間戳記'], new Date(start - hour).toISOString());
  assert.deepEqual(Object.keys(result.rows[0]), headers);
});

test('機台、檢查人員與類別使用精確篩選', () => {
  const env = makeEnv({ setup: true, rows: [
    headers,
    record(1, { machine: 'G1', inspector: 'QA-A', category: 'RUN' }),
    record(2, { machine: 'G11', inspector: 'QA-A', category: 'RUN' }),
    record(3, { machine: 'G1', inspector: 'QA-AB', category: 'RUN' }),
    record(4, { machine: 'G1', inspector: 'qa-a', category: 'RUN' }),
    record(5, { machine: 'G1', inspector: 'QA-A', category: 'RUN-2' }),
    record(6, { machine: 'G1', inspector: 'QA-A', category: 'run' }),
  ] });
  const { token } = env.login(env.password);
  assert.deepEqual(ids(list(env, token, { filter: { machine: 'G1' } })), [6, 5, 4, 3, 1].map(idOf));
  assert.deepEqual(ids(list(env, token, { filter: { inspector: 'QA-A' } })), [6, 5, 2, 1].map(idOf));
  assert.deepEqual(ids(list(env, token, { filter: { category: 'RUN' } })), [4, 3, 2, 1].map(idOf));
});

test('非法日期、反向日期、欄位型別與長度被拒絕，非法 limit 回預設 30', () => {
  const rows = [headers, ...Array.from({ length: 105 }, (_, i) => record(i + 1))];
  const env = makeEnv({ setup: true, rows });
  const { token } = env.login(env.password);
  for (const filter of [null, [], { dateFrom: '2026-12-12', dateTo: '2026-12-11' },
    { dateFrom: '2026-02-31' }, { dateTo: '' }, { dateTo: '2026/12/11' }, { ngOnly: 'false' },
    { machine: 61 }, { inspector: '甲'.repeat(51) }, { q: 'Ａ'.repeat(51) }, { arbitrary: '甲' }]) {
    assert.deepEqual(list(env, token, { filter }), queryError);
  }
  for (const limit of [0, 101, 1.5, '20', null, undefined]) {
    assert.equal(list(env, token, { limit }).rows.length, 30);
  }
  assert.equal(list(env, token, { limit: 100 }).rows.length, 100);
  assert.equal(list(env, token, { filter: { q: '甲'.repeat(50) } }).ok, true);
});

test('空白及只有標題的檢查紀錄回空頁，detail 精確搜尋後讀一列', () => {
  for (const rows of [[], [headers]]) {
    const env = makeEnv({ setup: true, rows });
    const { token } = env.login(env.password);
    assert.deepEqual(ids(list(env, token)), []);
    assert.equal(list(env, token).nextCursor, null);
    assert.equal(env.post({ action: 'detail', token, recordId: idOf(1) }).error, '找不到這筆紀錄');
  }
  const env = makeEnv({ setup: true, rows: [headers, record(11), record(12)] });
  const { token } = env.login(env.password);
  assert.equal(env.post({ action: 'detail', token, recordId: idOf(1) }).error, '找不到這筆紀錄');
  const detail = env.post({ action: 'detail', token, recordId: idOf(12) });
  assert.deepEqual(Object.keys(detail.row), headers);
  assert.equal(detail.row['紀錄ID'], idOf(12));
  const lookup = env.log.guard.events.filter(event => event.op === 'find');
  assert.ok(lookup.every(event => event.sheet === '檢查紀錄' && event.range[3] === 1));
});

test('掃描以兩千列一塊，在確認額外一筆後停止讀取', () => {
  const rows = [headers, ...Array.from({ length: 20000 }, (_, i) => record(i + 1))];
  const env = makeEnv({ setup: true, rows });
  const { token } = env.login(env.password);
  const first = list(env, token);
  assert.equal(first.rows.length, 30);
  assert.equal(ids(first)[0], idOf(20000));
  assert.ok(first.nextCursor);
  const reads = env.log.guard.events.filter(event => event.sheet === '檢查紀錄' && event.op === 'read');
  assert.deepEqual(reads.map(event => event.range.slice(0, 3)), [[1, 1, 1], [18002, 1, 2000]]);
});

test('每頁掃描最多一萬列，即使整頁無命中，也能在下一頁繼續找到資料', () => {
  const rows = [headers, record(1, { judgment: 'NG' }),
    ...Array.from({ length: 10001 }, (_, i) => record(i + 2))];
  // 即使掃描邊界列本身沒有 ID，也要能繼續。
  rows[3] = ['', new Date(start)];
  const env = makeEnv({ setup: true, rows });
  const { token } = env.login(env.password);
  const first = list(env, token, { filter: { ngOnly: true } });
  assert.deepEqual(ids(first), []);
  assert.ok(first.nextCursor);
  const reads = env.log.guard.events.filter(event => event.sheet === '檢查紀錄' && event.op === 'read' && event.range[0] > 1);
  assert.deepEqual(reads.map(event => event.range[2]), [2000, 2000, 2000, 2000, 2000]);
  const second = list(env, token, { filter: { ngOnly: true }, cursor: first.nextCursor });
  assert.deepEqual(ids(second), [idOf(1)]);
  assert.equal(second.nextCursor, null);
});

test('掃描上限續頁會保留上一頁最後命中的紀錄作為錨點', () => {
  const rows = [headers, record(1, { judgment: 'NG' }),
    ...Array.from({ length: 10000 }, (_, i) => record(i + 2)), record(10002, { judgment: 'NG' })];
  const env = makeEnv({ setup: true, rows });
  const { token } = env.login(env.password);
  const first = list(env, token, { filter: { ngOnly: true } });
  assert.deepEqual(ids(first), [idOf(10002)]);
  const second = list(env, token, { filter: { ngOnly: true }, cursor: first.nextCursor });
  assert.deepEqual(ids(second), [idOf(1)]);
  assert.equal(second.nextCursor, null);
  env.records.rows.at(-1)[0] = idOf(10003);
  assert.equal(list(env, token, { filter: { ngOnly: true }, cursor: first.nextCursor }).reset, true);
});

test('日期篩選在第一個全舊區塊後仍能找到第二塊的倒序紀錄', () => {
  const rows = [headers, ...Array.from({ length: 8000 }, (_, i) =>
    record(i + 1, { time: new Date(start - 5 * 24 * hour) }))];
  // 由尾端掃描時，第 1 塊全舊，第 2 塊有一筆符合日期。
  rows[5999][1] = new Date(start);
  const env = makeEnv({ setup: true, rows });
  const { token } = env.login(env.password);
  const response = list(env, token, { filter: { dateFrom: '2026-12-11' } });
  assert.deepEqual(ids(response), [idOf(5999)]);
  assert.equal(response.nextCursor, null);
  const reads = env.log.guard.events.filter(event => event.sheet === '檢查紀錄' && event.op === 'read');
  assert.deepEqual(reads.map(event => event.range[0]), [1, 6002, 4002, 2002]);
});
