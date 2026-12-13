// 3.5 期：管理與新增畫面的導覽列。C1 每個按鈕都有處理程式；C2 導覽表；C3 每層都有返回鈕；C4 純函式；部署後檢查。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { uid } from './fakes/env.mjs';
import { extractRefs, swVersion, compareDeploy, sha10, fetchDeployed, run, main, parseArgs } from '../scripts/check-deploy.mjs';

const require = createRequire(import.meta.url);
const C = require('../web/core.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const html = read('web/index.html');
const app = read('web/app.js');
const css = read('web/style.css');

// ---------- C1：每個有 id 的 <button> 都有綁定 ----------
// 白名單：type=submit 或事件委派處理的按鈕（目前沒有）。新增例外要在這裡寫明理由
const C1_WHITELIST = [];
export function unboundButtons(htmlText, jsText, whitelist = C1_WHITELIST) {
  const ids = [...htmlText.matchAll(/<button\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  return ids.filter((id) => !whitelist.includes(id) && !new RegExp("\\$\\('" + id + "'\\)\\s*\\.addEventListener\\(").test(jsText));
}

test('C1 index.html 每個帶 id 的 <button> 在 app.js 都有 addEventListener 綁定（白名單除外）', () => {
  const ids = [...html.matchAll(/<button\b[^>]*\bid="([^"]+)"/g)];
  assert.ok(ids.length >= 25, String(ids.length));
  assert.deepEqual(unboundButtons(html, app), []);
});
test('C1 突變：拿掉任一綁定，檢查會抓到', () => {
  for (const id of ['nav-back', 'btn-mgr-save', 'pp-manage', 'mgr-add', 'btn-spec-save', 'btn-spec-discard', 'btn-mgr-panel-ok']) {
    const re = new RegExp("\\$\\('" + id + "'\\)\\.addEventListener\\(");
    assert.match(app, re, id);
    const mutated = app.replace(re, "$('" + id + "').onclick = (");
    assert.deepEqual(unboundButtons(html, mutated), [id], id);
  }
});
test('C1 白名單的按鈕必須真的存在於 index.html', () => {
  for (const id of C1_WHITELIST) assert.match(html, new RegExp('id="' + id + '"'), id);
});

// ---------- C2：導覽表與 popstate 處理交叉比對 ----------
test('C2 導覽表：每個檢視都有返回文字、返回目標與確認規則', () => {
  assert.deepEqual(Object.keys(C.NAV_TABLE).sort(), ['mgr-confirm', 'mgr-correct', 'mgr-detail', 'mgr-list', 'mgr-offline', 'spec-form', 'spec-mgr']);
  const t = C.NAV_TABLE;
  assert.equal(t['mgr-list'].backText, '‹ 回填寫');
  assert.equal(t['mgr-offline'].backText, '‹ 回填寫');
  assert.equal(t['mgr-detail'].backText, '‹ 清單');
  assert.equal(t['spec-form'].backText, '‹ 回填寫');
  assert.equal(t['spec-mgr'].backText, '‹ 清單');
  assert.equal(t['mgr-correct'].backText, '‹ 返回'); // 3.6 期
  assert.equal(t['mgr-confirm'].backText, '‹ 返回');
  assert.equal(t['mgr-correct'].backTo, 'mgr-detail');
  assert.equal(t['mgr-confirm'].backTo, 'mgr-correct');
  assert.deepEqual(['mgr-list', 'mgr-offline', 'spec-form'].map((k) => t[k].backTo), ['form', 'form', 'form']);
  assert.deepEqual(['mgr-detail', 'spec-mgr'].map((k) => t[k].backTo), ['mgr-list', 'mgr-list']);
  assert.equal(t['mgr-detail'].confirm, 'dirty');
  assert.equal(t['spec-form'].confirm, 'content');
  assert.equal(t['mgr-list'].confirm, false);
  for (const k of Object.keys(t)) assert.ok(t[k].backText.startsWith('‹ '), k);
});
test('C2 導覽表與 mgrNavOnPop／specNavOnPop 的結果一致', () => {
  for (const [k, e] of Object.entries(C.NAV_TABLE)) {
    if (k === 'mgr-correct') {
      assert.equal(C.mgrNavOnPop({ view: 'correct', panel: false, dirty: false }).action, e.pop, k);
      assert.equal(e.confirm, false, k);
    } else if (k === 'mgr-confirm') {
      assert.equal(C.mgrNavOnPop({ view: 'confirm', panel: false, sending: false }).action, e.pop, k);
      assert.equal(C.mgrNavOnPop({ view: 'confirm', panel: false, sending: true }).action, 'stay', k); // 送出中不離開
      assert.equal(e.confirm, false, k);
    } else if (k.startsWith('mgr-') && k !== 'mgr-detail') {
      assert.equal(C.mgrNavOnPop({ view: 'list', panel: false, dirty: false }).action, e.pop, k);
      assert.equal(e.confirm, false, k);
    } else if (k === 'mgr-detail') {
      assert.equal(C.mgrNavOnPop({ view: 'detail', panel: false, dirty: false }).action, e.pop, k);
      assert.equal(C.mgrNavOnPop({ view: 'detail', panel: false, dirty: true }).action === 'confirmDiscard', e.confirm === 'dirty', k);
    } else {
      const noContent = C.specNavOnPop({ leavingByCode: false, hasContent: false });
      const content = C.specNavOnPop({ leavingByCode: false, hasContent: true });
      assert.equal(noContent.show, 'form', k); // 「離開新增畫面」，落點由來源決定（回填寫或回清單）
      assert.equal(e.pop, 'leave', k);
      assert.equal(content.confirm === true, e.confirm === 'content', k);
    }
    // 有確認的檢視都要有〔放棄…〕文字
    assert.equal(e.confirm !== false, e.discardText.startsWith('放棄，'), k);
  }
});
test('C2 navKey：由畫面狀態找到導覽表項目', () => {
  assert.equal(C.navKey({ screen: 'mgr', mode: 'ready', view: 'list' }), 'mgr-list');
  assert.equal(C.navKey({ screen: 'mgr', mode: 'offline', view: 'list' }), 'mgr-offline');
  assert.equal(C.navKey({ screen: 'mgr', mode: 'ready', view: 'detail' }), 'mgr-detail');
  assert.equal(C.navKey({ screen: 'mgr', mode: 'ready', view: 'correct' }), 'mgr-correct');
  assert.equal(C.navKey({ screen: 'mgr', mode: 'ready', view: 'confirm' }), 'mgr-confirm');
  assert.equal(C.navKey({ screen: 'spec', origin: 'form' }), 'spec-form');
  assert.equal(C.navKey({ screen: 'spec', origin: 'mgr' }), 'spec-mgr');
  assert.equal(C.navKey({ screen: 'form' }), null);
  assert.equal(C.navInfo('nope'), null);
  const copy = C.navInfo('mgr-list');
  copy.backText = 'x';
  assert.equal(C.NAV_TABLE['mgr-list'].backText, '‹ 回填寫'); // 回傳的是複本
});
test('C2 app.js 用導覽表顯示返回文字與放棄文字，不寫死', () => {
  assert.match(app, /Core\.navInfo\(Core\.navKey\(st\)\)/);
  assert.match(app, /\$\('nav-back-text'\)\.textContent = info\.backText/);
  assert.match(app, /Core\.navInfo\('mgr-detail'\)\.discardText/);
  assert.match(app, /Core\.navInfo\(Core\.navKey\(\{ screen: 'spec', origin: sp\.origin \}\)\)\.discardText/);
  assert.ok(!/['"]‹ (回填寫|清單)['"]/.test(app), 'app.js 不應寫死返回文字');
});

// ---------- C3：每層都有返回鈕，且走 history.back() ----------
test('C3 導覽列：管理清單、詳細頁、離線提示、新增畫面共用同一個導覽列，返回鈕是 <button>', () => {
  assert.match(html, /<header id="nav" class="nav" hidden>/);
  assert.match(html, /<button type="button" class="nav-back" id="nav-back">/);
  // 導覽列在 <main> 之外，不被畫面的 hidden 帶走
  assert.ok(html.indexOf('id="nav"') < html.indexOf('<main'));
  for (const k of ['mgr-list', 'mgr-offline', 'mgr-detail', 'mgr-correct', 'mgr-confirm', 'spec-form', 'spec-mgr']) assert.ok(C.navInfo(k).backText.length > 2, k);
  // 離線提示：導覽列下方固定一條狀態列
  assert.match(html, /id="nav-offline-mgr"[^>]*>離線・需要連線才能管理品名規格</);
  assert.match(html, /id="nav-offline-spec"[^>]*>離線・需要連線才能新增品名規格</);
  // 管理與新增畫面不顯示填寫頁頁首
  assert.match(app, /\$\('hdr'\)\.hidden = !\(id === 'screen-form' \|\| id === 'screen-done' \|\| id === 'screen-login'\);/);
  assert.match(app, /nav\.hidden = st === null;/);
});
test('C3 返回鈕只呼叫 history.back()：不直接 showScreen、不另寫放棄確認', () => {
  assert.match(app, /\$\('nav-back'\)\.addEventListener\('click', onNavBack\);/);
  const fn = app.slice(app.indexOf('function onNavBack()'), app.indexOf('function navState()'));
  assert.match(fn, /history\.back\(\);/);
  assert.ok(!/showScreen|exitMgr|exitSpecScreen|showMgrList|openPanel|confirm/.test(fn));
  assert.equal((fn.match(/history\.back\(\)/g) || []).length, 1);
  // 沒有任何其他「取消」按鈕還留在畫面上
  for (const id of ['btn-mgr-cancel', 'btn-spec-cancel', 'btn-mgr-offline-back', 'btn-spec-offline-back']) {
    assert.ok(!html.includes('id="' + id + '"'), id);
    assert.ok(!app.includes(id), id);
  }
});
test('C3 返回鈕防連點（進行中旗標）；導覽列有尺寸與面板開著時變暗', () => {
  assert.match(app, /Core\.navBackBlocked\(\{ busy: S\.nav\.backBusy, pending: S\.nav\.pending !== null, sending: sending \}\)/);
  assert.match(app, /function onPopState\(ev\) \{[^}]*S\.nav\.backBusy = false;/);
  assert.match(css, /\.nav-back \{[^}]*min-width: 96px; height: 56px/);
  assert.match(css, /\.nav\[inert\] \{ opacity: \.5; \}/);
  assert.match(css, /\.nav-title \{[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.nav-main \{[^}]*gap: 12px/);
  assert.match(app, /Core\.navPanelInert\(\{ screen: st\.screen, confirming: cur\.confirming/);
  // 面板（確認、放棄、停用）與新增畫面的放棄確認，都會重畫導覽列
  assert.match(app, /function renderMgrPanel[\s\S]*renderNav\(\);[\s\S]*function onMgrPanelOk/);
  assert.match(app, /function renderSpecBar[\s\S]*renderNav\(\);/);
});
test('C3 底部只放主要動作；沒有修改時提示、不變灰', () => {
  assert.match(html, /id="btn-mgr-save"/);
  assert.match(html, /id="mgr-save-hint"[^>]*>尚未修改任何值</);
  assert.ok(!/<button[^>]*>取消<\/button>/.test(html.slice(html.indexOf('id="spec-bar"'), html.indexOf('id="mgr-panel"'))));
  assert.match(app, /Core\.saveBlockHint\(op, m\.item, m\.draft\) !== ''[\s\S]*m\.hint = true/);
});
test('C3 錯誤處理保險：返回鈕被取消或連按時，歷史防護只有一套（onMgrPop／specNavOnPop）', () => {
  assert.match(app, /if \(S\.screen === 'screen-mgr' && S\.mgr\) \{ onMgrPop\(ev\); return; \}/);
  assert.match(app, /Core\.specNavOnPop\(/);
  assert.match(app, /Core\.navBackGuarded\(Core\.eventTime\(ev\.timeStamp, navNow\(\)\)/);
  assert.match(app, /\['pointerdown', 'keydown'\]\.forEach[\s\S]*S\.nav\.formGuardUntil = 0/);
  assert.match(app, /function exitMgr[\s\S]*S\.nav\.formGuardUntil = /);
  assert.match(app, /function exitSpecScreen[\s\S]*S\.nav\.formGuardUntil = /);
});
test('C3 品名選單底部入口：兩行，管理入口是次要外框、高 56、兩行間距 ≥ 8px', () => {
  assert.match(html, /class="pp-foot-row"[\s\S]*id="pp-add"[\s\S]*id="pp-manage"/);
  assert.match(css, /\.pp-foot \{[^}]*flex-direction: column;[^}]*gap: 8px/);
  assert.match(css, /\.pp-manage \{[^}]*min-height: 56px[^}]*border: 2px solid/);
});

// ---------- C4：純函式 ----------
const item = (extra = {}) => ({
  product: 'TEST-A100', lower: 1.8, upper: 2, timestamp: '2026-12-05T02:40:00.000Z', registrant: '測試員A',
  disabled: false, invalid: false, history: [{ timestamp: '2026-12-05T02:40:00.000Z', lower: 1.8, upper: 2, registrant: '測試員A', status: '' }], ...extra,
});
const FIXED = uid('30000001');
const fixedUuid = () => FIXED;

test('C4 沒有修改按「儲存修改」→ 提示「尚未修改任何值」；有修改或重新啟用則不提示', () => {
  const it = item();
  assert.equal(C.saveBlockHint('update', it, { lower: '1.80', upper: '2.00' }), '尚未修改任何值');
  assert.equal(C.saveBlockHint('update', it, { lower: '1.8', upper: '2' }), '尚未修改任何值');
  assert.equal(C.saveBlockHint('update', it, { lower: '1.80', upper: '2.05' }), '');
  assert.equal(C.saveBlockHint('update', it, { lower: '', upper: '2' }), ''); // 清空算改過，由驗證擋
  assert.equal(C.saveBlockHint('enable', item({ disabled: true }), { lower: '1.80', upper: '2.00' }), '');
  assert.equal(C.NO_CHANGE_HINT, '尚未修改任何值');
});
test('C4 儲存成功後狀態重設：新值、未存修改歸零、改過欄位清空、變更紀錄多一筆', () => {
  const it = item();
  const payload = { op: 'update', product: 'TEST-A100', registrant: '測試員B', lower: 1.8, upper: 2.05 };
  const res = { ok: true, spec: { product: 'TEST-A100', lower: 1.8, upper: 2.05, timestamp: '2026-12-08T06:02:00.000Z', registrant: '測試員B' } };
  const r = C.mgrDetailAfterSuccess(it, 'update', res, payload, fixedUuid);
  assert.equal(r.layout, 'active');
  assert.equal(r.item.upper, 2.05);
  assert.equal(r.item.timestamp, '2026-12-08T06:02:00.000Z');
  assert.deepEqual([r.draft.lower, r.draft.upper], ['1.80', '2.05']);
  assert.equal(r.draft.requestId, fixedUuid());
  assert.equal(r.dirty, false);
  assert.deepEqual(C.specFieldChanges(r.item, r.draft), { lower: false, upper: false, membraneLower: false, membraneUpper: false, any: false });
  assert.equal(C.discardSummaryText(r.item, r.draft), '');
  assert.equal(r.item.history.length, 2);
  assert.equal(r.item.history[0].upper, 2.05);
  assert.equal(r.item.history[0].registrant, '測試員B');
  assert.equal(r.provisional, false);
  assert.equal(r.toast, '已儲存 TEST-A100：1.80–2.05 mm');
  assert.equal(it.upper, 2); // 不改原物件
  assert.equal(it.history.length, 1);
  // 回應沒帶 spec：用送出的值，但標為暫時（沒有時間戳記不能當 base）
  const r2 = C.mgrDetailAfterSuccess(it, 'update', { ok: true }, payload, fixedUuid);
  assert.equal(r2.item.upper, 2.05);
  assert.equal(r2.provisional, true);
  assert.equal(r2.dirty, false);
});
test('C4 停用／重新啟用成功後的版面狀態：原地換版面，規格不變、紀錄多一筆「停用」', () => {
  const it = item();
  const off = C.mgrDetailAfterSuccess(it, 'disable', { ok: true, spec: { product: 'TEST-A100', lower: 1.8, upper: 2, timestamp: '2026-12-08T06:05:00.000Z', registrant: '測試員B' } },
    { op: 'disable', product: 'TEST-A100', registrant: '測試員B' }, fixedUuid);
  assert.equal(off.layout, 'disabled');
  assert.equal(off.item.disabled, true);
  assert.deepEqual([off.item.lower, off.item.upper], [1.8, 2]);
  assert.equal(off.item.history[0].status, '停用');
  assert.equal(off.dirty, false);
  assert.equal(off.toast, '已停用 TEST-A100');
  const offNoSpec = C.mgrDetailAfterSuccess(it, 'disable', { ok: true }, { op: 'disable', product: 'TEST-A100', registrant: '測試員B' }, fixedUuid);
  assert.deepEqual([offNoSpec.item.lower, offNoSpec.item.upper, offNoSpec.layout], [1.8, 2, 'disabled']);
  const on = C.mgrDetailAfterSuccess(off.item, 'enable', { ok: true, spec: { product: 'TEST-A100', lower: 1.8, upper: 2, timestamp: '2026-12-08T06:10:00.000Z', registrant: '測試員B' } },
    { op: 'enable', product: 'TEST-A100', registrant: '測試員B', lower: 1.8, upper: 2 }, fixedUuid);
  assert.equal(on.layout, 'active');
  assert.equal(on.item.disabled, false);
  assert.equal(on.item.history.length, 3);
  assert.equal(on.item.history[0].status, '');
  assert.equal(on.toast, '已重新啟用 TEST-A100：1.80–2.00 mm');
});
test('C4 放棄修改面板列出未存的變更', () => {
  const it = item();
  assert.equal(C.discardSummaryText(it, { lower: '1.80', upper: '2.05' }), '上限 2.00 → 2.05 還沒儲存');
  assert.equal(C.discardSummaryText(it, { lower: '1.70', upper: '2.05' }), '下限 1.80 → 1.70、上限 2.00 → 2.05 還沒儲存');
  assert.equal(C.discardSummaryText(it, { lower: '1.80', upper: '2.00' }), '');
});
test('C4 新增畫面返回文字依來源：從品名選單進來「回填寫」、從管理清單進來「清單」', () => {
  assert.equal(C.specBackText('form'), '‹ 回填寫');
  assert.equal(C.specBackText('mgr'), '‹ 清單');
  assert.equal(C.specBackText(undefined), '‹ 回填寫');
  assert.equal(C.navInfo(C.navKey({ screen: 'spec', origin: 'mgr' })).backText, '‹ 清單');
  assert.equal(C.navInfo(C.navKey({ screen: 'spec', origin: 'form' })).discardText, '放棄，回填寫');
  assert.equal(C.navInfo(C.navKey({ screen: 'spec', origin: 'mgr' })).discardText, '放棄，回清單');
  // app.js 進入新增畫面時記錄來源，導覽列依來源取表
  assert.match(app, /origin: origin, \/\/ 'form'/);
  assert.match(app, /if \(S\.screen === 'screen-spec' && S\.spec\) return \{ screen: 'spec', origin: S\.spec\.origin \};/);
});
test('C4 表單已選品名在管理畫面被修改 → 回填寫頁提示「○○ 規格已更新為 下限–上限」', () => {
  assert.equal(C.specChangeNotice('TEST-A100', { lower: 1.8, upper: 2 }, { lower: 1.8, upper: 2.05 }), 'TEST-A100 規格已更新為 1.80–2.05');
  assert.equal(C.specChangeNotice('TEST-A100', { lower: 1.8, upper: 2 }, { lower: 1.8, upper: 2 }), ''); // 沒變不提示
  assert.equal(C.specChangeNotice('TEST-A100', null, { lower: 1.8, upper: 2.05 }), ''); // 進管理時沒選品名
  assert.equal(C.specChangeNotice('TEST-A100', { lower: 1.8, upper: 2 }, null), ''); // 被停用：沿用 3.4 的提示
  assert.equal(C.specChangeNotice('', { lower: 1.8, upper: 2 }, { lower: 1, upper: 3 }), '');
  assert.equal(C.specChangeNotice('TEST-A100', { lower: 1.8, upper: 2 }, { lower: 2, upper: 1 }), ''); // 規格有誤不當成更新
  assert.match(app, /Core\.specChangeNotice\(/);
  assert.match(app, /function enterMgr[\s\S]*formSpecBefore/);
});
test('C4 連按返回保護：剛退回填寫頁的 0.7 秒內不算切換人員', () => {
  assert.equal(C.BACK_GUARD_MS, 700);
  assert.equal(C.navBackGuarded(1000, 1500), true);
  assert.equal(C.navBackGuarded(1500, 1500), false);
  assert.equal(C.navBackGuarded(2000, 1500), false);
  assert.equal(C.navBackGuarded(1000, 0), false);
  assert.equal(C.navBackGuarded('x', 1), false);
});
test('C4 成功後留在詳細頁：app.js 不再於成功後回清單；stale 留在原頁套用新值', () => {
  assert.match(app, /closePanelByCode\(function \(\) \{ showDetailAfterSuccess\(m, op, payload, res, formToast\); \}\)/);
  assert.ok(!/kind === 'ok'[\s\S]{0,900}closePanelByCode\(leaveDetailByCode\)/.test(app));
  assert.match(app, /closePanelByCode\(function \(\) \{ handleStale\(m, payload\.product\); \}\)/);
  assert.match(app, /function showDetailAfterSuccess[\s\S]*Object\.assign\(m, Core\.detailStateAfterSuccess\(r\)\)[\s\S]*renderMgr\(\)[\s\S]*if \(reload\)/);
  assert.match(css, /\.md-cur-box\.fresh \{ border: 4px solid var\(--bar\)/);
  assert.match(css, /\.mgr-row\.fresh \{ box-shadow: inset 0 0 0 4px var\(--bar\)/);
});

// ---------- 部署後檢查（scripts/check-deploy.mjs） ----------
const goodFetched = (over = {}) => {
  const assets = { 'style.css': 'a{}', 'config.js': 'x=1', 'logic.js': 'l', 'core.js': 'c', 'app.js': 'p' };
  const html = ['style.css', 'config.js', 'logic.js', 'core.js', 'app.js'].map((f) => `<x src="${f}?v=${sha10(assets[f])}">`).join('\n');
  return { html, assets, sw: "var VERSION = 'abc123';\n", ...over };
};
const expectedOf = (fetched) => ({
  hashes: Object.fromEntries(extractRefs(fetched.html).map((r) => [r.file, r.v])), version: 'abc123',
});
test('部署後檢查：extractRefs、swVersion', () => {
  assert.deepEqual(extractRefs('<link href="style.css?v=0123abcd45"><script src="app.js?v=ff"></script><a href="x.html">'),
    [{ file: 'style.css', v: '0123abcd45' }, { file: 'app.js', v: 'ff' }]);
  assert.equal(swVersion("// c\nvar VERSION = 'v9';\r\n"), 'v9');
  assert.equal(swVersion('nothing'), null);
});
test('部署後檢查：內容、hash、sw.js 版本都一致才通過', () => {
  const f = goodFetched();
  assert.deepEqual(compareDeploy(f, expectedOf(f)), []);
  assert.deepEqual(compareDeploy({ ...f, assets: { ...f.assets, 'app.js': 'p\r\n'.replace('\r\n', '') } }, expectedOf(f)), []); // 換行差異不算
});
test('部署後檢查：資源內容被換掉、?v= 與 repo 不同、缺引用、sw.js 版本不同、下載不到，都會失敗', () => {
  const f = goodFetched();
  const exp = expectedOf(f);
  assert.match(compareDeploy({ ...f, assets: { ...f.assets, 'core.js': 'OLD' } }, exp).join(), /core\.js 的內容 hash/);
  assert.match(compareDeploy(f, { ...exp, hashes: { ...exp.hashes, 'app.js': '0000000000' } }).join(), /app\.js 的 \?v=.*與 repo/);
  assert.match(compareDeploy({ ...f, html: f.html.replace(/.*core\.js.*\n/, '') }, exp).join(), /缺少 core\.js/);
  assert.match(compareDeploy({ ...f, sw: "var VERSION = 'old';" }, exp).join(), /sw\.js VERSION/);
  assert.match(compareDeploy({ ...f, sw: undefined }, exp).join(), /sw\.js 沒有下載到/);
  const noAsset = { ...f, assets: { ...f.assets } };
  delete noAsset.assets['logic.js'];
  assert.match(compareDeploy(noAsset, exp).join(), /logic\.js 沒有下載到/);
  assert.match(compareDeploy({ ...f, html: '' }, exp).join(), /沒有任何 \?v=/);
});
test('部署後檢查：fetchDeployed 以 index.html 的引用逐一下載（注入假的下載函式）', () => {
  const calls = [];
  const get = (u) => {
    calls.push(u);
    if (u.includes('index.html')) return '<script src="app.js?v=abc"></script>';
    return 'body';
  };
  const r = fetchDeployed('https://example.invalid/site', get);
  assert.equal(calls.length, 3);
  assert.match(calls[0], /^https:\/\/example\.invalid\/site\/index\.html\?cb=\d+$/);
  assert.match(calls[1], /^https:\/\/example\.invalid\/site\/app\.js\?v=abc&cb=\d+$/);
  assert.match(calls[2], /sw\.js\?cb=/);
  assert.equal(r.assets['app.js'], 'body');
});
test('部署後檢查：腳本只用 curl 與 node，沒有寫死網址', () => {
  const src = read('scripts/check-deploy.mjs');
  assert.match(src, /execFileSync\('curl'/);
  assert.ok(!/https?:\/\/[a-z0-9.-]+\.(github\.io|com)/i.test(src));
});

// ---------- L2 修正：導覽列與成功後狀態的純函式 ----------
test('L2-1 navBackBlocked：進行中、pending、儲存中都不處理返回鈕', () => {
  assert.equal(C.navBackBlocked({ busy: false, pending: false, sending: false }), false);
  assert.equal(C.navBackBlocked({ busy: true }), true);
  assert.equal(C.navBackBlocked({ pending: true }), true);
  assert.equal(C.navBackBlocked({ sending: true }), true);
  assert.equal(C.navBackBlocked(null), false);
  assert.match(app, /S\.nav\.backTimer = setTimeout\(function \(\) \{ S\.nav\.backBusy = false; S\.nav\.backTimer = null; \}, LEAVE_FALLBACK_MS\)/);
});
test('L2-2 navBackGuarded 用事件時間：事件在保護期內才擋，處理延遲不影響', () => {
  assert.equal(C.navBackGuarded(100, 800), true);
  assert.equal(C.navBackGuarded(800, 800), false);
  assert.equal(C.navBackGuarded(900, 800), false);
});
test('L2-3 重讀失敗：「更新中」換成可重試提示；成功清掉；其他提示不動', () => {
  assert.equal(C.refreshNotice(C.REFRESH_NOTICE, false), '更新失敗，請按儲存重試');
  assert.equal(C.refreshNotice(C.REFRESH_NOTICE, true), '');
  assert.equal(C.refreshNotice(C.REFRESH_FAIL_NOTICE, true), '');
  assert.equal(C.refreshNotice(C.REFRESH_FAIL_NOTICE, false), C.REFRESH_FAIL_NOTICE);
  assert.equal(C.refreshNotice('規格已被更新，請重新確認', true), '規格已被更新，請重新確認');
  assert.match(app, /m\.notice = Core\.REFRESH_NOTICE;\s*renderMgrDetailState\(\);\s*refreshDetailAfterLoad\(m\)/);
});
test('L2-4 refreshApplyAction：面板開著或儲存中延後，不替換 item；關閉面板後套用', () => {
  const base = { ok: true, view: 'detail', hasItem: true, panel: null, sending: false };
  assert.equal(C.refreshApplyAction(base), 'apply');
  assert.equal(C.refreshApplyAction({ ...base, panel: 'confirm' }), 'defer');
  assert.equal(C.refreshApplyAction({ ...base, panel: 'discard' }), 'defer');
  assert.equal(C.refreshApplyAction({ ...base, sending: true }), 'defer');
  assert.equal(C.refreshApplyAction({ ...base, ok: false }), 'skip');
  assert.equal(C.refreshApplyAction({ ...base, view: 'list' }), 'skip');
  assert.equal(C.refreshApplyAction({ ...base, hasItem: false }), 'skip');
  assert.match(app, /function closePanelUI[\s\S]*settlePendingSync\(m\)/);
});
test('M4 detailStateAfterSuccess：app 直接套用回傳值，dirty 歸零、錯誤與提示清掉、要求重讀', () => {
  const it = item();
  const r = C.mgrDetailAfterSuccess(it, 'update', { ok: true, spec: { product: 'TEST-A100', lower: 1.8, upper: 2.05, timestamp: '2026-12-08T06:02:00.000Z', registrant: '測試員B' } },
    { op: 'update', product: 'TEST-A100', registrant: '測試員B', lower: 1.8, upper: 2.05 }, fixedUuid);
  const st = C.detailStateAfterSuccess(r);
  assert.equal(C.specFieldChanges(st.item, st.draft).any, false);
  assert.deepEqual([st.serverErrors, st.notice, st.showAll, st.uncertain, st.hint, st.fresh, st.reload], [{}, '', false, false, false, true, true]);
  assert.equal(st.item, r.item);
  assert.equal(st.draft, r.draft);
});
test('M7b navPanelInert：新增畫面放棄確認、管理畫面任一面板都讓導覽列 inert', () => {
  assert.equal(C.navPanelInert({ screen: 'spec', confirming: true }), true);
  assert.equal(C.navPanelInert({ screen: 'spec', confirming: false }), false);
  assert.equal(C.navPanelInert({ screen: 'mgr', panel: 'confirm' }), true);
  assert.equal(C.navPanelInert({ screen: 'mgr', panel: 'discard' }), true);
  assert.equal(C.navPanelInert({ screen: 'mgr', panel: 'disable' }), true);
  assert.equal(C.navPanelInert({ screen: 'mgr', panel: null }), false);
  assert.equal(C.navPanelInert({ screen: 'form' }), false);
});
test('M11 navBackDisabled：儲存中返回鈕 disabled', () => {
  assert.equal(C.navBackDisabled({ sending: true }), true);
  assert.equal(C.navBackDisabled({ sending: false }), false);
  assert.equal(C.navBackDisabled(undefined), false);
  assert.match(app, /\$\('nav-back'\)\.disabled = Core\.navBackDisabled\(\{ sending: cur\.sending \}\)/);
});
test('M14／M15 canSaveNow：時間戳記為空不可儲存；成功後一定重讀', () => {
  assert.equal(C.canSaveNow(item()), true);
  assert.equal(C.canSaveNow(item({ timestamp: '' })), false);
  assert.equal(C.canSaveNow(null), false);
  assert.match(app, /if \(!Core\.canSaveNow\(m\.item\)\)/);
  const r = C.mgrDetailAfterSuccess(item(), 'update', { ok: true }, { op: 'update', product: 'TEST-A100', registrant: 'x', lower: 1.8, upper: 2.05 }, fixedUuid);
  assert.equal(C.canSaveNow(r.item), false); // 回應沒時間戳記 → 暫時資料不能存
  assert.equal(C.detailStateAfterSuccess(r).reload, true);
});
test('M17 navOfflineStrip：離線狀態列的顯示條件', () => {
  assert.equal(C.navOfflineStrip({ screen: 'mgr', mode: 'offline' }), 'mgr');
  assert.equal(C.navOfflineStrip({ screen: 'mgr', mode: 'ready' }), '');
  assert.equal(C.navOfflineStrip({ screen: 'spec', offline: true }), 'spec');
  assert.equal(C.navOfflineStrip({ screen: 'spec', offline: false }), '');
  assert.equal(C.navOfflineStrip({ screen: 'form', offline: true }), '');
});
test('M20 highlightAfterSpecSave：只有從管理清單新增才強調新列（正規化品名）', () => {
  assert.equal(C.highlightAfterSpecSave('mgr', 'new-a1'), 'NEW-A1');
  assert.equal(C.highlightAfterSpecSave('form', 'NEW-A1'), '');
  assert.equal(C.highlightAfterSpecSave('mgr', undefined), '');
  assert.match(app, /sp\.savedProduct = Core\.highlightAfterSpecSave\(sp\.origin, payload\.product\)/);
});

test('部署後檢查 run：失敗回 1（重試用盡）；第 N 次才通過回 0；下載失敗也重試', async () => {
  const f = goodFetched();
  const exp = expectedOf(f);
  const mk = (failTimes) => {
    let n = 0;
    const get = (u) => {
      if (u.includes('index.html')) { n++; if (n <= failTimes) throw new Error('boom\nline2'); return f.html; }
      if (u.includes('sw.js')) return f.sw;
      return f.assets[u.match(/\/([a-z.]+)\?v=/)[1]];
    };
    return { get, count: () => n };
  };
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const quiet = { log: () => {}, info: () => {}, sleep, expected: exp };
  const a = mk(99);
  assert.equal(await run('https://example.invalid/', { ...quiet, get: a.get, retries: 4, intervalSec: 15 }), 1);
  assert.equal(a.count(), 4);
  assert.deepEqual(sleeps, [15000, 15000, 15000]);
  const b = mk(2);
  assert.equal(await run('https://example.invalid/', { ...quiet, get: b.get, retries: 4 }), 0);
  assert.equal(b.count(), 3);
  // 內容不符一直失敗 → 1
  const c = { ...mk(0), };
  assert.equal(await run('https://example.invalid/', { ...quiet, get: c.get, retries: 2, expected: { ...exp, version: 'other' } }), 1);
});
test('N7e main 把重試次數與間隔傳給 run；沒有網址回 2；回傳 run 的結果碼', async () => {
  let got;
  const fake = async (u, o) => { got = [u, o]; return 7; };
  assert.equal(await main(['https://example.invalid/', '3', '5'], fake), 7);
  assert.deepEqual(got, ['https://example.invalid/', { retries: 5, intervalSec: 3 }]);
  await main(['https://example.invalid/'], fake);
  assert.deepEqual(got[1], { retries: 12, intervalSec: 15 });
  assert.equal(await main([], fake), 2);
  assert.deepEqual(parseArgs(['u', '1', '2']), { url: 'u', intervalSec: 1, retries: 2 });
  assert.match(read('scripts/check-deploy.mjs'), /process\.exit\(await main\(process\.argv\.slice\(2\)\)\)/);
});

// ---------- L2 第二輪：決策在 core，app 只套用回傳值 ----------
const detailM = (extra = {}) => {
  const it = item();
  return { view: 'detail', item: it, draft: C.newActionDraft(it, fixedUuid), panel: null, sending: false, notice: '', pendingSync: false, ...extra };
};
const freshItem = () => item({ upper: 2.1, timestamp: '2026-12-08T06:30:00.000Z' });

test('N3 eventTime：同基準（< 1e11）才採用事件時間，Date.now 基準退回 performance.now；navNow 用 performance.now', () => {
  assert.equal(C.eventTime(1234.5, 99), 1234.5);
  assert.equal(C.eventTime(Date.now(), 99), 99);
  assert.equal(C.eventTime(0, 99), 99);
  assert.equal(C.eventTime(undefined, 99), 99);
  assert.equal(C.eventTime('x', 99), 99);
  const fn = app.slice(app.indexOf('function navNow()'), app.indexOf('function armFormGuard()'));
  assert.match(fn, /performance\.now\(\)/);
  assert.match(app, /Core\.navBackGuarded\(Core\.eventTime\(ev\.timeStamp, navNow\(\)\), S\.nav\.formGuardUntil\)/);
  assert.match(app, /function armFormGuard\(\) \{ S\.nav\.formGuardUntil = navNow\(\) \+ Core\.BACK_GUARD_MS; \}/);
});
test('N3 backBusy：每次設定前取消舊計時器', () => {
  assert.match(app, /if \(S\.nav\.backTimer !== null\) clearTimeout\(S\.nav\.backTimer\);[\s\S]*S\.nav\.backTimer = setTimeout\(/);
});
test('S2 refreshDetailStep：重讀失敗 → 換成可重試提示；成功 → 清掉提示並套用正式內容', () => {
  const fail = C.refreshDetailStep(detailM({ notice: C.REFRESH_NOTICE }), false, null);
  assert.equal(fail.notice, C.REFRESH_FAIL_NOTICE);
  assert.equal(fail.applied, false);
  assert.equal(fail.item, undefined);
  const ok = C.refreshDetailStep(detailM({ notice: C.REFRESH_NOTICE }), true, freshItem(), fixedUuid);
  assert.equal(ok.notice, '');
  assert.equal(ok.applied, true);
  assert.equal(ok.item.upper, 2.1);
  assert.equal(C.canSaveNow(ok.item), true);
  assert.match(ok.draft.upper, /2\.10/); // 沒有未存修改：草稿換成正式值
  assert.equal(C.refreshDetailStep(detailM({ notice: '別的提示' }), true, freshItem()).notice, '別的提示');
});
test('N4／N5 defer：面板開著不替換 item、設 pendingSync；關閉後套用；keepDraft 保留使用者輸入；切換品名清旗標', () => {
  const m = detailM({ panel: 'confirm', draft: { requestId: 'r', lower: '1.80', upper: '2.05' } });
  const step = C.refreshDetailStep(m, true, freshItem());
  assert.equal(step.item, undefined); // 沒有替換 item
  assert.equal(step.draft, undefined);
  assert.equal(step.pendingSync, true);
  assert.equal(step.applied, false);
  const deferred = { ...m, ...step };
  assert.equal(C.pendingSyncDue(deferred), false); // 面板還開著
  const closed = { ...deferred, panel: null };
  assert.equal(C.pendingSyncDue(closed), true);
  assert.equal(C.pendingSyncDue({ ...closed, sending: true }), false);
  assert.equal(C.pendingSyncDue({ ...closed, pendingSync: false }), false);
  const applied = C.applyFreshItemState(closed, freshItem(), fixedUuid);
  assert.equal(applied.item.upper, 2.1);
  assert.equal(applied.draft, closed.draft); // N5c：有未存修改 → 不覆蓋
  assert.equal(applied.pendingSync, false);
  assert.equal(applied.applied, true);
  const clean = C.applyFreshItemState(detailM(), freshItem(), fixedUuid);
  assert.notEqual(clean.draft.upper, '2.05');
  assert.equal(C.applyFreshItemState(closed, null).applied, false); // 找不到：不動
  assert.equal(C.applyFreshItemState(closed, null).pendingSync, false);
  // 儲存中也延後；儲存結束（沒有面板）時到期
  const sending = C.refreshDetailStep(detailM({ sending: true }), true, freshItem());
  assert.equal(sending.pendingSync, true);
  assert.equal(C.pendingSyncDue({ ...detailM(), pendingSync: true, sending: false }), true);
  // 失敗或別的檢視：保留原旗標
  assert.equal(C.refreshDetailStep(detailM({ pendingSync: true }), false, null).pendingSync, true);
  // N5d：開別的品名／回清單都清旗標
  assert.equal(C.openDetailState(item({ product: 'B' }), fixedUuid).pendingSync, false);
  assert.equal(C.listViewState().pendingSync, false);
  const o = C.openDetailState(item(), fixedUuid);
  assert.deepEqual([o.view, o.panel, o.sending, o.notice, o.hint, o.fresh, o.uncertain], ['detail', null, false, '', false, false, false]);
  assert.equal(C.specFieldChanges(o.item, o.draft).any, false);
});
test('N4b／N5b／N5c／N5d／S2b app 薄層：整包套用 core 回傳值，不自己判斷', () => {
  const ref = app.slice(app.indexOf('async function refreshDetailAfterLoad'), app.indexOf('function settlePendingSync'));
  assert.match(ref, /Core\.refreshDetailStep\(m, ok, fresh\)/);
  assert.match(ref, /Object\.assign\(m, step\)/);
  const settle = app.slice(app.indexOf('function settlePendingSync'), app.indexOf('// 規格已被別人更新'));
  assert.match(settle, /Core\.pendingSyncDue\(m\)/);
  assert.match(settle, /Core\.applyFreshItemState\(m, fresh\)/);
  assert.match(settle, /Object\.assign\(m, r\)/);
  assert.match(app, /function closePanelUI[\s\S]*m\.panel = null;\s*settlePendingSync\(m\);/);
  assert.match(app, /m\.uncertain = true;[^\n]*\n\s*settlePendingSync\(m\);/); // 儲存結束沒有面板可關
  assert.match(app, /Object\.assign\(m, Core\.openDetailState\(it\)\);/);
  assert.match(app, /Object\.assign\(m, Core\.listViewState\(\)\);/);
  assert.ok(!/refreshApplyAction|refreshNotice/.test(ref + settle)); // 決策不在 app
});
test('M4b app 成功後整包套用 detailStateAfterSuccess（含 draft、reload）', () => {
  assert.match(app, /Object\.assign\(m, Core\.detailStateAfterSuccess\(r\)\);\s*var reload = m\.reload === true;\s*m\.reload = false;/);
  assert.match(app, /if \(reload\) refreshDetailAfterLoad\(m\);/);
  const r = C.mgrDetailAfterSuccess(item(), 'update', { ok: true, spec: { product: 'TEST-A100', lower: 1.8, upper: 2.05, timestamp: '2026-12-08T06:02:00.000Z', registrant: 'x' } },
    { op: 'update', product: 'TEST-A100', registrant: 'x', lower: 1.8, upper: 2.05 }, fixedUuid);
  const oldDraft = detailM().draft;
  const m = { ...detailM(), uncertain: true, notice: 'x', serverErrors: { lower: 'e' }, hint: true };
  Object.assign(m, C.detailStateAfterSuccess(r)); // app 做的事
  assert.equal(m.draft, r.draft);
  assert.notEqual(m.draft, oldDraft);
  assert.equal(m.item, r.item);
  assert.deepEqual([m.uncertain, m.notice, m.hint, m.fresh, m.reload], [false, '', false, true, true]);
  assert.deepEqual(m.serverErrors, {});
});
test('M17／M17b offlineStripState：兩條離線列的 hidden 值來自 core，app 直接使用', () => {
  assert.deepEqual(C.offlineStripState({ screen: 'mgr', mode: 'offline' }), { mgrHidden: false, specHidden: true });
  assert.deepEqual(C.offlineStripState({ screen: 'mgr', mode: 'ready' }), { mgrHidden: true, specHidden: true });
  assert.deepEqual(C.offlineStripState({ screen: 'spec', offline: true }), { mgrHidden: true, specHidden: false });
  assert.deepEqual(C.offlineStripState({ screen: 'spec', offline: false }), { mgrHidden: true, specHidden: true });
  assert.match(app, /\$\('nav-offline-mgr'\)\.hidden = strip\.mgrHidden;/);
  assert.match(app, /\$\('nav-offline-spec'\)\.hidden = strip\.specHidden;/);
  assert.match(app, /var strip = Core\.offlineStripState\(\{ screen: st\.screen, mode: st\.mode, offline: st\.screen === 'spec' && S\.spec\.offline \}\);/);
});
test('M20b 新增存檔後回清單：highlight 取自 core 並套到管理狀態', () => {
  assert.deepEqual(C.specExitMgrState('NEW-A1'), { highlight: 'NEW-A1' });
  assert.deepEqual(C.specExitMgrState(''), { highlight: '' });
  assert.deepEqual(C.specExitMgrState(undefined), { highlight: '' });
  assert.match(app, /Object\.assign\(S\.mgr, Core\.specExitMgrState\(saved\)\);\s*showScreen\('screen-mgr'\);/);
});

// ---------- L2 第三輪：app 薄層的精確斷言 ----------
// 取出 app.js 裡某個函式（兩格縮排的 function 到下一個兩格縮排的結尾大括號）
const NL = String.fromCharCode(10);
const fnSlice = (name) => {
  const i = app.search(new RegExp(NL + '  (async )?function ' + name + '[(]'));
  assert.ok(i >= 0, name);
  const j = app.indexOf(NL + '  }' + NL, i + 1);
  return app.slice(i, j + 4);
};
const STATE_ASSIGN = /\bm\.(item|draft|notice|panel|view|pendingSync|uncertain|hint|fresh|highlight)\s*=(?!=)/;

test('L3-1 返回鈕條件：if 錨定（取反會失敗），sending 同時涵蓋新增與管理兩側', () => {
  const fn = fnSlice('onNavBack');
  assert.match(fn, /\n    if \(Core\.navBackBlocked\(\{ busy: S\.nav\.backBusy, pending: S\.nav\.pending !== null, sending: sending \}\)\) return;/);
  assert.match(fn, /var sending = \(S\.spec && S\.screen === 'screen-spec' && S\.spec\.sending === true\) \|\| \(S\.mgr && S\.screen === 'screen-mgr' && S\.mgr\.sending === true\);/);
  assert.match(fn, /history\.back\(\);/);
});
test('L3-2 返回鍵陷阱（§1.6）：exitMgr、exitSpecScreen 都設 guard；guard 命中時補回歷史並 return', () => {
  assert.match(fnSlice('exitMgr'), /\n    armFormGuard\(\);/);
  assert.match(fnSlice('exitSpecScreen'), /\n    armFormGuard\(\);/);
  assert.match(app, /Core\.navBackGuarded\(Core\.eventTime\(ev\.timeStamp, navNow\(\)\), S\.nav\.formGuardUntil\)\) \{ pushFormState\(\); return; \}/);
  assert.match(app, /function armFormGuard\(\) \{ S\.nav\.formGuardUntil = navNow\(\) \+ Core\.BACK_GUARD_MS; \}/);
});
test('L3-3 重讀新值：refresh 與 settle 的 fresh 都來自目前清單 Core.findCatalogItem(m.data, m.item.product)', () => {
  assert.match(fnSlice('refreshDetailAfterLoad'), /var fresh = ok && m\.item && m\.data !== null \? Core\.findCatalogItem\(m\.data, m\.item\.product\) : null;/);
  assert.match(fnSlice('settlePendingSync'), /var fresh = m\.item && m\.data !== null \? Core\.findCatalogItem\(m\.data, m\.item\.product\) : null;/);
});
test('L3-4 Object.assign 之後不得再偷改狀態（狀態欄位只由 core 回傳值寫入）', () => {
  for (const name of ['refreshDetailAfterLoad', 'settlePendingSync', 'openMgrDetail', 'showMgrList']) {
    const fn = fnSlice(name);
    assert.ok(!STATE_ASSIGN.test(fn), name + '：' + (fn.match(STATE_ASSIGN) || [''])[0]);
  }
  // showDetailAfterSuccess：只允許 m.reload = false，以及 setTimeout 內的 m.fresh = false
  const fn = fnSlice('showDetailAfterSuccess');
  const noTimer = fn.replace(/setTimeout\(function \(\) \{[\s\S]*?\}, 2500\);/, '');
  assert.ok(noTimer.length < fn.length, 'setTimeout 區段');
  assert.ok(!STATE_ASSIGN.test(noTimer), (noTimer.match(STATE_ASSIGN) || [''])[0]);
  assert.match(fn, /\n    m\.reload = false;/);
  assert.match(fn, /setTimeout\(function \(\) \{[\s\S]*?m\.fresh = false;[\s\S]*?\}, 2500\);/);
  // 新增存檔回清單：showScreen('screen-mgr') 之後不再賦值 highlight
  const ex = fnSlice('exitSpecScreen');
  assert.ok(ex.includes("showScreen('screen-mgr');"));
  assert.ok(!/highlight\s*=(?!=)/.test(ex.slice(ex.indexOf("showScreen('screen-mgr');"))));
  assert.match(ex, /Object\.assign\(S\.mgr, Core\.specExitMgrState\(saved\)\);\s*showScreen\('screen-mgr'\);/);
});
test('L3-5 listViewState：回清單的完整狀態（hint、uncertain、fresh 都清）', () => {
  assert.deepEqual(C.listViewState(), {
    view: 'list', item: null, draft: null, panel: null, sending: false, uncertain: false, hint: false, fresh: false, pendingSync: false,
  });
});
test('L3-6 detailStateAfterSuccess 也清 pendingSync', () => {
  const r = C.mgrDetailAfterSuccess(item(), 'update', { ok: true }, { op: 'update', product: 'TEST-A100', registrant: 'x', lower: 1.8, upper: 2.05 }, fixedUuid);
  const st = C.detailStateAfterSuccess(r);
  assert.equal(st.pendingSync, false);
  const m = { ...detailM(), pendingSync: true };
  Object.assign(m, st);
  assert.equal(m.pendingSync, false);
});
