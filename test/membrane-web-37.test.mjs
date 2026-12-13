// 3.7 期：防爆膜厚度的前端（web/core.js 純函式、app.js／index.html 原始碼斷言）。品名、人員都是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { uid } from './fakes/env.mjs';

const require = createRequire(import.meta.url);
const C = require('../web/core.js');
const L = require('../web/logic.js');
const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const app = readFileSync(join(webDir, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const html = readFileSync(join(webDir, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
const T = '2026-12-03T01:00:00.000Z';
const INIT = {
  ok: true, machine: 'H2', inspectors: ['測試員A'],
  specs: [
    { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, invalid: false, membrane: { lower: 0.25, upper: 0.4 } },
    { product: 'MEM-2', lower: 1.5, upper: 2, timestamp: T, invalid: false, membrane: { lower: 0.1, upper: 0.2 } },
    { product: 'NOM-1', lower: 3, upper: 4, timestamp: T, invalid: false }, // 舊快取：沒有 membrane 欄位
    { product: 'BAD-1', lower: 3, upper: 4, timestamp: T, invalid: false, membrane: null, membraneInvalid: true },
  ],
  skipped: [], formUrl: '',
};
const ctx = () => C.buildCtx(INIT);
const form = (over = {}) => ({
  recordId: uid('1'), machine: 'H2', inspector: '測試員A', category: '巡檢', product: 'MEM-1', mold: 'm1',
  tempUpper: '150', tempLower1: '148', tempLower2: '149', tempLower3: '150', thicknessMin: '1.8', thicknessMax: '1.9',
  membraneMin: '', membraneMax: '', defects: [], judgment: 'OK', abnormal: '', measure: '', ...over,
});

// ---------- 顯示判斷與換品名 ----------
test('membraneVisible／membraneOf：有效的防爆膜規格才顯示；舊快取（沒有欄位）、壞值＝沒有', () => {
  assert.equal(C.membraneVisible(INIT.specs[0]), true);
  assert.equal(C.membraneVisible(INIT.specs[2]), false);
  assert.equal(C.membraneVisible(INIT.specs[3]), false);
  assert.equal(C.membraneVisible(null), false);
  assert.equal(C.membraneVisible({ membrane: { lower: 0.5, upper: 0.5 } }), false);
  assert.equal(C.membraneVisible({ membrane: { lower: 0.1, upper: 5.1 } }), true); // 3.7.1 不設上限
  assert.equal(C.membraneVisible({ membrane: { lower: 0.1, upper: 100 } }), true);
  assert.deepEqual(C.membraneOf({ membrane: { lower: '0.1', upper: '0.2' } }), { lower: 0.1, upper: 0.2 });
});
test('buildCtx：壞掉的 membrane 整理成 null，缺欄位的規格原樣；必填判斷與顯示一致', () => {
  const c = C.buildCtx({ ...INIT, specs: [{ product: 'X-1', lower: 1, upper: 2, timestamp: T, membrane: { lower: 'x', upper: 1 } }] });
  assert.equal(c.specs['X-1'].membrane, null);
});
test('換品名：換到沒有防爆膜的品名 → 清空兩格並隱藏（D4）', () => {
  const r = C.membraneOnProductChange(form({ membraneMin: '0.3', membraneMax: '0.35' }), INIT.specs[0], INIT.specs[2]);
  assert.equal(r.visible, false);
  assert.equal(r.cleared, true);
  assert.equal(r.form.membraneMin, '');
  assert.equal(r.form.membraneMax, '');
  assert.equal(r.hint, false);
});
test('換品名：有換有 → 保留數值、不提示；沒有換有 → 提示一次；沒有換沒有 → 什麼都不做', () => {
  const f = form({ membraneMin: '0.3', membraneMax: '0.35' });
  const keep = C.membraneOnProductChange(f, INIT.specs[0], INIT.specs[1]);
  assert.equal(keep.form.membraneMin, '0.3');
  assert.equal(keep.visible, true);
  assert.equal(keep.hint, false);
  const appear = C.membraneOnProductChange(form(), INIT.specs[2], INIT.specs[0]);
  assert.equal(appear.hint, true);
  assert.equal(appear.visible, true);
  assert.equal(C.MEMBRANE_HINT, '這個品名要填防爆膜厚度');
  const none = C.membraneOnProductChange(form(), INIT.specs[2], INIT.specs[3]);
  assert.deepEqual([none.visible, none.cleared, none.hint], [false, false, false]);
  assert.notEqual(none.form, f); // 回傳新物件，不改原表單
  assert.equal(f.membraneMin, '0.3');
});

// ---------- payload、驗證、尚缺 ----------
test('buildPayload：新版一律帶 membraneMin／membraneMax（隱藏時為空字串），數字轉成數字', () => {
  const p = C.buildPayload(form(), new Date('2026-12-05T01:00:00Z'), () => uid('1'));
  assert.equal(p.membraneMin, '');
  assert.equal(p.membraneMax, '');
  assert.ok('membraneMin' in p && 'membraneMax' in p);
  const p2 = C.buildPayload(form({ membraneMin: '0.30', membraneMax: ' 0.35 ' }), new Date(), () => uid('1'));
  assert.equal(p2.membraneMin, 0.3);
  assert.equal(p2.membraneMax, 0.35);
  const old = form(); delete old.membraneMin; delete old.membraneMax; // 舊表單物件
  const p3 = C.buildPayload(old, new Date(), () => uid('1'));
  assert.equal(p3.membraneMin, '');
});
test('尚缺計數：顯示欄位時兩格算必填；隱藏（沒有防爆膜規格）時不算', () => {
  const miss = C.missingFields(form(), ctx());
  assert.deepEqual(miss, ['membraneMin']); // 兩格都空：後端規則只標第一格（membraneMin）
  const half = C.missingFields(form({ membraneMin: '0.3' }), ctx());
  assert.deepEqual(half, ['membraneMax']);
  assert.deepEqual(C.missingFields(form({ membraneMin: '0.3', membraneMax: '0.4' }), ctx()), []);
  assert.deepEqual(C.missingFields(form({ product: 'NOM-1' }), ctx()), []);
  assert.deepEqual(C.missingFields(form({ product: 'BAD-1' }), ctx()), []);
});
test('formErrors：大數值不產生錯誤（3.7.1 不設上限）；min>max（標在最後編輯的那一格）', () => {
  assert.deepEqual(C.formErrors(form({ membraneMin: '0.3', membraneMax: '5.5' }), ctx()).map((x) => x.field), []);
  assert.deepEqual(C.formErrors(form({ membraneMin: '0.3', membraneMax: '100' }), ctx()).map((x) => x.field), []);
  const mm = C.formErrors(form({ membraneMin: '0.5', membraneMax: '0.4' }), ctx());
  assert.equal(C.remapThicknessErrors(mm, 'membraneMin')[0].field, 'membraneMin');
  assert.equal(C.remapThicknessErrors(mm, 'membraneMax')[0].field, 'membraneMax');
  assert.equal(C.remapThicknessErrors(mm, 'thicknessMin')[0].field, 'membraneMax');
  // 厚度的錯誤不受影響
  const th = [{ field: 'thicknessMax', message: L.MIN_GT_MAX_MESSAGE }];
  assert.equal(C.remapThicknessErrors(th, 'thicknessMin')[0].field, 'thicknessMin');
  assert.ok(C.FIELD_ORDER.indexOf('membraneMin') === C.FIELD_ORDER.indexOf('thicknessMax') + 1);
});

// ---------- membraneRequired ----------
test('classifySubmitRejection：membraneRequired 新分類；relogin、corrected 優先；沒有旗標照舊 inline', () => {
  const errs = [{ field: 'membraneMin', message: 'x' }];
  assert.equal(C.classifySubmitRejection(errs, { membraneRequired: true }), 'membraneRequired');
  assert.equal(C.classifySubmitRejection(errs), 'inline');
  assert.equal(C.classifySubmitRejection(errs, {}), 'inline');
  assert.equal(C.classifySubmitRejection(errs.concat([{ field: 'inspector', message: 'y' }]), { membraneRequired: true }), 'relogin');
  assert.equal(C.classifySubmitRejection([{ field: 'product', message: 'x', correctedTo: 'B-1' }], { membraneRequired: true }), 'corrected');
});
test('submitOrQueue：後端 membraneRequired 的 currentSpec 放進 info；不進佇列', async () => {
  const res = { ok: false, error: 'x', errors: [{ field: 'membraneMin', message: 'm' }], membraneRequired: true, currentSpec: INIT.specs[0] };
  const q = C.createQueue(fakeStorage());
  const r = await C.submitOrQueue(C.buildPayload(form(), new Date(), () => uid('1')), async () => res, q);
  assert.equal(r.kind, 'rejected');
  assert.equal(r.info.membraneRequired, true);
  assert.deepEqual(r.info.currentSpec.membrane, { lower: 0.25, upper: 0.4 });
  assert.equal(q.pendingCount(), 0);
  assert.equal(C.classifySubmitRejection(r.errors, r.info), 'membraneRequired');
});
test('membraneRequiredApply：用 currentSpec 在本機更新規格並顯示欄位，不依賴重新讀取成功；沒有 currentSpec → 要求重新讀取', () => {
  const init = { ...INIT, specs: INIT.specs.filter((s) => s.product !== 'MEM-1').concat([{ product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, invalid: false }]) };
  assert.equal(C.membraneVisible(C.buildCtx(init).specs['MEM-1']), false);
  const ap = C.membraneRequiredApply(init, { membraneRequired: true, currentSpec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, membrane: { lower: 0.25, upper: 0.4 } } }, 'MEM-1');
  assert.equal(ap.showNow, true);
  assert.equal(ap.reload, false);
  assert.equal(ap.notice, '這個品名已加上防爆膜厚度規格，請補填後再送出');
  assert.deepEqual(C.buildCtx(ap.init).specs['MEM-1'].membrane, { lower: 0.25, upper: 0.4 });
  assert.equal(init.specs.length, ap.init.specs.length); // 取代，不重複
  assert.equal(C.missingFields(form(), C.buildCtx(ap.init)).length, 1);
  const none = C.membraneRequiredApply(init, { membraneRequired: true }, 'MEM-1');
  assert.equal(none.reload, true);
  assert.equal(none.showNow, false);
  assert.equal(none.init, init);
});
test('mergeSpec：回應沒有 membrane 欄位（舊後端）保留原本的；有就用（null＝沒有）', () => {
  const a = C.mergeSpec(INIT, { product: 'MEM-1', lower: 1.6, upper: 2, timestamp: T });
  assert.deepEqual(a.specs.find((s) => s.product === 'MEM-1').membrane, { lower: 0.25, upper: 0.4 });
  const b = C.mergeSpec(INIT, { product: 'MEM-1', lower: 1.6, upper: 2, timestamp: T, membrane: null });
  assert.equal(b.specs.find((s) => s.product === 'MEM-1').membrane, null);
  const c = C.mergeSpec(INIT, { product: 'NEW-9', lower: 1, upper: 2, timestamp: T, membrane: { lower: 0.2, upper: 0.3 } });
  assert.deepEqual(c.specs.find((s) => s.product === 'NEW-9').membrane, { lower: 0.2, upper: 0.3 });
});

// ---------- 草稿 ----------
test('草稿：存兩格；還原時以目前規格為準（品名沒有防爆膜就丟掉草稿的值）', () => {
  const s = fakeStorage();
  const now = Date.now();
  C.saveDraft(s, 'H2', form({ membraneMin: '0.3', membraneMax: '0.35' }), now);
  const d = C.loadDraft(s, 'H2', now + 1000, ctx());
  assert.equal(d.membraneMin, '0.3');
  assert.equal(d.membraneMax, '0.35');
  C.saveDraft(s, 'H2', form({ product: 'NOM-1', membraneMin: '0.3', membraneMax: '0.35' }), now);
  const d2 = C.loadDraft(s, 'H2', now + 1000, ctx());
  assert.equal(d2.membraneMin, '');
  assert.equal(d2.membraneMax, '');
  // 不套清單（取得「已不在清單」的品名用）時原樣
  assert.equal(C.loadDraft(s, 'H2', now + 1000).membraneMin, '0.3');
  // 舊草稿沒有這兩個鍵
  const old = form(); delete old.membraneMin; delete old.membraneMax;
  C.saveDraft(s, 'H2', old, now);
  assert.equal(C.loadDraft(s, 'H2', now + 1000, ctx()).membraneMin, '');
  assert.equal(C.draftHasContent(form({ membraneMin: '0.3' })), true);
});
test('離線快取：快取的規格沒有 membrane 欄位＝沒有防爆膜（欄位不顯示、不必填）', () => {
  const s = fakeStorage();
  C.saveCache(s, 'H2', { ...INIT, specs: [{ product: 'NOM-1', lower: 3, upper: 4, timestamp: T, invalid: false }] }, 1);
  const c = C.buildCtx(C.loadCache(s, 'H2').init);
  assert.deepEqual(C.missingFields(form({ product: 'NOM-1' }), c), []);
  assert.equal(C.membraneVisible(c.specs['NOM-1']), false);
});

// ---------- 完成畫面與待送明細 ----------
test('完成畫面：有值時多一列「防爆膜 最小 – 最大 mm」，相等只顯示一個；沒有值不多列', () => {
  const rows = (p) => C.buildSummary(p);
  const base = { inspector: 'A', category: '巡檢', product: 'P', mold: 'M', thicknessMin: 1.8, thicknessMax: 1.9, judgment: 'OK' };
  assert.equal(rows(base).length, 6);
  const r = rows({ ...base, membraneMin: 0.3, membraneMax: 0.35 });
  assert.equal(r.length, 7);
  assert.deepEqual(r[5], { label: '防爆膜', value: '0.3 – 0.35 mm', ng: false });
  assert.equal(r[6].label, '判定');
  assert.equal(rows({ ...base, membraneMin: 0.3, membraneMax: 0.3 })[5].value, '0.3 mm');
  assert.equal(rows({ ...base, membraneMin: '', membraneMax: '' }).length, 6);
  assert.equal(C.membraneText({ membraneMin: 0.3, membraneMax: 0.35 }), '0.3 – 0.35 mm');
  assert.equal(C.membraneText({}), '');
});

// ---------- 新增品名規格 ----------
test('新增頁：草稿帶 membrane 兩格；payload 一律帶；輸入到已存在的品名，沒動過才帶入現值', () => {
  const d = C.newSpecDraft('', '測試員A', () => uid('3'));
  assert.deepEqual([d.membraneLower, d.membraneUpper, d.membraneTouched], ['', '', false]);
  const p = C.buildSpecPayload({ ...d, product: 'new-1', lower: '1', upper: '2' });
  assert.equal(p.membraneLower, '');
  assert.equal(p.membraneUpper, '');
  const p2 = C.buildSpecPayload({ ...d, product: 'new-1', lower: '1', upper: '2', membraneLower: '0.2', membraneUpper: '0.3' });
  assert.deepEqual([p2.membraneLower, p2.membraneUpper], [0.2, 0.3]);
  const existing = { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, membrane: { lower: 0.25, upper: 0.4 } };
  const f = C.specMembraneFill(d, existing);
  assert.deepEqual([f.membraneLower, f.membraneUpper], ['0.25', '0.40']);
  assert.equal(C.specMembraneFill(f, existing), f); // 沒變動回原物件
  // 使用者動過：不覆蓋（含清空）
  const cleared = C.onMembraneEdit(f, 'membraneLower', '');
  assert.equal(cleared.membraneTouched, true);
  assert.equal(C.specMembraneFill(cleared, existing), cleared);
  const typed = C.onMembraneEdit(d, 'membraneUpper', '0.9');
  assert.equal(C.specMembraneFill(typed, existing).membraneUpper, '0.9');
  // 換到沒有防爆膜的品名（沒動過）：清回空白
  const back = C.specMembraneFill(f, { product: 'NOM-1', lower: 3, upper: 4, timestamp: T });
  assert.deepEqual([back.membraneLower, back.membraneUpper], ['', '']);
});
test('新增頁檢查：只填一格、下限>=上限的錯誤、上限 5.1 與 100 有效；已存在品名的 20% 警示與「移除」警告', () => {
  const specs = INIT.specs;
  const d = (extra) => ({ ...C.newSpecDraft('MEM-1', '測試員A', () => uid('3')), lower: '1.5', upper: '2', confirmUpdate: true, ...extra });
  const chk = (draft) => C.specAddCheck(draft, specs, new Set(['測試員A']));
  assert.deepEqual(chk(d({ membraneLower: '0.25', membraneUpper: '' })).errors.map((e) => e.field), ['membraneUpper']);
  assert.deepEqual(chk(d({ membraneLower: '0.25', membraneUpper: '5.1' })).errors, []);
  assert.deepEqual(chk(d({ membraneLower: '0.25', membraneUpper: '100' })).errors, []);
  assert.deepEqual(chk(d({ membraneLower: '0.5', membraneUpper: '0.4' })).errors.map((e) => e.field), ['membraneLower', 'membraneUpper']);
  assert.deepEqual(chk(d({ membraneLower: '0.25', membraneUpper: '0.4' })).errors, []);
  assert.equal(chk(d({ membraneLower: '0.25', membraneUpper: '0.9' })).changeWarn, true);
  assert.equal(chk(d({ membraneLower: '', membraneUpper: '' })).changeWarn, true); // 移除
  assert.equal(chk(d({ membraneLower: '0.25', membraneUpper: '0.4' })).changeWarn, false);
  assert.deepEqual(chk(d({})).existing.membrane, { lower: 0.25, upper: 0.4 });
  assert.equal(C.specDraftHasContent({ ...C.newSpecDraft('', ''), membraneLower: '0.25' }, ''), false); // 沒動過（帶入的）不算內容
  assert.equal(C.specDraftHasContent(C.onMembraneEdit(C.newSpecDraft('', ''), 'membraneLower', '0.2'), ''), true);
});
test('成功提示：有防爆膜時接「・防爆膜 下限–上限」', () => {
  assert.equal(C.specToast({ product: 'A', lower: 1.1, upper: 1.3, membrane: { lower: 0.2, upper: 0.3 } }, false, false, false), '已新增 A（1.10 – 1.30 mm・防爆膜 0.20–0.30）');
  assert.equal(C.specToast({ product: 'A', lower: 1.1, upper: 1.3 }, false, false, false), '已新增 A（1.10 – 1.30 mm）');
  assert.equal(C.mgrSuccessToast('update', 'A', 1.1, 1.3, { lower: 0.2, upper: 0.3 }), '已儲存 A：1.10–1.30 mm・防爆膜 0.20–0.30');
  assert.equal(C.mgrSuccessToast('update', 'A', 1.1, 1.3, null), '已儲存 A：1.10–1.30 mm');
  assert.equal(C.mgrSuccessToast('enable', 'A', 1.1, 1.3, { lower: 0.2, upper: 0.3 }), '已重新啟用 A：1.10–1.30 mm・防爆膜 0.20–0.30');
});

// ---------- 管理詳細頁 ----------
const mitem = (extra = {}) => ({
  product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, registrant: '測試甲', disabled: false, invalid: false,
  membrane: { lower: 0.25, upper: 0.4 }, history: [], ...extra,
});
test('管理頁：草稿帶入現值；改過的格子標「已修改」；沒有防爆膜加上也算修改', () => {
  const it = mitem();
  const d = C.newActionDraft(it, () => uid('4'));
  assert.deepEqual([d.membraneLower, d.membraneUpper], ['0.25', '0.40']);
  assert.equal(C.specFieldChanges(it, d).any, false);
  const ch = C.specFieldChanges(it, { ...d, membraneUpper: '0.45' });
  assert.deepEqual([ch.membraneLower, ch.membraneUpper, ch.any], [false, true, true]);
  const none = mitem({ membrane: null });
  const nd = C.newActionDraft(none, () => uid('4'));
  assert.deepEqual([nd.membraneLower, nd.membraneUpper], ['', '']);
  assert.equal(C.specFieldChanges(none, nd).any, false);
  assert.equal(C.specFieldChanges(none, { ...nd, membraneLower: '0.2' }).membraneLower, true);
  assert.equal(C.specFieldChanges(it, { ...d, membraneLower: '', membraneUpper: '' }).any, true); // 清空＝移除
});
test('管理頁：差異確認列出「沒有 → 範圍」「範圍 → 沒有」「（不變）」', () => {
  const it = mitem();
  const d = C.newActionDraft(it, () => uid('4'));
  const lines = (item, draft) => C.specDiffLines(item, draft).filter((l) => l.field === 'membrane')[0];
  assert.equal(lines(it, d).text, '防爆膜 0.25 – 0.40（不變）');
  assert.equal(lines(it, { ...d, membraneLower: '0.3', membraneUpper: '0.5' }).text, '防爆膜 0.25 – 0.40 → 0.30 – 0.50');
  assert.equal(lines(it, { ...d, membraneLower: '', membraneUpper: '' }).text, '防爆膜 0.25 – 0.40 → 沒有');
  const none = mitem({ membrane: null });
  const nd = C.newActionDraft(none, () => uid('4'));
  assert.equal(lines(none, nd), undefined); // 沒有、也沒要加：不列
  assert.equal(lines(none, { ...nd, membraneLower: '0.25', membraneUpper: '0.4' }).text, '防爆膜 沒有 → 0.25 – 0.40');
  // 改過的排在前面
  assert.equal(C.specDiffLines(it, { ...d, membraneUpper: '0.5' })[0].field, 'membrane');
  assert.match(C.discardSummaryText(it, { ...d, membraneUpper: '0.5' }), /防爆膜 0\.25 – 0\.40 → 0\.25 – 0\.50 還沒儲存/);
});
test('管理頁：檢查與 payload 帶防爆膜；只填一格的錯誤標在空的那格；防爆膜有誤可明確清除', () => {
  const it = mitem();
  const d = C.newActionDraft(it, () => uid('4'));
  const errs = C.specActionCheck('update', { ...d, membraneUpper: '' }, it, new Set(['測試甲']), '測試甲');
  assert.deepEqual(errs.map((e) => e.field), ['membraneUpper']);
  assert.deepEqual(C.partitionActionErrors(errs).fields, { membraneUpper: errs[0].message });
  assert.deepEqual(C.specActionCheck('update', { ...d, membraneUpper: '0.45' }, it, new Set(['測試甲']), '測試甲'), []);
  assert.deepEqual(C.specActionCheck('update', d, it, new Set(['測試甲']), '測試甲').map((e) => e.field), ['unchanged']);
  const p = C.buildSpecActionPayload('update', it, { ...d, membraneUpper: '0.45' }, '測試甲');
  assert.deepEqual([p.membraneLower, p.membraneUpper], [0.25, 0.45]);
  assert.ok(!('membraneLower' in C.buildSpecActionPayload('disable', it, d, '測試甲')));
  const bad = mitem({ membrane: null, membraneInvalid: true });
  const bd = C.newActionDraft(bad, () => uid('4'));
  assert.equal(C.specFieldChanges(bad, bd).any, false);
  const cleared = { ...bd, membraneClear: true };
  assert.equal(C.specFieldChanges(bad, cleared).any, true);
  assert.deepEqual(C.specActionCheck('update', cleared, bad, new Set(['測試甲']), '測試甲'), []);
  assert.equal(C.normalizeCatalog([{ product: 'B', lower: 1, upper: 2, membrane: null, membraneInvalid: true }])[0].membraneInvalid, true);
});
test('管理頁：變更紀錄每筆加防爆膜；目錄整理保留 membrane', () => {
  const cat = C.normalizeCatalog([{
    product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, membrane: { lower: 0.25, upper: 0.4 },
    history: [{ timestamp: T, lower: 1.5, upper: 2, membrane: { lower: 0.25, upper: 0.4 }, registrant: '甲', status: '' }, { timestamp: T, lower: 1, upper: 2, registrant: '甲', status: '' }],
  }]);
  assert.deepEqual(cat[0].membrane, { lower: 0.25, upper: 0.4 });
  assert.equal(C.historyLine(cat[0].history[0]).membrane, '防爆膜 0.25–0.40');
  assert.equal(C.historyLine(cat[0].history[1]).membrane, '防爆膜：沒有');
});
test('管理頁：儲存成功後的狀態帶新的防爆膜，歷史多一筆；提示含防爆膜', () => {
  const it = mitem();
  const d = C.newActionDraft(it, () => uid('4'));
  const payload = C.buildSpecActionPayload('update', it, { ...d, membraneUpper: '0.45' }, '測試甲');
  const res = { ok: true, op: 'update', spec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: '2026-12-07T01:00:00.000Z', registrant: '測試甲', membrane: { lower: 0.25, upper: 0.45 } } };
  const r = C.mgrDetailAfterSuccess(it, 'update', res, payload, () => uid('5'));
  assert.deepEqual(r.item.membrane, { lower: 0.25, upper: 0.45 });
  assert.deepEqual(r.item.history[0].membrane, { lower: 0.25, upper: 0.45 });
  assert.equal(r.draft.membraneUpper, '0.45');
  assert.equal(r.dirty, false);
  assert.equal(r.toast, '已儲存 MEM-1：1.50–2.00 mm・防爆膜 0.25–0.45');
  // 回應沒有 membrane 欄位時用送出的內容
  const r2 = C.mgrDetailAfterSuccess(it, 'update', { ok: true, spec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T } }, { ...payload, membraneLower: '', membraneUpper: '' }, () => uid('5'));
  assert.equal(r2.item.membrane, null);
  // 停用沿用目前的
  const r3 = C.mgrDetailAfterSuccess(it, 'disable', { ok: true, spec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T } }, { registrant: 'x' }, () => uid('5'));
  assert.deepEqual(r3.item.membrane, { lower: 0.25, upper: 0.4 });
  const pc = C.patchCatalog([it], 'update', res.spec);
  assert.deepEqual(pc[0].membrane, { lower: 0.25, upper: 0.45 });
});
test('回填寫頁：品名規格被改過，提示含防爆膜；防爆膜被移除也提示', () => {
  const before = { lower: 1.5, upper: 2, membrane: { lower: 0.25, upper: 0.4 } };
  assert.equal(C.specChangeNotice('MEM-1', before, { lower: 1.5, upper: 2, membrane: { lower: 0.25, upper: 0.5 } }), 'MEM-1 規格已更新為 1.50–2.00・防爆膜 0.25–0.50');
  assert.equal(C.specChangeNotice('MEM-1', before, { lower: 1.5, upper: 2, membrane: null }), 'MEM-1 規格已更新為 1.50–2.00・已無防爆膜');
  assert.equal(C.specChangeNotice('MEM-1', before, { lower: 1.5, upper: 2, membrane: { lower: 0.25, upper: 0.4 } }), '');
  assert.equal(C.specChangeNotice('MEM-1', { lower: 1, upper: 2 }, { lower: 1, upper: 2, membrane: { lower: 0.1, upper: 0.2 } }), 'MEM-1 規格已更新為 1.00–2.00・防爆膜 0.10–0.20');
  assert.equal(C.specChangeNotice('A', { lower: 1, upper: 2 }, { lower: 1.1, upper: 2 }), 'A 規格已更新為 1.10–2.00');
});
test('applySpecActionResult：更新後的規格（含防爆膜）併入 init，提示含防爆膜；移除後 init 的防爆膜是 null', () => {
  const res = { ok: true, spec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, membrane: { lower: 0.3, upper: 0.5 } } };
  const r = C.applySpecActionResult(INIT, 'MEM-1', 'update', res, { product: 'MEM-1' });
  assert.deepEqual(C.buildCtx(r.init).specs['MEM-1'].membrane, { lower: 0.3, upper: 0.5 });
  assert.equal(r.toast, '已更新 MEM-1（1.50 – 2.00 mm・防爆膜 0.30–0.50）');
  const rm = C.applySpecActionResult(INIT, 'MEM-1', 'update', { ok: true, spec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, membrane: null } }, { product: 'MEM-1' });
  assert.equal(C.buildCtx(rm.init).specs['MEM-1'].membrane, null);
  assert.equal(C.membraneVisible(C.buildCtx(rm.init).specs['MEM-1']), false);
});

test('確認面板警告：防爆膜 有 → 沒有 才出現「移除後，填這個品名不再要求防爆膜」；其他情況不出現', () => {
  const it = mitem();
  const d = C.newActionDraft(it, () => uid('4'));
  const W = '移除後，填這個品名不再要求防爆膜';
  assert.deepEqual(C.specConfirmWarnings(it, { ...d, membraneLower: '', membraneUpper: '' }), [W]);
  assert.deepEqual(C.specConfirmWarnings(it, { ...d, membraneLower: ' ', membraneUpper: '' }), [W]);
  assert.deepEqual(C.specConfirmWarnings(it, d), []); // 不變
  assert.deepEqual(C.specConfirmWarnings(it, { ...d, membraneUpper: '0.9' }), []); // 改值
  assert.deepEqual(C.specConfirmWarnings(it, { ...d, membraneLower: '', membraneUpper: '0.4' }), []); // 只清一格：不是移除（會被驗證擋下）
  const none = mitem({ membrane: null });
  assert.deepEqual(C.specConfirmWarnings(none, { lower: '1', upper: '2', membraneLower: '', membraneUpper: '' }), []); // 沒有 → 沒有
  assert.deepEqual(C.specConfirmWarnings(none, { membraneLower: '0.2', membraneUpper: '0.3' }), []); // 沒有 → 有
  assert.deepEqual(C.specConfirmWarnings(mitem({ membrane: null, membraneInvalid: true }), { membraneLower: '', membraneUpper: '' }), []);
  // 面板原始碼：確認面板顯示這句，樣式用既有的 notice-warn
  assert.match(app, /var warns = Core\.specConfirmWarnings\(m\.item, m\.draft\)/);
  assert.match(html, /id="mgr-panel-warn" role="alert" hidden/);
  assert.match(html, /class="notice-warn" id="mgr-panel-warn"/);
});
test('範圍文字不斷行：noBreakRanges 把數字間的空白、單位前的空白換成不斷行；畫面元素有 nb', () => {
  const t = C.noBreakRanges('已儲存 A：1.50–2.00 mm・防爆膜 0.25 – 0.40 mm');
  assert.ok(!/\d–\d/.test(t) && !/\d – \d/.test(t) && !/\d mm/.test(t));
  assert.equal(t.replace(/[\u00a0\u2060]/g, (c) => (c === '\u00a0' ? ' ' : '')), '已儲存 A：1.50–2.00 mm・防爆膜 0.25 – 0.40 mm');
  assert.equal(C.noBreakRanges(undefined), '');
  assert.equal(C.noBreakRanges('下限 1　上限 2'), '下限 1　上限 2');
  assert.match(html, /id="md-current-mem-range"/);
  assert.match(html, /class="nb mono" id="md-current-mem-range"/);
  assert.match(html, /class="spec-existing-line spec-existing-mem" id="s-existing-mem"/);
  assert.match(app, /Core\.noBreakRanges\(text\)/);
  assert.match(app, /Core\.noBreakRanges\(l\.membrane\)/);
});

// ---------- 更正品名確認畫面 ----------
test('更正確認畫面：兩邊規格不同含防爆膜（一邊有一邊沒有也算），警示列出兩邊防爆膜', () => {
  const pv = {
    ok: true, mode: 'merge', product: 'OLD-1', target: 'MEM-1', count: 3, byMachine: [], specDiffers: true,
    wrong: { product: 'OLD-1', lower: 1.5, upper: 2, timestamp: T, disabled: false, membrane: null },
    targetSpec: { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, disabled: false, membrane: { lower: 0.25, upper: 0.4 } },
  };
  const st = C.correctConfirmState({ preview: pv, checked: true }, false, 'OLD-1');
  assert.equal(st.warnLines.length, 3);
  assert.match(st.warnLines[1], /錯誤品名 1\.50–2\.00・防爆膜 沒有　正確品名 1\.50–2\.00・防爆膜 0\.25–0\.40/);
  assert.match(st.warnLines[2], /合併後一律用 1\.50–2\.00・防爆膜 0\.25–0\.40/);
  const rn = C.correctConfirmState({ preview: { ...pv, mode: 'rename', targetSpec: null, specDiffers: false, wrong: { ...pv.wrong, membrane: { lower: 0.1, upper: 0.2 } } } }, false, 'OLD-1');
  assert.ok(rn.lines.some((l) => l.includes('防爆膜 0.10–0.20')));
  const plain = C.correctConfirmState({ preview: { ...pv, wrong: { ...pv.wrong }, targetSpec: { ...pv.targetSpec, membrane: null } } }, false, 'OLD-1');
  assert.ok(!plain.warnLines.join('').includes('防爆膜'));
});
test('更正成功後清單的本機更新帶防爆膜（正確品名、更正那一筆歷史）', () => {
  const cat = [mitem({ product: 'OLD-1', membrane: { lower: 0.1, upper: 0.2 } })];
  const r = C.correctPatchCatalog(cat, 'OLD-1', { target: 'NEW-1', registrant: '甲' }, { ok: true, mode: 'rename', count: 2, spec: { product: 'NEW-1', lower: 1.5, upper: 2, timestamp: T, membrane: { lower: 0.1, upper: 0.2 } } }, T);
  assert.deepEqual(r.item.membrane, { lower: 0.1, upper: 0.2 });
  assert.deepEqual(r.item.history[0].membrane, { lower: 0.1, upper: 0.2 });
});

// ---------- 原始碼斷言（app.js、index.html）----------
const fnBody = (name) => {
  const i = app.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name);
  const j = app.indexOf('\n  }\n', i);
  return app.slice(i, j + 5);
};
test('index.html：新欄位 id、data-field、inputmode="decimal"、群組預設隱藏', () => {
  for (const id of ['f-membraneMin', 'f-membraneMax', 's-membraneLower', 's-membraneUpper', 'md-membraneLower', 'md-membraneUpper']) {
    assert.match(html, new RegExp('<input id="' + id + '"[^>]*inputmode="decimal"'), id);
  }
  assert.match(html, /data-field="membraneMin"/);
  assert.match(html, /data-field="membraneMax"/);
  assert.match(html, /data-sfield="membraneLower"/);
  assert.match(html, /data-mfield="membraneUpper"/);
  assert.match(html, /id="membrane-group"[^>]*\shidden/);
  assert.match(html, /防爆膜厚度（選填・沒有防爆膜的產品留空）/);
  assert.match(html, /for="f-membraneMin"[^>]*>最小值</);
  assert.match(html, /for="f-membraneMax"[^>]*>最大值</);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'id 不得重複');
});
test('app.js：換品名走 membraneOnProductChange（chooseProduct 提示一次）、規格改變後也重新套用', () => {
  assert.match(app, /Core\.membraneOnProductChange\(S\.form, S\.memPrev, spec\)/);
  assert.match(fnBody('chooseProduct'), /applyMembraneState\(true\)/);
  for (const name of ['applyActionResult', 'applySpecSaved', 'applyAliasToForm', 'applyCorrectionToApp']) {
    assert.match(fnBody(name), /applyMembraneState\(false\)/, name);
  }
  assert.match(fnBody('handleCorrectedRejection'), /applyMembraneState\(false\)/);
  assert.match(app, /applyMembraneState\(false\); \/\/ 規格重新讀到/);
  assert.match(fnBody('exitMgr'), /applyMembraneState\(false\)/);
});
test('app.js：membraneRequired 被拒 → 本機更新規格（不依賴重讀）、顯示欄位、提示、不自動重送', () => {
  assert.match(app, /if \(rejKind === 'membraneRequired'\) \{ handleMembraneRequired\(r\.errors, r\.info\); return; \}/);
  const h = app.slice(app.indexOf('async function handleMembraneRequired('), app.indexOf('// 完成畫面：狀態章'));
  assert.match(h, /Core\.membraneRequiredApply\(S\.init, info, S\.form\.product\)/);
  assert.match(h, /if \(ap\.showNow\) \{\n\s*S\.init = ap\.init;\n\s*S\.ctx = Core\.buildCtx\(S\.init\);\n\s*Core\.saveCache/);
  assert.ok(h.indexOf('applyMembraneState(false)') < h.indexOf('await refreshInit()'), '本機更新在重新讀取之前');
  assert.ok(!/onSubmit\(\)|sendPayload\(|submitOrQueue\(/.test(h), '不自動重送');
  // 本機更新那一段（有 currentSpec）完全不 await
  assert.ok(!/await/.test(h.slice(0, h.indexOf('showErrors(errors)'))));
});
test('app.js：送出 payload 由 Core.buildPayload 產生（一律帶防爆膜兩格）；輸入綁定含防爆膜；防爆膜 min>max 錯誤清除', () => {
  assert.match(app, /\['f-membraneMin', 'membraneMin'\], \['f-membraneMax', 'membraneMax'\]/);
  assert.match(app, /S\.lastMemEdited = p\[1\]/);
  assert.match(app, /Core\.remapThicknessErrors\(Core\.remapThicknessErrors\(errors, S\.lastThickEdited\), S\.lastMemEdited\)/);
  assert.match(app, /var payload = Core\.buildPayload\(form, now\)/);
});
test('app.js：新增頁帶入現值不覆蓋已輸入（specMembraneFill）、輸入記為動過；管理頁有清除鈕與四個欄位', () => {
  assert.match(app, /Core\.specMembraneFill\(sp\.draft, chk\.existing\)/);
  assert.match(app, /Core\.onMembraneEdit\(S\.spec\.draft, k, \$\('s-' \+ k\)\.value\)/);
  assert.match(app, /\['lower', 'upper', 'membraneLower', 'membraneUpper'\]\.forEach\(function \(f\) \{\n\s*var box = mfieldBox\(f\);/);
  assert.match(app, /\$\('md-mem-clear'\)\.addEventListener/);
  assert.match(app, /防爆膜規格有誤/);
  assert.match(app, /var SPEC_FIELDS = \['product', 'lower', 'upper', 'membraneLower', 'membraneUpper', 'registrant', 'confirmUpdate'\]/);
});
test('app.js：規格參考框多一行防爆膜厚度；完成畫面與被退回明細用 Core.buildSummary／membraneText', () => {
  assert.match(app, /'防爆膜厚度 下限 '/);
  assert.match(app, /Core\.membraneText\(p\)/);
  assert.match(app, /Core\.buildSummary\(payload\)/);
});

// 行為測試：把 handleMembraneRequired 的原始碼放進 vm（用真的 core、假的畫面函式），確認分支決策真的由 core 結果決定
import vm from 'node:vm';
function runMembraneRequired(info, { refreshFails }) {
  const start = app.indexOf('async function handleMembraneRequired(');
  const src = app.slice(start, app.indexOf('// 完成畫面：狀態章'));
  const calls = [];
  const box = { textContent: '', hidden: true };
  const S = { init: INIT, ctx: C.buildCtx(INIT), form: { product: 'MEM-1' }, machine: 'H2' };
  const sandbox = {
    Core: C, S, store: {}, Date,
    $: () => box,
    renderSpec: () => calls.push('renderSpec'),
    applyMembraneState: () => calls.push('applyMembraneState'),
    scheduleDraft: () => calls.push('scheduleDraft'),
    showToast: (t) => calls.push('toast:' + t),
    focusField: (f) => calls.push('focus:' + f),
    showErrors: () => calls.push('showErrors'),
    refreshInit: async () => { calls.push('refreshInit'); if (refreshFails) throw new Error('boom'); },
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\nthis.fn = handleMembraneRequired;', sandbox);
  return sandbox.fn([{ field: 'membraneMin', message: 'm' }], info).catch(() => {}).then(() => ({ calls, box, S }));
}
test('handleMembraneRequired（vm）：有 currentSpec → 立即顯示欄位與提示、不重讀、不顯示一般錯誤；重讀壞掉也一樣', async () => {
  const spec = { product: 'MEM-1', lower: 1.5, upper: 2, timestamp: T, membrane: { lower: 0.3, upper: 0.5 } };
  for (const refreshFails of [false, true]) {
    const { calls, box, S } = await runMembraneRequired({ membraneRequired: true, currentSpec: spec }, { refreshFails });
    assert.deepEqual(C.buildCtx(S.init).specs['MEM-1'].membrane, { lower: 0.3, upper: 0.5 });
    assert.ok(calls.includes('renderSpec'));
    assert.ok(calls.includes('applyMembraneState'));
    assert.ok(calls.includes('toast:' + C.MEMBRANE_REQUIRED_NOTICE));
    assert.ok(calls.includes('focus:membraneMin'));
    assert.equal(box.textContent, C.MEMBRANE_REQUIRED_NOTICE);
    assert.equal(box.hidden, false);
    assert.ok(!calls.includes('refreshInit'));
    assert.ok(!calls.includes('showErrors'));
  }
});
test('handleMembraneRequired（vm）：沒有 currentSpec → 顯示後端訊息並背景重讀；重讀失敗不丟出', async () => {
  for (const refreshFails of [false, true]) {
    const { calls } = await runMembraneRequired({ membraneRequired: true }, { refreshFails });
    assert.ok(calls.includes('showErrors'));
    assert.ok(calls.includes('refreshInit'));
    assert.ok(!calls.some((c) => c.startsWith('toast:')));
  }
});
