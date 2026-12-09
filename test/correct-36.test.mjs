// 3.6 期：更正品名（後端）。E3 改名與合併、E4 拒絕、E5 冪等與續跑、E6 既有動作、E7 submit、預覽、復原。
// 所有品名、人員都是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeEnv, goodInput, post, get, uid, NEW_HEADERS } from './fakes/env.mjs';

const L = createRequire(import.meta.url)('../shared/logic.js');
const COL = L.COL;
const T1 = new Date('2026-12-01T01:00:00Z');
const T2 = new Date('2026-12-02T01:00:00Z');
const T5 = new Date('2026-12-05T01:00:00Z');
const W = 'TWG-125G5BYI1'; // 錯誤品名（數字 1 打成英文 I）
const R = 'TWG-125G5BY11'; // 正確品名
const RID = (n) => uid(String(30000000 + n));
const HEAD = ['時間戳記', '品名', '下限', '上限', '登錄人員', '狀態'];

const SPEC_ROWS = () => [
  HEAD,
  [T1, W, 4.4, 4.9, '測試甲'],
  [T2, R, 4.4, 4.8, '測試丙'],
  [T1, 'OTHER-1', 1, 2, '測試甲'],
  [T1, 'OFF-1', 1, 2, '測試甲', '停用'],
];
const env36 = (o = {}) => (seq = 0, makeEnv({ specMode: 'active', recordHeaders: NEW_HEADERS, specRows: SPEC_ROWS(), ...o }));

let seq = 0;
function recRow(product, machine = 'H2', t = T5) {
  seq++;
  const id = uid(String(90000000 + seq));
  return [id, t, machine, '測試甲', '巡檢', 'MOLD-' + seq, product, 150, 148, 149, 150, 1.8, 1.9, 4.4, 4.9, T1, '塞孔', 'OK', '備註' + seq, '措施' + seq, '2026-12-05 09:00:00'];
}
function addRecords(env, list) {
  const rows = list.map((x) => recRow(...x));
  env.records.rows.push(...rows);
  return rows.map((r) => r[0]);
}
const cbody = (n, extra = {}) => ({
  action: 'specAction', op: 'correct', requestId: RID(n), product: W, target: R, registrant: '測試甲',
  baseTimestamp: T1.toISOString(), targetBaseTimestamp: T2.toISOString(), confirmChecked: true, ...extra,
});
const rbody = (n, extra = {}) => cbody(n, { target: 'TWG-NEW-1', targetBaseTimestamp: undefined, ...extra });
const snap = (env) => JSON.stringify(env.active.sheets.map((s) => [s.name, s.rows]));
const sheet = (env, name) => env.active.getSheetByName(name);
const corrRows = (env) => (sheet(env, '品名更正紀錄') ? sheet(env, '品名更正紀錄').rows.slice(1) : []);
const detailRows = (env) => (sheet(env, '品名更正明細') ? sheet(env, '品名更正明細').rows.slice(1) : []);
const specRows = (env) => env.specSheet.rows;
const products = (env) => env.records.rows.slice(1).map((r) => r[COL.product]);
const initOf = (env, m = 'H2') => get(env, { action: 'init', m });

function seedMix(env) {
  return addRecords(env, [
    [W, 'H2', new Date('2026-12-04T01:00:00Z')], ['twg-125g5byi1', 'G1', new Date('2026-12-05T01:00:00Z')],
    ['ＴＷＧ-125G5BYI1', 'H2', new Date('2026-12-06T01:00:00Z')], [R, 'H2'], ['OTHER-1', 'H2'],
  ]);
}

// ---------- E3：改名與合併 ----------
test('E3 合併：只追加錯誤品名「已併入」列；檢查紀錄只改品名欄（大小寫、全形變體也改到）；明細與更正紀錄正確', () => {
  const env = env36();
  const ids = seedMix(env);
  const before = env.records.rows.map((r) => r.slice());
  const specBefore = specRows(env).map((r) => r.slice());
  const r = post(env, cbody(1));
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'merge');
  assert.equal(r.count, 3);
  assert.deepEqual(r.byMachine.map((x) => [x.machine, x.count]), [['G1', 1], ['H2', 2]]);
  assert.equal(r.byMachine[1].from, new Date('2026-12-04T01:00:00Z').toISOString());
  assert.equal(r.byMachine[1].to, new Date('2026-12-06T01:00:00Z').toISOString());
  assert.equal(r.spec.product, R);
  // 規格分頁：只追加一列（已併入、帶原上下限），舊列不動
  const sr = specRows(env);
  assert.equal(sr.length, specBefore.length + 1);
  assert.deepEqual(sr.slice(0, specBefore.length), specBefore);
  const last = sr[sr.length - 1];
  assert.equal(last[1], W);
  assert.equal(last[2], 4.4);
  assert.equal(last[3], 4.9);
  assert.equal(last[4], '測試甲');
  assert.equal(last[5], '已併入');
  // 檢查紀錄：三筆品名改成正確品名；其他欄位一格都不動
  assert.equal(env.records.rows.length, before.length);
  env.records.rows.forEach((row, i) => {
    row.forEach((v, c) => {
      if (c === COL.product && [1, 2, 3].includes(i)) assert.equal(v, R, `row ${i}`);
      else assert.deepEqual(v, before[i][c], `row ${i} col ${c}`);
    });
  });
  // 更正紀錄與明細
  const cr = corrRows(env);
  assert.equal(cr.length, 1);
  assert.equal(cr[0][L.CORR.id], RID(1));
  assert.equal(cr[0][L.CORR.wrong], W);
  assert.equal(cr[0][L.CORR.target], R);
  assert.equal(cr[0][L.CORR.mode], '合併');
  assert.equal(cr[0][L.CORR.count], 3);
  assert.equal(cr[0][L.CORR.status], '完成');
  assert.equal(cr[0][L.CORR.who], '測試甲');
  assert.equal(cr[0][L.CORR.wLower], 4.4);
  assert.equal(cr[0][L.CORR.tUpper], 4.8);
  assert.deepEqual(detailRows(env).map((d) => d[1]).sort(), [ids[0], ids[1], ids[2]].sort());
  assert.ok(detailRows(env).every((d) => d[0] === RID(1)));
  assert.equal(sheet(env, '品名更正明細').isSheetHidden(), true);
});
test('E3 改名：正確品名追加一列（帶錯誤品名的上下限）、錯誤品名追加「已併入」；init 只剩新名', () => {
  const env = env36();
  seedMix(env);
  const specBefore = specRows(env).length;
  const r = post(env, rbody(2));
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rename');
  assert.equal(r.count, 3);
  const sr = specRows(env);
  assert.equal(sr.length, specBefore + 2);
  const [a, b] = sr.slice(-2);
  assert.deepEqual([a[1], a[2], a[3], a[4], a[5]], ['TWG-NEW-1', 4.4, 4.9, '測試甲', '']);
  assert.deepEqual([b[1], b[2], b[3], b[4], b[5]], [W, 4.4, 4.9, '測試甲', '已併入']);
  assert.equal(a[0].getTime(), b[0].getTime()); // 同一個時間
  assert.deepEqual(products(env).filter((p) => p === 'TWG-NEW-1').length, 3);
  assert.equal(r.spec.product, 'TWG-NEW-1');
  assert.equal(r.spec.lower, 4.4);
  assert.equal(r.spec.upper, 4.9);
  const init = initOf(env);
  const names = init.specs.map((s) => s.product);
  assert.ok(names.includes('TWG-NEW-1'));
  assert.ok(!names.includes(W));
  assert.equal(corrRows(env)[0][L.CORR.mode], '改名');
  assert.equal(corrRows(env)[0][L.CORR.tLower], ''); // 改名沒有正確品名的舊規格
});
test('E3 沒有任何檢查紀錄用到錯誤品名：照常完成，筆數 0', () => {
  const env = env36();
  addRecords(env, [[R, 'H2']]);
  const r = post(env, cbody(3));
  assert.equal(r.ok, true);
  assert.equal(r.count, 0);
  assert.equal(corrRows(env)[0][L.CORR.status], '完成');
  assert.deepEqual(detailRows(env), []);
});
test('E3 改寫用 RangeList 分批（每批不超過 REWRITE_BATCH 格），且只動品名欄', () => {
  const env = env36();
  env.ctx.REWRITE_BATCH = 2;
  addRecords(env, [[W], [W], [W], [W], [W]]);
  const r = post(env, cbody(4));
  assert.equal(r.count, 5);
  assert.deepEqual(env.records.rangeListWrites, [2, 2, 1]);
  assert.ok(products(env).every((p) => p === R));
});
test('E3 欄位索引由標題推導：品名欄在別的位置（標題順序不同）時，後端拒寫而不是改錯欄', () => {
  const swapped = NEW_HEADERS.slice();
  [swapped[6], swapped[7]] = [swapped[7], swapped[6]];
  const env = env36({ recordHeaders: swapped });
  env.records.rows.push(['x', T5, 'H2', 'a', 'b', 'c', 150, W]);
  const before = snap(env);
  const r = post(env, cbody(5));
  assert.equal(r.ok, false);
  assert.equal(snap(env), before);
});
test('E3 更正後 specList：舊名不列出；正確品名的變更紀錄併入舊名歷史（標原品名）並有一筆「更正」', () => {
  const env = env36();
  seedMix(env);
  post(env, cbody(6));
  const list = get(env, { action: 'specList' });
  assert.equal(list.ok, true);
  const names = list.specs.map((s) => s.product);
  assert.ok(!names.includes(W));
  const item = list.specs.find((s) => s.product === R);
  const corr = item.history.find((h) => h.status === '更正');
  assert.equal(corr.origin, W);
  assert.equal(corr.mode, '合併');
  assert.equal(corr.count, 3);
  assert.equal(corr.registrant, '測試甲');
  const old = item.history.find((h) => h.origin === W && h.status !== '更正');
  assert.equal(old.lower, 4.4);
  assert.equal(old.upper, 4.9);
  assert.ok(!item.history.some((h) => h.status === '已併入')); // 標記列不重複顯示
  assert.deepEqual(list.incomplete, []);
});
test('E3 改名後 specList：正確品名那一列（追加的）不重複，只有「更正」一筆帶上下限', () => {
  const env = env36();
  post(env, rbody(7));
  const item = get(env, { action: 'specList' }).specs.find((s) => s.product === 'TWG-NEW-1');
  assert.equal(item.history.length, 2); // 「更正」一筆（取代追加的那一列）、舊名 T1 一筆（原 W）；「已併入」標記列不顯示
  assert.deepEqual(item.history.map((h) => h.status), ['更正', '']);
  assert.equal(item.history[1].origin, W);
  assert.equal(item.history[0].lower, 4.4);
  assert.equal(item.history[0].upper, 4.9);
});

// ---------- E4：拒絕 ----------
function rejects(env, body, field, msgPart) {
  const before = snap(env);
  const r = post(env, body);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === field && (!msgPart || e.message.includes(msgPart))), JSON.stringify(r.errors));
  assert.equal(snap(env), before, '拒絕時不得寫入任何分頁');
  return r;
}
test('E4 目標品名格式錯誤、等於自己（大小寫全形不同也算）', () => {
  const env = env36();
  rejects(env, cbody(10, { target: 'bad name!', targetBaseTimestamp: undefined }), 'target');
  rejects(env, cbody(11, { target: '中文品名', targetBaseTimestamp: undefined }), 'target');
  rejects(env, cbody(12, { target: 'twg-125g5byi1' }), 'target', '相同');
  rejects(env, cbody(13, { target: 'ＴＷＧ－１２５Ｇ５ＢＹＩ１' }), 'target', '相同');
  rejects(env, cbody(14, { target: '' }), 'target');
  rejects(env, cbody(15, { target: 'A'.repeat(41), targetBaseTimestamp: undefined }), 'target');
});
test('E4 錯誤品名不存在、目標已併入、錯誤品名已併入、合併到停用品名', () => {
  const env = env36();
  rejects(env, cbody(20, { product: 'NO-SUCH' }), 'product', '不存在');
  rejects(env, cbody(21, { target: 'OFF-1', targetBaseTimestamp: T1.toISOString() }), 'target', '停用');
  assert.equal(post(env, cbody(22)).ok, true);
  rejects(env, cbody(23, { product: 'OTHER-1', target: W, baseTimestamp: T1.toISOString(), targetBaseTimestamp: T1.toISOString() }), 'target', '已併入');
  rejects(env, cbody(24), 'product', '已更正為');
  // 只有狀態「已併入」、沒有更正紀錄（資料不全）：同樣不能當錯誤品名或目標
  const env2 = env36({ specRows: [...SPEC_ROWS(), [T2, 'GHOST-1', 1, 2, '測試甲', '已併入']] });
  rejects(env2, cbody(25, { product: 'GHOST-1' }), 'product', '已併入');
  rejects(env2, cbody(26, { target: 'GHOST-1', targetBaseTimestamp: T2.toISOString() }), 'target', '已併入');
});
test('E4 樂觀鎖兩端：錯誤品名基準過期、正確品名基準過期、合併卻沒帶正確品名基準', () => {
  const env = env36();
  rejects(env, cbody(30, { baseTimestamp: new Date('2026-12-01T01:00:01Z').toISOString() }), 'stale');
  rejects(env, cbody(31, { targetBaseTimestamp: new Date('2026-12-02T01:00:00.001Z').toISOString() }), 'stale');
  rejects(env, cbody(32, { targetBaseTimestamp: undefined }), 'stale'); // 以為是改名，其實正確品名剛被別人建立
  rejects(env, cbody(33, { baseTimestamp: undefined }), 'baseTimestamp');
  rejects(env, cbody(34, { baseTimestamp: '2026-12-01T01:00:00' }), 'baseTimestamp'); // 沒有時區
});
test('E4 人員停用、不在名單、沒有更正權；有更正權的人通過', () => {
  const env = env36();
  rejects(env, cbody(40, { registrant: '測試乙' }), 'registrant');
  rejects(env, cbody(41, { registrant: '路人' }), 'registrant');
  rejects(env, cbody(42, { registrant: undefined }), 'registrant');
  // 「可更正」欄有任何填值 → 只有填 Y 的人可以更正
  env.people.rows[1][2] = '';
  env.people.rows[3][2] = 'Y';
  const r = rejects(env, cbody(43, { registrant: '測試甲' }), 'registrant', '權限');
  assert.ok(r.error.includes('權限'));
  assert.equal(post(env, cbody(44, { registrant: '測試丙' })).ok, true);
});
test('E4 整欄空白的「可更正」＝所有啟用人員可更正（第 3 欄沒有也一樣）', () => {
  const env = env36();
  assert.equal(L.correctorSet(env.people.rows.slice(1)), null);
  assert.equal(post(env, cbody(45, { registrant: '測試丙' })).ok, true);
});
test('E4 沒勾確認（缺少、false、字串 "true"、1）不寫入', () => {
  const env = env36();
  for (const [i, v] of [undefined, false, 'true', 1, null].entries()) rejects(env, cbody(50 + i, { confirmChecked: v }), 'confirmChecked');
});
test('E4 requestId 格式錯誤；非物件的 target', () => {
  const env = env36();
  rejects(env, cbody(60, { requestId: 'abc' }), 'requestId');
  rejects(env, cbody(61, { target: 123, targetBaseTimestamp: undefined }), 'target');
});
test('E4 「檢查紀錄」標題不是新版：拒寫，沒有任何分頁被改（連更正紀錄也不建立）', () => {
  const env = env36({ recordHeaders: ['紀錄ID', '時間'] });
  const before = snap(env);
  const r = post(env, cbody(62));
  assert.equal(r.ok, false);
  assert.equal(snap(env), before);
});
test('E4 驗證失敗不留下「進行中」的更正紀錄', () => {
  const env = env36();
  post(env, cbody(63, { confirmChecked: false }));
  assert.deepEqual(corrRows(env), []);
});

// ---------- E5：冪等與續跑 ----------
function throwOnce(obj, method, pred = () => true) {
  const orig = obj[method].bind(obj);
  let fired = false;
  obj[method] = (...a) => {
    if (!fired && pred(...a)) { fired = true; throw new Error('模擬中斷'); }
    return orig(...a);
  };
  return () => { obj[method] = orig; return fired; };
}
// 一次成功的結果（正規化掉時間），供續跑後比對
function outcome(env) {
  return JSON.stringify({
    products: products(env),
    spec: specRows(env).slice(1).map((r) => r.slice(1)),
    corr: corrRows(env).map((r) => r.filter((_, i) => i !== L.CORR.time && i !== L.CORR.tTs)),
    detail: detailRows(env).map((r) => r[1]).sort(),
  });
}
function oneShot(n, mk = cbody) {
  const env = env36();
  env.ctx.REWRITE_BATCH = 2;
  seedMix(env);
  addRecords(env, [[W, 'H2'], [W, 'G1']]);
  const ok = post(env, mk(n));
  assert.equal(ok.ok, true);
  return env;
}
function interrupted(n, patch, mk = cbody) {
  const env = env36();
  env.ctx.REWRITE_BATCH = 2;
  seedMix(env);
  addRecords(env, [[W, 'H2'], [W, 'G1']]);
  const restore = patch(env);
  const r1 = post(env, mk(n));
  assert.equal(r1.ok, false);
  assert.ok(restore(), '中斷點必須真的被觸發');
  return env;
}
const strip = (s) => s; // 預留

test('E5 完成後重送同一個更正ID → duplicate:true、不重複寫入任何分頁', () => {
  const env = env36();
  seedMix(env);
  const first = post(env, cbody(70));
  const before = snap(env);
  const again = post(env, cbody(70));
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.count, first.count);
  assert.equal(again.mode, 'merge');
  assert.equal(snap(env), before);
  // 大小寫不同的 requestId 也視為同一個
  assert.equal(post(env, cbody(70, { requestId: RID(70).toUpperCase() })).duplicate, true);
});
test('E5 同一個更正ID 卻是不同的品名 → 拒絕（不當成重送）', () => {
  const env = env36();
  post(env, cbody(71, { product: W, target: 'TWG-NEW-1', targetBaseTimestamp: undefined }));
  const r = post(env, cbody(71, { product: 'OTHER-1', target: R, baseTimestamp: T1.toISOString() }));
  assert.equal(r.ok, true); // 已完成：重送一律回 duplicate，不再驗證
  assert.equal(r.duplicate, true);
  // 進行中時，不同品名的重送被拒
  const env2 = env36();
  seedMix(env2);
  const restore = throwOnce(env2.records, 'getRangeList');
  post(env2, cbody(72));
  restore();
  const r2 = post(env2, cbody(72, { product: 'OTHER-1', target: R, baseTimestamp: T1.toISOString() }));
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.field === 'requestId'));
});
test('E5 中斷點 A：寫完更正紀錄（進行中）、規格列還沒追加 → 重送後與一次成功相同', () => {
  const env = interrupted(80, (e) => throwOnce(e.specSheet, 'getRange', (r) => r > 4));
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  assert.equal(specRows(env).length, 5); // 沒有追加任何規格列
  assert.equal(post(env, cbody(80)).ok, true);
  const ref = oneShot(80);
  assert.equal(outcome(env), outcome(ref));
});
test('E5 中斷點 B：規格列已追加、紀錄還沒改寫 → 重送後與一次成功相同（規格列不重複、明細已先記好）', () => {
  const env = interrupted(81, (e) => throwOnce(e.records, 'getRangeList'));
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  assert.equal(specRows(env).length, 6);
  assert.equal(detailRows(env).length, 5); // 明細在改寫之前就記好了
  assert.ok(products(env).includes(W));
  assert.equal(post(env, cbody(81)).ok, true);
  assert.equal(specRows(env).length, 6);
  assert.equal(outcome(env), outcome(oneShot(81)));
});
test('E5 中斷點 C：改寫到一半（分批中斷）→ 重送後全部改完，筆數與明細是全部（不是只算剩下的）', () => {
  let n = 0;
  const env = interrupted(82, (e) => throwOnce(e.records, 'getRangeList', () => ++n === 2));
  const mid = products(env);
  assert.ok(mid.includes(W) && mid.includes(R), '應該是改了一部分');
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  const r = post(env, cbody(82));
  assert.equal(r.ok, true);
  assert.equal(r.count, 5);
  assert.equal(r.byMachine.reduce((s, g) => s + g.count, 0), 5);
  assert.equal(outcome(env), outcome(oneShot(82)));
  assert.equal(corrRows(env)[0][L.CORR.count], 5);
});
test('E5 中斷點 D：紀錄都改完、更正紀錄還沒改「完成」→ 重送後完成', () => {
  const env = interrupted(83, (e) => (e.ctx.setupSheets(), throwOnce(sheet(e, '品名更正紀錄'), 'getRange', (r, c) => c === L.CORR.count + 1)));
  assert.ok(products(env).every((p) => p !== W));
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  assert.equal(post(env, cbody(83)).ok, true);
  assert.equal(outcome(env), outcome(oneShot(83)));
});
test('E5 改名也一樣：中斷點 B 重送後與一次成功相同（正確品名那一列不重複）', () => {
  const mk = (n) => rbody(n);
  const env = interrupted(84, (e) => throwOnce(e.records, 'getRangeList'), mk);
  assert.equal(specRows(env).length, 7);
  assert.equal(post(env, mk(84)).ok, true);
  assert.equal(specRows(env).length, 7);
  assert.equal(outcome(env), outcome(oneShot(84, mk)));
});
test('E5 進行中時換了 requestId（前端重新整理）：resume:true 依品名組合接著做完', () => {
  const env = interrupted(85, (e) => throwOnce(e.records, 'getRangeList'));
  const list = get(env, { action: 'specList' });
  assert.deepEqual(list.incomplete, [{ id: RID(85), product: W, target: R, mode: '合併' }]);
  const r = post(env, { action: 'specAction', op: 'correct', resume: true, requestId: RID(86), product: W, target: R, registrant: '測試甲' });
  assert.equal(r.ok, true);
  assert.equal(r.count, 5);
  assert.equal(corrRows(env).length, 1); // 沒有新增更正紀錄
  assert.deepEqual(get(env, { action: 'specList' }).incomplete, []);
  // 沒有進行中的更正、人員無效 → 拒絕
  assert.equal(post(env, { action: 'specAction', op: 'correct', resume: true, requestId: RID(87), product: W, target: R, registrant: '測試甲' }).ok, false);
  const env2 = interrupted(88, (e) => throwOnce(e.records, 'getRangeList'));
  assert.equal(post(env2, { action: 'specAction', op: 'correct', resume: true, requestId: RID(89), product: W, target: R, registrant: '測試乙' }).ok, false);
});
test('E5 進行中的更正已經讓別名生效：此時再對同一個錯誤品名發新的更正會被拒', () => {
  const env = interrupted(90, (e) => throwOnce(e.records, 'getRangeList'));
  const r = post(env, cbody(91));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'product' && e.message.includes('已更正為')));
});
test('E5 寫入後核對：紀錄列被排序（位移）→ 中止、保持進行中，不標完成', () => {
  const env = env36();
  seedMix(env);
  const orig = env.records.getRangeList.bind(env.records);
  env.records.getRangeList = (a1s) => {
    const rl = orig(a1s);
    return {
      setNumberFormat: rl.setNumberFormat,
      setValue(v) { // 寫入前有人把資料列整個反轉（模擬手動排序）
        const body = env.records.rows.slice(1).reverse();
        env.records.rows.splice(1, body.length, ...body);
        rl.setValue(v);
      },
    };
  };
  const r = post(env, cbody(92));
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('核對'));
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  assert.equal(corrRows(env)[0][L.CORR.count], '');
});
test('E5 每批寫入前核對：第 1 批寫完後列順序被改動 → 第 2 批沒有寫入、已寫的列都在明細、保持進行中、resume 可完成', () => {
  const env = env36();
  env.ctx.REWRITE_BATCH = 2;
  seedMix(env);
  addRecords(env, [[W, 'H2'], [W, 'G1']]); // 共 5 筆錯名：批次 2+2+1
  const orig = env.records.getRangeList.bind(env.records);
  let calls = 0, writes = 0, shuffled = false;
  env.records.getRangeList = (a1s) => {
    calls++;
    const rl = orig(a1s);
    return {
      setNumberFormat: rl.setNumberFormat,
      setValue(v) {
        writes++;
        rl.setValue(v);
        if (calls === 1 && !shuffled) { // 第 1 批寫完後有人手動排序（反轉）
          shuffled = true;
          const body = env.records.rows.slice(1).reverse();
          env.records.rows.splice(1, body.length, ...body);
        }
      },
    };
  };
  const r = post(env, cbody(95));
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('列順序'));
  assert.equal(writes, 1, '第 2 批不得寫入');
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  assert.equal(detailRows(env).length, 5, '明細要有全部 5 筆（含第 1 批已寫的）');
  const rewritten = env.records.rows.slice(1).filter((x) => x[COL.product] === R && detailRows(env).some((d) => d[1] === x[COL.recordId]));
  assert.ok(rewritten.length >= 2);
  // 還原：恢復排序後 resume 可完成
  env.records.getRangeList = orig;
  const r2 = post(env, { action: 'specAction', op: 'correct', resume: true, requestId: RID(96), product: W, target: R, registrant: '測試甲' });
  assert.equal(r2.ok, true);
  assert.equal(r2.count, 5);
  assert.ok(products(env).every((p) => p !== W));
  assert.equal(corrRows(env)[0][L.CORR.status], '完成');
});
test('E5 鎖：更正在鎖內執行；鎖逾時回系統忙碌且不寫入', () => {
  const env = env36({ lockFails: true });
  const before = snap(env);
  const r = post(env, cbody(93));
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('忙碌'));
  assert.equal(snap(env), before);
});

// ---------- 預覽 ----------
test('correctPreview：不寫入；回方式、兩邊規格、筆數與依機台分佈、規格是否不同', () => {
  const env = env36();
  seedMix(env);
  const before = snap(env);
  const writes = env.active.sheets.map((s) => s.writes);
  const m = get(env, { action: 'correctPreview', product: W, target: R });
  assert.equal(m.ok, true);
  assert.equal(m.mode, 'merge');
  assert.equal(m.count, 3);
  assert.deepEqual(m.byMachine.map((x) => [x.machine, x.count]), [['G1', 1], ['H2', 2]]);
  assert.equal(m.wrong.lower, 4.4);
  assert.equal(m.wrong.upper, 4.9);
  assert.equal(m.targetSpec.upper, 4.8);
  assert.equal(m.specDiffers, true);
  assert.equal(m.wrong.timestamp, T1.toISOString());
  assert.equal(m.targetSpec.timestamp, T2.toISOString());
  const n = get(env, { action: 'correctPreview', product: W, target: 'twg-new-1' });
  assert.equal(n.mode, 'rename');
  assert.equal(n.target, 'TWG-NEW-1');
  assert.equal(n.targetSpec, null);
  assert.equal(n.specDiffers, false);
  assert.equal(snap(env), before);
  assert.deepEqual(env.active.sheets.map((s) => s.writes), writes);
  for (const q of [{ product: W, target: W }, { product: W, target: 'OFF-1' }, { product: 'NO-SUCH', target: R }, { product: W, target: 'bad name' }, { product: W }]) {
    assert.equal(get(env, { action: 'correctPreview', ...q }).ok, false, JSON.stringify(q));
  }
});

// ---------- E6：既有動作 ----------
function merged(env, n = 100) {
  const r = post(env, cbody(n));
  assert.equal(r.ok, true);
}
test('E6 addSpec：名稱已更正 → 拒絕「此品名已更正為」並回 correctedTo；不寫入', () => {
  const env = env36();
  merged(env);
  const before = snap(env);
  const r = post(env, { action: 'addSpec', requestId: RID(101), product: 'twg-125g5byi1', lower: '4.4', upper: '4.9', registrant: '測試甲', confirmUpdate: true });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'product' && e.message.includes('已更正為 ' + R)));
  assert.equal(r.correctedTo, R);
  assert.equal(snap(env), before);
});
test('E6 specAction update／disable／enable 對已併入名稱一律拒絕', () => {
  const env = env36();
  merged(env);
  const before = snap(env);
  const mergedTs = specRows(env)[specRows(env).length - 1][0].toISOString();
  for (const [i, op] of ['update', 'disable', 'enable'].entries()) {
    for (const ts of [T1.toISOString(), mergedTs]) {
      const r = post(env, { action: 'specAction', op, requestId: RID(110 + i), product: W, registrant: '測試甲', baseTimestamp: ts, lower: '4.5', upper: '4.9' });
      assert.equal(r.ok, false, op);
      assert.ok(r.errors.some((e) => e.field === 'product' && e.message.includes('已更正為')), op + JSON.stringify(r.errors));
      assert.ok(!r.errors.some((e) => e.field === 'stale'));
    }
  }
  assert.equal(snap(env), before);
});
test('E6 沒有更正紀錄、只有狀態「已併入」的列：init 不列、addSpec／update 拒絕、submit 拒絕', () => {
  const env = env36({ specRows: [...SPEC_ROWS(), [T2, 'GHOST-1', 1, 2, '測試甲', '已併入']] });
  assert.ok(!initOf(env).specs.some((s) => s.product === 'GHOST-1'));
  assert.ok(!get(env, { action: 'specList' }).specs.some((s) => s.product === 'GHOST-1'));
  assert.equal(post(env, { action: 'addSpec', requestId: RID(120), product: 'GHOST-1', lower: '1', upper: '2', registrant: '測試甲', confirmUpdate: true }).ok, false);
  assert.equal(post(env, { action: 'specAction', op: 'update', requestId: RID(121), product: 'GHOST-1', registrant: '測試甲', baseTimestamp: T2.toISOString(), lower: '1.1', upper: '2' }).ok, false);
  const s = post(env, goodInput({ product: 'GHOST-1' }));
  assert.equal(s.ok, false);
  assert.equal(env.records.rows.length, 1);
});
test('E6 舊表單在更正後寫入同名列（狀態空白）：仍視為已併入，不出現在清單，specList 對正確品名警示', () => {
  const env = env36();
  merged(env);
  specRows(env).push([new Date('2030-01-01T01:00:00Z'), W, 3, 5, '']); // 一定晚於更正當下（測試執行時的現在時間）
  const init = initOf(env);
  assert.ok(!init.specs.some((s) => s.product === W));
  assert.deepEqual(init.productAliases, { [W]: R });
  const list = get(env, { action: 'specList' });
  assert.ok(!list.specs.some((s) => s.product === W));
  const item = list.specs.find((s) => s.product === R);
  assert.equal(item.alerts.length, 1);
  assert.ok(item.alerts[0].includes(W));
  // 新增與修改仍被擋；即時送出仍被擋
  assert.equal(post(env, { action: 'addSpec', requestId: RID(130), product: W, lower: '3', upper: '5', registrant: '測試甲', confirmUpdate: true }).ok, false);
  assert.equal(post(env, goodInput({ product: W })).ok, false);
});
test('E6 init：productAliases、recentProducts 的舊名換成正確品名（去重）、停用與已併入的不出現', () => {
  const env = env36();
  // 手動寫一筆「完成」的更正紀錄，檢查紀錄仍留舊名（模擬剛好還沒改寫）
  addRecords(env, [[W, 'H2', new Date('2026-12-07T01:00:00Z')], [R, 'H2', new Date('2026-12-06T01:00:00Z')], ['OFF-1', 'H2', new Date('2026-12-05T01:00:00Z')], ['OTHER-1', 'H2', new Date('2026-12-04T01:00:00Z')]]);
  merged(env);
  env.records.rows.push(recRow(W, 'H2', new Date('2026-12-08T01:00:00Z'))); // 更正後又出現舊名（例如更正期間的紀錄）
  const init = initOf(env);
  assert.deepEqual(init.recentProducts.map((p) => p.product), [R]); // 舊名換成正確品名並去重；OFF-1 停用不出現
  assert.deepEqual(init.productAliases, { [W]: R });
  assert.ok(!init.specs.some((s) => s.product === 'OFF-1'));
});
test('E6 3.5 期以前的行為不變：沒有更正紀錄分頁時 init／specList／submit 照常', () => {
  const env = env36();
  assert.equal(sheet(env, '品名更正紀錄'), null);
  assert.deepEqual(initOf(env).productAliases, {});
  assert.deepEqual(get(env, { action: 'specList' }).incomplete, []);
  assert.equal(post(env, goodInput({ product: R })).ok, true);
});

// ---------- E7：submit ----------
test('E7 即時送出用舊名：拒絕（field:product）並回 correctedTo；不寫入', () => {
  const env = env36();
  merged(env);
  const n = env.records.rows.length;
  const r = post(env, goodInput({ product: 'twg-125g5byi1' }));
  assert.equal(r.ok, false);
  assert.equal(r.correctedTo, R);
  assert.equal(r.errors[0].field, 'product');
  assert.equal(r.errors[0].correctedTo, R);
  assert.equal(env.records.rows.length, n);
});
test('E7 fromQueue:true 用舊名：換成正確品名照收，規格快照是錯誤品名當時的上下限與時間戳記', () => {
  const env = env36();
  merged(env);
  const r = post(env, goodInput({ product: W, fromQueue: true }));
  assert.equal(r.ok, true);
  const row = env.records.rows[env.records.rows.length - 1];
  assert.equal(row[COL.product], R);
  assert.equal(row[13], 4.4);
  assert.equal(row[14], 4.9); // 正確品名現行是 4.8；快照要用錯誤品名當時的 4.9
  assert.equal(row[15].getTime(), T1.getTime()); // 規格時間戳記也是錯誤品名當時的
});
test('E7 fromQueue 只認布林 true（字串、1 都不放寬）', () => {
  const env = env36();
  merged(env);
  for (const v of ['true', 1, '1', {}, [], false]) {
    const r = post(env, goodInput({ product: W, fromQueue: v, recordId: uid('55555555') }));
    assert.equal(r.ok, false, JSON.stringify(v));
  }
});
test('E7 鏈：A→B→C，舊名 A 的佇列補送換成 C、快照用 A 當時的上下限', () => {
  const env = env36();
  assert.equal(post(env, cbody(140, { target: 'TWG-MID-1', targetBaseTimestamp: undefined })).ok, true);
  const mid = get(env, { action: 'specList' }).specs.find((s) => s.product === 'TWG-MID-1');
  assert.equal(post(env, cbody(141, { product: 'TWG-MID-1', target: R, baseTimestamp: mid.timestamp, targetBaseTimestamp: T2.toISOString() })).ok, true);
  assert.deepEqual(initOf(env).productAliases, { [W]: R, 'TWG-MID-1': R });
  const r = post(env, goodInput({ product: W, fromQueue: true }));
  assert.equal(r.ok, true);
  const row = env.records.rows[env.records.rows.length - 1];
  assert.equal(row[COL.product], R);
  assert.equal(row[14], 4.9);
  const live = post(env, goodInput({ product: W, recordId: uid('66666666') }));
  assert.equal(live.correctedTo, R);
});
test('E7 正確品名之後被停用：舊名的佇列補送仍照收（和停用品名一致）；即時送出仍回 correctedTo', () => {
  const env = env36();
  merged(env);
  const ts = get(env, { action: 'specList' }).specs.find((s) => s.product === R).timestamp;
  assert.equal(post(env, { action: 'specAction', op: 'disable', requestId: RID(150), product: R, registrant: '測試甲', baseTimestamp: ts }).ok, true);
  assert.equal(post(env, goodInput({ product: W, fromQueue: true })).ok, true);
  assert.equal(post(env, goodInput({ product: W, recordId: uid('77777777') })).correctedTo, R);
});
test('E7 一般送出不受影響：用正確品名照常寫入；其他品名不受別名影響', () => {
  const env = env36();
  merged(env);
  assert.equal(post(env, goodInput({ product: R })).ok, true);
  assert.equal(post(env, goodInput({ product: 'other-1', recordId: uid('88888888') })).ok, true);
});
test('E7 「系統忙碌」（waitLock 逾時）：回 ok:false 且沒有 errors（前端因此轉進待送佇列），不寫入', () => {
  const env = env36({ lockFails: true });
  const r = post(env, goodInput({ product: R }));
  assert.equal(r.ok, false);
  assert.equal(r.errors, undefined);
  assert.ok(r.error.includes('忙碌'));
  assert.equal(env.records.rows.length, 1);
});

// ---------- 復原 ----------
test('revertCorrection：依明細改回錯誤品名；錯誤品名追加空白狀態列；標已復原；更正後經別名寫入的新紀錄不還原；可重複執行', () => {
  const env = env36();
  seedMix(env);
  merged(env, 160);
  post(env, goodInput({ product: W, fromQueue: true })); // 更正後換名寫入的新紀錄
  const out = env.ctx.revertCorrection(RID(160));
  assert.equal(out.ok, true);
  assert.equal(out.restored, 3);
  const ps = products(env);
  assert.equal(ps.filter((p) => p === W).length, 3);
  assert.equal(ps.filter((p) => p === R).length, 2); // 原本的 1 筆＋之後新寫的 1 筆
  const last = specRows(env)[specRows(env).length - 1];
  assert.deepEqual([last[1], last[2], last[3], last[5]], [W, 4.4, 4.9, '']);
  assert.equal(corrRows(env)[0][L.CORR.status], '已復原');
  const init = initOf(env);
  assert.ok(init.specs.some((s) => s.product === W)); // 錯誤品名恢復使用中
  assert.deepEqual(init.productAliases, {});
  assert.equal(post(env, goodInput({ product: W, recordId: uid('99999999') })).ok, true);
  assert.equal(JSON.stringify(env.ctx.revertCorrection(RID(160))), JSON.stringify({ ok: true, already: true, restored: 0 }));
  assert.throws(() => env.ctx.revertCorrection(RID(999)));
  assert.equal(env.log.lockReleased, env.log.lockAcquired);
});
test('revertCorrection 之後可以重新更正（同一個錯誤品名第二次更正以較後的紀錄為準）', () => {
  const env = env36();
  seedMix(env);
  merged(env, 170);
  env.ctx.revertCorrection(RID(170));
  const w = get(env, { action: 'specList' }).specs.find((s) => s.product === W);
  const r = post(env, cbody(171, { baseTimestamp: w.timestamp }));
  assert.equal(r.ok, true);
  assert.equal(r.count, 3);
  assert.deepEqual(initOf(env).productAliases, { [W]: R });
});
test('revertCorrection 只還原仍是目標品名的紀錄（之後又被別的更正改走的略過並回報 skipped）', () => {
  const env = env36();
  seedMix(env);
  merged(env, 180);
  const rows = env.records.rows;
  rows[1][COL.product] = 'MANUAL-EDIT';
  const out = env.ctx.revertCorrection(RID(180));
  assert.equal(out.restored, 2);
  assert.equal(out.skipped, 1);
  assert.equal(rows[1][COL.product], 'MANUAL-EDIT');
});

// ---------- L2 第一輪補強 ----------
test('L2 M02 planRewrite 整格比對：W+"2"、"X"+W、W 去尾字元的紀錄不被改', () => {
  const env = env36();
  const ids = addRecords(env, [[W + '2'], ['X' + W], [W.slice(0, -1)], [W], [W + ' '], [' ' + W]]);
  const r = post(env, cbody(300));
  assert.equal(r.ok, true);
  const ps = products(env);
  assert.deepEqual(ps.slice(0, 3), [W + '2', 'X' + W, W.slice(0, -1)]);
  assert.equal(ps[3], R);
  assert.ok(detailRows(env).every((d) => d[1] === ids[3] || d[1] === ids[4] || d[1] === ids[5]));
  assert.equal(L.planRewrite([[], ...[0].map(() => [])], W, null).length, 0);
  const rows = [W + '2', 'X' + W, W.slice(0, -1), W].map((p) => { const x = []; x[COL.product] = p; x[COL.recordId] = 'id-' + p.length; return x; });
  assert.deepEqual(L.planRewrite(rows, W, null).map((p) => p.row), [5]);
});
test('L2 M14 明細依更正ID 過濾：兩次合併到同一目標，revert 第一次不動第二次的紀錄；續跑同理', () => {
  const env = env36({ specRows: [HEAD, [T1, W, 4.4, 4.9, '測試甲'], [T2, R, 4.4, 4.8, '測試丙'], [T1, 'WRONG-B', 4.4, 4.8, '測試甲']] });
  addRecords(env, [[W, 'H2'], [W, 'G1'], ['WRONG-B', 'H2'], ['WRONG-B', 'H2'], ['WRONG-B', 'G1']]);
  assert.equal(post(env, cbody(310)).ok, true);
  const sb = get(env, { action: 'specList' }).specs.find((s) => s.product === 'WRONG-B');
  assert.equal(post(env, cbody(311, { product: 'WRONG-B', baseTimestamp: sb.timestamp, targetBaseTimestamp: get(env, { action: 'specList' }).specs.find((s) => s.product === R).timestamp })).ok, true);
  assert.equal(detailRows(env).length, 5);
  const out = env.ctx.revertCorrection(RID(310));
  assert.equal(out.restored, 2);
  const ps = products(env);
  assert.equal(ps.filter((p) => p === W).length, 2);
  assert.equal(ps.filter((p) => p === 'WRONG-B').length, 0); // 第二次的紀錄仍是 R
  assert.equal(ps.filter((p) => p === R).length, 3);
  // 續跑：detailIds_ 只認自己的更正ID，另一次的明細不計入筆數
  const env2 = env36({ specRows: [HEAD, [T1, W, 4.4, 4.9, '測試甲'], [T2, R, 4.4, 4.8, '測試丙'], [T1, 'WRONG-B', 4.4, 4.8, '測試甲']] });
  env2.ctx.REWRITE_BATCH = 1;
  addRecords(env2, [['WRONG-B', 'H2'], ['WRONG-B', 'G1'], [W, 'H2'], [W, 'G1'], [W, 'H2']]);
  const restore = throwOnce(env2.records, 'getRangeList');
  post(env2, cbody(312, { product: 'WRONG-B', baseTimestamp: T1.toISOString() }));
  restore();
  assert.equal(post(env2, cbody(312, { product: 'WRONG-B', baseTimestamp: T1.toISOString() })).count, 2);
  assert.equal(post(env2, cbody(313)).count, 3);
  assert.equal(detailRows(env2).filter((d) => d[0] === RID(312)).length, 2);
});
test('L2 M20 樂觀鎖兩端都要擋「比現行舊」的基準', () => {
  const env = env36();
  rejects(env, cbody(320, { baseTimestamp: new Date('2026-12-01T00:59:59Z').toISOString() }), 'stale');
  rejects(env, cbody(321, { targetBaseTimestamp: new Date('2026-12-02T00:59:59Z').toISOString() }), 'stale');
  rejects(env, cbody(322, { targetBaseTimestamp: new Date('2026-12-01T01:00:00Z').toISOString() }), 'stale');
});
test('L2 M10 revert 後重新更正（時間已前進）：追加第二列「已併入」，init 認得別名', () => {
  const env = env36();
  seedMix(env);
  let now = new Date('2026-12-09T01:00:00Z').getTime();
  const RealDate = Date;
  env.ctx.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(now); else super(...a); } static now() { return now; } };
  merged(env, 330);
  const mergedRows = () => specRows(env).filter((r) => r[5] === '已併入' && r[1] === W);
  assert.equal(mergedRows().length, 1);
  now += 60000;
  env.ctx.revertCorrection(RID(330));
  now += 60000;
  const w = get(env, { action: 'specList' }).specs.find((s) => s.product === W);
  assert.equal(post(env, cbody(331, { baseTimestamp: w.timestamp })).ok, true);
  assert.equal(mergedRows().length, 2, '第二次更正要再追加一列「已併入」');
  assert.deepEqual(initOf(env).productAliases, { [W]: R });
  assert.ok(!initOf(env).specs.some((s) => s.product === W));
});
test('L2 M29 進行中時同 requestId、同品名但不同目標的重送被擋，不寫入', () => {
  const env = interrupted(340, (e) => throwOnce(e.records, 'getRangeList'));
  const before = snap(env);
  const r = post(env, cbody(340, { target: 'TWG-OTHER-9', targetBaseTimestamp: undefined }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'requestId'));
  assert.equal(snap(env), before);
});
test('L2 M03 REWRITE_BATCH 鎖定規格值 500', () => {
  assert.equal(env36().ctx.REWRITE_BATCH, 500);
});
test('L2 M09 verifyRewrite：紀錄ID 不符、品名不符、列不存在都回報；全對才 ok', () => {
  const row = (id, p) => { const x = []; x[COL.recordId] = id; x[COL.product] = p; return x; };
  const plan = [{ row: 2, id: 'a' }, { row: 3, id: 'b' }];
  assert.deepEqual(L.verifyRewrite([row('a', R), row('b', 'ＴＷＧ-125G5BY11')], plan, R), { ok: true, bad: [] });
  assert.deepEqual(L.verifyRewrite([row('a', R), row('b', W)], plan, R), { ok: false, bad: [3] }); // 品名沒改到
  assert.deepEqual(L.verifyRewrite([row('a', R), row('c', R)], plan, R), { ok: false, bad: [3] }); // 位移
  assert.deepEqual(L.verifyRewrite([row('a', R)], plan, R), { ok: false, bad: [3] });
  assert.deepEqual(L.verifyRowIds([row('a', W), row('x', W)], plan), { ok: false, bad: [3] });
  assert.deepEqual(L.verifyRowIds([row('a', W), row('b', 'zzz')], plan), { ok: true, bad: [] }); // 寫前只看紀錄ID
});

// ---------- L2 第一輪：主 session 設計決定 1–3 ----------
test('L2 決定1 revert 順序：A→B 後 B→C，直接復原 A→B 被拒並指出更正ID；先復原 B→C 後可復原；skipped 列出紀錄ID', () => {
  const env = env36({ specRows: [HEAD, [T1, W, 4.4, 4.9, '測試甲'], [T2, R, 4.4, 4.8, '測試丙']] });
  const ids = addRecords(env, [[W, 'H2'], [W, 'G1']]);
  assert.equal(post(env, cbody(350)).ok, true);
  const rr = get(env, { action: 'specList' }).specs.find((s) => s.product === R);
  assert.equal(post(env, { ...rbody(351), product: R, target: 'TWG-NEW-C', baseTimestamp: rr.timestamp }).ok, true);
  const before = snap(env);
  assert.throws(() => env.ctx.revertCorrection(RID(350)), (e) => e.message.includes('請先復原') && e.message.includes(RID(351)));
  assert.equal(snap(env), before);
  env.ctx.revertCorrection(RID(351));
  // 手動改掉一筆，復原 A→B 時應略過並列出紀錄ID
  env.records.rows[1][COL.product] = 'MANUAL';
  const out = env.ctx.revertCorrection(RID(350));
  assert.equal(out.restored, 1);
  assert.equal(out.skipped, 1);
  assert.deepEqual([...out.skippedIds], [ids[0].toLowerCase()]);
  assert.equal(corrRows(env).find((r) => r[L.CORR.id] === RID(350))[L.CORR.status], '已復原');
});
test('L2 決定2 已停用品名改名：新品名的規格列也是停用（上下限沿用），不出現在 init；合併時目標狀態不變', () => {
  const rows = [HEAD, [T1, 'OFF-OLD', 2, 3, '測試甲'], [T2, 'OFF-OLD', 2, 3, '測試甲', '停用'], [T1, R, 4.4, 4.8, '測試丙']];
  const env = env36({ specRows: rows });
  addRecords(env, [['OFF-OLD', 'H2']]);
  const it = get(env, { action: 'specList' }).specs.find((s) => s.product === 'OFF-OLD');
  assert.equal(it.disabled, true);
  const r = post(env, cbody(360, { product: 'OFF-OLD', target: 'OFF-NEW', baseTimestamp: it.timestamp, targetBaseTimestamp: undefined }));
  assert.equal(r.ok, true);
  const added = specRows(env).slice(rows.length);
  assert.deepEqual(added.map((x) => [x[1], x[2], x[3], x[5]]), [['OFF-NEW', 2, 3, '停用'], ['OFF-OLD', 2, 3, '已併入']]);
  const init = initOf(env);
  assert.ok(!init.specs.some((s) => s.product === 'OFF-NEW' || s.product === 'OFF-OLD'));
  const cat = get(env, { action: 'specList' }).specs.find((s) => s.product === 'OFF-NEW');
  assert.equal(cat.disabled, true);
  assert.equal(products(env)[0], 'OFF-NEW');
  // 使用中的品名改名仍是使用中
  const env2 = env36();
  assert.equal(post(env2, rbody(361)).ok, true);
  assert.ok(initOf(env2).specs.some((s) => s.product === 'TWG-NEW-1'));
  // 合併到既有（使用中）目標：目標狀態不變
  const env3 = env36({ specRows: rows });
  const it3 = get(env3, { action: 'specList' }).specs.find((s) => s.product === 'OFF-OLD');
  const tg = get(env3, { action: 'specList' }).specs.find((s) => s.product === R);
  assert.equal(post(env3, cbody(362, { product: 'OFF-OLD', baseTimestamp: it3.timestamp, targetBaseTimestamp: tg.timestamp })).ok, true);
  assert.ok(initOf(env3).specs.some((s) => s.product === R));
});
test('L2 決定3 進行中窗口：fromQueue 舊名、目標還沒有規格列 → ok:false 且沒有 errors（可重試），不寫入；規格列補上後收下', () => {
  const env = interrupted(370, (e) => throwOnce(e.specSheet, 'getRange', (r) => r > 4), (n) => rbody(n));
  assert.equal(corrRows(env)[0][L.CORR.status], '進行中');
  const n = env.records.rows.length;
  const r = post(env, goodInput({ product: W, fromQueue: true }));
  assert.equal(r.ok, false);
  assert.equal(r.errors, undefined);
  assert.equal(r.error, '品名更正尚未完成，請稍後重試');
  assert.equal(env.records.rows.length, n);
  assert.equal(post(env, rbody(370)).ok, true); // 續跑完成
  assert.equal(post(env, goodInput({ product: W, fromQueue: true })).ok, true);
});

// ---------- L2 第二輪 ----------
test('L2 P1 停用品名改名後復原：舊品名仍停用、不在 init；使用中品名復原後仍是使用中', () => {
  const rows = [HEAD, [T1, 'OFF-OLD', 2, 3, '測試甲'], [T2, 'OFF-OLD', 2, 3, '測試甲', '停用'], [T1, R, 4.4, 4.8, '測試丙']];
  const env = env36({ specRows: rows });
  addRecords(env, [['OFF-OLD', 'H2']]);
  const it = get(env, { action: 'specList' }).specs.find((s) => s.product === 'OFF-OLD');
  assert.equal(post(env, cbody(400, { product: 'OFF-OLD', target: 'OFF-NEW', baseTimestamp: it.timestamp, targetBaseTimestamp: undefined })).ok, true);
  env.ctx.revertCorrection(RID(400));
  const last = specRows(env)[specRows(env).length - 1];
  assert.deepEqual([last[1], last[2], last[3], last[5]], ['OFF-OLD', 2, 3, '停用']);
  assert.ok(!initOf(env).specs.some((s) => s.product === 'OFF-OLD'));
  assert.equal(get(env, { action: 'specList' }).specs.find((s) => s.product === 'OFF-OLD').disabled, true);
  // 使用中：復原後仍是使用中（既有行為）
  const env2 = env36();
  seedMix(env2);
  merged(env2, 401);
  env2.ctx.revertCorrection(RID(401));
  assert.ok(initOf(env2).specs.some((s) => s.product === W));
  assert.equal(L.buildRevertSpecRow(L.parseCorrectionRow(corrRows(env2)[0], 0), new Date(), 'x')[5], ''); // 沒給規格列也能用
});
test('L2 T1 進行中窗口的佇列補送同時有其他欄位錯誤：回 errors（拒絕），不是可重試', () => {
  const env = interrupted(410, (e) => throwOnce(e.specSheet, 'getRange', (r) => r > 4), (n) => rbody(n));
  const r = post(env, goodInput({ product: W, fromQueue: true, machine: 'ZZ9' }));
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.some((e) => e.field === 'machine'), JSON.stringify(r));
});
test('L2 T3 fromQueue 換名後目標有規格列但最新是「已併入」：拒絕', () => {
  const env = env36();
  merged(env, 420); // W → R
  // R 之後又被併入 C（A→B→C）：用別名表鏈解析，直接造「目標最新是已併入」的資料
  specRows(env).push([new Date('2026-12-08T01:00:00Z'), R, 4.4, 4.8, '測試甲', '已併入']);
  const r = post(env, goodInput({ product: W, fromQueue: true }));
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.some((e) => e.field === 'product'), JSON.stringify(r));
});
test('L2 T4 後續更正仍在「進行中」：revert 前面那筆也被擋', () => {
  const env = env36({ specRows: [HEAD, [T1, W, 4.4, 4.9, '測試甲'], [T2, R, 4.4, 4.8, '測試丙']] });
  addRecords(env, [[W, 'H2'], [R, 'H2']]);
  assert.equal(post(env, cbody(430)).ok, true);
  const rr = get(env, { action: 'specList' }).specs.find((s) => s.product === R);
  const restore = throwOnce(env.records, 'getRangeList');
  post(env, { ...rbody(431), product: R, target: 'TWG-NEW-C', baseTimestamp: rr.timestamp });
  assert.ok(restore());
  assert.equal(corrRows(env).find((x) => x[L.CORR.id] === RID(431))[L.CORR.status], '進行中');
  const before = snap(env);
  assert.throws(() => env.ctx.revertCorrection(RID(430)), (e) => e.message.includes('請先復原') && e.message.includes(RID(431)));
  assert.equal(snap(env), before);
});
test('L2 T2 驗證層：沒有品名結果又沒有錯誤時補一則錯誤（不靠例外）', () => {
  const r = L.validateSubmission(goodInput({ product: W }), { machines: new Set(['H2']), inspectors: new Set(['測試甲']), specs: {}, aliases: { map: {}, broken: {}, list: [] } });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.field === 'product'));
});

// ---------- 被擋時帶 correctedSpec 與 productAliases ----------
test('L2 被擋的即時送出帶 correctedSpec（正確品名目前規格）與完整 productAliases；目標停用或已併入時不帶 correctedSpec', () => {
  const env = env36();
  merged(env, 500);
  const r = post(env, goodInput({ product: W }));
  assert.equal(r.ok, false);
  assert.equal(r.correctedTo, R);
  assert.deepEqual([r.correctedSpec.product, r.correctedSpec.lower, r.correctedSpec.upper], [R, 4.4, 4.8]);
  assert.equal(typeof r.correctedSpec.timestamp, 'string');
  assert.deepEqual({ ...r.productAliases }, { ...initOf(env).productAliases });
  assert.equal(r.productAliases[L.normalizeText(W)], R);
  // 目標之後被停用：仍回 correctedTo 與別名，但不帶 correctedSpec
  const t = get(env, { action: 'specList' }).specs.find((s) => s.product === R);
  assert.equal(post(env, { action: 'specAction', op: 'disable', requestId: RID(501), product: R, registrant: '測試甲', baseTimestamp: t.timestamp }).ok, true);
  const r2 = post(env, goodInput({ product: W }));
  assert.equal(r2.correctedTo, R);
  assert.equal('correctedSpec' in r2, false);
  assert.ok(r2.productAliases);
  // 沒被更正的拒絕不帶這兩項
  const r3 = post(env, goodInput({ product: 'NOPE-1' }));
  assert.equal('correctedSpec' in r3, false);
  assert.equal('productAliases' in r3, false);
});
