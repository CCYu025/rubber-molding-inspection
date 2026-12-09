// 3.4 期：品名規格管理（B1–B7）。邏輯層（latestSpecs、specCatalog、validateSpecAction）與後端（init、specList、specAction、addSpec、submit）。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { makeEnv, goodInput, post, get, uid, NEW_HEADERS } from './fakes/env.mjs';

const L = createRequire(import.meta.url)('../shared/logic.js');

const T1 = new Date('2026-12-01T01:00:00Z');
const T2 = new Date('2026-12-02T01:00:00Z');
const T3 = new Date('2026-12-03T01:00:00Z');
const T4 = new Date('2026-12-04T01:00:00Z');
const keys = (r) => Object.keys(r.specs);

// ---------- B1：latestSpecs 與停用狀態 ----------
test('B1 停用列（帶上下限）→ disabled:true，保留停用前的上下限與登錄人員', () => {
  const r = L.latestSpecs([
    [T1, 'A-1', 1.5, 2, '測試甲'],
    [T2, 'A-1', 1.5, 2, '測試乙', '停用'],
  ]);
  assert.equal(r.specs['A-1'].disabled, true);
  assert.equal(r.specs['A-1'].lower, 1.5);
  assert.equal(r.specs['A-1'].upper, 2);
  assert.equal(r.specs['A-1'].registrant, '測試乙');
  assert.equal(r.specs['A-1'].timestamp, T2.toISOString());
  assert.deepEqual(r.skipped, []);
});
test('B1 停用後再加一般列 → 恢復使用中（含新的上下限）', () => {
  const r = L.latestSpecs([
    [T1, 'A-1', 1.5, 2, '甲'],
    [T2, 'A-1', 1.5, 2, '甲', '停用'],
    [T3, 'A-1', 1.6, 2.1, '甲', ''],
  ]);
  assert.equal(r.specs['A-1'].disabled, false);
  assert.equal(r.specs['A-1'].lower, 1.6);
});
test('B1 舊 5 欄列、表單 4 欄列、空白狀態都是使用中；registrant 缺少為空字串', () => {
  const r = L.latestSpecs([
    [T1, 'F4', 1, 2],
    [T1, 'F5', 1, 2, '甲'],
    [T1, 'F6', 1, 2, '甲', ''],
    [T1, 'FN', 1, 2, '甲', null],
  ]);
  for (const k of ['F4', 'F5', 'F6', 'FN']) assert.equal(r.specs[k].disabled, false, k);
  assert.equal(r.specs.F4.registrant, '');
  assert.equal(r.specs.F5.registrant, '甲');
});
test('B1 不認得的狀態值視為使用中（品名不消失）；「停用」前後空白仍算停用', () => {
  const r = L.latestSpecs([
    [T1, 'U-1', 1, 2, '甲', '暫停'],
    [T1, 'U-2', 1, 2, '甲', 'disabled'],
    [T1, 'U-3', 1, 2, '甲', ' 停用 '],
    [T1, 'U-4', 1, 2, '甲', 1],
  ]);
  assert.equal(r.specs['U-1'].disabled, false);
  assert.equal(r.specs['U-2'].disabled, false);
  assert.equal(r.specs['U-3'].disabled, true);
  assert.equal(r.specs['U-4'].disabled, false);
  assert.deepEqual(keys(r), ['U-1', 'U-2', 'U-3', 'U-4']);
});
test('B1 同時間取較後列：停用在後 → 停用；一般列在後 → 使用中', () => {
  const a = L.latestSpecs([[T1, 'S', 1, 2, '甲'], [T1, 'S', 1, 2, '甲', '停用']]);
  assert.equal(a.specs.S.disabled, true);
  const b = L.latestSpecs([[T1, 'S', 1, 2, '甲', '停用'], [T1, 'S', 1, 2, '甲']]);
  assert.equal(b.specs.S.disabled, false);
});
test('B1 停用列上下限留白 → 略過並列入 skipped（所以停用列一定要帶上下限）', () => {
  const r = L.latestSpecs([[T1, 'A-1', 1.5, 2, '甲'], [T2, 'A-1', '', '', '甲', '停用']]);
  assert.equal(r.specs['A-1'].disabled, false);
  assert.deepEqual(r.skipped, [{ row: 3, reason: '上下限不是數字' }]);
});
test('B1 停用只影響同品名；品名大小寫與全形視為同一品名', () => {
  const r = L.latestSpecs([
    [T1, 'abc-1', 1, 2, '甲'], [T1, 'XYZ', 1, 2, '甲'],
    [T2, 'ＡＢＣ－１', 1, 2, '甲', '停用'],
  ]);
  assert.equal(r.specs['ABC-1'].disabled, true);
  assert.equal(r.specs.XYZ.disabled, false);
});

// ---------- B2：完整清單與變更紀錄 ----------
test('B2 specCatalog：品名自然排序、最新一列與 latestSpecs 一致、欄位齊全', () => {
  const rows = [
    [T1, 'A100', 1, 2, '甲'], [T1, 'A20', 1, 2, '乙'], [T2, 'A20', 1.1, 2.1, '甲', ''],
    [T3, 'A100', 1, 2, '甲', '停用'], [T1, 'B5', 3, 4],
  ];
  const cat = L.specCatalog(rows);
  assert.deepEqual(cat.map((c) => c.product), ['A20', 'A100', 'B5']);
  const ls = L.latestSpecs(rows).specs;
  for (const c of cat) {
    const s = ls[c.product];
    assert.deepEqual({ product: c.product, lower: c.lower, upper: c.upper, timestamp: c.timestamp, registrant: c.registrant, disabled: c.disabled, invalid: c.invalid },
      { product: s.product, lower: s.lower, upper: s.upper, timestamp: s.timestamp, registrant: s.registrant, disabled: s.disabled, invalid: s.invalid });
  }
  assert.equal(cat[1].disabled, true);
  assert.equal(cat[2].registrant, '');
});
test('B2 變更紀錄由新到舊；每筆 { timestamp, lower, upper, registrant, status }；停用列 status＝停用；未知狀態原樣', () => {
  const cat = L.specCatalog([
    [T1, 'A', 1, 2, '甲'],
    [T3, 'A', 1.2, 2.2, '乙', '停用'],
    [T2, 'A', 1.1, 2.1, '丙', '暫停'],
  ]);
  assert.equal(cat.length, 1);
  assert.deepEqual(cat[0].history, [
    { timestamp: T3.toISOString(), lower: 1.2, upper: 2.2, membrane: null, registrant: '乙', status: '停用' },
    { timestamp: T2.toISOString(), lower: 1.1, upper: 2.1, membrane: null, registrant: '丙', status: '暫停' },
    { timestamp: T1.toISOString(), lower: 1, upper: 2, membrane: null, registrant: '甲', status: '' },
  ]);
});
test('B2 每個品名最多 20 筆（保留最新的 20 筆）', () => {
  const rows = [];
  for (let i = 0; i < 25; i++) rows.push([new Date(T1.getTime() + i * 60000), 'M', 1, 2 + i / 100, '甲']);
  rows.push([T1, 'N', 1, 2]);
  const cat = L.specCatalog(rows);
  const m = cat.find((c) => c.product === 'M');
  assert.equal(m.history.length, 20);
  assert.equal(L.SPEC_HISTORY_MAX, 20);
  assert.equal(m.history[0].upper, 2.24);
  assert.equal(m.history[19].upper, 2.05);
  assert.equal(cat.find((c) => c.product === 'N').history.length, 1);
});
test('B2 同時間的兩列：較後列在前，且就是目前規格；無效列（無法解析）不進紀錄', () => {
  const cat = L.specCatalog([
    [T1, 'S', 1, 2, '甲'], [T1, 'S', 1.5, 2.5, '乙'], ['壞時間', 'S', 9, 9, '丙'], [T1, '', 1, 2], [T1, 'Z', 'x', 2],
  ]);
  assert.deepEqual(cat.map((c) => c.product), ['S']);
  assert.equal(cat[0].lower, 1.5);
  assert.deepEqual(cat[0].history.map((h) => h.registrant), ['乙', '甲']);
  assert.deepEqual(L.specCatalog(undefined), []);
});

// ---------- validateSpecAction 純函式 ----------
const RID = (n) => uid(String(10000000 + n));
const ctxAct = (extraSpec = {}) => ({
  inspectors: new Set(['測試甲']),
  specs: L.latestSpecs([[T3, 'abc-1', 1.6, 2.1, '測試甲'], [T2, 'old-1', 1, 2, '測試甲', '停用']]).specs,
  ...extraSpec,
});
const act = (extra = {}) => ({
  requestId: RID(1), op: 'update', product: 'abc-1', registrant: '測試甲', baseTimestamp: T3.toISOString(), lower: '1.7', upper: '2.1', ...extra,
});
test('validateSpecAction：update 成功，value 與 current', () => {
  const r = L.validateSpecAction(act(), ctxAct());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { requestId: RID(1), op: 'update', registrant: '測試甲', product: 'ABC-1', baseTimestamp: T3.toISOString(), lower: 1.7, upper: 2.1, membrane: null });
  assert.equal(r.current.disabled, false);
  assert.deepEqual(r.warnings, []);
});
test('validateSpecAction：非物件、op 非法、requestId 非法、品名不存在', () => {
  for (const bad of [null, undefined, 'x', [], 5]) assert.equal(L.validateSpecAction(bad, ctxAct()).ok, false);
  const f = (extra) => L.validateSpecAction(act(extra), ctxAct()).errors.map((e) => e.field);
  assert.deepEqual(f({ op: 'delete' }), ['op']);
  assert.deepEqual(f({ op: undefined }), ['op']);
  assert.deepEqual(f({ requestId: 'x' }), ['requestId']);
  assert.deepEqual(f({ product: 'nope' }), ['product']);
  assert.deepEqual(f({ registrant: '路人' }), ['registrant']);
});
test('validateSpecAction：樂觀鎖閘（stale／缺少／格式）與狀態閘各自獨立', () => {
  const stale = L.validateSpecAction(act({ baseTimestamp: T2.toISOString() }), ctxAct());
  assert.deepEqual(stale.errors.map((e) => e.field), ['stale']);
  assert.equal(stale.current.timestamp, T3.toISOString());
  assert.deepEqual(L.validateSpecAction(act({ baseTimestamp: undefined }), ctxAct()).errors.map((e) => e.field), ['baseTimestamp']);
  assert.deepEqual(L.validateSpecAction(act({ baseTimestamp: 'xx' }), ctxAct()).errors.map((e) => e.field), ['baseTimestamp']);
  // 時間吻合、狀態不符：只有 state（不是 stale）
  const st = L.validateSpecAction(act({ op: 'enable' }), ctxAct());
  assert.deepEqual(st.errors.map((e) => e.field), ['state']);
  // stale 與 state 同時成立：回 stale（前端重新讀取後再判斷）
  const both = L.validateSpecAction(act({ op: 'enable', baseTimestamp: T1.toISOString() }), ctxAct());
  assert.deepEqual(both.errors.map((e) => e.field), ['stale']);
  // 嚴格相等（毫秒）：差 1ms、500ms 都是 stale；±HH:MM 時區寫法換算後相同則通過
  for (const d of [1, -1, 500, 5000]) {
    const r = L.validateSpecAction(act({ baseTimestamp: new Date(T3.getTime() + d).toISOString() }), ctxAct());
    assert.deepEqual(r.errors.map((e) => e.field), ['stale'], String(d));
  }
  assert.equal(L.validateSpecAction(act({ baseTimestamp: '2026-12-03T09:00:00.000+08:00' }), ctxAct()).ok, true);
  // 格式：沒有時區、非 ISO、空字串、非字串一律拒絕
  for (const bad of ['2026-12-03T01:00:00.000', '2026-12-03T01:00:00', '2026/12/03 01:00', '', '   ', 1796000000000, null, {}, true]) {
    const r = L.validateSpecAction(act({ baseTimestamp: bad }), ctxAct());
    assert.deepEqual(r.errors.map((e) => e.field), ['baseTimestamp'], JSON.stringify(bad));
  }
});
test('validateSpecAction：各 op 的狀態要求與上下限規則', () => {
  const dis = (extra) => act({ product: 'old-1', baseTimestamp: T2.toISOString(), ...extra });
  assert.deepEqual(L.validateSpecAction(act({ op: 'disable' }), ctxAct()).value.lower, 1.6); // 停用帶目前上下限
  assert.equal(L.validateSpecAction(act({ op: 'disable', lower: '99', upper: '1' }), ctxAct()).ok, true); // 停用不看上下限輸入
  assert.deepEqual(L.validateSpecAction(dis({ op: 'disable' }), ctxAct()).errors.map((e) => e.field), ['state']);
  assert.deepEqual(L.validateSpecAction(dis({ op: 'update' }), ctxAct()).errors.map((e) => e.field), ['state']);
  assert.equal(L.validateSpecAction(dis({ op: 'enable', lower: '1', upper: '2' }), ctxAct()).ok, true); // 與停用前相同也可以
  assert.equal(L.validateSpecAction(dis({ op: 'enable', lower: '1.2', upper: '2.2' }), ctxAct()).ok, true);
  assert.deepEqual(L.validateSpecAction(dis({ op: 'enable', lower: '3', upper: '2' }), ctxAct()).errors.map((e) => e.field), ['lower', 'upper']);
  const f = (extra) => L.validateSpecAction(act(extra), ctxAct()).errors.map((e) => e.field);
  assert.deepEqual(f({ lower: '' }), ['lower']);
  assert.deepEqual(f({ lower: '0' }), ['lower']);
  assert.deepEqual(f({ upper: '51' }), ['upper']);
  assert.deepEqual(f({ upper: '2.1234' }), ['upper']);
  assert.deepEqual(f({ lower: '2.1', upper: '2.1' }), ['lower', 'upper']);
  assert.deepEqual(f({ lower: '1.6', upper: '2.1' }), ['unchanged']);
});
test('validateSpecAction：變動超過 20% 才有 warnings（只有 update）', () => {
  assert.deepEqual(L.validateSpecAction(act({ lower: '1.0' }), ctxAct()).warnings, ['厚度規格變動超過 20%']);
  assert.deepEqual(L.validateSpecAction(act({ lower: '1.65' }), ctxAct()).warnings, []);
});

// ---------- 後端 ----------
const activeEnv = (o = {}) => makeEnv({ specMode: 'active', recordHeaders: NEW_HEADERS, ...o });
const ABC_TS = T3.toISOString(); // activeEnv 內 ABC-1 的最新一列
const body = (n, extra = {}) => ({
  action: 'specAction', requestId: RID(n), op: 'update', product: 'abc-1', registrant: '測試甲', baseTimestamp: ABC_TS, lower: '1.7', upper: '2.1', ...extra,
});
const lastRow = (env) => env.specSheet.rows[env.specSheet.rows.length - 1];
const initSpecs = (env) => get(env, { action: 'init', m: 'H2' }).specs.map((s) => s.product);

test('B4 update 成功：追加一列（狀態空白、人員、品名正規化）；回 spec；init 讀到新值；舊列不動', () => {
  const env = activeEnv();
  const before = env.specSheet.rows.slice(1).map((x) => x.slice());
  const r = post(env, body(1));
  assert.equal(r.ok, true);
  assert.equal(r.spec.product, 'ABC-1');
  assert.equal(r.spec.lower, 1.7);
  assert.equal(r.spec.disabled, false);
  assert.equal(r.spec.registrant, '測試甲');
  const row = lastRow(env);
  assert.equal(env.specSheet.rows.length, 5);
  assert.equal(row.length, 8);
  assert.deepEqual(row.slice(1), ['ABC-1', 1.7, 2.1, '測試甲', '', '', '']);
  assert.deepEqual(env.specSheet.rows.slice(1, 4), before); // 既有資料列一個字都沒動
  assert.equal(get(env, { action: 'init', m: 'H2' }).specs.find((s) => s.product === 'ABC-1').lower, 1.7);
});
test('B4 update：變動超過 20% 回 warnings', () => {
  const env = activeEnv();
  const r = post(env, body(1, { lower: '1.0' }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ['厚度規格變動超過 20%']);
});
test('B4/B5 disable：停用列內容 [時間, 品名, 原下限, 原上限, 人員, 停用]；init 不再有該品名；格式為純文字', () => {
  const env = activeEnv();
  const r = post(env, body(1, { op: 'disable', lower: undefined, upper: undefined }));
  assert.equal(r.ok, true);
  assert.equal(r.spec.disabled, true);
  const row = lastRow(env);
  assert.equal(row.length, 8);
  assert.equal(Object.prototype.toString.call(row[0]), '[object Date]');
  assert.deepEqual(row.slice(1), ['ABC-1', 1.6, 2.1, '測試甲', '停用', '', '']);
  assert.equal(row[0].toISOString(), r.spec.timestamp);
  assert.equal(env.specSheet.cellFormats['5,6'], '@');
  assert.deepEqual(initSpecs(env), ['XYZ-9']);
  // 即使請求帶了別的上下限，停用列仍用目前的值
  const env2 = activeEnv();
  post(env2, body(1, { op: 'disable', lower: '9', upper: '10' }));
  assert.deepEqual(lastRow(env2).slice(2, 4), [1.6, 2.1]);
});
test('B4 enable：已停用的品名重新啟用，寫一般列（狀態空白）；上下限可與停用前相同，也可不同', () => {
  const env = activeEnv();
  const d = post(env, body(1, { op: 'disable' }));
  const e = post(env, body(2, { op: 'enable', baseTimestamp: d.spec.timestamp, lower: '1.6', upper: '2.1' }));
  assert.equal(e.ok, true);
  assert.equal(e.spec.disabled, false);
  assert.deepEqual(lastRow(env).slice(1), ['ABC-1', 1.6, 2.1, '測試甲', '', '', '']);
  assert.deepEqual(initSpecs(env).sort(), ['ABC-1', 'XYZ-9']);
  // 連續停用／啟用再停用
  const d2 = post(env, body(3, { op: 'disable', baseTimestamp: e.spec.timestamp }));
  assert.equal(d2.ok, true);
  const e2 = post(env, body(4, { op: 'enable', baseTimestamp: d2.spec.timestamp, lower: '1.8', upper: '2.2' }));
  assert.equal(e2.ok, true);
  assert.equal(get(env, { action: 'init', m: 'H2' }).specs.find((s) => s.product === 'ABC-1').lower, 1.8);
});
test('B4 拒絕：品名不存在、registrant 不在啟用名單（停用人員也不行）、op 非法', () => {
  const env = activeEnv();
  const rows = env.specSheet.rows.length;
  let r = post(env, body(1, { product: 'NOPE-1' }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'product'));
  r = post(env, body(2, { registrant: '路人' }));
  assert.ok(r.errors.some((e) => e.field === 'registrant'));
  r = post(env, body(3, { registrant: '測試乙' })); // 停用人員
  assert.ok(r.errors.some((e) => e.field === 'registrant'));
  r = post(env, body(4, { op: 'delete' }));
  assert.ok(r.errors.some((e) => e.field === 'op'));
  r = post(env, body(5, { op: undefined }));
  assert.ok(r.errors.some((e) => e.field === 'op'));
  r = post(env, body(6, { requestId: 'bad' }));
  assert.ok(r.errors.some((e) => e.field === 'requestId'));
  assert.equal(env.specSheet.rows.length, rows); // 一列也沒寫
  assert.equal(env.active.getSheetByName('_specRequests'), null);
});
test('B4 拒絕：狀態不符（停用的再停用／再修改、使用中的 enable），時間戳記正確時回 state，不寫入', () => {
  const env = activeEnv();
  const d = post(env, body(1, { op: 'disable' }));
  const rows = env.specSheet.rows.length;
  for (const [n, op] of [[2, 'disable'], [3, 'update']]) {
    const r = post(env, body(n, { op, baseTimestamp: d.spec.timestamp }));
    assert.equal(r.ok, false, op);
    assert.deepEqual(r.errors.map((e) => e.field), ['state'], op);
  }
  const env2 = activeEnv();
  const r2 = post(env2, body(1, { op: 'enable', lower: '1.6', upper: '2.1' }));
  assert.equal(r2.ok, false);
  assert.deepEqual(r2.errors.map((e) => e.field), ['state']);
  assert.equal(env.specSheet.rows.length, rows);
  assert.equal(env2.specSheet.rows.length, 4);
});
// 假時鐘：讓兩次寫入相隔夠久（樂觀鎖是毫秒嚴格相等，這裡讓時間明確不同）
function fakeClock(env, startMs) {
  let now = startMs;
  const Real = vm.runInContext('Date', env.ctx);
  env.ctx.Date = class extends Real {
    constructor(...a) { if (a.length === 0) super(now); else super(...a); }
    static now() { return now; }
  };
  return { advance(ms) { now += ms; } };
}
test('B4 stale：另一支手機先改過 → 第二支得到 stale 並附 current；不寫入（修改、停用、重新啟用皆然）', () => {
  const env = activeEnv();
  const clock = fakeClock(env, Date.parse('2026-12-07T01:00:00Z'));
  const first = post(env, body(1, { lower: '1.7' }));
  assert.equal(first.ok, true);
  clock.advance(60000);
  const rows = env.specSheet.rows.length;
  for (const [n, extra] of [[2, { op: 'update', lower: '1.65' }], [3, { op: 'disable' }], [4, { op: 'enable', lower: '1.6', upper: '2.1' }]]) {
    const r = post(env, body(n, extra)); // 仍帶舊的 baseTimestamp
    assert.equal(r.ok, false, extra.op);
    assert.deepEqual(r.errors.map((e) => e.field), ['stale'], extra.op);
    assert.equal(r.current.lower, 1.7);
    assert.equal(r.current.timestamp, first.spec.timestamp);
  }
  assert.equal(env.specSheet.rows.length, rows);
  // 停用之後，另一支手機用舊時間戳記想停用或修改 → stale
  const d = post(env, body(5, { op: 'disable', baseTimestamp: first.spec.timestamp }));
  assert.equal(d.ok, true);
  clock.advance(60000);
  const r = post(env, body(6, { op: 'update', baseTimestamp: first.spec.timestamp, lower: '1.65' }));
  assert.deepEqual(r.errors.map((e) => e.field), ['stale']);
  assert.equal(r.current.disabled, true);
});
test('B4 缺少 baseTimestamp、格式錯誤 → 拒絕且不寫入', () => {
  const env = activeEnv();
  for (const [n, bt] of [[1, undefined], [2, 'yesterday'], [3, 12345]]) {
    const r = post(env, body(n, { baseTimestamp: bt }));
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.field === 'baseTimestamp'));
  }
  assert.equal(env.specSheet.rows.length, 4);
});
test('B4 上下限驗證與無變更', () => {
  const env = activeEnv();
  const bad = [
    [{ lower: '' }, 'lower'], [{ lower: '0' }, 'lower'], [{ lower: 'abc' }, 'lower'], [{ upper: '51' }, 'upper'],
    [{ upper: '2.1234' }, 'upper'], [{ lower: '2.2', upper: '2.1' }, 'lower'], [{ lower: '1.6', upper: '2.1' }, 'unchanged'],
  ];
  bad.forEach(([extra, field], i) => {
    const r = post(env, body(i + 1, extra));
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.ok(r.errors.some((e) => e.field === field), JSON.stringify(extra));
  });
  assert.equal(env.specSheet.rows.length, 4);
  // 重新啟用也驗證上下限
  const d = post(env, body(20, { op: 'disable' }));
  const r = post(env, body(21, { op: 'enable', baseTimestamp: d.spec.timestamp, lower: '3', upper: '2' }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'lower'));
});
test('B4 requestId 重送 → duplicate:true，不重寫（update、disable、enable 各一次）', () => {
  const env = activeEnv();
  const a = post(env, body(1));
  const rows = env.specSheet.rows.length;
  const a2 = post(env, body(1));
  assert.equal(a2.ok, true);
  assert.equal(a2.duplicate, true);
  assert.equal(a2.spec.lower, 1.7);
  assert.equal(env.specSheet.rows.length, rows);
  const d = post(env, body(2, { op: 'disable', baseTimestamp: a.spec.timestamp }));
  const d2 = post(env, body(2, { op: 'disable', baseTimestamp: a.spec.timestamp }));
  assert.equal(d2.duplicate, true);
  assert.equal(d2.spec.disabled, true);
  const e = post(env, body(3, { op: 'enable', baseTimestamp: d.spec.timestamp, lower: '1.6', upper: '2.1' }));
  const e2 = post(env, body(3, { op: 'enable', baseTimestamp: d.spec.timestamp, lower: '1.6', upper: '2.1' }));
  assert.equal(e.ok, true);
  assert.equal(e2.duplicate, true);
  assert.equal(env.specSheet.rows.length, rows + 2);
  // 去重在驗證之前：重送時即使 baseTimestamp 已過期，也回 duplicate 而不是 stale
  assert.equal(post(env, body(1)).duplicate, true);
});
test('B4 addSpec 與 specAction 共用 requestId 去重表', () => {
  const env = activeEnv();
  post(env, { action: 'addSpec', requestId: RID(1), product: 'new-1', lower: '1', upper: '2', registrant: '測試甲', confirmUpdate: false });
  const r = post(env, body(1)); // 同一個 requestId
  assert.equal(r.duplicate, true);
  assert.equal(env.specSheet.rows.length, 5);
});
test('B4 specAction 的寫入在鎖內；鎖逾時回「系統忙碌」且不寫入', () => {
  const env = activeEnv({ lockFails: true });
  const r = post(env, body(1));
  assert.equal(r.ok, false);
  assert.equal(env.specSheet.rows.length, 4);
});

test('B3 init.specs 不含停用品名；recentProducts 排除停用品名（其他品名照舊）', () => {
  const env = activeEnv();
  assert.equal(post(env, goodInput({ product: 'abc-1' })).ok, true);
  assert.equal(post(env, goodInput({ product: 'xyz-9', recordId: RID(50), mold: 'm2' })).ok, true);
  let init = get(env, { action: 'init', m: 'H2' });
  assert.deepEqual(init.recentProducts.map((p) => p.product).sort(), ['ABC-1', 'XYZ-9']);
  post(env, body(1, { op: 'disable' }));
  init = get(env, { action: 'init', m: 'H2' });
  assert.deepEqual(init.specs.map((s) => s.product), ['XYZ-9']);
  assert.deepEqual(init.recentProducts.map((p) => p.product), ['XYZ-9']);
});
test('B3 specList：完整清單（含停用）與變更紀錄，不需機台參數', () => {
  const env = activeEnv();
  const d = post(env, body(1, { op: 'disable' }));
  const r = get(env, { action: 'specList' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.specs.map((s) => s.product), ['ABC-1', 'XYZ-9']);
  const abc = r.specs[0];
  assert.equal(abc.disabled, true);
  assert.equal(abc.timestamp, d.spec.timestamp);
  assert.equal(abc.history.length, 3);
  assert.deepEqual(abc.history.map((h) => h.status), ['停用', '', '']);
  assert.equal(r.specs[1].disabled, false);
});

test('B6 addSpec 遇已停用品名：須 confirmUpdate、existing.disabled、儲存後恢復使用中（寫一般列）', () => {
  const env = activeEnv();
  post(env, body(1, { op: 'disable' }));
  const add = (n, extra = {}) => post(env, { action: 'addSpec', requestId: RID(n), product: 'abc-1', lower: '1.5', upper: '2.0', registrant: '測試甲', confirmUpdate: false, ...extra });
  const rows = env.specSheet.rows.length;
  const r = add(2);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'confirmUpdate'));
  assert.equal(r.existing.disabled, true);
  assert.equal(r.existing.lower, 1.6);
  assert.equal(env.specSheet.rows.length, rows);
  const ok = add(3, { confirmUpdate: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.reenabled, true);
  assert.equal(ok.updated, true);
  assert.equal(ok.spec.disabled, false);
  assert.deepEqual(lastRow(env).slice(1), ['ABC-1', 1.5, 2, '測試甲', '', '', '']);
  assert.ok(initSpecs(env).includes('ABC-1'));
});
test('B6 addSpec 遇使用中品名：existing.disabled 為 false、reenabled 為 false；舊前端（3.3 版請求）照常可用', () => {
  const env = activeEnv();
  const base = { action: 'addSpec', requestId: RID(1), product: 'abc-1', lower: '1.5', upper: '2.0', registrant: '測試甲' };
  const r = post(env, { ...base, confirmUpdate: false });
  assert.equal(r.existing.disabled, false);
  const ok = post(env, { ...base, requestId: RID(2), confirmUpdate: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.reenabled, false);
  const n = post(env, { ...base, requestId: RID(3), product: 'brand-new' });
  assert.equal(n.ok, true);
  assert.equal(n.updated, false);
});

test('B7 submit：停用的品名即時送出 → 拒絕（field product）；沒寫入', () => {
  const env = activeEnv();
  post(env, body(1, { op: 'disable' }));
  const r = post(env, goodInput({ product: 'abc-1' }));
  assert.equal(r.ok, false);
  const e = r.errors.find((x) => x.field === 'product');
  assert.ok(e);
  assert.match(e.message, /品名已停用/);
  assert.equal(env.records.rows.length, 1);
});
test('B7 submit：fromQueue:true 接受，規格快照用停用列帶的上下限與時間', () => {
  const env = activeEnv();
  const d = post(env, body(1, { op: 'disable' }));
  const r = post(env, goodInput({ product: 'abc-1', fromQueue: true }));
  assert.equal(r.ok, true);
  const row = env.records.rows[1];
  assert.equal(row[6], 'ABC-1');
  assert.equal(row[13], 1.6); // 厚度下限
  assert.equal(row[14], 2.1); // 厚度上限
  assert.equal(new Date(row[15]).toISOString(), d.spec.timestamp);
});
test('B7 submit：只認布林 true；"true"、1、"1" 不放寬', () => {
  const env = activeEnv();
  post(env, body(1, { op: 'disable' }));
  for (const [i, v] of [[1, 'true'], [2, 1], [3, '1'], [4, 'yes'], [5, false], [6, null]]) {
    const r = post(env, goodInput({ product: 'abc-1', fromQueue: v, recordId: RID(100 + i) }));
    assert.equal(r.ok, false, String(v));
    assert.ok(r.errors.some((x) => x.field === 'product'), String(v));
  }
  assert.equal(env.records.rows.length, 1);
});
test('B7 submit：從未存在的品名仍是舊錯誤（即使 fromQueue:true）；重新啟用後即時送出恢復', () => {
  const env = activeEnv();
  const r = post(env, goodInput({ product: 'never-1', fromQueue: true }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((x) => x.field === 'product' && x.message === '品名不在規格清單'));
  const d = post(env, body(1, { op: 'disable' }));
  post(env, body(2, { op: 'enable', baseTimestamp: d.spec.timestamp, lower: '1.6', upper: '2.1' }));
  assert.equal(post(env, goodInput({ product: 'abc-1', recordId: RID(77) })).ok, true);
});
test('B7 Logic 層獨立：validateSubmission 對停用品名只有布林 true 放行', () => {
  const specs = L.latestSpecs([[T1, 'D-1', 1, 2, '甲', '停用']]).specs;
  const base = {
    recordId: uid(), machine: 'H2', inspector: '測試甲', category: '巡檢', product: 'D-1', mold: 'M1', tempUpper: '1',
    tempLower1: '1', tempLower2: '1', tempLower3: '1', thicknessMin: '1.2', thicknessMax: '1.5', defects: [], judgment: 'OK',
    clientTime: '2026-12-04T09:30:00+08:00',
  };
  const c = { machines: new Set(['H2']), inspectors: new Set(['測試甲']), specs };
  assert.equal(L.validateSubmission(base, c).ok, false);
  assert.equal(L.validateSubmission({ ...base, fromQueue: 'true' }, c).ok, false);
  assert.equal(L.validateSubmission({ ...base, fromQueue: 1 }, c).ok, false);
  assert.equal(L.validateSubmission({ ...base, fromQueue: true }, c).ok, true);
});

test('3.4 setupSheets：「品名規格」F1 為空白才補「狀態」；已有別的值不覆蓋；分頁沒有標題列不動', () => {
  const env = activeEnv();
  env.ctx.setupSheets();
  assert.equal(env.specSheet.rows[0][5], '狀態');
  const env2 = activeEnv();
  env2.specSheet.rows[0][5] = '備註';
  env2.ctx.setupSheets();
  assert.equal(env2.specSheet.rows[0][5], '備註');
  const env3 = activeEnv({ specRows: [] });
  env3.ctx.setupSheets();
  assert.equal(env3.specSheet.rows.length, 0);
});
test('3.4 寫入時 F1 空白就補標題；寫標題失敗（例如表格範圍外）不影響寫入資料列', () => {
  const env = activeEnv();
  const orig = env.specSheet.getRange.bind(env.specSheet);
  env.specSheet.getRange = (r, c, nr, nc) => {
    const rg = orig(r, c, nr, nc);
    if (r === 1 && c === 6) return { ...rg, setValues() { throw new Error('範圍外'); } };
    return rg;
  };
  const r = post(env, body(1));
  assert.equal(r.ok, true);
  assert.equal(env.specSheet.rows.length, 5);
  assert.equal(env.specSheet.rows[0][5], undefined);
  assert.ok(env.log.errors.length > 0);
});
test('3.4 規格分頁有 Google 表單 4 欄列、舊 5 欄列：init、specList 都正常', () => {
  const env = activeEnv({ specRows: [
    ['時間戳記', '品名', '下限', '上限'],
    [T1, 'Form-1', 1, 2],
    [T2, '中文 品名', 1, 2, '測試甲'],
    [T3, 'Six-1', 1, 2, '測試甲', ''],
  ] });
  assert.deepEqual(initSpecs(env).sort(), ['FORM-1', 'SIX-1', '中文 品名'].sort());
  const l = get(env, { action: 'specList' });
  assert.equal(l.specs.length, 3);
  // 中文品名也能停用
  const cn = l.specs.find((s) => s.product === '中文 品名');
  const r = post(env, body(1, { product: '中文 品名', op: 'disable', baseTimestamp: cn.timestamp }));
  assert.equal(r.ok, true);
  assert.ok(!initSpecs(env).includes('中文 品名'));
});
test('B4 樂觀鎖嚴格相等：舊列時間 T，另一支手機在 T+500ms 寫了新列，帶舊 baseTimestamp 的 update 被拒（stale）', () => {
  const env = activeEnv();
  const clock = fakeClock(env, T3.getTime() + 500);
  const first = post(env, body(1, { lower: '1.7' })); // 新列時間 T+500ms
  assert.equal(first.ok, true);
  const r = post(env, body(2, { lower: '1.65' })); // 仍帶 T
  assert.deepEqual(r.errors.map((e) => e.field), ['stale']);
  assert.equal(env.specSheet.rows.length, 5);
  clock.advance(1);
  assert.equal(post(env, body(3, { baseTimestamp: first.spec.timestamp, lower: '1.65' })).ok, true); // 用 specList 讀到的值才通過
});
