// 3.4 期：品名規格管理畫面的結構檢查（原始碼層級，與 web-lint 同一種做法）。行為由 core 純函式測試與瀏覽器實測把關。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { outsideCorrect } from './fakes/correct-region.mjs';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => readFileSync(join(webDir, f), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html');
const app = read('app.js');
const css = read('style.css');
const mgrSrc = app.slice(app.indexOf('// ---------- 3.4 期：品名規格管理（'), app.indexOf('// ---------- 補送'));

test('3.4 app.js 用到的 md-／mgr-／btn-mgr-／pp-manage／s-confirm-text 元素 id 都在 index.html', () => {
  const ids = new Set([...app.matchAll(/\$\('((?:md|mgr|btn-mgr|pp-manage|s-confirm-text)[A-Za-z0-9-]*)'\)/g)].map((m) => m[1]));
  assert.ok(ids.size >= 20, String(ids.size));
  for (const id of ids) assert.match(html, new RegExp('id="' + id + '"'), id);
});
test('3.4 入口：品名選單底部有獨立的「管理品名規格」按鈕（站內 button，不是連結），並已綁定', () => {
  assert.match(html, /<button type="button" class="pp-manage" id="pp-manage"><span>管理品名規格（修改／停用）<\/span>/);
  assert.match(app, /\$\('pp-manage'\)\.addEventListener\('click', onPickManage\)/);
  assert.match(app, /function onPickManage[\s\S]*closePicker\(\{ focus: false \}\);[\s\S]*enterMgr\(\)/);
});
test('3.4 觸控區至少 44px：管理入口、清單列、已停用收合鈕、停用鈕、面板按鈕', () => {
  const minH = (sel) => {
    const m = css.match(new RegExp(sel.replace(/[.]/g, '\\.') + '\\s*\\{[^}]*?min-height:\\s*(\\d+)px'));
    assert.ok(m, sel);
    return Number(m[1]);
  };
  for (const sel of ['.pp-manage', '.mgr-row', '.mgr-toggle', '.md-danger', '.mgr-add', '.switch-btn']) assert.ok(minH(sel) >= 44, sel);
  assert.match(css, /\.mgr-q|\.mgr-q \{/);
});
test('3.4 管理畫面各層：離線、清單、詳細頁、確認面板、底部列的元件都存在', () => {
  for (const id of ['screen-mgr', 'mgr-offline', 'mgr-list-view', 'mgr-detail-view', 'mgr-q', 'mgr-loading', 'mgr-fail', 'btn-mgr-retry',
    'mgr-active', 'mgr-disabled', 'mgr-dis-toggle', 'mgr-add', 'md-banner', 'md-current', 'md-lower', 'md-upper', 'md-registrant', 'md-hist',
    'md-disable', 'mgr-bar', 'btn-mgr-save', 'mgr-panel', 'btn-mgr-panel-ok', 'btn-mgr-panel-back']) {
    assert.match(html, new RegExp('id="' + id + '"'), id);
  }
  assert.match(html, /需要連線才能管理品名規格/);
  assert.match(html, /停用這個品名…/);
  // 修改人只顯示，沒有人員下拉
  assert.ok(!/<select[^>]*(md-|mgr-)/.test(html));
});
test('3.4 修改人一律是登入人員：送出用 S.session.inspector，不讀任何輸入框', () => {
  assert.match(mgrSrc, /Core\.buildSpecActionPayload\([^)]*S\.session\.inspector\)/);
  assert.ok(!/localStorage|loadInspector/.test(mgrSrc));
});
test('3.4 歷史：程式退一層走 backThen（mgrNavLeave 防重入）；返回鍵走 onMgrPop；前進鍵會被退回；不使用 confirm()', () => {
  assert.match(mgrSrc, /function backThen[\s\S]*Core\.mgrNavLeave[\s\S]*history\.back\(\)/);
  assert.match(mgrSrc, /function onMgrPop[\s\S]*Core\.mgrPopKind[\s\S]*Core\.mgrNavOnPop/);
  assert.match(mgrSrc, /confirmDiscard[\s\S]*history\.pushState/);
  // 管理畫面只有兩處呼叫 history.back()：backThen，以及前進鍵被退回時
  assert.equal(mgrSrc.match(/history\.back\(\)/g).length, 2);
  assert.match(mgrSrc, /S\.nav\.swallow = true;[\s\S]*history\.back\(\)/);
  assert.ok(!/\b(window\.)?confirm\s*\(/.test(mgrSrc));
  assert.match(app, /if \(S\.screen === 'screen-mgr' && S\.mgr\) \{ onMgrPop\(ev\); return; \}/);
  assert.match(app, /S\.nav\.pending/);
  // 從選單進管理清單：取代選單那一層歷史，不再 push
  assert.match(mgrSrc, /function enterMgr[\s\S]*history\.replaceState\(\{ screen: Core\.MGR_SCREEN \}/);
  assert.ok(!/function enterMgr[\s\S]*?history\.pushState[\s\S]*?function exitMgr/.test(mgrSrc));
});
test('3.4 結果處理：成功先更新填表規格再離開；stale 重新讀取並停在同一品名；網路錯誤沿用同一個 requestId', () => {
  assert.match(mgrSrc, /kind === 'ok'[\s\S]*applyActionResult\(op, payload, res\)[\s\S]*closePanelByCode\(function \(\) \{ showDetailAfterSuccess/);
  assert.match(mgrSrc, /kind === 'stale'[\s\S]*handleStale/);
  assert.match(mgrSrc, /async function handleStale[\s\S]*loadMgrData\(\)[\s\S]*openMgrDetail\(product, false\)/);
  assert.match(mgrSrc, /規格已被更新，請重新確認/);
  assert.match(mgrSrc, /m\.uncertain = true/);
  // 內容改了才換新的 requestId
  assert.match(mgrSrc, /function onMgrEdited[\s\S]*if \(m\.uncertain\)[\s\S]*requestId = /);
  assert.match(mgrSrc, /function applyActionResult[\s\S]*Core\.saveCache\(store, S\.machine, S\.init/);
  assert.match(mgrSrc, /clearedProduct[\s\S]*S\.form\.product = ''/);
});
test('3.4 新增畫面：從管理清單進來時離開回清單、不改選；已停用品名顯示重新啟用提示', () => {
  assert.match(app, /var origin = S\.spec \? S\.spec\.origin : 'form';[\s\S]*origin === 'mgr' && S\.mgr/);
  assert.match(app, /applySpecSaved\(res, payload, here && sp\.origin !== 'mgr'\)/);
  assert.match(app, /這個品名曾停用，儲存後會重新啟用/);
  assert.match(app, /確認重新啟用這個品名/);
});
test('3.4 面板內容：確認修改列出差異、停用說明與停用人員、放棄修改；新品名文字沒有「更正」', () => {
  assert.match(app, /'確認修改 ' \+ m\.item\.product/);
  assert.match(app, /Core\.specDiffLines\(m\.item, m\.draft\)/);
  assert.match(app, /停用後，填表的品名清單不再出現這個品名。已存在的檢查紀錄不會改變；之後可以重新啟用。停用人員：/);
  assert.match(app, /'放棄修改？'/);
  for (const f of ['index.html', 'app.js', 'core.js']) assert.ok(!outsideCorrect(read(f)).includes('更正'), f);
});
test('3.4 改過的格子：3px 灰框（不用藍）與「已修改」；停用鈕是虛線紅框；沒有改任何值時儲存修改停用', () => {
  assert.match(css, /\.field\.chg \.ctl \{ border: 3px solid var\(--bar\)/);
  assert.ok(!/.chg.*(1F4F8A|--select)/i.test(css));
  assert.match(css, /\.md-danger \{[^}]*dashed var\(--ng\)/);
  assert.match(html, /class="chg-mark" hidden>已修改</);
  assert.match(mgrSrc, /save\.disabled = m\.sending;/);
  assert.ok(!/save\.disabled = [^;]*!ch\.any/.test(mgrSrc)); // 3.5：沒有修改不變灰，改為提示
});
test('3.4 來自後端的文字一律用 textContent（管理畫面沒有 innerHTML）', () => {
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(mgrSrc));
  assert.match(mgrSrc, /textContent/);
});
test('3.4 成功後先更新清單那一列並標為暫時資料；暫時資料不能開詳細頁（base 只取自重讀）；重繪都套用停用區展開規則', () => {
  assert.match(mgrSrc, /kind === 'ok'[\s\S]*Core\.patchCatalog\(m\.data[\s\S]*m\.provisional = true/);
  assert.match(mgrSrc, /m\.provisional = false/);
  assert.match(mgrSrc, /!m\.data \|\| m\.provisional/);
  assert.match(mgrSrc, /'更新中…'/);
  assert.match(mgrSrc, /function renderMgrList[\s\S]*Core\.disabledAreaState\(/);
  assert.match(mgrSrc, /disManual = true/);
});
