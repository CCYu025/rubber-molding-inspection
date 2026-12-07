// 3.3 期：選人員登入（A1–A9）
import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../web/core.js';

const uid = (d) => [d.repeat(8), d.repeat(4), '4' + d.repeat(3), '8' + d.repeat(3), d.repeat(12)].join('-');
const NOW = new Date('2026-12-07T01:02:03.000Z');
function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
const INIT = {
  ok: true, machine: 'H2', inspectors: ['測試甲', '測試乙'],
  specs: [{ product: 'TEST-A100', lower: 1.75, upper: 1.95, timestamp: '2026-12-03T18:00:00.000Z', invalid: false }],
  skipped: [], formUrl: '',
};
const ctx = core.buildCtx(INIT);
const full = (over = {}) => ({
  recordId: uid('1'), machine: 'H2', inspector: '測試甲', category: '首模', product: 'TEST-A100', mold: 'M1',
  tempUpper: '165', tempLower1: '160', tempLower2: '161', tempLower3: '162', thicknessMin: '1.85', thicknessMax: '1.95',
  defects: [], judgment: 'OK', abnormal: '', measure: '', ...over,
});

// ---- A1 INSPECTOR_KEY 新舊格式 ----
test('A1 舊格式（純字串）：讀得到人員、沒有時間', () => {
  const s = fakeStorage({ 'rmi:inspector': JSON.stringify('測試甲') });
  assert.deepEqual(core.loadInspectorRecord(s), { name: '測試甲', atMs: null });
  assert.equal(core.loadInspector(s), '測試甲');
});
test('A1 新格式（物件）：讀得到人員與時間；存檔後可讀回', () => {
  const s = fakeStorage({ 'rmi:inspector': JSON.stringify({ name: '測試乙', atMs: 1234 }) });
  assert.deepEqual(core.loadInspectorRecord(s), { name: '測試乙', atMs: 1234 });
  const s2 = fakeStorage();
  core.saveInspector(s2, '測試甲', 99);
  assert.deepEqual(JSON.parse(s2.m.get('rmi:inspector')), { name: '測試甲', atMs: 99 });
  assert.deepEqual(core.loadInspectorRecord(s2), { name: '測試甲', atMs: 99 });
});
test('A1 壞資料：空、壞 JSON、數字、null、陣列、缺 name、name 不是字串、atMs 不是數字', () => {
  const bad = { name: '', atMs: null };
  assert.deepEqual(core.loadInspectorRecord(fakeStorage()), bad);
  for (const raw of ['{x', '5', 'null', '[]', '{"atMs":5}', '{"name":5}']) {
    assert.deepEqual(core.loadInspectorRecord(fakeStorage({ 'rmi:inspector': raw })), bad, raw);
  }
  assert.deepEqual(core.loadInspectorRecord(fakeStorage({ 'rmi:inspector': '{"name":"測試甲","atMs":"x"}' })), { name: '測試甲', atMs: null });
  assert.deepEqual(core.loadInspectorRecord(fakeStorage({ 'rmi:inspector': '{"name":"測試甲","atMs":null}' })), { name: '測試甲', atMs: null });
});

// ---- A2 登入預設值 ----
test('A2 預設值：上次人員在名單 → 預設；不在名單、沒有紀錄、名單空 → 請選擇（空字串）', () => {
  assert.equal(core.loginDefault('測試甲', ['測試甲', '測試乙']), '測試甲');
  assert.equal(core.loginDefault('測試丙', ['測試甲', '測試乙']), '');
  assert.equal(core.loginDefault('', ['測試甲']), '');
  assert.equal(core.loginDefault(undefined, ['測試甲']), '');
  assert.equal(core.loginDefault('測試甲', []), '');
  assert.equal(core.loginDefault('測試甲', undefined), '');
});

// ---- A3 上次使用時間 ----
test('A3 時間格式：今天、非今天、沒有時間', () => {
  const now = new Date(2026, 11, 7, 15, 30).getTime();
  assert.equal(core.lastUsedText(new Date(2026, 11, 7, 8, 12).getTime(), now), '今天 08:12');
  assert.equal(core.lastUsedText(new Date(2026, 11, 6, 23, 5).getTime(), now), '12/6 23:05');
  assert.equal(core.lastUsedText(new Date(2026, 0, 2, 9, 0).getTime(), now), '1/2 09:00');
  assert.equal(core.lastUsedText(null, now), '');
  assert.equal(core.lastUsedText(undefined, now), '');
  assert.equal(core.lastUsedText(NaN, now), '');
  assert.equal(core.lastUsedText('x', now), '');
});

// ---- A4 已填項目計數 ----
test('A4 空表單為 0；系統欄位（機台、人員、recordId）不算', () => {
  assert.equal(core.filledCount(core.newForm('H2', () => uid('1'))), 0);
  assert.equal(core.filledCount({ ...core.newForm('H2', () => uid('1')), inspector: '測試甲' }), 0);
  assert.equal(core.filledCount(null), 0);
});
test('A4 各欄位各算 1；外觀多選算 1；空白字串不算', () => {
  const base = core.newForm('H2', () => uid('1'));
  const fields = { category: '首模', product: 'TEST-A100', mold: 'M1', tempUpper: '1', tempLower1: '1', tempLower2: '1', tempLower3: '1',
    thicknessMin: '1', thicknessMax: '1', judgment: 'OK', abnormal: 'x', measure: 'y' };
  for (const [k, v] of Object.entries(fields)) {
    assert.equal(core.filledCount({ ...base, [k]: v }), 1, k);
    assert.equal(core.filledCount({ ...base, [k]: '   ' }), 0, k + ' 空白');
  }
  assert.equal(core.filledCount({ ...base, defects: ['塞孔', '針孔拉傷'] }), 1);
  assert.equal(core.filledCount({ ...base, ...fields, defects: ['塞孔'] }), 13);
  assert.equal(core.filledCount(full()), 10);
});
test('A4 switchPlan：沒有內容直接切換、有內容要問並帶項數', () => {
  assert.deepEqual(core.switchPlan(core.newForm('H2', () => uid('1'))), { ask: false, count: 0 });
  assert.deepEqual(core.switchPlan({ ...core.newForm('H2', () => uid('1')), mold: 'M1', tempUpper: '150' }), { ask: true, count: 2 });
});

// ---- A5 草稿歸屬 ----
test('A5 草稿歸屬：同人、不同人、草稿無 inspector', () => {
  assert.equal(core.draftOwnership('測試甲', '測試甲'), 'same');
  assert.equal(core.draftOwnership('測試乙', '測試甲'), 'other');
  assert.equal(core.draftOwnership('', '測試甲'), 'same');
  assert.equal(core.draftOwnership(undefined, '測試甲'), 'same');
});
test('A5 draftInspector／draftSavedAt：原樣讀草稿（人員已停用也讀得到），不刪除草稿', () => {
  const s = fakeStorage();
  assert.equal(core.draftInspector(s, 'H2'), '');
  assert.equal(core.draftSavedAt(s, 'H2'), null);
  core.saveDraft(s, 'H2', full({ inspector: '已停用的人' }), 5000);
  assert.equal(core.draftInspector(s, 'H2'), '已停用的人');
  assert.equal(core.draftSavedAt(s, 'H2'), 5000);
  assert.ok(s.m.has(core.draftKey('H2')));
  const s2 = fakeStorage({ [core.draftKey('H2')]: '{壞' });
  assert.equal(core.draftInspector(s2, 'H2'), '');
  assert.equal(core.draftSavedAt(s2, 'H2'), null);
  assert.ok(s2.m.has(core.draftKey('H2')), '壞草稿也不在這裡刪除');
});

// ---- A6 payload 的 inspector 與 fromQueue ----
test('A6 登入人員寫進表單與 payload.inspector；原表單不被改', () => {
  const f = full({ inspector: '' });
  const g = core.applyLogin(f, '測試乙');
  assert.equal(g.inspector, '測試乙');
  assert.equal(f.inspector, '');
  assert.equal(core.buildPayload(g, NOW).inspector, '測試乙');
  assert.deepEqual(core.formErrors(g, ctx, NOW), []);
});
test('A6 即時送出的 payload 不帶 fromQueue', async () => {
  const got = [];
  const q = core.createQueue(fakeStorage());
  await core.submitOrQueue(core.buildPayload(full(), NOW), async (p) => { got.push(p); return { ok: true }; }, q);
  assert.equal(got.length, 1);
  assert.ok(!('fromQueue' in got[0]) || got[0].fromQueue === false);
});
test('A6 佇列補送的 payload 帶 fromQueue:true（布林），佇列內存的紀錄不帶', async () => {
  const s = fakeStorage();
  const q = core.createQueue(s);
  const p = core.buildPayload(full(), NOW);
  assert.equal((await core.submitOrQueue(p, async () => null, q)).kind, 'queued');
  assert.ok(!('fromQueue' in q.list()[0].payload));
  const got = [];
  await core.flushQueue(q, async (x) => { got.push(x); return null; });
  assert.equal(got.length, 1);
  assert.strictEqual(got[0].fromQueue, true);
  assert.equal(got[0].inspector, '測試甲');
  assert.ok(!('fromQueue' in q.list()[0].payload), '重試失敗後佇列內存的紀錄仍不帶旗標');
  assert.deepEqual(core.withFromQueue({ a: 1 }), { a: 1, fromQueue: true });
});

// ---- A8 以 inspector 錯誤退回 ----
test('A8 送出被 inspector 錯誤退回 → relogin；其他錯誤 → inline', () => {
  assert.equal(core.classifySubmitRejection([{ field: 'inspector', message: '檢查人員不在啟用名單' }]), 'relogin');
  assert.equal(core.classifySubmitRejection([{ field: 'product', message: 'x' }, { field: 'inspector', message: 'y' }]), 'relogin');
  assert.equal(core.classifySubmitRejection([{ field: 'product', message: 'x' }]), 'inline');
  assert.equal(core.classifySubmitRejection([{ field: '', message: '後端拒絕此紀錄' }]), 'inline');
  assert.equal(core.classifySubmitRejection([]), 'inline');
  assert.equal(core.classifySubmitRejection(null), 'inline');
  // 實際從後端回應整理出來的錯誤
  const res = { ok: false, error: '檢查人員不在啟用名單', errors: [{ field: 'inspector', message: '檢查人員不在啟用名單' }] };
  assert.equal(core.classifySubmitRejection(core.rejectionErrors(res)), 'relogin');
});
test('A8 被以 inspector 退回時，submitOrQueue 回 rejected 且不進佇列（內容留在畫面）', async () => {
  const q = core.createQueue(fakeStorage());
  const res = { ok: false, errors: [{ field: 'inspector', message: '檢查人員不在啟用名單' }] };
  const r = await core.submitOrQueue(core.buildPayload(full(), NOW), async () => res, q);
  assert.equal(r.kind, 'rejected');
  assert.equal(core.classifySubmitRejection(r.errors), 'relogin');
  assert.equal(q.pendingCount(), 0);
});

// ---- A9 新增品名規格的 registrant ----
test('A9 新增品名規格：registrant 取登入人員', () => {
  const d = core.newSpecDraft('new-1', '測試乙', () => uid('3'));
  d.lower = '1'; d.upper = '2';
  const p = core.buildSpecPayload(d);
  assert.equal(p.registrant, '測試乙');
  assert.deepEqual(core.specAddCheck(d, INIT.specs, ctx.inspectors, null).errors, []);
});

// ---- 導覽狀態 ----
test('isStaleNavState 也清掉殘留的 formMain', () => {
  assert.equal(core.isStaleNavState({ screen: core.FORM_SCREEN }), true);
  assert.equal(core.isStaleNavState({ screen: 'specAdd' }), true);
  assert.equal(core.isStaleNavState(null), false);
});
