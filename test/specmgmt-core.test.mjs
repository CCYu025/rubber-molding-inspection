// 3.4 期：品名規格管理的前端純函式（B8）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { uid } from './fakes/env.mjs';

const require = createRequire(import.meta.url);
const C = require('../web/core.js');
const L = require('../web/logic.js');

const RID = uid('10000001');
const item = (extra = {}) => ({
  product: 'ABC-1', lower: 1.7, upper: 1.9, timestamp: '2026-12-03T01:00:00.000Z', registrant: '測試甲',
  disabled: false, invalid: false, history: [], ...extra,
});
const catalog = () => [
  item({ product: 'A100' }), item({ product: 'A20', lower: 1, upper: 2, timestamp: '2026-12-06T15:30:00.000Z' }),
  item({ product: 'OLD-1', disabled: true, timestamp: '2026-12-02T01:00:00.000Z' }),
  item({ product: '中文 品名', disabled: true }), item({ product: 'BAD-1', lower: 2, upper: 1, invalid: true }),
];

// ---------- 差異列表 ----------
test('B8 specFieldChanges：哪些格子改過（數值比較，不看字串；無法解析算改過）', () => {
  const it = item();
  assert.deepEqual(C.specFieldChanges(it, { lower: '1.7', upper: '1.9' }), { lower: false, upper: false, membraneLower: false, membraneUpper: false, any: false });
  assert.deepEqual(C.specFieldChanges(it, { lower: '1.70', upper: '1.900' }), { lower: false, upper: false, membraneLower: false, membraneUpper: false, any: false });
  assert.deepEqual(C.specFieldChanges(it, { lower: '１．７', upper: '1.95' }), { lower: false, upper: true, membraneLower: false, membraneUpper: false, any: true }); // 全形數字
  assert.deepEqual(C.specFieldChanges(it, { lower: '1.6', upper: '1.9' }), { lower: true, upper: false, membraneLower: false, membraneUpper: false, any: true });
  assert.deepEqual(C.specFieldChanges(it, { lower: '', upper: 'abc' }), { lower: true, upper: true, membraneLower: false, membraneUpper: false, any: true });
  assert.equal(C.specFieldChanges(it, undefined).any, true);
});
test('B8 specDiffLines：改過的在前「上限 1.90 → 1.95」，沒改的「下限 1.70（不變）」', () => {
  const lines = C.specDiffLines(item({ upper: 1.9 }), { lower: '1.7', upper: '1.95' });
  assert.deepEqual(lines.map((l) => l.text), ['上限 1.90 → 1.95', '下限 1.70（不變）']);
  assert.deepEqual(lines.map((l) => l.changed), [true, false]);
  const both = C.specDiffLines(item(), { lower: '1.6', upper: '2' });
  assert.deepEqual(both.map((l) => l.text), ['下限 1.70 → 1.60', '上限 1.90 → 2.00']);
  const none = C.specDiffLines(item(), { lower: '1.7', upper: '1.9' });
  assert.deepEqual(none.map((l) => l.text), ['下限 1.70（不變）', '上限 1.90（不變）']);
  assert.ok(C.specDiffLines(item(), { lower: 'x', upper: '1.9' })[0].text.includes('x'));
});

// ---------- 清單分組與搜尋 ----------
test('B8 mgrGroups：使用中／已停用分組、自然排序、範圍與日期文字', () => {
  const g = C.mgrGroups(catalog(), '');
  assert.deepEqual(g.active.map((x) => x.product), ['A20', 'A100', 'BAD-1']);
  assert.deepEqual(g.disabled.map((x) => x.product), ['OLD-1', '中文 品名']);
  assert.equal(g.activeTotal, 3);
  assert.equal(g.disabledTotal, 2);
  assert.equal(g.expandDisabled, false); // 沒搜尋時預設收合
  assert.equal(g.active[0].rangeText, '1.00–2.00');
  assert.equal(g.active[0].dateText, '12/6'); // 15:30Z ＝ 台灣 23:30，同一天
  assert.equal(g.active[2].rangeText, '規格有誤');
  assert.equal(g.active[2].invalid, true);
  assert.equal(C.mgrGroups([item({ timestamp: '2026-12-06T16:30:00.000Z' })], '').active[0].dateText, '12/7'); // 台灣已跨日
});
test('B8 mgrGroups：搜尋沿用正規化（大小寫、全形）；只命中停用品名 → 要展開停用區', () => {
  const g = C.mgrGroups(catalog(), 'a2');
  assert.deepEqual(g.active.map((x) => x.product), ['A20']);
  assert.equal(g.expandDisabled, false);
  const d = C.mgrGroups(catalog(), 'old');
  assert.deepEqual(d.active, []);
  assert.deepEqual(d.disabled.map((x) => x.product), ['OLD-1']);
  assert.equal(d.expandDisabled, true);
  assert.equal(d.empty, false);
  assert.equal(C.mgrGroups(catalog(), 'ＯＬＤ').expandDisabled, true); // 全形
  assert.equal(C.mgrGroups(catalog(), '品名').disabled.length, 1); // 中文
  assert.equal(C.mgrGroups(catalog(), '   ').expandDisabled, false); // 只有空白＝沒搜尋
  const none = C.mgrGroups(catalog(), 'zzz');
  assert.equal(none.empty, true);
  assert.equal(none.expandDisabled, false);
  assert.equal(none.activeTotal, 3); // 總數不受搜尋影響
});
test('B8 normalizeCatalog：丟掉壞資料、補欄位；findCatalogItem 用正規化比對', () => {
  const list = C.normalizeCatalog([null, 5, { product: '' }, { product: 'X', lower: 'a', upper: 1 }, { product: 'ok-1', lower: 1, upper: 2, history: [null, { timestamp: 't', lower: 1, upper: 2, status: '停用' }] }]);
  assert.equal(list.length, 1);
  assert.equal(list[0].disabled, false);
  assert.equal(list[0].registrant, '');
  assert.equal(list[0].history.length, 1);
  assert.deepEqual(C.normalizeCatalog(undefined), []);
  assert.equal(C.findCatalogItem(catalog(), 'ｏｌｄ-1').product, 'OLD-1');
  assert.equal(C.findCatalogItem(catalog(), 'nope'), null);
  assert.equal(C.findCatalogItem(catalog(), ''), null);
});

// ---------- 詳細頁文字 ----------
test('B8 updatedByText／disabledBannerText／historyLine', () => {
  assert.equal(C.updatedByText(item({ timestamp: '2026-12-06T15:30:00.000Z' })), '12/6 23:30 由 測試甲 更新');
  assert.equal(C.updatedByText(item({ registrant: '' })), '12/3 09:00　人員未記錄');
  assert.equal(C.disabledBannerText(item({ disabled: true })), '已停用・12/3 由 測試甲 停用');
  assert.equal(C.disabledBannerText(item({ disabled: true, registrant: '' })), '已停用・12/3（人員未記錄）');
  assert.deepEqual(C.historyLine({ timestamp: '2026-12-03T01:00:00.000Z', lower: 1.5, upper: 2, registrant: '測試甲', status: '停用' }),
    { when: '12/3 09:00', range: '1.50–2.00', who: '測試甲', tag: '停用', membrane: '防爆膜：沒有' });
  assert.deepEqual(C.historyLine({ timestamp: '2026-12-03T01:00:00.000Z', lower: 1.5, upper: 2, registrant: '', status: '暫停' }),
    { when: '12/3 09:00', range: '1.50–2.00', who: '人員未記錄', tag: '暫停', membrane: '防爆膜：沒有' }); // 不認得的狀態原樣顯示
  assert.equal(C.historyLine({ timestamp: 'x', lower: null, upper: null }).range, '');
});

// ---------- 前端驗證（同後端規則） ----------
test('B8 specActionCheck：沿用後端驗證規則；update 沒變更要擋；enable 可與停用前相同', () => {
  const f = (op, d, it = item()) => C.specActionCheck(op, d, it, new Set(['測試甲']), '測試甲').map((e) => e.field + ':' + e.message);
  assert.deepEqual(f('update', { lower: '1.7', upper: '1.95' }), []);
  assert.deepEqual(f('update', { lower: '1.7', upper: '1.9' }), ['unchanged:規格沒有變更']);
  assert.deepEqual(f('update', { lower: '', upper: '1.9' }), ['lower:厚度下限必須為數字']);
  assert.deepEqual(f('update', { lower: '2', upper: '1.9' }), ['lower:下限必須小於上限', 'upper:下限必須小於上限']);
  assert.deepEqual(f('update', { lower: '1', upper: '51' }), ['upper:厚度上限不得超過 50']);
  assert.deepEqual(f('update', { lower: '1', upper: '1.2345' }), ['upper:厚度上限最多 3 位小數']);
  const off = item({ disabled: true });
  assert.deepEqual(f('enable', { lower: '1.7', upper: '1.9' }, off), []);
  assert.deepEqual(f('enable', { lower: '0', upper: '1.9' }, off), ['lower:厚度下限必須大於 0']);
  assert.deepEqual(f('update', { lower: '1.6', upper: '1.9' }, off), ['state:這個品名已停用，請先重新啟用']);
  assert.deepEqual(f('enable', { lower: '1.6', upper: '1.9' }), ['state:這個品名目前是使用中，不需要重新啟用']);
});
test('B8 partitionActionErrors：lower、upper 標在欄位；其他（無變更、狀態）是一般訊息，不重複', () => {
  const r = C.partitionActionErrors([
    { field: 'lower', message: 'a' }, { field: 'lower', message: 'a2' }, { field: 'upper', message: 'b' },
    { field: 'unchanged', message: '規格沒有變更' }, { field: 'state', message: '規格沒有變更' }, { field: 'x', message: '' }, null,
  ]);
  assert.deepEqual(r.fields, { lower: 'a', upper: 'b' });
  assert.deepEqual(r.general, ['規格沒有變更']);
});

// ---------- 送出內容與回應分類 ----------
test('B8 buildSpecActionPayload：update／enable 帶上下限（轉數字）；disable 不帶；一律帶 baseTimestamp 與登入人員', () => {
  const it = item();
  const d = { requestId: RID, lower: '1.7', upper: '1.95' };
  assert.deepEqual(C.buildSpecActionPayload('update', it, d, '測試甲'), {
    action: 'specAction', requestId: RID, op: 'update', product: 'ABC-1', registrant: '測試甲',
    baseTimestamp: '2026-12-03T01:00:00.000Z', lower: 1.7, upper: 1.95, membraneLower: '', membraneUpper: '',
  });
  const dis = C.buildSpecActionPayload('disable', it, d, '測試甲');
  assert.equal(dis.op, 'disable');
  assert.ok(!('lower' in dis) && !('upper' in dis));
  assert.equal(dis.baseTimestamp, it.timestamp);
  assert.equal(C.buildSpecActionPayload('enable', it, { ...d, lower: 'x' }, '測試甲').lower, 'x'); // 壞值原樣交給後端驗證
});
test('B8 classifySpecActionResponse：ok／stale／rejected／retry', () => {
  assert.equal(C.classifySpecActionResponse({ ok: true }), 'ok');
  assert.equal(C.classifySpecActionResponse({ ok: true, duplicate: true }), 'ok');
  assert.equal(C.classifySpecActionResponse({ ok: false, errors: [{ field: 'stale', message: 'x' }] }), 'stale');
  assert.equal(C.classifySpecActionResponse({ ok: false, errors: [{ field: 'lower', message: 'x' }, { field: 'stale', message: 'y' }] }), 'stale');
  assert.equal(C.classifySpecActionResponse({ ok: false, errors: [{ field: 'lower', message: 'x' }] }), 'rejected');
  assert.equal(C.classifySpecActionResponse({ ok: false, errors: [{ field: 'state', message: 'x' }] }), 'rejected');
  for (const bad of [null, undefined, 'x', 5, {}, { ok: false }, { ok: false, error: '系統忙碌中' }, { ok: false, errors: [] }, { ok: 'true' }]) {
    assert.equal(C.classifySpecActionResponse(bad), 'retry', JSON.stringify(bad));
  }
});
test('B8 classifySpecList、fetchSpecList', async () => {
  assert.equal(C.classifySpecList({ ok: true, specs: [] }), 'ok');
  for (const bad of [null, {}, { ok: true }, { ok: false, specs: [] }, { ok: true, specs: 'x' }]) assert.equal(C.classifySpecList(bad), 'failed');
  let url = '';
  const r = await C.fetchSpecList(async (u) => { url = u; return { text: async () => '{"ok":true,"specs":[]}' }; }, 'https://x.invalid/exec', 1000);
  assert.equal(url, 'https://x.invalid/exec?action=specList');
  assert.equal(r.ok, true);
  assert.equal(await C.fetchSpecList(async () => { throw new Error('offline'); }, 'https://x.invalid/exec', 1000), null);
});

// ---------- 成功後更新填表用規格、表單已選品名被停用 ----------
const init0 = () => ({ ok: true, machine: 'H2', inspectors: ['測試甲'], specs: [
  { product: 'ABC-1', lower: 1.7, upper: 1.9, timestamp: '2026-12-03T01:00:00.000Z', invalid: false },
  { product: 'XYZ-9', lower: 3, upper: 4, timestamp: '2026-12-02T01:00:00.000Z', invalid: false },
] });
test('B8 停用：init.specs 移除該品名；表單選的就是它 → 清除選擇並提示「請重新選擇品名」', () => {
  const payload = { product: 'ABC-1' };
  const r = C.applySpecActionResult(init0(), 'ABC-1', 'disable', { ok: true }, payload);
  assert.deepEqual(r.init.specs.map((s) => s.product), ['XYZ-9']);
  assert.equal(r.product, '');
  assert.equal(r.clearedProduct, true);
  assert.equal(r.toast, 'ABC-1 已停用，請重新選擇品名');
  // 正規化比對：表單裡的寫法不同也要清
  assert.equal(C.applySpecActionResult(init0(), 'ａｂｃ-1', 'disable', { ok: true }, payload).product, '');
});
test('B8 停用：表單選的是別的品名或沒選 → 不動選擇；提示「已停用 XXX」；不改原 init', () => {
  const i0 = init0();
  const r = C.applySpecActionResult(i0, 'XYZ-9', 'disable', { ok: true }, { product: 'ABC-1' });
  assert.equal(r.product, 'XYZ-9');
  assert.equal(r.clearedProduct, false);
  assert.equal(r.toast, '已停用 ABC-1');
  assert.equal(i0.specs.length, 2);
  assert.equal(C.applySpecActionResult(i0, '', 'disable', { ok: true }, { product: 'ABC-1' }).product, '');
});
test('B8 修改：init 併入新規格（取代舊值）；不動表單選擇；提示文字', () => {
  const res = { ok: true, spec: { product: 'ABC-1', lower: 1.7, upper: 1.95, timestamp: '2026-12-07T01:00:00.000Z', invalid: false } };
  const r = C.applySpecActionResult(init0(), 'ABC-1', 'update', res, { product: 'ABC-1', lower: 1.7, upper: 1.95 });
  assert.equal(r.init.specs.find((s) => s.product === 'ABC-1').upper, 1.95);
  assert.equal(r.init.specs.length, 2);
  assert.equal(r.product, 'ABC-1');
  assert.equal(r.clearedProduct, false);
  assert.equal(r.toast, '已更新 ABC-1（1.70 – 1.95 mm）');
});
test('B8 重新啟用：init 加回該品名；回應沒有 spec 時用送出的值', () => {
  const i = init0();
  i.specs = i.specs.slice(1);
  const r = C.applySpecActionResult(i, '', 'enable', { ok: true, duplicate: true }, { product: 'ABC-1', lower: 1.6, upper: 2.1 });
  assert.deepEqual(r.init.specs.map((s) => s.product).sort(), ['ABC-1', 'XYZ-9']);
  assert.equal(r.toast, '已重新啟用 ABC-1（1.60 – 2.10 mm）');
  // 回應內容不合理（沒有數字）：不動清單，仍給提示
  const bad = C.applySpecActionResult(init0(), '', 'update', { ok: true }, { product: 'ABC-1', lower: 'x', upper: 'y' });
  assert.equal(bad.init.specs.length, 2);
});
test('B8 新增畫面：儲存已停用品名的提示是「已重新啟用」；一般更新與新增不變', () => {
  const init = { ok: true, inspectors: [], specs: [] };
  const payload = { product: 'OLD-1', lower: 1, upper: 2 };
  const spec = { product: 'OLD-1', lower: 1, upper: 2, timestamp: '2026-12-07T01:00:00.000Z' };
  assert.equal(C.applySpecResult(init, '', { ok: true, updated: true, reenabled: true, spec }, payload, false).toast, '已重新啟用 OLD-1（1.00 – 2.00 mm）');
  assert.equal(C.applySpecResult(init, '', { ok: true, updated: true, spec }, payload, false).toast, '已更新 OLD-1（1.00 – 2.00 mm）');
  assert.equal(C.applySpecResult(init, '', { ok: true, updated: false, spec }, payload, false).toast, '已新增 OLD-1（1.00 – 2.00 mm）');
});
test('B8 新增畫面：完整清單讓前端先知道品名是停用的（existing.disabled）；用 init.specs 時不知道', () => {
  const draft = { product: 'old-1', lower: '1', upper: '2', registrant: '測試甲', confirmUpdate: false };
  const cat = [item({ product: 'OLD-1', disabled: true })];
  const withCat = C.specAddCheck(draft, C.specsWithCatalog([], cat), new Set(['測試甲']));
  assert.equal(withCat.existing.disabled, true);
  assert.deepEqual(withCat.errors.map((e) => e.field), ['confirmUpdate']);
  assert.equal(withCat.errors[0].message, '品名曾停用，請確認重新啟用');
  const without = C.specAddCheck(draft, [], new Set(['測試甲']));
  assert.equal(without.existing, null);
  // 後端回報的 existing（含 disabled）也會當作已存在
  const srv = C.specAddCheck(draft, [], new Set(['測試甲']), { product: 'OLD-1', lower: 1.5, upper: 2, timestamp: 't', disabled: true });
  assert.equal(srv.existing.disabled, true);
});

// ---------- 歷史與返回鍵 ----------
test('B8 mgrNavOnPop：面板開著關面板；詳細頁有修改要確認；詳細頁回清單；清單離開', () => {
  assert.deepEqual(C.mgrNavOnPop({ view: 'detail', panel: true, dirty: true }), { action: 'closePanel' });
  assert.deepEqual(C.mgrNavOnPop({ view: 'list', panel: true }), { action: 'closePanel' });
  assert.deepEqual(C.mgrNavOnPop({ view: 'detail', panel: false, dirty: true }), { action: 'confirmDiscard', push: true });
  assert.deepEqual(C.mgrNavOnPop({ view: 'detail', panel: false, dirty: false }), { action: 'toList' });
  assert.deepEqual(C.mgrNavOnPop({ view: 'list', panel: false }), { action: 'exit' });
  assert.deepEqual(C.mgrNavOnPop(undefined), { action: 'exit' });
});
test('B8 mgrNavLeave：程式自己退一層只退一次（重入防護）', () => {
  assert.deepEqual(C.mgrNavLeave({ pending: false }), { back: true, pending: true });
  assert.deepEqual(C.mgrNavLeave({ pending: true }), { back: false, pending: true });
  assert.deepEqual(C.mgrNavLeave(undefined), { back: true, pending: true });
});
test('B8 歷史狀態名稱：重新整理後殘留的管理畫面狀態要清掉；入口離線判斷', () => {
  for (const n of [C.MGR_SCREEN, C.MGR_DETAIL_SCREEN, C.MGR_PANEL_SCREEN]) {
    assert.equal(C.isMgrNavScreen(n), true);
    assert.equal(C.isStaleNavState({ screen: n }), true);
  }
  assert.equal(C.isMgrNavScreen('specAdd'), false);
  assert.equal(C.mgrEntryState(false), 'offline');
  assert.equal(C.mgrEntryState(true), 'loading');
});
test('B8 newActionDraft：預填目前值；requestId 是新的 UUID', () => {
  const d = C.newActionDraft(item(), () => RID);
  assert.deepEqual(d, { requestId: RID, lower: '1.70', upper: '1.90', membraneLower: '', membraneUpper: '', membraneClear: false });
  assert.match(C.newActionDraft(item()).requestId, /^[0-9a-f-]{36}$/);
  assert.equal(L.DEFECTS.length, 21);
});
test('B8 mgrPopKind：落點層級小於目前 → 退一層；大於等於 → 前進鍵（要退回去）', () => {
  assert.equal(C.mgrPopKind({ view: 'list' }, C.FORM_SCREEN), 'back');
  assert.equal(C.mgrPopKind({ view: 'list' }, null), 'back');
  assert.equal(C.mgrPopKind({ view: 'list' }, C.MGR_DETAIL_SCREEN), 'forward');
  assert.equal(C.mgrPopKind({ view: 'detail' }, C.MGR_SCREEN), 'back');
  assert.equal(C.mgrPopKind({ view: 'detail' }, C.MGR_PANEL_SCREEN), 'forward');
  assert.equal(C.mgrPopKind({ view: 'detail', panel: true }, C.MGR_DETAIL_SCREEN), 'back');
  assert.equal(C.mgrPopKind({ view: 'detail', panel: true }, C.MGR_PANEL_SCREEN), 'forward');
  assert.equal(C.mgrLayerDepth('specAdd'), -1);
});
test('B8 patchCatalog：修改、停用、重新啟用後立刻反映在清單那一列（含分組），不改原陣列', () => {
  const cat = catalog();
  const upd = C.patchCatalog(cat, 'update', { product: 'A20', lower: 1.1, upper: 1.35, timestamp: '2026-12-08T01:00:00.000Z', registrant: '測試乙' });
  const a = upd.find((x) => x.product === 'A20');
  assert.deepEqual([a.lower, a.upper, a.disabled, a.registrant], [1.1, 1.35, false, '測試乙']);
  assert.equal(C.mgrGroups(upd, '').active.find((x) => x.product === 'A20').rangeText, '1.10–1.35');
  assert.equal(C.mgrGroups(cat, '').active.find((x) => x.product === 'A20').rangeText, '1.00–2.00');
  const dis = C.patchCatalog(cat, 'disable', { product: 'a20', lower: 1, upper: 2, timestamp: '2026-12-08T01:00:00.000Z' });
  const g = C.mgrGroups(dis, '');
  assert.ok(g.disabled.some((x) => x.product === 'A20'));
  assert.ok(!g.active.some((x) => x.product === 'A20'));
  const en = C.patchCatalog(cat, 'enable', { product: 'OLD-1', lower: 1, upper: 2, timestamp: '2026-12-08T01:00:00.000Z' });
  assert.ok(C.mgrGroups(en, '').active.some((x) => x.product === 'OLD-1'));
  assert.equal(C.patchCatalog(cat, 'update', null).length, cat.length);
  assert.equal(C.patchCatalog(cat, 'update', { product: 'A20', lower: 'x', upper: 2 }).find((x) => x.product === 'A20').lower, 1);
});
test('B8 disabledAreaState：搜尋命中停用區就展開；手動收合後關鍵字不變就維持收合；關鍵字一變重新套用', () => {
  const f = (s) => C.disabledAreaState({ query: 'p34', lastQuery: 'p34', expand: true, manual: false, open: false, ...s });
  assert.deepEqual(f({}), { open: true, manual: false }); // 重讀後重繪：關鍵字沒變也要展開
  assert.deepEqual(f({ manual: true, open: false }), { open: false, manual: true });
  assert.deepEqual(f({ manual: true, open: false, lastQuery: 'p3' }), { open: true, manual: false });
  assert.deepEqual(f({ expand: false, open: true }), { open: true, manual: false }); // 沒命中不主動收合
  assert.deepEqual(f({ expand: false, open: false }), { open: false, manual: false });
  assert.deepEqual(C.disabledAreaState(undefined), { open: false, manual: false });
});
