// 3.6 期 E9：更正品名的前端（純函式、導覽、app.js 薄層的精確原始碼斷言、與假後端串起來的整段流程）。
// 所有品名、人員都是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { makeEnv, goodInput, post, get, uid, NEW_HEADERS } from './fakes/env.mjs';
import { outsideCorrect } from './fakes/correct-region.mjs';

const require = createRequire(import.meta.url);
const C = require('../web/core.js');
const L = require('../shared/logic.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const app = read('web/app.js');
const html = read('web/index.html');
const coreSrc = read('web/core.js');

const W = 'TWG-125G5BYI1';
const R = 'TWG-125G5BY11';
const mem = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

// ---------- 別名 ----------
test('E9 resolveProductAlias：換名、連鎖、正規化、循環與層數上限', () => {
  const al = { 'TWG-125G5BYI1': R, 'OLD-1': 'MID-1', 'MID-1': 'NEW-1' };
  assert.deepEqual(C.resolveProductAlias(W, al), { product: R, changed: true });
  assert.deepEqual(C.resolveProductAlias('ｔｗｇ-125g5byi1', al), { product: R, changed: true }); // 全形、小寫
  assert.deepEqual(C.resolveProductAlias('old-1', al), { product: 'NEW-1', changed: true }); // 連鎖壓縮
  assert.deepEqual(C.resolveProductAlias('OTHER', al), { product: 'OTHER', changed: false });
  assert.deepEqual(C.resolveProductAlias('', al), { product: '', changed: false });
  assert.deepEqual(C.resolveProductAlias(null, al), { product: '', changed: false });
  assert.deepEqual(C.resolveProductAlias('A', { A: 'B', B: 'A' }), { product: 'A', changed: false }); // 循環：不換
  const long = {};
  for (let i = 0; i < 12; i++) long['N' + i] = 'N' + (i + 1);
  assert.equal(C.resolveProductAlias('N0', long).changed, false); // 超過 10 層
  assert.equal(C.resolveProductAlias('N5', long).product, 'N12'); // 7 層內可解
  assert.equal(C.resolveProductAlias(W, undefined).changed, false);
});
test('E9 applyAliasesToInit：殘留的舊品名從清單拿掉、最近用過換新名並去重；沒變動回原物件', () => {
  const init = {
    productAliases: { [W]: R },
    specs: [{ product: W, lower: 1, upper: 2 }, { product: R, lower: 1, upper: 2 }, { product: 'X-1', lower: 1, upper: 2 }],
    recentProducts: [{ product: W, timestamp: 't1' }, { product: 'X-1', timestamp: 't2' }, { product: R, timestamp: 't3' }],
  };
  const r = C.applyAliasesToInit(init);
  assert.deepEqual(r.specs.map((s) => s.product), [R, 'X-1']);
  assert.deepEqual(r.recentProducts, [{ product: R, timestamp: 't1' }, { product: 'X-1', timestamp: 't2' }]);
  assert.equal(init.specs.length, 3); // 不改原物件
  const clean = { productAliases: { [W]: R }, specs: [{ product: R }], recentProducts: [{ product: R, timestamp: 't' }] };
  assert.equal(C.applyAliasesToInit(clean), clean);
  const none = { specs: [{ product: W }] };
  assert.equal(C.applyAliasesToInit(none), none);
  assert.equal(C.applyAliasesToInit(null), null);
});
test('E9 aliasDraftState：填寫中的品名與「已不在清單」的舊品名都套用別名；沒更正不動', () => {
  const al = { [W]: R };
  assert.deepEqual(C.aliasDraftState(W, '', al), { product: R, stale: '', changed: true, notice: '品名已更正為 ' + R });
  assert.deepEqual(C.aliasDraftState('', 'twg-125g5byi1', al), { product: '', stale: R, changed: true, notice: '品名已更正為 ' + R });
  assert.deepEqual(C.aliasDraftState('X-1', '', al), { product: 'X-1', stale: '', changed: false, notice: '' });
  assert.equal(C.aliasDraftState(W, '', {}).changed, false);
});
test('E9 草稿：舊品名載入時換成正確品名並有提示；快取（buildCtx）帶別名', () => {
  const st = mem();
  const init = { machine: 'H2', inspectors: ['測試甲'], specs: [{ product: R, lower: 4.4, upper: 4.8 }], productAliases: { [W]: R } };
  const ctx = C.buildCtx(init);
  assert.deepEqual(ctx.aliases, { [W]: R });
  C.saveDraft(st, 'H2', Object.assign(C.newForm('H2'), { product: W, mold: 'M1' }), 1000);
  const d = C.loadDraft(st, 'H2', 2000, ctx);
  assert.equal(d.product, R);
  assert.equal(d.mold, 'M1');
  assert.equal(C.draftAliasNotice(st, 'H2', ctx.aliases), '品名已更正為 ' + R);
  C.saveDraft(st, 'H2', Object.assign(C.newForm('H2'), { product: R }), 1000);
  assert.equal(C.draftAliasNotice(st, 'H2', ctx.aliases), '');
  assert.equal(C.draftAliasNotice(mem(), 'H2', ctx.aliases), '');
  // 沒有 aliases 的 ctx（舊行為）：舊品名不在清單 → 清空
  C.saveDraft(st, 'H2', Object.assign(C.newForm('H2'), { product: W }), 1000);
  assert.equal(C.loadDraft(st, 'H2', 2000, { specs: ctx.specs, inspectors: ctx.inspectors }).product, '');
});
test('E9 mergeRecentProducts 吃別名：本機與後端的舊名都換成正確品名並去重', () => {
  const specs = [{ product: R }, { product: 'X-1' }];
  const al = { [W]: R };
  const local = [{ product: W, atMs: 5000 }, { product: 'X-1', atMs: 4000 }];
  const server = [{ product: R, timestamp: new Date(1000).toISOString() }];
  assert.deepEqual(C.mergeRecentProducts(server, local, specs, 3, al), [R, 'X-1']);
  assert.deepEqual(C.mergeRecentProducts(server, local, specs, 3), ['X-1', R]); // 沒給別名：舊名不在清單被排除（原行為）
});

// ---------- correctedTo ----------
test('E9 classifySubmitRejection：corrected；relogin 優先；其他 inline。rejectionErrors 保留 correctedTo', () => {
  const res = { ok: false, errors: [{ field: 'product', message: '品名已更正為 ' + R + '，請重新確認', correctedTo: R }] };
  const errs = C.rejectionErrors(res);
  assert.deepEqual(errs, [{ field: 'product', message: '品名已更正為 ' + R + '，請重新確認', correctedTo: R }]);
  assert.equal(C.classifySubmitRejection(errs), 'corrected');
  assert.equal(C.classifySubmitRejection(errs.concat([{ field: 'inspector', message: 'x' }])), 'relogin');
  assert.equal(C.classifySubmitRejection([{ field: 'product', message: '品名不在清單' }]), 'inline');
  assert.equal(C.classifySubmitRejection([{ field: 'mold', message: 'x', correctedTo: R }]), 'inline'); // 只認品名欄
  assert.equal(C.classifySubmitRejection([{ field: 'product', message: 'x', correctedTo: '' }]), 'inline');
  assert.deepEqual(C.rejectionErrors({ ok: false, errors: [{ field: 'product', message: 'm' }] }), [{ field: 'product', message: 'm' }]); // 沒有就不加欄位
  assert.deepEqual(C.correctedSubmitState(errs), { product: R, notice: '品名已更正為 ' + R + '，請重新確認後再送出' });
  assert.equal(C.correctedToOf([]), '');
  assert.equal(C.correctedToOf(null), '');
});

// ---------- 導覽 ----------
test('E9 導覽：mgrNavOnPop 輸入／確認／送出中；層級與前進鍵判斷；isMgrNavScreen；底部列種類', () => {
  assert.deepEqual(C.mgrNavOnPop({ view: 'correct', panel: false, dirty: true }), { action: 'toDetail' });
  assert.deepEqual(C.mgrNavOnPop({ view: 'confirm', panel: false, sending: false }), { action: 'toCorrect' });
  assert.deepEqual(C.mgrNavOnPop({ view: 'confirm', panel: false, sending: true }), { action: 'stay', push: true });
  assert.deepEqual(C.mgrNavOnPop({ view: 'correct', sending: true }), { action: 'toDetail' }); // 只有確認畫面鎖返回
  assert.equal(C.mgrNavOnPop({ view: 'detail', panel: false, dirty: false }).action, 'toList'); // 既有行為不變
  assert.equal(C.mgrLayerDepth(C.MGR_CORRECT_SCREEN), 3);
  assert.equal(C.mgrLayerDepth(C.MGR_CONFIRM_SCREEN), 4);
  assert.equal(C.mgrPopKind({ view: 'confirm' }, C.MGR_CORRECT_SCREEN), 'back');
  assert.equal(C.mgrPopKind({ view: 'confirm' }, C.MGR_CONFIRM_SCREEN), 'forward');
  assert.equal(C.mgrPopKind({ view: 'correct' }, C.MGR_DETAIL_SCREEN), 'back');
  assert.equal(C.mgrPopKind({ view: 'correct' }, C.MGR_CONFIRM_SCREEN), 'forward');
  assert.equal(C.mgrPopKind({ view: 'correct' }, C.MGR_CORRECT_SCREEN), 'forward');
  assert.equal(C.mgrPopKind({ view: 'detail' }, C.MGR_CORRECT_SCREEN), 'forward');
  assert.equal(C.isMgrNavScreen(C.MGR_CORRECT_SCREEN), true);
  assert.equal(C.isMgrNavScreen(C.MGR_CONFIRM_SCREEN), true);
  assert.equal(C.isStaleNavState({ screen: C.MGR_CONFIRM_SCREEN }), true);
  assert.equal(C.navKey({ screen: 'mgr', mode: 'ready', view: 'confirm' }), 'mgr-confirm');
  assert.equal(C.mgrBarKind({ mode: 'ready', view: 'detail', panel: null }), 'save');
  assert.equal(C.mgrBarKind({ mode: 'ready', view: 'detail', panel: 'confirm' }), '');
  assert.equal(C.mgrBarKind({ mode: 'ready', view: 'correct', panel: null }), 'correct');
  assert.equal(C.mgrBarKind({ mode: 'ready', view: 'confirm', panel: null }), 'confirm');
  assert.equal(C.mgrBarKind({ mode: 'offline', view: 'list' }), '');
  assert.equal(C.mgrBarKind({ mode: 'ready', view: 'list' }), '');
  assert.equal(C.correctNavTitle('correct', ''), '更正品名');
  assert.equal(C.correctNavTitle('confirm', 'rename'), '確認更正');
  assert.equal(C.correctNavTitle('confirm', 'merge'), '確認合併');
  assert.equal(C.correctNavTitle('detail', 'merge'), '');
  assert.equal(C.navBackBlocked({ busy: false, pending: false, sending: true }), true); // 送出中鎖住返回鈕
});

// ---------- 輸入與確認畫面 ----------
const T1 = '2026-12-01T01:00:00.000Z';
const catalogRaw = () => [
  { product: W, lower: 4.4, upper: 4.9, timestamp: T1, registrant: '測試甲', disabled: false, history: [] },
  { product: R, lower: 4.4, upper: 4.8, timestamp: '2026-12-02T01:00:00.000Z', registrant: '測試丙', disabled: false, history: [] },
  { product: 'TWG-125G5BH1', lower: 4.4, upper: 4.8, timestamp: T1, registrant: '測試甲', disabled: false, history: [] },
  { product: 'OFF-1', lower: 1, upper: 2, timestamp: T1, registrant: '測試甲', disabled: true, history: [] },
];
const catalog = () => C.normalizeCatalog(catalogRaw());
const wrongItem = () => C.findCatalogItem(catalog(), W);
const withTarget = (t) => Object.assign(C.newCorrectDraft(), { target: t });

test('E9 correctInputState：空白、自己、格式、改名、合併、合併到停用', () => {
  const it = wrongItem();
  const cat = catalog();
  assert.equal(C.correctInputState(withTarget(''), it, cat).canNext, false);
  assert.equal(C.correctInputState(withTarget(''), it, cat).error, '');
  const self = C.correctInputState(withTarget('twg-125g5byi1'), it, cat);
  assert.equal(self.canNext, false);
  assert.equal(self.error, '不能更正成自己');
  const bad = C.correctInputState(withTarget('品名 有 空白!'), it, cat);
  assert.equal(bad.canNext, false);
  assert.match(bad.error, /格式不正確/);
  const ren = C.correctInputState(withTarget('twg-125g5by12'), it, cat);
  assert.deepEqual([ren.mode, ren.canNext, ren.error, ren.target], ['rename', true, '', 'TWG-125G5BY12']);
  assert.match(ren.saveAs, /將存為：TWG-125G5BY12/);
  const mer = C.correctInputState(withTarget('ＴＷＧ-125G5BY11'), it, cat);
  assert.deepEqual([mer.mode, mer.canNext, mer.targetItem.product], ['merge', true, R]);
  const off = C.correctInputState(withTarget('off-1'), it, cat);
  assert.equal(off.canNext, false);
  assert.match(off.error, /已停用/);
  assert.equal(C.correctInputState(withTarget('X'), null, cat).canNext, false);
});
test('E9 correctSuggestions：相近的既有品名（不含自己）、不同字元標記、已停用加註；沒輸入就以錯誤品名為準', () => {
  const it = wrongItem();
  const s = C.correctSuggestions(it, catalog(), 'TWG-125G5BY11x');
  assert.ok(s.every((x) => x.product !== W));
  const none = C.correctSuggestions(it, catalog(), '');
  assert.deepEqual(none.map((x) => x.product), [R, 'TWG-125G5BH1']); // 骨架鍵相同的 R 在前
  assert.equal(none[0].rangeText, '4.40–4.80');
  assert.deepEqual(none[0].segments.filter((g) => g.diff).map((g) => g.text), ['1']);
  const off = C.correctSuggestions(it, C.normalizeCatalog(catalogRaw().concat([{ product: 'TWG-125G5BYI2', lower: 1, upper: 2, timestamp: T1, disabled: true }])), '');
  assert.equal(off.find((x) => x.product === 'TWG-125G5BYI2').disabled, true);
  assert.deepEqual(C.correctSuggestions(null, catalog(), ''), []);
  assert.ok(C.correctSuggestions(it, catalog(), 'x').length <= 5);
  assert.deepEqual(C.correctWrongSegments(W, R).filter((g) => g.diff).map((g) => g.text), ['I']);
  assert.deepEqual(C.correctWrongSegments(W, ''), [{ text: W, diff: false }]);
});
test('E9 correctEditState：內容一變就換新 requestId、取消勾選與預覽；內容沒變不動', () => {
  const a = Object.assign(C.newCorrectDraft(() => 'id-1'), { target: 'X', checked: true, preview: { mode: 'merge' }, error: 'e' });
  const same = C.correctEditState(a, 'X', () => 'id-2');
  assert.equal(same.corr, a);
  const b = C.correctEditState(a, 'Y', () => 'id-2').corr;
  assert.deepEqual([b.target, b.requestId, b.checked, b.preview, b.error], ['Y', 'id-2', false, null, '']);
  assert.equal(C.openCorrectState(() => 'id-3').corr.requestId, 'id-3');
  assert.equal(C.openCorrectState().view, 'correct');
});

const previewRes = (o = {}) => Object.assign({
  ok: true, mode: 'merge', product: W, target: R, count: 12,
  wrong: { product: W, lower: 4.4, upper: 4.9, timestamp: T1 }, targetSpec: { product: R, lower: 4.4, upper: 4.8, timestamp: '2026-12-02T01:00:00.000Z' }, specDiffers: true,
  byMachine: [{ machine: 'G1', count: 3, from: '2026-12-04T01:00:00.000Z', to: '2026-12-04T05:00:00.000Z' }, { machine: 'H2', count: 9, from: '2026-12-04T01:00:00.000Z', to: '2026-12-06T01:00:00.000Z' }],
}, o);
test('E9 確認畫面狀態：合併（規格不同警示、機台分佈）、改名、筆數 0、超過 100 筆、按鈕文字與可按狀態', () => {
  const corr = Object.assign(C.newCorrectDraft(), { preview: previewRes(), checked: false });
  const cs = C.correctConfirmState(corr, false, W);
  assert.equal(cs.ready, true);
  assert.equal(cs.merge, true);
  assert.equal(cs.headline, '將會改正檢查紀錄 12 筆：');
  assert.deepEqual(cs.groups, ['・G1：3 筆（12/4）', '・H2：9 筆（12/4～12/6）']);
  assert.equal(cs.warnLines[0], '兩邊規格不同：');
  assert.match(cs.warnLines[2], /合併後一律用 4\.40–4\.80/);
  assert.equal(cs.buttonText, '合併並套用到 12 筆紀錄');
  assert.equal(cs.enabled, false); // 沒勾確認
  assert.equal(cs.arrowText, '併入既有品名');
  assert.deepEqual(cs.wrongSegments.filter((g) => g.diff).map((g) => g.text), ['I']);
  assert.deepEqual(cs.targetSegments.filter((g) => g.diff).map((g) => g.text), ['1']);
  assert.equal(C.correctConfirmState(Object.assign({}, corr, { checked: true }), false, W).enabled, true);
  assert.equal(C.correctConfirmState(Object.assign({}, corr, { checked: true }), true, W).enabled, false); // 送出中
  assert.equal(C.correctConfirmState(Object.assign({}, corr, { checked: true }), true, W).buttonText, '合併中…');
  assert.equal(C.correctConfirmState(Object.assign({}, corr, { checked: true, uncertain: true }), false, W).buttonText, '重試');
  const same = C.correctConfirmState(Object.assign({}, corr, { preview: previewRes({ specDiffers: false }) }), false, W);
  assert.deepEqual(same.warnLines, []);
  const ren = C.correctConfirmState(Object.assign({}, corr, { preview: previewRes({ mode: 'rename', targetSpec: null, specDiffers: false, target: 'TWG-NEW-1' }) }), false, W);
  assert.equal(ren.buttonText, '更正並套用到 12 筆紀錄');
  assert.equal(ren.arrowText, '改名為');
  assert.equal(ren.merge, false);
  assert.match(ren.lines.join(''), /規格不變：4\.40–4\.90 mm/);
  const zero = C.correctConfirmState(Object.assign({}, corr, { preview: previewRes({ count: 0, byMachine: [] }) }), false, W);
  assert.equal(zero.buttonText, '合併');
  assert.equal(zero.groups.length, 0);
  assert.match(zero.lines[0], /沒有檢查紀錄/);
  assert.equal(C.correctConfirmState(Object.assign({}, corr, { preview: previewRes({ count: 100 }) }), false, W).big, false);
  assert.equal(C.correctConfirmState(Object.assign({}, corr, { preview: previewRes({ count: 101 }) }), false, W).big, true);
  assert.equal(C.correctConfirmState(C.newCorrectDraft(), false, W).ready, false);
});
test('E9 確認畫面流程狀態：預覽讀到 → 確認；勾選；退回輸入保留內容與 requestId；預覽失敗；預覽過期', () => {
  const c0 = Object.assign(C.newCorrectDraft(() => 'rid'), { target: R });
  const loaded = C.correctPreviewLoadedState(c0, previewRes());
  assert.equal(loaded.view, 'confirm');
  assert.deepEqual([loaded.corr.mode, loaded.corr.checked, loaded.corr.loading], ['merge', false, false]);
  const checked = C.correctCheckedState(loaded.corr, true).corr;
  assert.equal(checked.checked, true);
  const back = C.correctBackState(checked);
  assert.deepEqual([back.view, back.sending, back.corr.checked, back.corr.target, back.corr.requestId], ['correct', false, false, R, 'rid']);
  assert.equal(C.classifyCorrectPreview(previewRes()), 'ok');
  assert.equal(C.classifyCorrectPreview({ ok: false, errors: [{ field: 'product', message: 'x' }] }), 'rejected');
  assert.equal(C.classifyCorrectPreview(null), 'failed');
  assert.equal(C.classifyCorrectPreview({ ok: true }), 'failed');
  assert.match(C.correctPreviewFailedState(c0, 'failed', null).corr.error, /連不上/);
  assert.equal(C.correctPreviewFailedState(c0, 'rejected', { ok: false, errors: [{ field: 'product', message: '品名不存在' }] }).corr.error, '品名不存在');
  assert.equal(C.correctPreviewOutdated(c0, previewRes()), false);
  assert.equal(C.correctPreviewOutdated(Object.assign({}, c0, { target: 'zzz' }), previewRes()), true);
  assert.equal(C.correctLoadingState(c0).corr.loading, true);
  assert.deepEqual(C.detailViewState(), { view: 'detail', corr: null, sending: false });
  const done = C.correctDoneState();
  assert.deepEqual([done.view, done.corr, done.item, done.sending], ['list', null, null, false]);
});
test('E9 送出前後：payload（合併帶正確品名基準、改名不帶）、送出前擋、失敗與不確定狀態', () => {
  const it = wrongItem();
  const corr = Object.assign(C.newCorrectDraft(() => 'rid-9'), { preview: previewRes(), checked: true, target: R });
  const p = C.buildCorrectPayload(corr, it, '測試甲');
  assert.deepEqual(p, {
    action: 'specAction', op: 'correct', requestId: 'rid-9', product: W, target: R, registrant: '測試甲',
    baseTimestamp: T1, confirmChecked: true, targetBaseTimestamp: '2026-12-02T01:00:00.000Z',
  });
  const pr = C.buildCorrectPayload(Object.assign({}, corr, { preview: previewRes({ mode: 'rename', targetSpec: null, target: 'TWG-NEW-1' }) }), it, '測試甲');
  assert.equal('targetBaseTimestamp' in pr, false);
  assert.equal(pr.target, 'TWG-NEW-1');
  assert.equal(C.correctSendBlock(corr, it), '');
  assert.match(C.correctSendBlock(Object.assign({}, corr, { checked: false }), it), /請先勾選/);
  assert.match(C.correctSendBlock(Object.assign({}, corr, { preview: null }), it), /尚未檢查/);
  assert.equal(C.correctSendBlock(corr, Object.assign({}, it, { timestamp: '' })), C.REFRESH_NOTICE);
  const rej = C.correctFailState(corr, 'rejected', { ok: false, errors: [{ field: 'product', message: '品名已更正為 X' }] });
  assert.deepEqual([rej.sending, rej.corr.error, rej.corr.uncertain], [false, '品名已更正為 X', false]);
  const unc = C.correctFailState(corr, 'retry', null);
  assert.deepEqual([unc.sending, unc.corr.uncertain, unc.corr.requestId], [false, true, 'rid-9']); // 同一個 requestId 重送
  assert.equal(C.classifyCorrectResponse({ ok: true }), 'ok');
  assert.equal(C.classifyCorrectResponse({ ok: false, errors: [{ field: 'stale', message: 's' }] }), 'stale');
  assert.equal(C.classifyCorrectResponse({ ok: false, errors: [{ field: 'product', message: 's' }] }), 'rejected');
  assert.equal(C.classifyCorrectResponse(null), 'retry');
  assert.equal(C.classifyCorrectResponse({ ok: false, error: '系統忙碌' }), 'retry'); // 沒有 errors：不確定，可重試
  const rp = C.buildResumePayload({ id: 'a', product: W, target: R, mode: '合併' }, '測試甲', () => 'rid-r');
  assert.deepEqual(rp, { action: 'specAction', op: 'correct', resume: true, requestId: 'rid-r', product: W, target: R, registrant: '測試甲' });
});
test('E9 完成後：別名、清單、最近用過、表單品名換成正確品名；提示文字', () => {
  const init = {
    machine: 'H2', inspectors: ['測試甲'], productAliases: { 'OLD-0': W },
    specs: [{ product: W, lower: 4.4, upper: 4.9, timestamp: T1 }, { product: R, lower: 4.4, upper: 4.8, timestamp: T1 }],
    recentProducts: [{ product: W, timestamp: 't' }, { product: R, timestamp: 't0' }],
  };
  const payload = { product: W, target: R };
  const res = { ok: true, mode: 'merge', count: 12, spec: { product: R, lower: 4.4, upper: 4.8, timestamp: '2026-12-09T01:00:00.000Z' } };
  const r = C.applyCorrectionResult(init, W, payload, res);
  assert.equal(r.productChanged, true);
  assert.equal(r.product, R);
  assert.equal(r.init.productAliases[W], R);
  assert.equal(r.init.productAliases['OLD-0'], R); // 指向被更正品名的舊別名一起換成最新的正確品名
  assert.deepEqual(r.init.specs.map((s) => s.product), [R]);
  assert.equal(r.init.specs[0].timestamp, '2026-12-09T01:00:00.000Z');
  assert.deepEqual(r.init.recentProducts, [{ product: R, timestamp: 't' }]);
  assert.equal(r.toast, '已更正：12 筆檢查紀錄改為 ' + R);
  assert.equal(init.specs.length, 2); // 原物件不變
  const other = C.applyCorrectionResult(init, 'X-9', payload, res);
  assert.deepEqual([other.productChanged, other.product], [false, 'X-9']);
  const ren = C.applyCorrectionResult({ machine: 'H2', specs: [{ product: W, lower: 4.4, upper: 4.9, timestamp: T1 }] }, W, { product: W, target: 'new-1' },
    { ok: true, count: 0, spec: { product: 'NEW-1', lower: 4.4, upper: 4.9, timestamp: T1 } });
  assert.deepEqual(ren.init.specs.map((s) => s.product), ['NEW-1']);
  assert.equal(ren.product, 'NEW-1');
});
test('E9 清單：有更正未完成（整理、文字）與繼續完成後的狀態', () => {
  const inc = C.normalizeIncomplete([{ id: 'a', product: W, target: R, mode: '合併' }, { id: 'b', product: 'X', target: 'Y' }, null, { product: '', target: 'Z' }, { product: 'A' }]);
  assert.deepEqual(inc.map((e) => [e.product, e.target, e.mode]), [[W, R, '合併'], ['X', 'Y', '改名']]);
  assert.equal(C.incompleteText(inc), '有更正未完成：' + W + ' → ' + R + '（共 2 件）');
  assert.equal(C.incompleteText([inc[0]]), '有更正未完成：' + W + ' → ' + R);
  assert.equal(C.incompleteText([]), '');
  assert.deepEqual(C.normalizeIncomplete(undefined), []);
  assert.deepEqual(C.resumeDoneState('ok', null, inc[0]), { sending: false, resumeError: '', incomplete: [] });
  assert.equal(C.resumeDoneState('rejected', { ok: false, errors: [{ field: 'product', message: '找不到未完成的更正' }] }, inc[0]).resumeError, '找不到未完成的更正');
  assert.match(C.resumeDoneState('retry', null, inc[0]).resumeError, /連不上/);
  assert.equal(C.resumeDoneState('retry', null, inc[0]).sending, false);
});
test('E9 變更紀錄：normalizeCatalog 保留 origin／mode／count／alerts；historyLine 的補充文字', () => {
  const cat = C.normalizeCatalog([{
    product: R, lower: 4.4, upper: 4.8, timestamp: T1, registrant: '測試丙', alerts: ['警示一', '', 5],
    history: [
      { timestamp: T1, lower: 4.4, upper: 4.9, registrant: '測試甲', status: '更正', origin: W, mode: '合併', count: 12 },
      { timestamp: T1, lower: 4.4, upper: 4.9, registrant: '測試甲', status: '', origin: W },
      { timestamp: T1, lower: 4.4, upper: 4.8, registrant: '測試丙', status: '' },
    ],
  }]);
  assert.deepEqual(cat[0].alerts, ['警示一']);
  const [a, b, c] = cat[0].history;
  assert.deepEqual([a.origin, a.mode, a.count], [W, '合併', 12]);
  assert.equal(C.historyLine(a).note, '更正：' + W + ' 併入（12 筆紀錄）');
  assert.equal(C.historyLine(a).tag, '更正');
  assert.equal(C.historyLine(b).note, '（原 ' + W + '）');
  assert.equal('note' in C.historyLine(c), false);
  assert.equal(C.historyLine(Object.assign({}, a, { mode: '改名' })).note, '更正：' + W + ' 改名（12 筆紀錄）');
  assert.equal('alerts' in C.normalizeCatalog([{ product: 'A-1', lower: 1, upper: 2, history: [] }])[0], false);
});

// ---------- 與假後端串起來：前端純函式產生的請求，後端真的接受 ----------
const T2 = new Date('2026-12-02T01:00:00Z');
const specRows = () => [
  ['時間戳記', '品名', '下限', '上限', '登錄人員', '狀態'],
  [new Date(T1), W, 4.4, 4.9, '測試甲'], [T2, R, 4.4, 4.8, '測試丙'], [new Date(T1), 'OTHER-1', 1, 2, '測試甲'],
];
function envWithRecords() {
  const env = makeEnv({ specMode: 'active', recordHeaders: NEW_HEADERS, specRows: specRows() });
  for (let i = 0; i < 5; i++) {
    env.records.rows.push([uid(String(70000000 + i)), new Date('2026-12-0' + (4 + (i % 2)) + 'T01:00:00Z'), i % 2 ? 'G1' : 'H2', '測試甲', '巡檢', 'M' + i, W,
      150, 148, 149, 150, 1.8, 1.9, 4.4, 4.9, new Date(T1), '塞孔', 'OK', '', '', '2026-12-05 09:00:00']);
  }
  return env;
}
function walk(env, product, targetText, rid) {
  const cat = C.normalizeCatalog(get(env, { action: 'specList' }).specs);
  const item = C.findCatalogItem(cat, product);
  const input = C.correctInputState(withTarget(targetText), item, cat);
  assert.equal(input.canNext, true, input.error);
  let corr = Object.assign(C.newCorrectDraft(() => rid), { target: targetText });
  const pv = get(env, { action: 'correctPreview', product: item.product, target: input.target });
  assert.equal(C.classifyCorrectPreview(pv), 'ok');
  assert.equal(C.correctPreviewOutdated(corr, pv), false);
  corr = C.correctCheckedState(C.correctPreviewLoadedState(corr, pv).corr, true).corr;
  return { item, corr, pv, payload: C.buildCorrectPayload(corr, item, '測試甲') };
}
test('E9 整段流程（合併）：specList → 輸入檢查 → correctPreview → 送出，後端接受；之後 init 與清單換新', () => {
  const env = envWithRecords();
  const { payload, pv, corr } = walk(env, W, 'twg-125g5by11', uid('50000001'));
  assert.equal(pv.mode, 'merge');
  assert.equal(pv.count, 5);
  assert.equal(C.correctConfirmState(corr, false, W).headline, '將會改正檢查紀錄 5 筆：');
  const res = post(env, payload);
  assert.equal(res.ok, true);
  assert.equal(C.classifyCorrectResponse(res), 'ok');
  assert.equal(res.count, 5);
  assert.equal(C.correctDoneToast(res, payload), '已更正：5 筆檢查紀錄改為 ' + R);
  const init = get(env, { action: 'init', m: 'H2' });
  assert.equal(init.productAliases[L.normalizeText(W)], R);
  assert.deepEqual(C.applyAliasesToInit(init).specs.map((s) => s.product).sort(), ['OTHER-1', R]);
  const list = get(env, { action: 'specList' });
  assert.deepEqual(C.normalizeCatalog(list.specs).map((s) => s.product).sort(), ['OTHER-1', R]);
  assert.deepEqual(C.normalizeIncomplete(list.incomplete), []);
  const hist = C.normalizeCatalog(list.specs).find((s) => s.product === R).history.map((h) => C.historyLine(h));
  assert.ok(hist.some((h) => h.tag === '更正' && h.note === '更正：' + W + ' 併入（5 筆紀錄）'), JSON.stringify(hist));
  // 重送同一個要求：duplicate，仍是 ok
  const again = post(env, payload);
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
});
test('E9 整段流程（改名）：不帶正確品名基準也被接受', () => {
  const env = envWithRecords();
  const { payload, pv } = walk(env, 'OTHER-1', 'other-2', uid('50000002'));
  assert.equal(pv.mode, 'rename');
  assert.equal('targetBaseTimestamp' in payload, false);
  const res = post(env, payload);
  assert.equal(res.ok, true);
  assert.equal(res.count, 0);
  const r = C.applyCorrectionResult(get(env, { action: 'init', m: 'H2' }), 'OTHER-1', payload, res);
  assert.ok(r.init.specs.some((s) => s.product === 'OTHER-2'));
  assert.equal(r.product, 'OTHER-2');
});
test('E9 correctedTo：舊名即時送出被擋 → 前端判定 corrected、換成正確品名；後端回的別名與 applyAliasesToInit 一致', () => {
  const env = envWithRecords();
  assert.equal(post(env, walk(env, W, R, uid('50000003')).payload).ok, true);
  const res = post(env, goodInput({ product: W, recordId: uid('60000001') }));
  assert.equal(res.ok, false);
  const errs = C.rejectionErrors(res);
  assert.equal(C.classifySubmitRejection(errs), 'corrected');
  assert.equal(C.correctedSubmitState(errs).product, R);
  // 用正確品名重送（前端換名後使用者重新確認）→ 收下
  assert.equal(post(env, goodInput({ product: R, recordId: uid('60000001') })).ok, true);
});
test('E9 繼續完成：後端有進行中的更正時 specList.incomplete → 前端 resume payload → 後端完成', () => {
  const env = envWithRecords();
  env.ctx.REWRITE_BATCH = 2;
  const orig = env.records.getRangeList.bind(env.records);
  let n = 0;
  env.records.getRangeList = (a) => { if (++n === 2) throw new Error('模擬中斷'); return orig(a); };
  const { payload } = walk(env, W, R, uid('50000004'));
  assert.equal(post(env, payload).ok, false);
  env.records.getRangeList = orig;
  const inc = C.normalizeIncomplete(get(env, { action: 'specList' }).incomplete);
  assert.equal(inc.length, 1);
  assert.equal(C.incompleteText(inc), '有更正未完成：' + W + ' → ' + R);
  const res = post(env, C.buildResumePayload(inc[0], '測試甲', () => uid('50000005')));
  assert.equal(res.ok, true);
  assert.equal(res.count, 5);
  assert.deepEqual(C.normalizeIncomplete(get(env, { action: 'specList' }).incomplete), []);
});

// ---------- app.js 薄層：精確原始碼斷言 ----------
const region = (text) => text.slice(text.indexOf('3.6-correct:begin'), text.lastIndexOf('3.6-correct:end'));
const fnBody = (name) => {
  const i = app.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name);
  const j = app.indexOf('\n  }\n', i);
  return app.slice(i, j + 5);
};
test('E9 app.js：送出被擋走 classifySubmitRejection 的結果，corrected 分支呼叫處理函式並 return', () => {
  assert.match(app, /var rejKind = Core\.classifySubmitRejection\(r\.errors, r\.info\);\n\s*if \(rejKind === 'relogin'\) \{ reloginAfterRejection\(\); return; \}\n\s*if \(rejKind === 'corrected'\) \{ handleCorrectedRejection\(r\.errors, r\.info\); return; \}/);
  const h = fnBody('handleCorrectedRejection');
  assert.match(h, /var st = Core\.correctedSubmitApply\(errors, S\.form\.product, S\.init, info\);\n\s*S\.init = st\.init;\n\s*S\.ctx = Core\.buildCtx\(S\.init\);\n\s*Core\.saveCache\(store, S\.machine, S\.init, Date\.now\(\)\);/);
  assert.match(h, /S\.form\.product = st\.product;/);
  assert.match(h, /await refreshInit\(\);/); // 換名後重新讀取規格
  assert.match(h, /showToast\(st\.notice\)/);
});
test('E9 app.js：別名套用——init、表單、草稿、最近用過', () => {
  assert.match(app, /S\.init = Core\.applyAliasesToInit\(init\);\n\s*S\.ctx = Core\.buildCtx\(S\.init\);/);
  assert.match(app, /else renderSpec\(\);\n\s*applyAliasToForm\(\);/);
  assert.match(fnBody('applyAliasToForm'), /var r = Core\.aliasDraftState\(S\.form\.product, S\.staleProduct, S\.ctx\.aliases\);\n\s*if \(!r\.changed\) return;/);
  assert.match(app, /Core\.mergeRecentProducts\(S\.init\.recentProducts, local, S\.init\.specs, Core\.RECENT_PRODUCTS_LIMIT, S\.ctx\.aliases\)/);
  assert.match(app, /if \(Core\.draftHasContent\(d\)\) showToast\('已還原未送出的內容'\);\n\s*noteDraftAlias\(\);/);
  assert.match(fnBody('noteDraftAlias'), /Core\.draftAliasNotice\(store, S\.machine, S\.ctx\.aliases\)/);
  assert.match(fnBody('applyCorrectionToApp'), /var r = Core\.applyCorrectionResult\(S\.init, S\.form\.product, payload, res\);\n\s*S\.init = r\.init;\n\s*S\.ctx = Core\.buildCtx\(S\.init\);\n\s*Core\.saveCache\(store, S\.machine, S\.init, Date\.now\(\)\);\n\s*if \(r\.productChanged\) \{/);
});
test('E9 app.js：返回鍵——onMgrPop 帶 sending 呼叫 mgrNavOnPop，stay／toCorrect／toDetail 都有處理；送出中鎖返回鈕', () => {
  const pop = fnBody('onMgrPop');
  assert.match(pop, /Core\.mgrNavOnPop\(\{ view: m\.view, panel: m\.panel !== null, dirty: mgrDirty\(\), sending: m\.sending === true \}\)/);
  assert.match(pop, /if \(act\.action === 'stay'\) \{ restoreConfirmLayer\(\); return; \}/);
  assert.match(pop, /if \(act\.action === 'toCorrect'\) \{ Object\.assign\(m, Core\.correctBackState\(m\.corr\)\); renderMgr\(\); return; \}/);
  assert.match(pop, /if \(act\.action === 'toDetail'\) \{ Object\.assign\(m, Core\.detailViewState\(\)\); renderMgr\(\); return; \}/);
  assert.match(fnBody('restoreConfirmLayer'), /history\.pushState\(\{ screen: Core\.MGR_CONFIRM_SCREEN \}, ''\)/);
  assert.match(app, /\(S\.mgr && S\.screen === 'screen-mgr' && S\.mgr\.sending === true\)/); // onNavBack
  assert.match(app, /\$\('nav-back'\)\.disabled = Core\.navBackDisabled\(\{ sending: cur\.sending \}\)/);
  assert.match(fnBody('mgrBarKind'), /Core\.mgrBarKind\(\{ mode: m\.mode, view: m\.view, panel: m\.panel \}\)/);
  assert.match(app, /\$\('corr-bar'\)\.hidden = !\(kind === 'correct' \|\| kind === 'confirm'\);/);
});
test('E9 app.js：送出流程——先擋、先鎖再送、ok 先換別名、stale 退回詳細頁、完成連退三層回清單', () => {
  const go = fnBody('onCorrectGo');
  assert.match(go, /var block = Core\.correctSendBlock\(m\.corr, m\.item\);\n\s*if \(block !== ''\) \{/);
  assert.match(go, /var payload = Core\.buildCorrectPayload\(m\.corr, m\.item, S\.session\.inspector\);/);
  assert.ok(go.indexOf('m.sending = true;') >= 0 && go.indexOf('m.sending = true;') < go.indexOf('await Core.postSpec('), '先鎖住再送出');
  assert.match(go, /var kind = Core\.classifyCorrectResponse\(res\);/);
  assert.match(go, /if \(kind === 'ok'\) \{\n\s*var toast = applyCorrectionToApp\(payload, res\);/);
  assert.ok(go.indexOf('applyCorrectionToApp(payload, res)') >= 0 && go.indexOf('applyCorrectionToApp(payload, res)') < go.indexOf('if (!here) { showToast(toast); return; }'), '離開畫面也要換別名');
  assert.match(go, /if \(kind === 'stale'\) \{[\s\S]*unwindMgr\(2, function \(\) \{\n\s*Object\.assign\(m, Core\.detailViewState\(\)\);[\s\S]*handleStale\(m, payload\.product\);/);
  assert.match(go, /Object\.assign\(m, Core\.correctFailState\(m\.corr, kind, res\)\);/);
  assert.match(fnBody('finishCorrect'), /unwindMgr\(2, function \(\) \{[\s\S]*Object\.assign\(m, Core\.correctResultState\(m\.data, payload, res, new Date\(\)\.toISOString\(\)\)\);[\s\S]*refreshDetailAfterLoad\(m\);/);
  assert.ok(!/loadMgrData\(\)|openMgrDetail\(/.test(fnBody('finishCorrect')), '成功後的畫面不依賴重新讀取');
  assert.match(fnBody('unwindMgr'), /backThen\(function \(\) \{ unwindMgr\(n - 1, then\); \}\);/);
  const next = fnBody('onCorrectNext');
  assert.match(next, /if \(Core\.correctPreviewOutdated\(m\.corr, res\)\) \{/);
  assert.match(next, /Object\.assign\(m, Core\.correctPreviewLoadedState\(m\.corr, res\)\);/);
  assert.ok(next.indexOf("history.pushState({ screen: Core.MGR_CONFIRM_SCREEN }") >= 0 && next.indexOf("history.pushState({ screen: Core.MGR_CONFIRM_SCREEN }") < next.indexOf('Core.correctPreviewLoadedState'));
  assert.match(fnBody('onResume'), /var payload = Core\.buildResumePayload\(entry, S\.session\.inspector\);/);
  assert.match(fnBody('onResume'), /Object\.assign\(m, Core\.resumeDoneState\(kind, res, entry\)\);/);
});
test('E9 app.js：更正區段不直接改畫面狀態欄位（view、corr）；狀態一律由 Core 函式的回傳值套用', () => {
  const r = region(app);
  assert.ok(!/\bm\.view\s*=[^=]/.test(r), 'm.view 不得直接賦值');
  assert.ok(!/\bm\.corr(\.\w+)?\s*=[^=]/.test(r), 'm.corr 不得直接賦值');
  const assigns = [...r.matchAll(/Object\.assign\(m, ([^)]*)\)/g)].map((x) => x[1]);
  assert.ok(assigns.length >= 10, String(assigns.length));
  assert.ok(assigns.every((a) => /^Core\.\w+\(/.test(a)), assigns.join(' | '));
});
test('E9 更正區段：標記成對、區段外沒有「更正」字樣、區段內確實有（避免標記失效）；每個 $(...) 的 id 都存在於 index.html', () => {
  for (const f of ['web/app.js', 'web/core.js', 'web/index.html']) {
    const t = read(f);
    assert.ok(!outsideCorrect(t).includes('更正'), f);
    assert.ok(t.includes('更正'), f);
  }
  assert.throws(() => outsideCorrect('/* 3.6-correct:begin */ x'), /不成對/);
  assert.equal(outsideCorrect('a /* 3.6-correct:begin */ 更正 /* 3.6-correct:end */ b'), 'a  b');
  const ids = new Set([...region(app).matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]));
  for (const id of ids) assert.match(html, new RegExp('id="' + id + '"'), id);
  for (const id of ['md-correct', 'mc-target', 'btn-corr-next', 'btn-corr-go', 'mcf-check', 'btn-mgr-resume']) {
    assert.match(app, new RegExp("\\$\\('" + id + "'\\)\\.addEventListener\\("), id);
  }
  assert.ok(coreSrc.indexOf('3.6-correct:begin') > 0);
});

// ---------- L2 第一輪補強 ----------
test('L2 決定2 確認畫面：錯誤品名已停用 → 多一行「此品名已停用，更正後仍為停用」；使用中不顯示', () => {
  const corr = Object.assign(C.newCorrectDraft(), { preview: previewRes({ wrong: { product: W, lower: 4.4, upper: 4.9, timestamp: T1, disabled: true } }) });
  assert.ok(C.correctConfirmState(corr, false, W).lines.includes('此品名已停用，更正後仍為停用'));
  const on = Object.assign(C.newCorrectDraft(), { preview: previewRes() });
  assert.ok(!C.correctConfirmState(on, false, W).lines.some((l) => l.includes('已停用')));
  const ren = Object.assign(C.newCorrectDraft(), { preview: previewRes({ mode: 'rename', targetSpec: null, wrong: { product: W, lower: 4.4, upper: 4.9, timestamp: T1, disabled: true } }) });
  assert.ok(C.correctConfirmState(ren, false, W).lines.includes('此品名已停用，更正後仍為停用'));
});
test('L2 決定2 後端 correctPreview 的 wrong.disabled 與確認畫面串起來', () => {
  const env = makeEnv({ specMode: 'active', recordHeaders: NEW_HEADERS, specRows: [
    ['時間戳記', '品名', '下限', '上限', '登錄人員', '狀態'], [new Date(T1), 'OFF-1', 1, 2, '測試甲'], [new Date('2026-12-02T01:00:00Z'), 'OFF-1', 1, 2, '測試甲', '停用']] });
  const pv = get(env, { action: 'correctPreview', product: 'OFF-1', target: 'OFF-2' });
  const corr = Object.assign(C.newCorrectDraft(), { preview: pv });
  assert.ok(C.correctConfirmState(corr, false, 'OFF-1').lines.includes('此品名已停用，更正後仍為停用'));
});
test('L2 決定3 前端：後端「更正尚未完成」的可重試回應（ok:false、沒有 errors）→ retry；佇列補送時留在佇列，不被拒絕丟棄', async () => {
  const env = envWithRecords();
  const w = get(env, { action: 'specList' }).specs.find((s) => s.product === 'OTHER-1');
  env.ctx.REWRITE_BATCH = 1;
  // 製造「進行中、目標規格列未追加」：中斷在追加規格列時
  const orig = env.specSheet.getRange.bind(env.specSheet);
  let fired = false;
  env.specSheet.getRange = (...a) => { if (!fired && a[0] > 4) { fired = true; throw new Error('中斷'); } return orig(...a); };
  post(env, { action: 'specAction', op: 'correct', requestId: uid('50000010'), product: 'OTHER-1', target: 'OTHER-9', registrant: '測試甲', baseTimestamp: w.timestamp, confirmChecked: true });
  env.specSheet.getRange = orig;
  const res = post(env, goodInput({ product: 'OTHER-1', fromQueue: true }));
  assert.equal(res.ok, false);
  assert.equal(C.classifyResponse(res), 'retry');
  const q = C.createQueue(mem());
  assert.equal(q.add(goodInput({ product: 'OTHER-1', recordId: uid('60000010') })), true);
  const out = await C.flushQueue(q, async (p) => post(env, p));
  assert.deepEqual([out.sent, out.rejected, out.remaining], [0, 0, 1]);
  assert.equal(q.list()[0].status, 'pending');
  // 補完更正後再補送，收下
  assert.equal(post(env, { action: 'specAction', op: 'correct', resume: true, requestId: uid('50000011'), product: 'OTHER-1', target: 'OTHER-9', registrant: '測試甲' }).ok, true);
  const out2 = await C.flushQueue(q, async (p) => post(env, p));
  assert.deepEqual([out2.sent, out2.remaining], [1, 0]);
});
test('L2 F01 別名跳數邊界：剛好 10 層可換、11 層不換', () => {
  const chain = (n) => { const m = {}; for (let i = 0; i < n; i++) m['S' + i] = 'S' + (i + 1); return m; };
  assert.deepEqual(C.resolveProductAlias('S0', chain(10)), { product: 'S10', changed: true });
  assert.deepEqual(C.resolveProductAlias('S0', chain(11)), { product: 'S0', changed: false });
  assert.equal(C.resolveProductAlias('S1', chain(11)).product, 'S11');
});
test('L2 F23／F08／F25 app.js 精確斷言：onCorrectGo 守門與 here 判斷、onResume 成功後套用結果', () => {
  const go = fnBody('onCorrectGo');
  assert.match(go, /if \(!m \|\| m\.sending \|\| m\.view !== 'confirm' \|\| !m\.corr \|\| !m\.item\) return;/);
  assert.match(go, /var here = S\.mgr === m && m\.actionToken === token;/);
  assert.match(go, /if \(!here\) return;\n\s*if \(kind === 'stale'\)/);
  assert.match(go, /m\.sending = false;\n\s*finishCorrect\(m, payload, res, toast\);/);
  const rs = fnBody('onResume');
  assert.match(rs, /if \(!m \|\| m\.sending \|\| m\.view !== 'list' \|\| !m\.incomplete \|\| m\.incomplete\.length === 0\) return;/);
  assert.match(rs, /var toast = kind === 'ok' \? applyCorrectionToApp\(payload, res\) : '';/);
  assert.match(rs, /if \(S\.mgr !== m\) \{ if \(toast !== ''\) showToast\(toast\); return; \}/);
  assert.match(rs, /if \(kind === 'ok'\) \{ showToast\(toast\); loadMgrData\(\); \}/);
  assert.ok(rs.indexOf('m.sending = true;') >= 0 && rs.indexOf('m.sending = true;') < rs.indexOf('await Core.postSpec('));
});

// ---------- 被擋後本機立即合併（refreshInit 失敗也能再送）----------
test('L2 被擋後本機合併：init 重新讀取逾時，品名仍在清單內、不缺項、選單沒有舊名、可直接再送出並成功', async () => {
  const env = envWithRecords();
  // 手機還拿著更正前的 init
  const staleInit = get(env, { action: 'init', m: 'H2' });
  assert.ok(staleInit.specs.some((s) => s.product === W));
  assert.equal(post(env, walk(env, W, R, uid('50000020')).payload).ok, true);
  const form = Object.assign(C.newForm('H2'), { product: W });
  const res = post(env, goodInput({ product: W, recordId: uid('60000020') }));
  const q = C.createQueue(mem());
  const out = await C.submitOrQueue(goodInput({ product: W, recordId: uid('60000020') }), async (p) => post(env, p), q);
  assert.equal(out.kind, 'rejected');
  assert.equal(C.classifySubmitRejection(out.errors), 'corrected');
  assert.equal(out.info.correctedSpec.product, R);
  assert.ok(res.correctedSpec);
  const r = C.correctedSubmitApply(out.errors, form.product, staleInit, out.info); // 完全沒有 refreshInit 的結果
  assert.equal(r.product, R);
  assert.equal(r.notice, '品名已更正為 ' + R + '，請重新確認後再送出');
  const ctx = C.buildCtx(r.init);
  assert.ok(Object.keys(ctx.specs).includes(R), '正確品名在清單內');
  assert.ok(!Object.keys(ctx.specs).includes(L.normalizeText(W)), '選單沒有舊名');
  assert.deepEqual(C.productButtonText(r.product, r.init.specs), { text: R, placeholder: false, missing: false });
  assert.equal(C.pickerItems(r.init.specs, '', []).groups.some((g) => g.items.some((x) => x.product === W)), false);
  assert.equal(r.init.productAliases[L.normalizeText(W)], R);
  // 不缺項、可再送出，後端接受
  const f2 = Object.assign(C.newForm('H2'), { product: r.product, inspector: '測試甲', category: '巡檢', mold: 'M1', tempUpper: '150', tempLower1: '1', tempLower2: '1', tempLower3: '1', thicknessMin: '1.8', thicknessMax: '1.9', judgment: 'OK' });
  assert.deepEqual(C.missingFields(f2, ctx), []);
  assert.equal(post(env, goodInput({ product: r.product, recordId: uid('60000021') })).ok, true);
  // 後端沒帶資料（舊後端）：至少品名與別名換好
  const bare = C.correctedSubmitApply(out.errors, W, staleInit, undefined);
  assert.equal(bare.product, R);
  assert.equal(bare.init.productAliases[L.normalizeText(W)], R);
  assert.ok(!bare.init.specs.some((s) => s.product === W));
  assert.deepEqual(C.correctedSubmitApply(out.errors, W, null, null).init.productAliases[L.normalizeText(W)], R);
});
test('L2 app.js：被擋時先在本機合併、存快取，再在背景 refreshInit（失敗不影響）', () => {
  const h = fnBody('handleCorrectedRejection');
  assert.match(h, /S\.form\.product = st\.product;\n\s*S\.staleProduct = '';/);
  assert.ok(h.indexOf('Core.correctedSubmitApply') >= 0 && h.indexOf('Core.correctedSubmitApply') < h.indexOf('await refreshInit();'));
  assert.ok(h.indexOf('S.init = st.init;') >= 0 && h.indexOf('S.init = st.init;') < h.indexOf('S.form.product = st.product;'));
  assert.ok(h.indexOf('Core.saveCache(') >= 0);
  assert.ok(h.indexOf('renderProductButton();') > h.indexOf('S.form.product = st.product;'));
});
test('L2 被擋後本機合併：改名（正確品名不在舊 init）靠 correctedSpec 進清單；後端帶的整張別名表要併入', async () => {
  const env = envWithRecords();
  const staleInit = get(env, { action: 'init', m: 'H2' });
  assert.equal(post(env, walk(env, W, 'new-9', uid('50000030')).payload).ok, true);
  const out = await C.submitOrQueue(goodInput({ product: W, recordId: uid('60000030') }), async (p) => post(env, p), C.createQueue(mem()));
  assert.equal(out.info.correctedSpec.product, 'NEW-9');
  const r = C.correctedSubmitApply(out.errors, W, staleInit, out.info);
  assert.ok(r.init.specs.some((s) => s.product === 'NEW-9' && s.lower === 4.4 && s.upper === 4.9));
  assert.deepEqual(C.productButtonText(r.product, r.init.specs), { text: 'NEW-9', placeholder: false, missing: false });
  assert.equal(post(env, goodInput({ product: r.product, recordId: uid('60000031') })).ok, true);
  const syn = C.correctedSubmitApply(out.errors, W, staleInit, { correctedSpec: null, productAliases: { 'ZZ-1': 'NEW-9' } });
  assert.equal(syn.init.productAliases['ZZ-1'], 'NEW-9');
});

// ---------- 成功後的畫面不依賴重新讀取 ----------
test('L2 成功後本機更新：重新讀取失敗時，清單沒有錯誤品名、直接得到正確品名的詳細頁（變更紀錄帶更正）', () => {
  const env = envWithRecords();
  const cat0 = C.normalizeCatalog(get(env, { action: 'specList' }).specs);
  const { payload } = walk(env, W, R, uid('50000040'));
  const res = post(env, payload);
  assert.equal(res.ok, true);
  const st = C.correctResultState(cat0, payload, res, '2026-12-09T02:00:00.000Z');
  assert.equal(st.view, 'detail');
  assert.deepEqual(st.data.map((x) => x.product).sort(), ['OTHER-1', R]);
  assert.equal(st.item.product, R);
  assert.deepEqual([st.item.lower, st.item.upper, st.item.disabled], [4.4, 4.8, false]);
  assert.equal(st.item.timestamp, res.spec.timestamp);
  assert.equal(C.canSaveNow(st.item), true);
  assert.equal(st.draft.lower, '4.40');
  assert.equal(st.provisional, true);
  assert.equal(st.corr, null);
  assert.equal(st.sending, false);
  const lines = st.item.history.map((h) => C.historyLine(h));
  assert.equal(lines[0].note, '更正：' + W + ' 併入（5 筆紀錄）');
  assert.ok(lines.some((l) => l.note === '（原 ' + W + '）'));
  assert.equal(cat0.length, 3); // 原清單不改
  assert.equal(C.correctDoneToast(res, payload), '已更正：5 筆檢查紀錄改為 ' + R);
});
test('L2 成功後本機更新：改名（含已停用保持停用）與「繼續完成」清單更新', () => {
  const cat = C.normalizeCatalog([
    { product: 'OFF-OLD', lower: 2, upper: 3, timestamp: T1, registrant: '測試甲', disabled: true, history: [{ timestamp: T1, lower: 2, upper: 3, registrant: '測試甲', status: '停用' }] },
    { product: 'KEEP-1', lower: 1, upper: 2, timestamp: T1, registrant: '測試甲', disabled: false, history: [] },
  ]);
  const payload = { product: 'OFF-OLD', target: 'OFF-NEW', registrant: '測試甲' };
  const res = { ok: true, mode: 'rename', count: 0, spec: { product: 'OFF-NEW', lower: 2, upper: 3, timestamp: '2026-12-09T01:00:00.000Z', registrant: '測試甲' } };
  const st = C.correctResultState(cat, payload, res, '2026-12-09T01:00:00.000Z');
  assert.deepEqual(st.data.map((x) => x.product), ['KEEP-1', 'OFF-NEW']);
  assert.equal(st.item.disabled, true);
  assert.equal(st.item.history[0].mode, '改名');
  assert.equal(st.item.history[1].origin, 'OFF-OLD');
  // 沒帶 spec（舊回應）：仍能顯示，規格沿用錯誤品名
  const bare = C.correctResultState(cat, payload, { ok: true, count: 0 }, '2026-12-09T01:00:00.000Z');
  assert.equal(bare.item.product, 'OFF-NEW');
  assert.deepEqual([bare.item.lower, bare.item.upper], [2, 3]);
  assert.equal(C.canSaveNow(bare.item), false); // 沒有正式時間戳記：不能拿來當 baseTimestamp
  // 繼續完成
  const ps = C.correctPatchState(cat, payload, res);
  assert.equal(ps.provisional, true);
  assert.deepEqual(ps.data.map((x) => x.product), ['KEEP-1', 'OFF-NEW']);
  assert.equal(C.correctPatchState(null, payload, res).data.length, 1);
});
test('L2 app.js：繼續完成成功後先在本機更新清單，再背景重新讀取', () => {
  const rs = fnBody('onResume');
  assert.match(rs, /if \(kind === 'ok'\) Object\.assign\(m, Core\.correctPatchState\(m\.data, payload, res\)\);\n\s*renderMgr\(\);/);
  assert.ok(rs.indexOf('correctPatchState') > rs.indexOf('resumeDoneState'));
});

// ---------- 第四輪小項 ----------
test('L2 fresh 高亮 2.5 秒後清除（用 actionToken 與 S.mgr 守門）；成功狀態清 resumeError', () => {
  const fc = fnBody('finishCorrect');
  assert.match(fc, /var freshToken = m\.actionToken;\n\s*setTimeout\(function \(\) \{[^\n]*\n\s*if \(S\.mgr !== m \|\| m\.actionToken !== freshToken\) return;\n\s*Object\.assign\(m, Core\.freshClearedState\(\)\);\n\s*\$\('md-cur-box'\)\.classList\.remove\('fresh'\);\n\s*\}, Core\.FRESH_MS\);/);
  assert.equal(C.FRESH_MS, 2500);
  assert.deepEqual(C.freshClearedState(), { fresh: false });
  const cat = catalog();
  const payload = { product: W, target: R, registrant: '測試甲' };
  const res = { ok: true, mode: 'merge', count: 1, spec: { product: R, lower: 4.4, upper: 4.8, timestamp: T1 } };
  assert.equal(C.correctResultState(cat, payload, res, T1).resumeError, '');
  assert.equal(C.correctResultState(cat, payload, res, T1).fresh, true);
  assert.equal(C.correctPatchState(cat, payload, res).resumeError, '');
  const m = { resumeError: '舊的錯誤' };
  Object.assign(m, C.correctPatchState(cat, payload, res));
  assert.equal(m.resumeError, '');
});
test('L2 submitOrQueue：被擋回應只有 productAliases 時 info.productAliases 存在、correctedSpec 為 undefined；兩者都沒有就沒有 info', async () => {
  const send = (res) => async () => res;
  const base = { ok: false, errors: [{ field: 'product', message: 'm', correctedTo: R }] };
  const a = await C.submitOrQueue({ x: 1 }, send({ ...base, productAliases: { [W]: R } }), C.createQueue(mem()));
  assert.deepEqual(a.info.productAliases, { [W]: R });
  assert.equal(a.info.correctedSpec, undefined);
  assert.equal('correctedSpec' in a.info, false);
  const b = await C.submitOrQueue({ x: 1 }, send({ ...base, correctedSpec: { product: R, lower: 1, upper: 2 } }), C.createQueue(mem()));
  assert.equal(b.info.correctedSpec.product, R);
  assert.equal(b.info.productAliases, undefined);
  const c = await C.submitOrQueue({ x: 1 }, send(base), C.createQueue(mem()));
  assert.equal('info' in c, false);
});
test('L2 回應沒有 spec：品名用正規化後的 payload.target（提示、別名、清單一致）', () => {
  const payload = { product: W, target: 'twg-125g5by11', registrant: '測試甲' };
  const res = { ok: true, mode: 'merge', count: 2 };
  assert.equal(C.correctedTargetName(res, payload), R);
  assert.equal(C.correctDoneToast(res, payload), '已更正：2 筆檢查紀錄改為 ' + R);
  const a = C.applyCorrectionResult({ machine: 'H2', specs: [{ product: W, lower: 4.4, upper: 4.9, timestamp: T1 }] }, W, payload, res);
  assert.equal(a.init.productAliases[L.normalizeText(W)], R);
  assert.equal(a.product, R);
  assert.equal(C.correctResultState(catalog(), payload, res, T1).item.product, R);
});
