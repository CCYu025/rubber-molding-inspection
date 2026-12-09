import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../web/core.js';
import Logic from '../web/logic.js';

const uid = (d) => [d.repeat(8), d.repeat(4), '4' + d.repeat(3), '8' + d.repeat(3), d.repeat(12)].join('-');
const UUID_A = uid('1');
const UUID_B = uid('2');
const NOW = new Date('2026-12-05T01:02:03.000Z');

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}
function brokenStorage() {
  const boom = () => { throw new Error('quota'); };
  return { getItem: boom, setItem: boom, removeItem: boom };
}

const INIT = {
  ok: true,
  machine: 'H2',
  inspectors: ['測試員A', '測試員B'],
  specs: [
    { product: 'TEST-A100', lower: 1.75, upper: 1.95, timestamp: '2026-12-03T18:00:00.000Z', invalid: false },
    { product: 'TEST-B200', lower: 3.6, upper: 4, timestamp: '2026-12-02T17:30:00.000Z', invalid: false },
    { product: 'TEST-C300', lower: 2.3, upper: 2.1, timestamp: '2026-12-03T19:00:00.000Z', invalid: true },
  ],
  skipped: [],
  formUrl: '',
};
const ctx = core.buildCtx(INIT);

function fullForm(over = {}) {
  return {
    recordId: UUID_A, machine: 'H2', inspector: '測試員A', category: '首模', product: 'TEST-A100',
    mold: 'twg-10', tempUpper: '165', tempLower1: '160', tempLower2: '161', tempLower3: '162.5',
    thicknessMin: '1.85', thicknessMax: '1.95', membraneMin: '', membraneMax: '',
    defects: ['塞孔', '針孔拉傷'], judgment: 'OK', abnormal: '', measure: '', ...over,
  };
}
function payloadN(n) {
  return core.buildPayload(fullForm({ recordId: uid(String(n)) }), NOW, () => UUID_A);
}

// 逾時機制失效時，讓測試以失敗結束而不是掛住
const within = (p, ms = 1500) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('測試逾時：被測程式沒有在時限內回傳')), ms))]);

// ---------- parseMachineParam（A1） ----------
test('A1 parseMachineParam：缺少 m 回 null', () => {
  assert.equal(core.parseMachineParam(''), null);
  assert.equal(core.parseMachineParam('?x=1'), null);
  assert.equal(core.parseMachineParam('?m='), null);
  assert.equal(core.parseMachineParam(undefined), null);
});
test('A1 parseMachineParam：格式錯回 null', () => {
  for (const s of ['?m=../', '?m=H 2', '?m=H-2', '?m=ABCDEFGHI', '?m=%3Cscript%3E', '?m=H2%00']) {
    assert.equal(core.parseMachineParam(s), null, s);
  }
});
test('A1 parseMachineParam：大小寫與全形正規化', () => {
  assert.equal(core.parseMachineParam('?m=H2'), 'H2');
  assert.equal(core.parseMachineParam('?m=h2'), 'H2');
  assert.equal(core.parseMachineParam('?m=' + encodeURIComponent('Ｈ２')), 'H2');
  assert.equal(core.parseMachineParam('?m=%20g1%20'), 'G1');
});
test('A1 parseMachineParam：多個 m 取第一個；其他參數不影響', () => {
  assert.equal(core.parseMachineParam('?a=1&m=h3&m=h4'), 'H3');
});

// ---------- buildCtx ----------
test('buildCtx：轉成 Set 與以正規化品名為鍵的 specs', () => {
  assert.ok(ctx.machines.has('H2'));
  assert.ok(ctx.inspectors.has('測試員A'));
  assert.ok(ctx.specs['TEST-A100']);
  assert.equal(Object.keys(ctx.specs).length, 3);
});
test('buildCtx：壞資料不拋錯', () => {
  for (const bad of [null, undefined, 5, 'x', {}, { inspectors: 'x', specs: 3 }]) {
    const c = core.buildCtx(bad);
    assert.equal(c.machines.size, 0);
    assert.equal(c.inspectors.size, 0);
    assert.deepEqual(c.specs, {});
  }
});
test('buildCtx：品名鍵正規化（小寫規格列也能對上）', () => {
  const c = core.buildCtx({ machine: 'h2', inspectors: [], specs: [{ product: 'ａｂｃ', lower: 1, upper: 2 }] });
  assert.ok(c.specs.ABC);
  assert.ok(c.machines.has('H2'));
});

// ---------- buildPayload ----------
test('buildPayload：欄位與 clientTime ISO 8601', () => {
  const p = core.buildPayload(fullForm(), NOW, () => UUID_B);
  assert.equal(p.action, 'submit');
  assert.equal(p.recordId, UUID_A);
  assert.equal(p.clientTime, '2026-12-05T01:02:03.000Z');
  assert.equal(p.mold, 'TWG-10');
  assert.equal(p.tempUpper, 165);
  assert.equal(p.thicknessMin, 1.85);
  assert.equal(p.thicknessMax, 1.95);
  assert.equal(p.tempLower2, 161);
  assert.equal(p.tempLower, undefined);
  assert.equal(p.thickness, undefined);
});
test('buildPayload：沒有 recordId 時用 uuidFn', () => {
  const p = core.buildPayload(fullForm({ recordId: '' }), NOW, () => UUID_B);
  assert.equal(p.recordId, UUID_B);
});
test('buildPayload：產生的 payload 通過 validateSubmission', () => {
  const r = Logic.validateSubmission(core.buildPayload(fullForm(), NOW, () => UUID_A), ctx);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});
test('buildPayload：非數字保留原字串讓驗證指出錯誤；不修改傳入表單', () => {
  const f = fullForm({ tempUpper: 'abc' });
  const copy = JSON.stringify(f);
  const p = core.buildPayload(f, NOW, () => UUID_A);
  assert.equal(p.tempUpper, 'abc');
  assert.equal(JSON.stringify(f), copy);
  p.defects.push('x');
  assert.equal(f.defects.length, 2);
});

// ---------- missingFields ----------
test('missingFields：完整表單回空陣列', () => {
  assert.deepEqual(core.missingFields(fullForm(), ctx), []);
});
test('missingFields：判定未選、溫度空白、品名不在清單都列出', () => {
  const f = fullForm({ judgment: '', tempUpper: '', product: 'NOPE' });
  assert.deepEqual(core.missingFields(f, ctx), ['product', 'tempUpper', 'judgment']);
});
test('missingFields：順序依畫面（全空表單）', () => {
  const f = core.newForm('H2', () => UUID_A);
  assert.deepEqual(core.missingFields(f, ctx), [
    'inspector', 'category', 'product', 'mold', 'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'judgment',
  ]);
});
test('missingFields：不把 recordId、clientTime 當缺項', () => {
  const f = fullForm({ recordId: '' });
  assert.deepEqual(core.missingFields(f, ctx), []);
});
test('missingFields：人員不在名單、厚度 0、模號空白', () => {
  const f = fullForm({ inspector: '路人', thicknessMin: '0', mold: '  ' });
  assert.deepEqual(core.missingFields(f, ctx), ['inspector', 'mold', 'thicknessMin']);
});
test('missingFields：外觀不選不算缺項（A7）', () => {
  assert.deepEqual(core.missingFields(fullForm({ defects: [] }), ctx), []);
});
test('missingFields：異常內容與處置可空白（A6）；NG 也可', () => {
  assert.deepEqual(core.missingFields(fullForm({ judgment: 'NG', abnormal: '', measure: '' }), ctx), []);
});
test('missingFields：機台不在 ctx 時列出 machine', () => {
  assert.deepEqual(core.missingFields(fullForm({ machine: 'Z9' }), ctx), ['machine']);
});
test('formErrors：回傳欄位與訊息', () => {
  const e = core.formErrors(fullForm({ judgment: '' }), ctx, NOW);
  assert.equal(e.length, 1);
  assert.equal(e[0].field, 'judgment');
  assert.ok(e[0].message);
});

// ---------- newForm / resetForNext ----------
test('newForm：預設都空白、判定未選', () => {
  const f = core.newForm('H2', () => UUID_A);
  assert.equal(f.machine, 'H2');
  assert.equal(f.judgment, '');
  assert.equal(f.category, '');
  assert.deepEqual(f.defects, []);
  assert.equal(f.recordId, UUID_A);
});
test('resetForNext：保留機台、人員、類別、模號', () => {
  const r = core.resetForNext(fullForm(), () => UUID_B);
  assert.equal(r.machine, 'H2');
  assert.equal(r.inspector, '測試員A');
  assert.equal(r.category, '首模');
  assert.equal(r.mold, 'twg-10');
});
test('resetForNext：品名、溫度、厚度、外觀、判定、異常、處置清空', () => {
  const r = core.resetForNext(fullForm({ abnormal: 'x', measure: 'y', judgment: 'NG' }), () => UUID_B);
  assert.equal(r.product, '');
  assert.equal(r.tempUpper, '');
  for (const k of ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) assert.equal(r[k], '', k);
  assert.deepEqual(r.defects, []);
  assert.equal(r.judgment, '');
  assert.equal(r.abnormal, '');
  assert.equal(r.measure, '');
});
test('resetForNext：recordId 換新；預設用 crypto.randomUUID', () => {
  assert.equal(core.resetForNext(fullForm(), () => UUID_B).recordId, UUID_B);
  const r = core.resetForNext(fullForm());
  assert.notEqual(r.recordId, UUID_A);
  assert.match(r.recordId, /^[0-9a-f-]{36}$/);
});
test('resetForNext：不修改原表單、不共用陣列', () => {
  const f = fullForm();
  const r = core.resetForNext(f, () => UUID_B);
  r.defects.push('塞孔');
  assert.equal(f.defects.length, 2);
  assert.equal(f.product, 'TEST-A100');
});

// ---------- classifyResponse ----------
test('A8 classifyResponse：null 與非物件 → retry', () => {
  for (const v of [null, undefined, 'x', 5, true, [], ['ok']]) assert.equal(core.classifyResponse(v), 'retry');
});
test('A8 classifyResponse：ok:true 與 duplicate → ok', () => {
  assert.equal(core.classifyResponse({ ok: true }), 'ok');
  assert.equal(core.classifyResponse({ ok: true, duplicate: true }), 'ok');
});
test('A8 classifyResponse：ok:false 帶 errors → rejected', () => {
  assert.equal(core.classifyResponse({ ok: false, error: 'x', errors: [{ field: 'inspector', message: 'm' }] }), 'rejected');
});
test('A8 classifyResponse：ok:false 不帶 errors（系統忙碌、伺服器錯誤）→ retry', () => {
  assert.equal(core.classifyResponse({ ok: false, error: '系統忙碌中，請稍後再試' }), 'retry');
  assert.equal(core.classifyResponse({ ok: false, error: '伺服器錯誤，請稍後再試' }), 'retry');
  assert.equal(core.classifyResponse({ ok: false, errors: 'x' }), 'retry');
});
test('A8 classifyResponse：缺少 ok 欄位 → retry', () => {
  assert.equal(core.classifyResponse({}), 'retry');
  assert.equal(core.classifyResponse({ ok: 'true' }), 'retry');
});
test('classifyInit：ok、機台錯誤、其他失敗', () => {
  assert.equal(core.classifyInit(INIT), 'ok');
  assert.equal(core.classifyInit({ ok: false, error: '機台號碼無效或不在機台清單' }), 'machine-error');
  assert.equal(core.classifyInit({ ok: false, error: '伺服器錯誤，請稍後再試' }), 'failed');
  assert.equal(core.classifyInit(null), 'failed');
  assert.equal(core.classifyInit({ ok: true }), 'failed');
});
test('rejectReason：優先 errors 訊息，其次 error，最後預設', () => {
  assert.equal(core.rejectReason({ ok: false, errors: [{ message: 'a' }, { message: 'b' }] }), 'a；b');
  assert.equal(core.rejectReason({ ok: false, error: 'e' }), 'e');
  assert.ok(core.rejectReason(null));
  assert.ok(core.rejectReason({ ok: false, errors: [] }));
});

// ---------- 快取（A9 離線資料） ----------
test('快取：存取與取得時間', () => {
  const s = fakeStorage();
  assert.equal(core.loadCache(s, 'H2'), null);
  assert.equal(core.saveCache(s, 'H2', INIT, 1234), true);
  const c = core.loadCache(s, 'H2');
  assert.equal(c.savedAt, 1234);
  assert.deepEqual(c.init, INIT);
  assert.equal(core.loadCache(s, 'H3'), null);
});
test('快取：鍵以 rmi: 開頭', () => {
  const s = fakeStorage();
  core.saveCache(s, 'H2', INIT, 1);
  core.createQueue(s).add(payloadN(1));
  core.saveLastTemps(s, 'H2', { tempUpper: 1, tempLower1: 2, tempLower2: 3, tempLower3: 4 });
  core.saveInspector(s, '測試員A');
  for (const k of s.m.keys()) assert.ok(k.startsWith('rmi:'), k);
});
test('快取：壞 JSON 當作沒有資料', () => {
  const s = fakeStorage({ 'rmi:cache:H2': '{壞掉' });
  assert.equal(core.loadCache(s, 'H2'), null);
});
test('快取：結構不符（不是物件、缺欄位、init 不合格）當作沒有資料', () => {
  for (const v of ['null', '5', '"x"', '[]', '{}', '{"savedAt":1}', '{"savedAt":"a","init":{}}',
    JSON.stringify({ savedAt: 1, init: { ok: false } })]) {
    assert.equal(core.loadCache(fakeStorage({ 'rmi:cache:H2': v }), 'H2'), null, v);
  }
});
test('快取：dropCache 刪除該機台，不影響其他機台', () => {
  const s = fakeStorage();
  core.saveCache(s, 'H2', INIT, 1);
  core.saveCache(s, 'H3', INIT, 1);
  core.dropCache(s, 'H2');
  assert.equal(core.loadCache(s, 'H2'), null);
  assert.notEqual(core.loadCache(s, 'H3'), null);
});
test('快取：storage 丟例外時不讓頁面掛掉', () => {
  const s = brokenStorage();
  assert.equal(core.loadCache(s, 'H2'), null);
  assert.equal(core.saveCache(s, 'H2', INIT, 1), false);
  assert.doesNotThrow(() => core.dropCache(s, 'H2'));
  assert.equal(core.createQueue(s).pendingCount(), 0);
  assert.deepEqual(core.lastTemps(s, 'H2'), NO_TEMPS);
  assert.equal(core.loadInspector(s), '');
});

// ---------- 上一筆溫度、人員 ----------
const NO_TEMPS = { tempUpper: null, tempLower1: null, tempLower2: null, tempLower3: null };
test('lastTemps：存取、每台機台各自記住', () => {
  const s = fakeStorage();
  assert.deepEqual(core.lastTemps(s, 'H2'), NO_TEMPS);
  assert.equal(core.saveLastTemps(s, 'H2', { tempUpper: '165', tempLower1: 160.5, tempLower2: '161', tempLower3: 162 }), true);
  assert.deepEqual(core.lastTemps(s, 'H2'), { tempUpper: 165, tempLower1: 160.5, tempLower2: 161, tempLower3: 162 });
  assert.deepEqual(core.lastTemps(s, 'H3'), NO_TEMPS);
});
test('lastTemps：非數字不儲存；壞 JSON 當作沒有', () => {
  const s = fakeStorage({ 'rmi:temps:H2': 'oops' });
  assert.equal(core.saveLastTemps(s, 'H2', { tempUpper: 'x', tempLower1: 1, tempLower2: 1, tempLower3: 1 }), false);
  assert.equal(core.saveLastTemps(s, 'H2', { tempUpper: 1, tempLower1: 1, tempLower2: 1, tempLower3: '' }), false);
  assert.deepEqual(core.lastTemps(s, 'H2'), NO_TEMPS);
});
test('loadInspector / saveInspector：記住上次選擇；壞資料回空字串', () => {
  const s = fakeStorage();
  assert.equal(core.loadInspector(s), '');
  core.saveInspector(s, '測試員B');
  assert.equal(core.loadInspector(s), '測試員B');
  assert.equal(core.loadInspector(fakeStorage({ 'rmi:inspector': '{x' })), '');
  assert.equal(core.loadInspector(fakeStorage({ 'rmi:inspector': '5' })), '');
});

// ---------- stepValue ----------
test('stepValue：有目前值就用目前值', () => {
  assert.equal(core.stepValue('170', 165, 1), 171);
  assert.equal(core.stepValue(170, 165, -1), 169);
});
test('stepValue：空白時以上一筆為起點', () => {
  assert.equal(core.stepValue('', 165, 1), 166);
  assert.equal(core.stepValue('  ', 165, -1), 164);
  assert.equal(core.stepValue('abc', '165', 1), 166);
});
test('stepValue：都空白回 null', () => {
  assert.equal(core.stepValue('', null, 1), null);
  assert.equal(core.stepValue('', undefined, -1), null);
  assert.equal(core.stepValue('', '', 1), null);
});
test('stepValue：小數不累積浮點誤差；可為負數；全形數字可解析', () => {
  assert.equal(core.stepValue('0.1', null, 0.2), 0.3);
  assert.equal(core.stepValue('0', null, -1), -1);
  assert.equal(core.stepValue('１６５', null, 1), 166);
  assert.equal(core.stepValue('1.15', null, 1), 2.15);
});

// ---------- 佇列 ----------
test('A9 createQueue：add、list、計數；同 recordId 不重複加入', () => {
  const q = core.createQueue(fakeStorage());
  const p1 = payloadN(1);
  assert.equal(q.add(p1), true);
  assert.equal(q.add(p1), true);
  assert.equal(q.list().length, 1);
  assert.equal(q.pendingCount(), 1);
  assert.equal(q.rejectedCount(), 0);
  assert.deepEqual(q.list()[0].payload, p1);
});
test('A9 createQueue：保持加入順序', () => {
  const q = core.createQueue(fakeStorage());
  [3, 1, 2].forEach((n) => q.add(payloadN(n)));
  assert.deepEqual(q.list().map((e) => e.id.slice(-1)), ['3', '1', '2']);
});
test('A9 createQueue：markRejected 與 remove', () => {
  const q = core.createQueue(fakeStorage());
  q.add(payloadN(1)); q.add(payloadN(2));
  const id1 = q.list()[0].id;
  q.markRejected(id1, '人員停用');
  assert.equal(q.pendingCount(), 1);
  assert.equal(q.rejectedCount(), 1);
  assert.equal(q.list()[0].reason, '人員停用');
  q.remove(id1);
  assert.equal(q.list().length, 1);
  assert.equal(q.rejectedCount(), 0);
});
test('A9 createQueue：重新建立（模擬重新整理）資料仍在', () => {
  const s = fakeStorage();
  core.createQueue(s).add(payloadN(1));
  assert.equal(core.createQueue(s).pendingCount(), 1);
});
test('A9 createQueue：壞 JSON 與壞項目當作沒有資料', () => {
  assert.equal(core.createQueue(fakeStorage({ 'rmi:queue': '{{' })).list().length, 0);
  assert.equal(core.createQueue(fakeStorage({ 'rmi:queue': '{"a":1}' })).list().length, 0);
  const good = { id: 'x', payload: { a: 1 }, status: 'pending', reason: '' };
  const q = core.createQueue(fakeStorage({ 'rmi:queue': JSON.stringify([null, 5, { id: 1 }, good, { ...good, status: 'weird' }]) }));
  assert.equal(q.list().length, 1);
});
test('A9 createQueue：storage 寫入失敗時 add 回 false（不假裝已存）', () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  s.setItem = () => { throw new Error('quota'); };
  assert.equal(q.add(payloadN(1)), false);
});

// ---------- flushQueue ----------
function queueWith(...ns) {
  const q = core.createQueue(fakeStorage());
  ns.forEach((n) => q.add(payloadN(n)));
  return q;
}
test('A9 flushQueue：成功的移除', async () => {
  const q = queueWith(1, 2);
  const r = await core.flushQueue(q, async () => ({ ok: true }));
  assert.deepEqual(r, { sent: 2, rejected: 0, remaining: 0 });
  assert.equal(q.list().length, 0);
});
test('A8 flushQueue：duplicate 也移除', async () => {
  const q = queueWith(1);
  const r = await core.flushQueue(q, async () => ({ ok: true, duplicate: true }));
  assert.equal(r.sent, 1);
  assert.equal(q.list().length, 0);
});
test('A9 flushQueue：驗證錯誤標記退回、保留原因、不再自動重送', async () => {
  const q = queueWith(1);
  const rej = async () => ({ ok: false, error: 'x', errors: [{ field: 'inspector', message: '檢查人員不在啟用名單' }] });
  const r = await core.flushQueue(q, rej);
  assert.deepEqual(r, { sent: 0, rejected: 1, remaining: 0 });
  assert.equal(q.rejectedCount(), 1);
  assert.equal(q.list()[0].reason, '檢查人員不在啟用名單');
  let calls = 0;
  await core.flushQueue(q, async () => { calls++; return { ok: true }; });
  assert.equal(calls, 0);
  assert.equal(q.rejectedCount(), 1);
});
test('A9 flushQueue：可重試錯誤保留，且停止本輪', async () => {
  const q = queueWith(1, 2, 3);
  let calls = 0;
  const r = await core.flushQueue(q, async () => { calls++; return { ok: false, error: '系統忙碌中，請稍後再試' }; });
  assert.equal(calls, 1);
  assert.deepEqual(r, { sent: 0, rejected: 0, remaining: 3 });
  assert.equal(q.pendingCount(), 3);
});
test('A9 flushQueue：網路錯誤（null、拋例外）保留', async () => {
  const q = queueWith(1);
  await core.flushQueue(q, async () => null);
  assert.equal(q.pendingCount(), 1);
  await core.flushQueue(q, async () => { throw new Error('offline'); });
  assert.equal(q.pendingCount(), 1);
});
test('A9 flushQueue：中途失敗停止本輪；成功的已移除、其餘留下且順序不變', async () => {
  const q = queueWith(1, 2, 3, 4);
  const seen = [];
  const r = await core.flushQueue(q, async (p) => {
    seen.push(p.recordId.slice(-1));
    return p.recordId.endsWith('3') ? null : { ok: true };
  });
  assert.deepEqual(seen, ['1', '2', '3']);
  assert.deepEqual(r, { sent: 2, rejected: 0, remaining: 2 });
  assert.deepEqual(q.list().map((e) => e.id.slice(-1)), ['3', '4']);
});
test('A9 flushQueue：退回後繼續送下一筆', async () => {
  const q = queueWith(1, 2);
  const r = await core.flushQueue(q, async (p) =>
    p.recordId.endsWith('1') ? { ok: false, errors: [{ message: 'm' }] } : { ok: true });
  assert.deepEqual(r, { sent: 1, rejected: 1, remaining: 0 });
});
test('A9 flushQueue：依加入順序逐筆送（序列、非並行）', async () => {
  const q = queueWith(2, 1, 3);
  let active = 0, maxActive = 0;
  const order = [];
  await core.flushQueue(q, async (p) => {
    active++; maxActive = Math.max(maxActive, active);
    order.push(p.recordId.slice(-1));
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return { ok: true };
  });
  assert.deepEqual(order, ['2', '1', '3']);
  assert.equal(maxActive, 1);
});
test('A8 flushQueue：並行呼叫只送一次，第二次立即回傳', async () => {
  const q = queueWith(1, 2);
  const sentIds = [];
  const send = async (p) => {
    sentIds.push(p.recordId);
    await new Promise((r) => setTimeout(r, 10));
    return { ok: true };
  };
  const [a, b] = await Promise.all([core.flushQueue(q, send), core.flushQueue(q, send)]);
  assert.equal(sentIds.length, 2);
  assert.equal(new Set(sentIds).size, 2);
  assert.equal(a.sent + b.sent, 2);
  assert.equal(b.sent, 0);
  assert.equal(b.skipped, true);
});
test('A8 flushQueue：結束後（含失敗）可再次執行', async () => {
  const q = queueWith(1);
  await core.flushQueue(q, async () => null);
  const r = await core.flushQueue(q, async () => ({ ok: true }));
  assert.equal(r.sent, 1);
});
test('A8 flushQueue：重送的 payload 與原始相同（3.3 期起只多一個 fromQueue:true，佇列內存的紀錄不變）', async () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  const original = payloadN(1);
  const snapshot = JSON.stringify({ ...original, fromQueue: true });
  q.add(original);
  const got = [];
  await core.flushQueue(core.createQueue(s), async (p) => { got.push(JSON.stringify(p)); return null; });
  await core.flushQueue(core.createQueue(s), async (p) => { got.push(JSON.stringify(p)); return { ok: true }; });
  assert.deepEqual(got, [snapshot, snapshot]);
  assert.ok(!('fromQueue' in original));
});
test('A9 flushQueue：空佇列不呼叫 sendFn', async () => {
  let calls = 0;
  const r = await core.flushQueue(core.createQueue(fakeStorage()), async () => { calls++; });
  assert.equal(calls, 0);
  assert.deepEqual(r, { sent: 0, rejected: 0, remaining: 0 });
});

// ---------- 網路層（可注入 fetch） ----------
const okResp = (obj) => async () => ({ text: async () => JSON.stringify(obj) });
test('A9 postSubmit：以 text/plain 傳 JSON；成功回傳解析結果', async () => {
  let seen;
  const r = await core.postSubmit(async (url, opts) => {
    seen = { url, opts };
    return { text: async () => '{"ok":true}' };
  }, 'https://example.test/exec', { a: 1 }, 1000);
  assert.deepEqual(r, { ok: true });
  assert.equal(seen.opts.method, 'POST');
  assert.equal(seen.opts.headers['Content-Type'], 'text/plain;charset=utf-8');
  assert.equal(seen.opts.body, '{"a":1}');
});
test('A9 postSubmit：網路錯誤 → null', async () => {
  assert.equal(await core.postSubmit(async () => { throw new TypeError('Failed to fetch'); }, 'u', {}, 1000), null);
});
test('A9 postSubmit：回應不是 JSON（例如 HTML 錯誤頁）→ null', async () => {
  assert.equal(await core.postSubmit(async () => ({ text: async () => '<html>' }), 'u', {}, 1000), null);
});
test('A9 postSubmit：逾時以 AbortController 中止 → null', async () => {
  const fetchFn = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const r = await within(core.postSubmit(fetchFn, 'u', {}, 30));
  assert.equal(r, null);
});
test('fetchInit：URL 帶 action 與編碼後的機台；成功回傳資料', async () => {
  let url;
  const r = await core.fetchInit(async (u) => { url = u; return { text: async () => JSON.stringify(INIT) }; },
    'https://example.test/exec', 'H2', 1000);
  assert.equal(url, 'https://example.test/exec?action=init&m=H2');
  assert.equal(core.classifyInit(r), 'ok');
});
test('fetchInit：失敗 → null', async () => {
  assert.equal(await core.fetchInit(async () => { throw new Error('x'); }, 'u', 'H2', 1000), null);
  assert.equal(await core.fetchInit(okResp('not-an-object-but-json'), 'u', 'H2', 1000), 'not-an-object-but-json');
  assert.equal(core.classifyInit('not-an-object-but-json'), 'failed');
});

// ---------- 品名搜尋與連結 ----------
test('A2 searchProducts：以 normalizeText 比對「包含」', () => {
  assert.deepEqual(core.searchProducts(INIT.specs, 'a1').map((s) => s.product), ['TEST-A100']);
  assert.deepEqual(core.searchProducts(INIT.specs, 'ｔｅｓｔ').length, 3);
  assert.deepEqual(core.searchProducts(INIT.specs, '  b2 ').map((s) => s.product), ['TEST-B200']);
});
test('A2 searchProducts：無結果回空陣列；空查詢列出全部', () => {
  assert.deepEqual(core.searchProducts(INIT.specs, 'zzz'), []);
  assert.equal(core.searchProducts(INIT.specs, '').length, 3);
  assert.deepEqual(core.searchProducts(null, 'a'), []);
});
test('A2 searchProducts：最多 50 筆', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ product: 'P' + String(i).padStart(3, '0'), lower: 1, upper: 2 }));
  assert.equal(core.searchProducts(many, 'p').length, 50);
  assert.equal(core.searchProducts(many, 'p', 5).length, 5);
});

// ---------- 第二輪修正：送出流程、拒絕訊息、逾時 ----------
const neverResolves = () => new Promise(() => {});
test('A8 classifyResponse：ok:false 帶空陣列 errors → retry（沒有理由的拒絕不進退回區）', () => {
  assert.equal(core.classifyResponse({ ok: false, error: 'x', errors: [] }), 'retry');
});
test('A9 flushQueue：空 errors 的拒絕視為可重試，保留在佇列', async () => {
  const q = queueWith(1);
  const r = await core.flushQueue(q, async () => ({ ok: false, errors: [] }));
  assert.deepEqual(r, { sent: 0, rejected: 0, remaining: 1 });
  assert.equal(q.rejectedCount(), 0);
});
test('A9 postSubmit：逾時一定會回傳 null（計時器失效時此測試會失敗而非掛住）', async () => {
  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('a'))));
  assert.equal(await within(core.postSubmit(hang, 'u', {}, 20)), null);
  assert.equal(await within(core.fetchInit(hang, 'u', 'H2', 20)), null);
});
test('A9 postSubmit：fetch 完全不回應也不抓得到 signal 時，逾時測試會判失敗（within 守門）', async () => {
  await assert.rejects(within(neverResolves(), 50), /測試逾時/);
});

function submitCase(sendFn, payload = payloadN(1)) {
  const q = core.createQueue(fakeStorage());
  return core.submitOrQueue(payload, sendFn, q).then((r) => ({ r, q, payload }));
}
test('A9 submitOrQueue：網路錯誤（null）→ queued，佇列多一筆且 payload 相同', async () => {
  const { r, q, payload } = await submitCase(async () => null);
  assert.equal(r.kind, 'queued');
  assert.equal(q.pendingCount(), 1);
  assert.deepEqual(q.list()[0].payload, payload);
});
test('A9 submitOrQueue：sendFn 拋例外 → queued', async () => {
  const { r, q } = await submitCase(async () => { throw new Error('offline'); });
  assert.equal(r.kind, 'queued');
  assert.equal(q.pendingCount(), 1);
});
test('A9 submitOrQueue：逾時（真的走 postSubmit 與 AbortController）→ queued', async () => {
  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('a'))));
  const { r, q } = await within(submitCase((p) => core.postSubmit(hang, 'u', p, 20)));
  assert.equal(r.kind, 'queued');
  assert.equal(q.pendingCount(), 1);
});
test('A9 submitOrQueue：回應不是 JSON → queued', async () => {
  const { r, q } = await submitCase((p) => core.postSubmit(async () => ({ text: async () => '<html>' }), 'u', p, 1000));
  assert.equal(r.kind, 'queued');
  assert.equal(q.pendingCount(), 1);
});
test('A9 submitOrQueue：ok:false 不帶 errors（忙碌、伺服器錯誤）→ queued', async () => {
  for (const res of [{ ok: false, error: '系統忙碌中，請稍後再試' }, { ok: false, error: 'x', errors: [] }]) {
    const { r, q } = await submitCase(async () => res);
    assert.equal(r.kind, 'queued');
    assert.equal(q.pendingCount(), 1);
  }
});
test('A4 submitOrQueue：帶 errors → rejected，佇列不變，錯誤訊息帶回', async () => {
  const { r, q } = await submitCase(async () => ({ ok: false, errors: [{ field: 'inspector', message: '檢查人員不在啟用名單' }] }));
  assert.equal(r.kind, 'rejected');
  assert.deepEqual(r.errors, [{ field: 'inspector', message: '檢查人員不在啟用名單' }]);
  assert.equal(q.list().length, 0);
});
test('A8 submitOrQueue：ok 與 duplicate → ok，不進佇列', async () => {
  for (const res of [{ ok: true }, { ok: true, duplicate: true }]) {
    const { r, q } = await submitCase(async () => res);
    assert.equal(r.kind, 'ok');
    assert.equal(q.list().length, 0);
  }
});
test('A9 submitOrQueue：需重試但本機存不下 → queue-failed（呼叫端不得重置表單）', async () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  s.setItem = () => { throw new Error('quota'); };
  const r = await core.submitOrQueue(payloadN(1), async () => null, q);
  assert.equal(r.kind, 'queue-failed');
});
test('A9 submitOrQueue：只送出一次 sendFn，且傳入原 payload', async () => {
  let calls = 0, got;
  await submitCase(async (p) => { calls++; got = p; return { ok: true }; });
  assert.equal(calls, 1);
  assert.deepEqual(got, payloadN(1));
});

test('rejectionErrors：保留欄位與訊息', () => {
  assert.deepEqual(core.rejectionErrors({ ok: false, errors: [{ field: 'product', message: 'm1' }, { field: 'mold', message: 'm2' }] }),
    [{ field: 'product', message: 'm1' }, { field: 'mold', message: 'm2' }]);
});
test('rejectionErrors：項目沒有 message → 通用訊息，含後端 error 文字', () => {
  const r = core.rejectionErrors({ ok: false, error: '某原因', errors: [{ field: 'x' }, null, 5, { message: '' }] });
  assert.equal(r.length, 1);
  assert.equal(r[0].field, '');
  assert.equal(r[0].message, '後端拒絕此紀錄：某原因');
});
test('rejectionErrors：什麼原因都沒有 → 「未提供原因」；永遠至少一則', () => {
  assert.equal(core.rejectionErrors({ ok: false, errors: [{}] })[0].message, '後端拒絕此紀錄：未提供原因');
  assert.equal(core.rejectionErrors(null).length, 1);
});
test('A4 submitOrQueue：rejected 且項目沒有 message → errors 仍有通用訊息可顯示', async () => {
  const { r } = await submitCase(async () => ({ ok: false, errors: [{ field: 'zzz' }] }));
  assert.equal(r.kind, 'rejected');
  assert.ok(r.errors.length >= 1 && r.errors.every((e) => e.message));
});

test('A9 afterSuccess：存上一筆溫度與人員、回傳重置後的新表單', () => {
  const s = fakeStorage();
  const f = fullForm({ abnormal: 'x', judgment: 'NG' });
  const next = core.afterSuccess(f, s, 'H2', () => UUID_B);
  assert.deepEqual(core.lastTemps(s, 'H2'), { tempUpper: 165, tempLower1: 160, tempLower2: 161, tempLower3: 162.5 });
  assert.equal(core.loadInspector(s), '測試員A');
  assert.equal(next.recordId, UUID_B);
  assert.notEqual(next.recordId, f.recordId);
  assert.equal(next.product, '');
  assert.equal(next.judgment, '');
  assert.equal(next.thicknessMin, '');
  assert.equal(next.thicknessMax, '');
  assert.deepEqual(next.defects, []);
  assert.equal(next.mold, 'twg-10');
  assert.equal(next.category, '首模');
  assert.equal(next.machine, 'H2');
});
test('A9 afterSuccess：不修改原表單；預設換成新的隨機 recordId', () => {
  const f = fullForm();
  const next = core.afterSuccess(f, fakeStorage(), 'H2');
  assert.equal(f.product, 'TEST-A100');
  assert.equal(f.recordId, UUID_A);
  assert.notEqual(next.recordId, UUID_A);
});
test('A9 afterSuccess：storage 壞掉也不拋錯，仍回傳新表單', () => {
  const next = core.afterSuccess(fullForm(), brokenStorage(), 'H2', () => UUID_B);
  assert.equal(next.recordId, UUID_B);
});
test('A9 送出完整流程：ok → afterSuccess → 新表單缺項回到初始、下一筆 payload 換 recordId', async () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  const f = fullForm();
  const r = await core.submitOrQueue(core.buildPayload(f, NOW), async () => ({ ok: true }), q);
  assert.equal(r.kind, 'ok');
  const next = core.afterSuccess(f, s, 'H2', () => UUID_B);
  assert.deepEqual(core.missingFields(next, ctx), ['product', 'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'judgment']);
  assert.equal(core.buildPayload({ ...next, product: 'TEST-A100' }, NOW).recordId, UUID_B);
});


// ================= 2.1 期 =================
const T0 = Date.parse('2026-12-05T02:00:00Z');
const MIN = 60000;
const recEntry = (n, ageMin, over = {}) => ({
  recordId: uid(String(n)), atMs: T0 - ageMin * MIN, category: '巡檢', inspector: '測試員A', mold: 'M' + n,
  product: 'TEST-A100', judgment: 'OK', ...over,
});
const srvItem = (ageMin, mold, over = {}) => ({ minutesAgo: ageMin, category: '首模', inspector: '測試員B', mold, product: 'TEST-B200', judgment: 'NG', ...over });

// ---------- saveLocalRecent / loadLocalRecent ----------
test('saveLocalRecent：新到舊、最多 5 筆', () => {
  const s = fakeStorage();
  for (let i = 1; i <= 7; i++) core.saveLocalRecent(s, 'H2', recEntry(i, 0));
  const arr = core.loadLocalRecent(s, 'H2');
  assert.equal(arr.length, 5);
  assert.deepEqual(arr.map((e) => e.mold), ['M7', 'M6', 'M5', 'M4', 'M3']);
});
test('saveLocalRecent：同 recordId 只留一筆（更新而非重複）', () => {
  const s = fakeStorage();
  core.saveLocalRecent(s, 'H2', recEntry(1, 0));
  core.saveLocalRecent(s, 'H2', recEntry(1, 0, { judgment: 'NG' }));
  const arr = core.loadLocalRecent(s, 'H2');
  assert.equal(arr.length, 1);
  assert.equal(arr[0].judgment, 'NG');
});
test('loadLocalRecent：壞 JSON、非陣列、壞項目都當作沒有；storage 壞掉不拋錯', () => {
  assert.deepEqual(core.loadLocalRecent(fakeStorage({ [core.recentKey('H2')]: '{壞' }), 'H2'), []);
  assert.deepEqual(core.loadLocalRecent(fakeStorage({ [core.recentKey('H2')]: '{"a":1}' }), 'H2'), []);
  const s = fakeStorage({ [core.recentKey('H2')]: JSON.stringify([null, 5, { recordId: 'x' }, recEntry(1, 0)]) });
  assert.equal(core.loadLocalRecent(s, 'H2').length, 1);
  assert.deepEqual(core.loadLocalRecent(brokenStorage(), 'H2'), []);
  assert.equal(core.saveLocalRecent(brokenStorage(), 'H2', recEntry(1, 0)), false);
});
test('saveLocalRecent：不同機台分開存；壞掉的 JSON 之後仍能存新的', () => {
  const s = fakeStorage({ [core.recentKey('H2')]: '{壞' });
  assert.equal(core.saveLocalRecent(s, 'H2', recEntry(1, 0)), true);
  core.saveLocalRecent(s, 'H3', recEntry(2, 0));
  assert.equal(core.loadLocalRecent(s, 'H2').length, 1);
  assert.equal(core.loadLocalRecent(s, 'H3')[0].mold, 'M2');
});

// ---------- mergeRecent ----------
test('mergeRecent：線上合併伺服器與還在待送佇列的本機紀錄；標題帶機台', () => {
  const local = [recEntry(1, 1), recEntry(2, 2)];
  const r = core.mergeRecent([srvItem(4, 'S1')], local, [local[0].recordId], T0, true, 'H2');
  assert.equal(r.title, 'H2 在 5 分鐘內已有紀錄');
  assert.deepEqual(r.items.map((x) => x.mold), ['M1', 'S1']); // 本機 2 不在佇列、伺服器應該已有，不重複算
});
test('mergeRecent：同 recordId 只算一次（本機重複項）', () => {
  const e = recEntry(1, 1);
  const r = core.mergeRecent([], [e, { ...e, mold: 'OTHER' }], [e.recordId], T0, true, 'H2');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].mold, 'M1');
});
test('mergeRecent：同模號伺服器與待送同時存在只留最新一筆', () => {
  const e = recEntry(1, 1, { mold: 's1' });
  const r = core.mergeRecent([srvItem(3, 'S1')], [e], [e.recordId], T0, true, 'H2');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].minutesAgo, 1);
});
test('mergeRecent：最多 2 筆，新到舊', () => {
  const r = core.mergeRecent([srvItem(4, 'A'), srvItem(1, 'B'), srvItem(2, 'C')], [], [], T0, true, 'H2');
  assert.deepEqual(r.items.map((x) => x.mold), ['B', 'C']);
});
test('mergeRecent：離線忽略伺服器資料與 pendingIds，只用本機，標題換成離線版', () => {
  const local = [recEntry(1, 2), recEntry(2, 3)];
  const r = core.mergeRecent([srvItem(0, 'SRV')], local, [], T0, false, 'H2');
  assert.equal(r.title, '這支手機 5 分鐘內已送出');
  assert.deepEqual(r.items.map((x) => x.mold), ['M1', 'M2']);
});
test('mergeRecent：離線且本機沒有 → null（伺服器資料不算）', () => {
  assert.equal(core.mergeRecent([srvItem(0, 'SRV')], [], [], T0, false, 'H2'), null);
});
test('mergeRecent：全部過期（本機超過 5 分鐘、未來 > 1 分鐘）或沒有資料 → null；5 分鐘整仍算', () => {
  assert.equal(core.mergeRecent([], [recEntry(1, 5.01)], ['x'], T0, false, 'H2'), null);
  assert.equal(core.mergeRecent([], [recEntry(1, -1.5)], [], T0, false, 'H2'), null);
  assert.equal(core.mergeRecent([], [], [], T0, true, 'H2'), null);
  assert.equal(core.mergeRecent([srvItem(6, 'A')], [], [], T0, true, 'H2'), null);
  assert.equal(core.mergeRecent([], [recEntry(1, 5)], [], T0, false, 'H2').items.length, 1);
});
test('mergeRecent：舊版後端（recent 缺少或格式錯）不報錯', () => {
  for (const bad of [undefined, null, 'x', 5, {}, [null, 1, 'a', { minutesAgo: 'x' }, { minutesAgo: -1 }]]) {
    assert.equal(core.mergeRecent(bad, [], [], T0, true, 'H2'), null);
  }
  const e = recEntry(1, 1);
  assert.equal(core.mergeRecent(undefined, [e], new Set([e.recordId]), T0, true, 'H2').items.length, 1);
});
test('mergeRecent：伺服器元素模號與人員都空白（或空白字元）→ 略過；只有一個空白則保留', () => {
  const r = core.mergeRecent([srvItem(1, '', { inspector: '' }), srvItem(1, ' ', { inspector: '  ' }), srvItem(2, 'K', { inspector: '' }), srvItem(3, '', { inspector: '甲' })], [], [], T0, true, 'H2');
  assert.deepEqual(r.items.map((x) => x.mold), ['K', '']);
  assert.equal(core.mergeRecent([srvItem(1, '', { inspector: '' })], [], [], T0, true, 'H2'), null);
});
test('mergeRecent：項目文字欄位不是字串時轉成空字串，不拋錯', () => {
  const r = core.mergeRecent([{ minutesAgo: 1, mold: 5, inspector: '甲', product: 5, category: null }], [], [], T0, true, 'H2');
  assert.equal(r.items[0].mold, '');
  assert.equal(r.items[0].product, '');
  assert.equal(r.items[0].category, '');
  assert.equal(core.mergeRecent([{ minutesAgo: 1, mold: 5, inspector: null }], [], [], T0, true, 'H2'), null);
});
test('recentLine：格式與 0 分鐘', () => {
  assert.equal(core.recentLine({ minutesAgo: 3, inspector: '測試員A', category: '巡檢', mold: 'TEST-A100-2', judgment: 'OK' }),
    '3 分鐘前 ・ 測試員A ・ 巡檢 ・ 模號 TEST-A100-2 ・ OK');
  assert.match(core.recentLine({ minutesAgo: 0, inspector: 'x', category: 'y', mold: 'z', judgment: 'NG' }), /^不到 1 分鐘前/);
});

// ---------- buildSummary / doneHeadline ----------
test('buildSummary：順序、厚度帶 mm、NG 旗標', () => {
  const p = core.buildPayload(fullForm({ judgment: 'NG' }), NOW, () => UUID_A);
  const s = core.buildSummary(p);
  assert.deepEqual(s.map((x) => x.label), ['檢查人員', '類別', '品名', '模號', '厚度', '判定']);
  assert.deepEqual(s.map((x) => x.value), ['測試員A', '首模', 'TEST-A100', 'TWG-10', '1.85 – 1.95 mm', 'NG']);
  assert.deepEqual(s.map((x) => x.ng), [false, false, false, false, false, true]);
});
test('buildSummary：OK 不標 NG；缺值不拋錯', () => {
  assert.equal(core.buildSummary(core.buildPayload(fullForm(), NOW, () => UUID_A))[5].ng, false);
  const s = core.buildSummary(null);
  assert.equal(s.length, 6);
  assert.equal(s[4].value, '');
});
test('doneHeadline：首模、巡檢、已記錄、已存好', () => {
  assert.equal(core.doneHeadline('H2', '首模', false), 'H2 本次首模已記錄');
  assert.equal(core.doneHeadline('H2', '巡檢', false), 'H2 本次巡檢已記錄');
  assert.equal(core.doneHeadline('H2', '首模', true), 'H2 本次首模已存好');
  assert.equal(core.doneHeadline('G1', '巡檢', true), 'G1 本次巡檢已存好');
});


// ---------- 草稿 ----------
const MIN_MS = 60000;
test('草稿：存取來回（含 recordId 沿用）', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  const d = core.loadDraft(s, 'H2', T0 + MIN_MS, ctx);
  assert.deepEqual(d, fullForm({ defects: Logic.DEFECTS.filter((x) => ['塞孔', '針孔拉傷'].includes(x)) })); // 外觀項目依固定順序
  assert.equal(d.recordId, UUID_A);
});
test('草稿：59 分鐘（與整 60 分鐘）還原；61 分鐘不還原並刪除', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  assert.ok(core.loadDraft(s, 'H2', T0 + 59 * MIN_MS, ctx));
  assert.ok(core.loadDraft(s, 'H2', T0 + 60 * MIN_MS, ctx));
  assert.equal(core.loadDraft(s, 'H2', T0 + 61 * MIN_MS, ctx), null);
  assert.equal(s.getItem(core.draftKey('H2')), null);
});
test('草稿：壞 JSON、缺欄位、型別錯都回 null 並刪除', () => {
  for (const raw of ['{壞', 'null', '5', '{"savedAtMs":"x","form":{}}', '{"savedAtMs":1}', '{"savedAtMs":' + T0 + ',"form":"x"}']) {
    const s = fakeStorage({ [core.draftKey('H2')]: raw });
    assert.equal(core.loadDraft(s, 'H2', T0, ctx), null, raw);
    assert.equal(s.getItem(core.draftKey('H2')), null, raw);
  }
});
test('草稿：沒有草稿回 null；storage 壞掉不拋錯', () => {
  assert.equal(core.loadDraft(fakeStorage(), 'H2', T0, ctx), null);
  assert.equal(core.loadDraft(brokenStorage(), 'H2', T0, ctx), null);
  assert.equal(core.saveDraft(brokenStorage(), 'H2', fullForm(), T0), false);
});
test('草稿：品名已不在清單時清空，其餘保留', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm({ product: 'GONE-1' }), T0);
  const d = core.loadDraft(s, 'H2', T0, ctx);
  assert.equal(d.product, '');
  assert.equal(d.mold, 'twg-10');
});
test('草稿：品名大小寫不同但仍在清單 → 保留', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm({ product: 'test-a100' }), T0);
  assert.equal(core.loadDraft(s, 'H2', T0, ctx).product, 'test-a100');
});
test('草稿：人員已停用時清空', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm({ inspector: '離職者' }), T0);
  assert.equal(core.loadDraft(s, 'H2', T0, ctx).inspector, '');
});
test('草稿：H2 的草稿不會被 H3 讀到', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  assert.equal(core.loadDraft(s, 'H3', T0, ctx), null);
  assert.ok(core.loadDraft(s, 'H2', T0, ctx));
  assert.notEqual(core.draftKey('H2'), core.draftKey('H3'));
});
test('草稿：內容的 machine 與機台不符 → 不還原並刪除', () => {
  const s = fakeStorage({ [core.draftKey('H3')]: JSON.stringify({ savedAtMs: T0, form: fullForm({ machine: 'H2' }) }) });
  assert.equal(core.loadDraft(s, 'H3', T0, ctx), null);
  assert.equal(s.getItem(core.draftKey('H3')), null);
});
test('草稿：欄位清理（外觀項目不存在或重複、類別與判定非法、數字轉字串、缺 recordId 產生新的）', () => {
  const raw = { savedAtMs: T0, form: { machine: 'H2', category: 'X', judgment: 'MAYBE', defects: ['塞孔', '塞孔', '不存在', 5], tempUpper: 165, mold: { a: 1 } } };
  const s = fakeStorage({ [core.draftKey('H2')]: JSON.stringify(raw) });
  const d = core.loadDraft(s, 'H2', T0, ctx, () => UUID_B);
  assert.equal(d.category, '');
  assert.equal(d.judgment, '');
  assert.deepEqual(d.defects, ['塞孔']);
  assert.equal(d.tempUpper, '165');
  assert.equal(d.mold, '');
  assert.equal(d.recordId, UUID_B);
});
test('draftHasContent：只剩人員、類別、模號 → false；品名、溫度、厚度、外觀、判定、異常、措施任一有值 → true', () => {
  const base = { ...core.newForm('H2', () => UUID_A), inspector: '測試員A', category: '巡檢', mold: 'M1' };
  assert.equal(core.draftHasContent(base), false);
  for (const o of [{ product: 'P' }, { tempUpper: '1' }, { tempLower1: '1' }, { tempLower2: '1' }, { tempLower3: '1' }, { thicknessMin: '1' }, { thicknessMax: '1' }, { defects: ['塞孔'] }, { judgment: 'OK' }, { abnormal: 'x' }, { measure: 'x' }]) {
    assert.equal(core.draftHasContent({ ...base, ...o }), true, JSON.stringify(o));
  }
  // 只剩保留欄位的草稿仍會被還原
  const s = fakeStorage();
  core.saveDraft(s, 'H2', base, T0);
  assert.equal(core.loadDraft(s, 'H2', T0, ctx).mold, 'M1');
});
test('draftHasContent：空白表單 false、有填 true', () => {
  assert.equal(core.draftHasContent(core.newForm('H2', () => UUID_A)), false);
  assert.equal(core.draftHasContent(fullForm()), true);
  assert.equal(core.draftHasContent(core.newForm('H2', () => UUID_A) && { ...core.newForm('H2', () => UUID_A), defects: ['塞孔'] }), true);
  assert.equal(core.draftHasContent(null), false);
});
test('草稿：送出成功（afterSuccess）後已刪除，並記下本機最近紀錄', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  core.afterSuccess(fullForm(), s, 'H2', () => UUID_B, T0);
  assert.equal(s.getItem(core.draftKey('H2')), null);
  const r = core.loadLocalRecent(s, 'H2');
  assert.equal(r.length, 1);
  assert.equal(r[0].recordId, UUID_A);
  assert.equal(r[0].mold, 'TWG-10');
  assert.equal(r[0].atMs, T0);
});
test('草稿：進佇列（submitOrQueue queued → afterSuccess）後也已刪除；H3 的草稿不受影響', async () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  core.saveDraft(s, 'H3', fullForm({ machine: 'H3' }), T0);
  const q = core.createQueue(s);
  const r = await core.submitOrQueue(payloadN(1), async () => null, q);
  assert.equal(r.kind, 'queued');
  core.afterSuccess(fullForm(), s, 'H2', () => UUID_B, T0);
  assert.equal(s.getItem(core.draftKey('H2')), null);
  assert.notEqual(s.getItem(core.draftKey('H3')), null);
});
test('草稿：dropDraft 只刪該機台；存了新表單照常覆蓋', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  core.saveDraft(s, 'H3', fullForm({ machine: 'H3' }), T0);
  core.dropDraft(s, 'H2');
  assert.equal(s.getItem(core.draftKey('H2')), null);
  assert.ok(s.getItem(core.draftKey('H3')));
  core.saveDraft(s, 'H3', fullForm({ machine: 'H3', mold: 'NEW' }), T0);
  assert.equal(core.loadDraft(s, 'H3', T0, ctx).mold, 'NEW');
});
test('resetForNext 保留機台、人員、類別、模號，不保留品名（既有行為）', () => {
  const n = core.resetForNext(fullForm(), () => UUID_B);
  assert.equal(n.product, '');
  assert.equal(n.mold, 'twg-10');
  assert.equal(n.recordId, UUID_B);
});

// ================= 2.2 期：新增品名規格 =================
const U3 = uid('3');
const U4 = uid('4');
const draftOf = (over = {}) => ({ ...core.newSpecDraft('', '測試員A', () => U3), ...over });

test('newSpecDraft：初始狀態、帶入關鍵字與人員、requestId 由 uuidFn 產生', () => {
  assert.deepEqual(core.newSpecDraft('  twg ', '測試員A', () => U3),
    { requestId: U3, product: 'twg', lower: '', upper: '', membraneLower: '', membraneUpper: '', membraneTouched: false, registrant: '測試員A', confirmUpdate: false });
  assert.deepEqual(core.newSpecDraft(undefined, undefined, () => U4),
    { requestId: U4, product: '', lower: '', upper: '', membraneLower: '', membraneUpper: '', membraneTouched: false, registrant: '', confirmUpdate: false });
});
test('newSpecDraft：未給 uuidFn 時用 crypto.randomUUID', () => {
  assert.match(core.newSpecDraft('', '', undefined).requestId, /^[0-9a-f-]{36}$/);
});
test('onProductEdit：品名改變取消勾選；沒改變保留；不改原物件', () => {
  const d = draftOf({ product: 'TEST-A100', confirmUpdate: true });
  const same = core.onProductEdit(d, 'TEST-A100');
  assert.equal(same.confirmUpdate, true);
  const n = core.onProductEdit(d, 'TEST-A10');
  assert.equal(n.confirmUpdate, false);
  assert.equal(n.product, 'TEST-A10');
  assert.equal(d.confirmUpdate, true);
  assert.equal(d.product, 'TEST-A100');
  assert.equal(core.onProductEdit(d, 'test-a100').confirmUpdate, false); // 只要字串變了就取消
  assert.equal(core.onProductEdit(d, 'TEST-A100').lower, '');
});
test('specAddCheck：新品名全部正確 → 沒有錯誤、existing null、normalized', () => {
  const r = core.specAddCheck(draftOf({ product: ' ｎｅｗ-1', lower: '1.1', upper: '1.3' }), INIT.specs);
  assert.deepEqual(r.errors, []);
  assert.equal(r.existing, null);
  assert.equal(r.changeWarn, false);
  assert.equal(r.normalized, 'NEW-1');
});
test('specAddCheck：空白草稿 → 品名、下限、上限都有錯，依畫面順序，不含 requestId', () => {
  const r = core.specAddCheck(draftOf({ registrant: '' }), INIT.specs);
  assert.deepEqual(r.errors.map((e) => e.field), ['product', 'lower', 'upper', 'registrant']);
  assert.match(r.errors[0].message, /品名只能用英數字/);
});
test('specAddCheck：requestId 壞掉也不影響前端檢查', () => {
  const r = core.specAddCheck(draftOf({ requestId: 'x', product: 'N1', lower: '1', upper: '2' }), INIT.specs);
  assert.deepEqual(r.errors, []);
});
test('specAddCheck：已存在（大小寫全形視同）→ existing、未勾選時有 confirmUpdate 錯誤；勾選後通過', () => {
  const d = draftOf({ product: 'ｔｅｓｔ-a100', lower: '1.8', upper: '2' });
  const r = core.specAddCheck(d, INIT.specs);
  assert.equal(r.existing.product, 'TEST-A100');
  assert.equal(r.existing.lower, 1.75);
  assert.deepEqual(r.errors.map((e) => e.field), ['confirmUpdate']);
  const ok = core.specAddCheck({ ...d, confirmUpdate: true }, INIT.specs);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.changeWarn, false);
});
test('specAddCheck：變動 > 20% 只在勾選後 changeWarn；不擋', () => {
  const d = draftOf({ product: 'TEST-A100', lower: '1.2', upper: '1.95' });
  assert.equal(core.specAddCheck(d, INIT.specs).changeWarn, false);
  const c = core.specAddCheck({ ...d, confirmUpdate: true }, INIT.specs);
  assert.equal(c.changeWarn, true);
  assert.deepEqual(c.errors, []);
});
test('specAddCheck：下限 ≥ 上限 → lower 與 upper 都有錯；既有中文舊品名可更新；specs 可為物件', () => {
  const r = core.specAddCheck(draftOf({ product: 'N1', lower: '2', upper: '2' }), INIT.specs);
  assert.deepEqual(r.errors.map((e) => e.field), ['lower', 'upper']);
  const old = { 舊品名: { product: '舊品名', lower: 1, upper: 2, timestamp: '2026-12-01T00:00:00.000Z' } };
  const u = core.specAddCheck(draftOf({ product: '舊品名', lower: '1', upper: '2', confirmUpdate: true }), old);
  assert.deepEqual(u.errors, []);
  assert.equal(core.specAddCheck(draftOf({ product: '新中文', lower: '1', upper: '2' }), old).errors[0].field, 'product');
});
test('specAddCheck：給 inspectors 時，不在名單的登錄人員有錯', () => {
  const r = core.specAddCheck(draftOf({ product: 'N1', lower: '1', upper: '2', registrant: '路人' }), INIT.specs, new Set(['測試員A']));
  assert.deepEqual(r.errors.map((e) => e.field), ['registrant']);
});
test('specAddCheck：壞資料不拋錯', () => {
  assert.doesNotThrow(() => core.specAddCheck(null, undefined));
  assert.ok(core.specAddCheck(null, null).errors.length > 0);
});
test('buildSpecPayload：欄位、數字轉換、品名正規化、confirmUpdate 只認 true', () => {
  const p = core.buildSpecPayload(draftOf({ product: ' ｎew-1 ', lower: '1.10', upper: '１．３', confirmUpdate: true }));
  assert.deepEqual(p, { action: 'addSpec', requestId: U3, product: 'NEW-1', lower: 1.1, upper: 1.3, membraneLower: '', membraneUpper: '', registrant: '測試員A', confirmUpdate: true });
  assert.equal(core.buildSpecPayload(draftOf({ confirmUpdate: 'yes' })).confirmUpdate, false);
  assert.equal(core.buildSpecPayload(draftOf({ lower: 'abc' })).lower, 'abc');
});
test('buildSpecPayload：同一草稿重送沿用同一個 requestId', () => {
  const d = draftOf();
  assert.equal(core.buildSpecPayload(d).requestId, core.buildSpecPayload(d).requestId);
});
test('classifySpecResponse：ok / rejected / needConfirm / retry', () => {
  assert.equal(core.classifySpecResponse({ ok: true, spec: {} }), 'ok');
  assert.equal(core.classifySpecResponse({ ok: true, duplicate: true }), 'ok');
  assert.equal(core.classifySpecResponse({ ok: false, errors: [{ field: 'product', message: 'x' }] }), 'rejected');
  assert.equal(core.classifySpecResponse({ ok: false, errors: [{ field: 'confirmUpdate', message: 'x' }], existing: {} }), 'needConfirm');
  assert.equal(core.classifySpecResponse({ ok: false, errors: [{ field: 'lower', message: 'x' }, { field: 'confirmUpdate', message: 'y' }] }), 'needConfirm');
  assert.equal(core.classifySpecResponse({ ok: false, error: '伺服器錯誤，請稍後再試' }), 'retry');
  assert.equal(core.classifySpecResponse({ ok: false, errors: [] }), 'retry');
  assert.equal(core.classifySpecResponse({ ok: false }), 'retry');
  for (const bad of [null, undefined, 'x', 5, [], { ok: 'true' }]) assert.equal(core.classifySpecResponse(bad), 'retry', String(bad));
});
test('mergeSpec：新品名加入、既有品名（含大小寫全形不同）取代，不改原 init', () => {
  const before = JSON.stringify(INIT);
  const add = core.mergeSpec(INIT, { product: 'NEW-1', lower: 1.1, upper: 1.3, timestamp: '2026-12-05T02:00:00.000Z', invalid: false });
  assert.equal(add.specs.length, 4);
  assert.deepEqual(add.specs.find((s) => s.product === 'NEW-1'), { product: 'NEW-1', lower: 1.1, upper: 1.3, timestamp: '2026-12-05T02:00:00.000Z', invalid: false, membrane: null });
  assert.equal(add.machine, 'H2');
  assert.deepEqual(add.inspectors, INIT.inspectors);
  const rep = core.mergeSpec(INIT, { product: 'ｔest-a100', lower: 1.8, upper: 2, timestamp: '2026-12-05T02:00:00.000Z' });
  assert.equal(rep.specs.length, 3);
  assert.equal(rep.specs.filter((s) => s.product === 'TEST-A100').length, 1);
  assert.equal(rep.specs.find((s) => s.product === 'TEST-A100').lower, 1.8);
  assert.equal(JSON.stringify(INIT), before);
});
test('mergeSpec：以正規化鍵存放；合併後 buildCtx 與 classifyInit 可用；壞輸入回原 init', () => {
  const m = core.mergeSpec(INIT, { product: ' ｎew-2 ', lower: '1', upper: '2', timestamp: '2026-12-05T02:00:00.000Z' });
  assert.ok(m.specs.some((s) => s.product === 'NEW-2'));
  assert.ok(core.buildCtx(m).specs['NEW-2']);
  assert.equal(core.classifyInit(m), 'ok');
  assert.equal(core.mergeSpec(INIT, null), INIT);
  assert.equal(core.mergeSpec(INIT, { product: '', lower: 1, upper: 2 }), INIT);
  assert.equal(core.mergeSpec(INIT, { product: 'X', lower: 'a', upper: 2 }), INIT);
  assert.equal(core.mergeSpec(null, { product: 'X', lower: 1, upper: 2 }), null);
  assert.equal(core.mergeSpec(INIT, { product: 'BAD', lower: 3, upper: 2 }).specs.find((s) => s.product === 'BAD').invalid, true);
});
test('mergeSpec：結果可被 saveCache／loadCache 往返', () => {
  const s = fakeStorage();
  const m = core.mergeSpec(INIT, { product: 'NEW-1', lower: 1.1, upper: 1.3, timestamp: '2026-12-05T02:00:00.000Z' });
  core.saveCache(s, 'H2', m, 1000);
  assert.ok(core.loadCache(s, 'H2').init.specs.some((x) => x.product === 'NEW-1'));
});
test('specToast：新增、更新、改選；數字至少兩位小數', () => {
  const sp = { product: 'NEW-1', lower: 1.1, upper: 1.3 };
  assert.equal(core.specToast(sp, false, false), '已新增 NEW-1（1.10 – 1.30 mm）');
  assert.equal(core.specToast(sp, true, false), '已更新 NEW-1（1.10 – 1.30 mm）');
  assert.equal(core.specToast(sp, false, true), '已新增 NEW-1（1.10 – 1.30 mm），已改選');
  assert.equal(core.specToast(sp, true, true), '已更新 NEW-1（1.10 – 1.30 mm），已改選');
  assert.equal(core.specToast({ product: 'A', lower: 1.125, upper: 2 }, false, false), '已新增 A（1.125 – 2.00 mm）');
});
test('specDraftHasContent：帶入的關鍵字不算輸入；改品名或填上下限才算', () => {
  assert.equal(core.specDraftHasContent(draftOf({ product: 'ABC' }), 'ABC'), false);
  assert.equal(core.specDraftHasContent(draftOf({ product: 'ABC' }), ' ABC '), false);
  assert.equal(core.specDraftHasContent(draftOf({ product: 'ABCD' }), 'ABC'), true);
  assert.equal(core.specDraftHasContent(draftOf({ product: '' }), 'ABC'), true);
  assert.equal(core.specDraftHasContent(draftOf({ product: '', lower: '1' }), ''), true);
  assert.equal(core.specDraftHasContent(draftOf({ upper: '2' }), ''), true);
  assert.equal(core.specDraftHasContent(draftOf(), ''), false);
  assert.equal(core.specDraftHasContent(null, ''), false);
});

// 返回鍵狀態機
test('specNavLeave：程式自己離開 → 設旗標並 history.back()', () => {
  assert.deepEqual(core.specNavLeave({ hasContent: true }), { back: true, leavingByCode: true });
  assert.deepEqual(core.specNavLeave({ hasContent: false }), { back: true, leavingByCode: true });
});
test('specNavOnPop：程式離開（旗標為真）→ 只回表單並清旗標，即使有內容也不確認', () => {
  assert.deepEqual(core.specNavOnPop({ leavingByCode: true, hasContent: true }), { show: 'form', leavingByCode: false });
  assert.deepEqual(core.specNavOnPop({ leavingByCode: true, hasContent: false }), { show: 'form', leavingByCode: false });
});
test('specNavOnPop：返回鍵＋有內容 → 顯示確認並補 pushState；返回鍵＋空白 → 回表單', () => {
  assert.deepEqual(core.specNavOnPop({ leavingByCode: false, hasContent: true }), { confirm: true, push: true, leavingByCode: false });
  assert.deepEqual(core.specNavOnPop({ leavingByCode: false, hasContent: false }), { show: 'form', leavingByCode: false });
  assert.deepEqual(core.specNavOnPop({}), { show: 'form', leavingByCode: false });
  assert.deepEqual(core.specNavOnPop(undefined), { show: 'form', leavingByCode: false });
});
test('返回鍵流程模擬：繼續編輯後再按返回鍵仍會確認；選〔放棄〕走程式離開；儲存成功不確認', () => {
  // 模擬瀏覽器歷史：stack 長度 2（表單、新增畫面）
  let stack = 2; let flag = false; const st = (hasContent) => ({ leavingByCode: flag, hasContent });
  const pop = (hasContent) => { stack--; const a = core.specNavOnPop(st(hasContent)); flag = a.leavingByCode; if (a.push) stack++; return a; };
  const leave = (hasContent) => { const a = core.specNavLeave(st(hasContent)); flag = a.leavingByCode; if (a.back) { return pop(hasContent); } };
  // 使用者按返回鍵兩次，每次都被補回
  assert.equal(pop(true).confirm, true); assert.equal(stack, 2);
  assert.equal(pop(true).confirm, true); assert.equal(stack, 2);
  // 選〔放棄〕：程式離開，不再確認，歷史回到 1
  assert.equal(leave(true).show, 'form'); assert.equal(stack, 1); assert.equal(flag, false);
  // 新一輪：進入（stack 2），儲存成功（有內容）→ 程式離開不確認
  stack = 2; assert.equal(leave(true).show, 'form'); assert.equal(stack, 1);
  // 空白時按返回鍵直接回表單
  stack = 2; assert.equal(pop(false).show, 'form'); assert.equal(stack, 1);
});
test('postSpec：以 text/plain POST 送出 JSON，逾時／非 JSON 回 null', async () => {
  let seen = null;
  const ok = await within(core.postSpec(async (url, o) => { seen = { url, o }; return { text: async () => '{"ok":true}' }; }, 'https://x.test/exec', { a: 1 }, 100));
  assert.deepEqual(ok, { ok: true });
  assert.equal(seen.o.method, 'POST');
  assert.equal(seen.o.headers['Content-Type'], 'text/plain;charset=utf-8');
  assert.equal(seen.o.body, '{"a":1}');
  assert.equal(await within(core.postSpec(async () => ({ text: async () => '<html>' }), 'u', {}, 100)), null);
  assert.equal(await within(core.postSpec(async () => { throw new Error('net'); }, 'u', {}, 100)), null);
  assert.equal(await within(core.postSpec((u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('abort')))), 'u', {}, 20)), null);
});
test('2.2 已移除：diffProducts、refreshMessage、safeFormUrl 不再匯出', () => {
  for (const k of ['diffProducts', 'refreshMessage', 'safeFormUrl']) assert.equal(core[k], undefined, k);
});

// ---------- 2.2 期 L2 修正 ----------
test('specNavLeave：已在離開中（旗標已設）不再 history.back()（重入防護）', () => {
  assert.deepEqual(core.specNavLeave({ leavingByCode: true, hasContent: true }), { back: false, leavingByCode: true });
  assert.deepEqual(core.specNavLeave({ leavingByCode: false }), { back: true, leavingByCode: true });
  // 同一事件迴圈連續呼叫兩次：只會 back 一次
  let flag = false; let backs = 0;
  for (let i = 0; i < 3; i++) { const a = core.specNavLeave({ leavingByCode: flag }); flag = a.leavingByCode; if (a.back) backs++; }
  assert.equal(backs, 1);
});
test('specAddCheck：後端回報已存在（本機快取沒有）→ existing、changeWarn、confirmUpdate 錯誤', () => {
  const server = { product: 'NEW-SRV', lower: 2, upper: 3, timestamp: '2026-12-05T00:00:00.000Z' };
  const d = draftOf({ product: 'new-srv', lower: '1', upper: '3' });
  const noConfirm = core.specAddCheck(d, INIT.specs, undefined, server);
  assert.equal(noConfirm.existing.product, 'NEW-SRV');
  assert.deepEqual(noConfirm.errors.map((e) => e.field), ['confirmUpdate']);
  assert.equal(noConfirm.changeWarn, false); // 未勾選不警告
  const c = core.specAddCheck({ ...d, confirmUpdate: true }, INIT.specs, undefined, server);
  assert.deepEqual(c.errors, []);
  assert.equal(c.changeWarn, true); // 下限 2 → 1 ＝ -50%
  assert.equal(core.specAddCheck({ ...d, lower: '1.9', confirmUpdate: true }, INIT.specs, undefined, server).changeWarn, false);
  // 品名改掉後，後端回報的 existing 不再適用
  assert.equal(core.specAddCheck({ ...d, product: 'OTHER', confirmUpdate: true }, INIT.specs, undefined, server).existing, null);
  // 沒給 serverExisting 時行為不變
  assert.equal(core.specAddCheck({ ...d, confirmUpdate: true }, INIT.specs).existing, null);
});
test('specAddCheck：後端回報的既有舊品名（中文）可更新，不套 PRODUCT_RE', () => {
  const server = { product: '舊品名', lower: 1, upper: 2, timestamp: '2026-12-01T00:00:00.000Z' };
  const r = core.specAddCheck(draftOf({ product: '舊品名', lower: '1', upper: '2', confirmUpdate: true }), INIT.specs, undefined, server);
  assert.deepEqual(r.errors, []);
});
test('applySpecResult：仍在畫面上 → 改選新品名並提示「，已改選」', () => {
  const payload = { product: 'NEW-1', lower: 1.1, upper: 1.3 };
  const res = { ok: true, updated: false, spec: { product: 'NEW-1', lower: 1.1, upper: 1.3, timestamp: '2026-12-05T02:00:00.000Z', invalid: false } };
  const r = core.applySpecResult(INIT, 'TEST-A100', res, payload, true);
  assert.equal(r.product, 'NEW-1');
  assert.equal(r.toast, '已新增 NEW-1（1.10 – 1.30 mm），已改選');
  assert.ok(r.init.specs.some((s) => s.product === 'NEW-1'));
  assert.equal(core.applySpecResult(INIT, '', res, payload, true).toast, '已新增 NEW-1（1.10 – 1.30 mm）');
});
test('applySpecResult：已放棄（select=false）→ 併入清單與提示，但不改選、不提「已改選」', () => {
  const payload = { product: 'TEST-A100', lower: 1.8, upper: 2 };
  const res = { ok: true, updated: true, spec: { product: 'TEST-A100', lower: 1.8, upper: 2, timestamp: '2026-12-05T02:00:00.000Z' } };
  const r = core.applySpecResult(INIT, 'TEST-B200', res, payload, false);
  assert.equal(r.product, 'TEST-B200');
  assert.equal(r.toast, '已更新 TEST-A100（1.80 – 2.00 mm）');
  assert.equal(r.init.specs.find((s) => s.product === 'TEST-A100').lower, 1.8);
  assert.equal(core.applySpecResult(INIT, '', res, payload, false).product, '');
});
test('applySpecResult：duplicate 沒有 spec → 用 payload；本機已有該品名視為更新；壞回應回 null；可存快取', () => {
  const payload = { product: 'test-a100', lower: 1.8, upper: 2 };
  const r = core.applySpecResult(INIT, '', { ok: true, duplicate: true }, payload, false);
  assert.equal(r.toast, '已更新 TEST-A100（1.80 – 2.00 mm）');
  const n = core.applySpecResult(INIT, '', { ok: true, duplicate: true }, { product: 'BRAND-NEW', lower: 1, upper: 2 }, false);
  assert.match(n.toast, /^已新增 BRAND-NEW/);
  assert.equal(core.applySpecResult(INIT, '', { ok: true, spec: { product: 'X', lower: 'a', upper: 2 } }, { product: 'X', lower: 1, upper: 2 }, false), null);
  const s = fakeStorage();
  core.saveCache(s, 'H2', n.init, 1);
  assert.ok(core.loadCache(s, 'H2').init.specs.some((x) => x.product === 'BRAND-NEW'));
});

// ---------- 2.3 期：品名全螢幕選單 ----------
const PSPECS = [
  { product: 'A100', lower: 1.2, upper: 1.4, timestamp: '2026-12-01T00:00:00.000Z', invalid: false },
  { product: 'A20', lower: 1.75, upper: 1.95, timestamp: '2026-12-01T00:00:00.000Z', invalid: false },
  { product: 'TEST', lower: 2, upper: 3, timestamp: '2026-12-01T00:00:00.000Z', invalid: false },
  { product: 'TEST-A100', lower: 3, upper: 2.5, timestamp: '2026-12-01T00:00:00.000Z', invalid: true },
  { product: 'ZED-9', lower: 1, upper: 1.5, timestamp: '2026-12-01T00:00:00.000Z', invalid: false },
];
const names = (g) => g.items.map((i) => i.product);

test('pickerItems：無搜尋字、有最近 → 最近組＋全部組（自然排序）；最近的在全部清單中照常出現', () => {
  const r = core.pickerItems(PSPECS, '', ['ZED-9', 'a20']);
  assert.equal(r.groups.length, 2);
  assert.equal(r.groups[0].title, '這台機台最近用過');
  assert.deepEqual(names(r.groups[0]), ['ZED-9', 'A20']);
  assert.equal(r.groups[1].title, '全部品名（共 5 筆）');
  assert.deepEqual(names(r.groups[1]), ['A20', 'A100', 'TEST', 'TEST-A100', 'ZED-9']);
  assert.equal(r.count, 5);
  assert.equal(r.empty, false);
  assert.deepEqual(r.groups[1].items[0], { product: 'A20', specText: '1.75–1.95', invalid: false });
});
test('pickerItems：無搜尋字、無最近 → 只有全部組；空白搜尋字視為無搜尋字', () => {
  for (const q of ['', '   ', undefined]) {
    const r = core.pickerItems(PSPECS, q, []);
    assert.equal(r.groups.length, 1);
    assert.equal(r.groups[0].key, 'all');
  }
  assert.equal(core.pickerItems(PSPECS, '', undefined).groups.length, 1);
});
test('pickerItems：最近不在清單、重複者略過', () => {
  const r = core.pickerItems(PSPECS, '', ['NOPE', 'A20', 'a20', { product: 'TEST' }, 5, null]);
  assert.deepEqual(names(r.groups[0]), ['A20', 'TEST']);
});
test('pickerItems：有搜尋字、有結果 → 只有結果組「找到 N 筆」，不顯示最近用過；全形小寫正規化', () => {
  const r = core.pickerItems(PSPECS, 'ａ1', ['ZED-9']);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].title, '找到 2 筆');
  assert.deepEqual(names(r.groups[0]), ['A100', 'TEST-A100']);
  assert.equal(r.count, 2);
  assert.equal(r.empty, false);
});
test('pickerItems：有搜尋字、無結果 → empty', () => {
  const r = core.pickerItems(PSPECS, 'QQQ', ['ZED-9']);
  assert.equal(r.empty, true);
  assert.equal(r.count, 0);
  assert.deepEqual(r.groups.map((g) => g.items.length), [0]);
});
test('pickerItems：規格無效者 invalid 並顯示「規格有誤」；超過 50 筆不截斷；沒有規格時 empty', () => {
  const r = core.pickerItems(PSPECS, 'TEST-A', []);
  assert.deepEqual(r.groups[0].items[0], { product: 'TEST-A100', specText: '規格有誤', invalid: true });
  const many = Array.from({ length: 300 }, (_, i) => ({ product: 'P' + i, lower: 1, upper: 2 }));
  assert.equal(core.pickerItems(many, 'P', []).groups[0].items.length, 300);
  assert.equal(core.pickerItems(many, '', []).groups[0].items.length, 300);
  assert.equal(core.pickerItems(many, '', []).groups[0].items[299].product, 'P299');
  assert.equal(core.pickerItems([], '', []).empty, true);
  assert.equal(core.pickerItems(undefined, 'x', []).empty, true);
  assert.equal(core.pickerItems([{ product: 'Z', lower: 'a', upper: 2 }], '', []).groups[0].items[0].invalid, true);
});

test('mergeRecentProducts：去重、排除不在清單、本機較新在前、limit', () => {
  const server = [
    { product: 'A20', timestamp: '2026-12-05T01:00:00.000Z' },
    { product: 'GONE', timestamp: '2026-12-05T02:00:00.000Z' },
    { product: 'TEST', timestamp: '2026-12-05T00:30:00.000Z' },
    { product: 'ZED-9', timestamp: '2026-12-04T00:00:00.000Z' },
  ];
  const local = [
    { product: 'a100', atMs: Date.parse('2026-12-05T03:00:00.000Z') },
    { product: 'ZED-9', atMs: Date.parse('2026-12-05T01:30:00.000Z') },
  ];
  assert.deepEqual(core.mergeRecentProducts(server, local, PSPECS, 3), ['A100', 'ZED-9', 'A20']);
  assert.deepEqual(core.mergeRecentProducts(server, local, PSPECS, 2), ['A100', 'ZED-9']);
  assert.deepEqual(core.mergeRecentProducts(server, local, PSPECS), ['A100', 'ZED-9', 'A20']);
  assert.deepEqual(core.mergeRecentProducts(server, local, PSPECS, 10), ['A100', 'ZED-9', 'A20', 'TEST']);
  assert.deepEqual(core.mergeRecentProducts(server, local, PSPECS, 0), []);
});
test('mergeRecentProducts：無時間者排後；壞資料略過；來源缺少', () => {
  const r = core.mergeRecentProducts(
    [{ product: 'TEST' }, { product: 'A20', timestamp: '2026-12-05T01:00:00.000Z' }, null, 'x', { product: 7 }],
    [{ product: 'ZED-9' }, { product: 'A100', atMs: 5 }], PSPECS, 5);
  assert.deepEqual(r, ['A20', 'A100', 'ZED-9', 'TEST']);
  assert.deepEqual(core.mergeRecentProducts(undefined, undefined, PSPECS, 3), []);
  assert.deepEqual(core.mergeRecentProducts([{ product: 'A20', timestamp: 't' }], null, [], 3), []);
});
test('mergeRecentProducts：同時間本機排在伺服器前', () => {
  const t = '2026-12-05T01:00:00.000Z';
  assert.deepEqual(core.mergeRecentProducts([{ product: 'A20', timestamp: t }], [{ product: 'TEST', atMs: Date.parse(t) }], PSPECS, 3), ['TEST', 'A20']);
});

test('productButtonText：空 → 提示；有且在清單 → 品名；不在清單 → 已不在清單且算缺漏', () => {
  assert.deepEqual(core.productButtonText('', PSPECS), { text: '點此選擇品名', placeholder: true, missing: false });
  assert.deepEqual(core.productButtonText(undefined, PSPECS), { text: '點此選擇品名', placeholder: true, missing: false });
  assert.deepEqual(core.productButtonText('A20', PSPECS), { text: 'A20', placeholder: false, missing: false });
  assert.deepEqual(core.productButtonText('a20', PSPECS), { text: 'a20', placeholder: false, missing: false });
  assert.deepEqual(core.productButtonText('OLD-X', PSPECS), { text: 'OLD-X（已不在清單）', placeholder: false, missing: true });
  assert.equal(core.productButtonText('A20', []).missing, true);
});

test('pickNavLeave：程式關閉一次 back；連呼三次只 back 一次', () => {
  let st = { leavingByCode: false };
  let backs = 0;
  for (let i = 0; i < 3; i++) {
    const a = core.pickNavLeave(st);
    if (a.back) backs++;
    st = { leavingByCode: a.leavingByCode };
  }
  assert.equal(backs, 1);
  assert.deepEqual(core.pickNavLeave({}), { back: true, leavingByCode: true });
  assert.deepEqual(core.pickNavLeave({ leavingByCode: true }), { back: false, leavingByCode: true });
});
test('pickNavOnPop：選單開著 → 直接關閉（返回鍵、程式關閉都一樣）；前進回到選單那層 → 不重開並清掉', () => {
  assert.deepEqual(core.pickNavOnPop({ open: true, leavingByCode: false }), { close: true, leavingByCode: false });
  assert.deepEqual(core.pickNavOnPop({ open: true, leavingByCode: true }), { close: true, leavingByCode: false });
  const fwd = core.pickNavOnPop({ open: false, target: 'productPick' });
  assert.equal(fwd.close, false);
  assert.equal(fwd.reopen, false);
  assert.equal(fwd.clean, true);
  assert.deepEqual(core.pickNavOnPop({ open: false }), { close: false, reopen: false, clean: false, leavingByCode: false });
  assert.equal(core.pickNavOnPop(undefined).close, false);
  assert.equal(core.PICK_SCREEN, 'productPick');
});
test('isStaleNavState：重新整理後殘留的 productPick／specAdd 要清掉', () => {
  assert.equal(core.isStaleNavState({ screen: 'productPick' }), true);
  assert.equal(core.isStaleNavState({ screen: 'specAdd' }), true);
  assert.equal(core.isStaleNavState(null), false);
  assert.equal(core.isStaleNavState({ screen: 'x' }), false);
});

test('reconcileProduct：已選品名被刪 → 移到 stale；stale 品名又出現 → 還原成清單寫法；其餘不變', () => {
  assert.deepEqual(core.reconcileProduct('A20', '', PSPECS), { product: 'A20', stale: '', changed: false });
  assert.deepEqual(core.reconcileProduct('GONE', '', PSPECS), { product: '', stale: 'GONE', changed: true });
  assert.deepEqual(core.reconcileProduct('', 'a20', PSPECS), { product: 'A20', stale: '', changed: true });
  assert.deepEqual(core.reconcileProduct('', 'ｚｅｄ-9', PSPECS), { product: 'ZED-9', stale: '', changed: true });
  assert.deepEqual(core.reconcileProduct('', 'GONE', PSPECS), { product: '', stale: 'GONE', changed: false });
  assert.deepEqual(core.reconcileProduct('', '', PSPECS), { product: '', stale: '', changed: false });
  assert.deepEqual(core.reconcileProduct(undefined, undefined, undefined), { product: '', stale: '', changed: false });
});

// ---------- 3.2 期：下模溫度 3 點、厚度最小值／最大值 ----------
test('3.2 lastTemps：舊格式 { tempUpper, tempLower } → 3 點都以舊 tempLower 當提示（不拋錯、不空白）', () => {
  const s = fakeStorage({ 'rmi:temps:H2': JSON.stringify({ tempUpper: 165, tempLower: 160.5 }) });
  assert.deepEqual(core.lastTemps(s, 'H2'), { tempUpper: 165, tempLower1: 160.5, tempLower2: 160.5, tempLower3: 160.5 });
});
test('3.2 lastTemps：舊格式的 tempLower 壞掉時 3 點為 null；新格式各點獨立', () => {
  const bad = fakeStorage({ 'rmi:temps:H2': JSON.stringify({ tempUpper: 165, tempLower: 'x' }) });
  assert.deepEqual(core.lastTemps(bad, 'H2'), { tempUpper: 165, tempLower1: null, tempLower2: null, tempLower3: null });
  const mixed = fakeStorage({ 'rmi:temps:H2': JSON.stringify({ tempUpper: 1, tempLower1: 10, tempLower2: 'x' }) });
  assert.deepEqual(core.lastTemps(mixed, 'H2'), { tempUpper: 1, tempLower1: 10, tempLower2: null, tempLower3: null });
  assert.doesNotThrow(() => core.lastTemps(fakeStorage({ 'rmi:temps:H2': '[]' }), 'H2'));
});
test('3.2 草稿：舊草稿 tempLower → tempLower1、thickness → thicknessMin；其他新欄位空白', () => {
  const s = fakeStorage();
  const old = { recordId: UUID_A, machine: 'H2', inspector: '測試員A', category: '首模', product: 'TEST-A100',
    mold: 'twg-10', tempUpper: '165', tempLower: '160', thickness: '1.85', defects: [], judgment: 'OK', abnormal: '', measure: '' };
  core.saveDraft(s, 'H2', old, T0);
  const d = core.loadDraft(s, 'H2', T0, ctx);
  assert.equal(d.tempLower1, '160');
  assert.equal(d.thicknessMin, '1.85');
  for (const k of ['tempLower2', 'tempLower3', 'thicknessMax']) assert.equal(d[k], '', k);
  assert.equal(d.tempLower, undefined);
  assert.equal(d.thickness, undefined);
  assert.equal(core.draftHasContent(d), true);
  // 舊草稿數字型態也還原
  core.saveDraft(s, 'H2', { ...old, tempLower: 160.5, thickness: 1.9 }, T0);
  const d2 = core.loadDraft(s, 'H2', T0, ctx);
  assert.equal(d2.tempLower1, '160.5');
  assert.equal(d2.thicknessMin, '1.9');
});
test('3.2 草稿：新格式草稿五個欄位原樣來回；只有舊鍵的草稿缺項會提示其餘欄位', () => {
  const s = fakeStorage();
  core.saveDraft(s, 'H2', fullForm(), T0);
  const d = core.loadDraft(s, 'H2', T0, ctx);
  assert.deepEqual([d.tempLower1, d.tempLower2, d.tempLower3, d.thicknessMin, d.thicknessMax], ['160', '161', '162.5', '1.85', '1.95']);
  const s2 = fakeStorage();
  core.saveDraft(s2, 'H2', { ...fullForm(), tempLower: '160', thickness: '1.85', tempLower1: undefined, tempLower2: undefined, tempLower3: undefined, thicknessMin: undefined, thicknessMax: undefined }, T0);
  const d2 = core.loadDraft(s2, 'H2', T0, ctx);
  assert.deepEqual(core.missingFields(d2, ctx), ['tempLower2', 'tempLower3', 'thicknessMax']);
});
test('3.2 尚缺計數：新的 5 個欄位都算必填，各缺一個就多一項', () => {
  for (const k of ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) {
    assert.deepEqual(core.missingFields(fullForm({ [k]: '' }), ctx), [k], k);
  }
  assert.equal(core.missingFields(core.newForm('H2', () => UUID_A), ctx).length, 11);
});
test('3.2 formErrors：最小值 > 最大值 → thicknessMax 錯誤；remapThicknessErrors 依最後編輯的那一格標示', () => {
  const errs = core.formErrors(fullForm({ thicknessMin: '2.5', thicknessMax: '1.5' }), ctx);
  assert.deepEqual(errs, [{ field: 'thicknessMax', message: '最小值不能大於最大值' }]);
  assert.deepEqual(core.remapThicknessErrors(errs, 'thicknessMax'), errs);
  assert.deepEqual(core.remapThicknessErrors(errs, 'thicknessMin'), [{ field: 'thicknessMin', message: '最小值不能大於最大值' }]);
  assert.deepEqual(core.remapThicknessErrors(errs, undefined), errs);
  // 其他厚度錯誤不搬動
  const over = [{ field: 'thicknessMax', message: '厚度不得超過 50 mm，請確認小數點' }];
  assert.deepEqual(core.remapThicknessErrors(over, 'thicknessMin'), over);
  assert.deepEqual(core.remapThicknessErrors(null, 'thicknessMin'), []);
});
test('3.2 buildSummary 完成畫面厚度：「最小 – 最大 mm」；相等只顯示一個值；舊格式／缺值不拋錯', () => {
  const val = (o) => core.buildSummary(core.buildPayload(fullForm(o), NOW, () => UUID_A))[4].value;
  assert.equal(val({ thicknessMin: '1.85', thicknessMax: '1.95' }), '1.85 – 1.95 mm');
  assert.equal(val({ thicknessMin: '1.8', thicknessMax: '1.80' }), '1.8 mm');
  assert.equal(val({ thicknessMin: '2', thicknessMax: '2.0' }), '2 mm');
  assert.equal(core.buildSummary({ thickness: 1.7 })[4].value, '1.7 mm'); // 舊格式佇列內容
  assert.equal(core.buildSummary({})[4].value, '');
  assert.equal(core.buildSummary({ thicknessMin: '', thicknessMax: '' })[4].value, '');
});
test('3.2 離線佇列：新版 payload 用新欄位原樣放入；舊佇列內容原樣保留不被改寫', () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  const oldPayload = { action: 'submit', recordId: uid('9'), tempUpper: 1, tempLower: 2, thickness: 3 };
  assert.equal(q.add(oldPayload), true);
  assert.equal(q.add(payloadN(2)), true);
  const [a, b] = q.list();
  assert.deepEqual(a.payload, oldPayload);
  assert.equal(b.payload.tempLower3, 162.5);
  assert.equal(b.payload.thicknessMax, 1.95);
  assert.equal('thickness' in b.payload, false);
});

test('3.2 submit 因標題不符回 ok:false（無 errors 陣列）→ 前端視為可重試，進本機佇列保留，不丟掉', async () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  const payload = payloadN(7);
  const res = { ok: false, error: '試算表欄位版本不符，請通知管理者' };
  assert.equal(core.classifyResponse(res), 'retry');
  const r = await core.submitOrQueue(payload, async () => res, q);
  assert.equal(r.kind, 'queued');
  assert.equal(q.pendingCount(), 1);
  // 補送時同樣不丟棄：留在待送，不被標成退回
  const f = await core.flushQueue(q, async () => res);
  assert.equal(f.sent, 0);
  assert.equal(f.rejected, 0);
  assert.equal(q.pendingCount(), 1);
  assert.equal(q.rejectedCount(), 0);
});
