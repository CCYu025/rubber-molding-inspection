import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, goodInput, post, get, GOOD_ID } from './fakes/env.mjs';

const HEADERS = ['紀錄ID', '伺服器時間', '機台', '檢查人員', '檢驗類別', '模號', '品名', '上模溫度', '下模溫度',
  '產品厚度', '厚度下限', '厚度上限', '規格時間戳記', '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間'];

// setupSheets
test('setupSheets：空白試算表建立三個分頁，標題與凍結列正確', () => {
  const env = makeEnv();
  env.active.sheets.length = 0;
  env.ctx.setupSheets();
  const names = env.active.sheets.map((s) => s.name);
  assert.deepEqual(names, ['檢查紀錄', '機台清單', '人員']);
  const rec = env.active.getSheetByName('檢查紀錄');
  assert.deepEqual(rec.rows, [HEADERS]);
  assert.equal(rec.frozenRows, 1);
  assert.deepEqual(env.active.getSheetByName('機台清單').rows, [['機台號碼', '區域']]);
  assert.deepEqual(env.active.getSheetByName('人員').rows, [['姓名', '啟用']]);
});
test('setupSheets：執行兩次，「人員」既有資料不變、紀錄標題只有一列', () => {
  const env = makeEnv();
  env.active.sheets.length = 0;
  env.ctx.setupSheets();
  const people = env.active.getSheetByName('人員');
  people.rows.push(['測試甲', 'Y'], ['測試乙', 'N']);
  const snapshot = JSON.stringify(people.rows);
  env.ctx.setupSheets();
  assert.equal(JSON.stringify(env.active.getSheetByName('人員').rows), snapshot);
  assert.equal(env.active.getSheetByName('檢查紀錄').rows.length, 1);
  assert.equal(env.active.sheets.length, 3);
});
test('setupSheets：已存在且有內容的分頁（含未知分頁、工作表1）完全不動', () => {
  const env = makeEnv();
  const w = env.active.insertSheet('工作表1');
  w.rows.push(['保留']);
  const before = JSON.stringify(env.active.sheets.map((s) => [s.name, s.rows, s.writes]));
  env.ctx.setupSheets();
  assert.equal(JSON.stringify(env.active.sheets.map((s) => [s.name, s.rows, s.writes])), before);
  assert.ok(env.active.getSheetByName('工作表1'));
});
test('setupSheets：「人員」不存在時才建立，其他分頁不受影響', () => {
  const env = makeEnv();
  env.active.sheets.splice(env.active.sheets.indexOf(env.people), 1);
  env.machines.rows.push(['H3', '']);
  env.ctx.setupSheets();
  assert.ok(env.active.getSheetByName('人員'));
  assert.equal(env.machines.rows.length, 5);
});

// doGet
test('doGet init：回傳機台、啟用人員、品名規格（每品名最新一筆）、formUrl', () => {
  const env = makeEnv();
  const r = get(env, { action: 'init', m: 'h2' });
  assert.equal(r.ok, true);
  assert.equal(r.machine, 'H2');
  assert.deepEqual(r.inspectors.sort(), ['測試丙', '測試甲'].sort()); // 乙停用；小寫 y 視為啟用
  assert.equal(r.formUrl, 'https://example.invalid/form');
  const abc = r.specs.find((s) => s.product === 'ABC-1');
  assert.equal(r.specs.length, 2);
  assert.equal(abc.lower, 1.6);
  assert.equal(abc.upper, 2.1);
  assert.equal(abc.invalid, false);
  assert.ok(abc.timestamp);
});
test('A1/doGet：機台無效或缺少 → ok:false', () => {
  const env = makeEnv();
  for (const p of [{ action: 'init', m: 'ZZ' }, { action: 'init' }, { action: 'init', m: '' }, { action: 'init', m: 'G1上' }]) {
    const r = get(env, p);
    assert.equal(r.ok, false);
    assert.ok(r.error);
  }
});
test('doGet：數字機台（61）可通過；未知 action 與缺 e 不丟例外', () => {
  const env = makeEnv();
  assert.equal(get(env, { action: 'init', m: '61' }).ok, true);
  assert.equal(get(env, { action: 'nope' }).ok, false);
  assert.equal(JSON.parse(env.ctx.doGet(undefined).getContent()).ok, false);
  assert.equal(JSON.parse(env.ctx.doGet({}).getContent()).ok, false);
});
test('doGet：回應為 JSON MIME', () => {
  const env = makeEnv();
  assert.equal(env.ctx.doGet({ parameter: { action: 'init', m: 'H2' } }).getMimeType(), 'JSON');
});
test('A4b：人員新增一列即出現，改 N 即消失，舊紀錄不受影響', () => {
  const env = makeEnv();
  post(env, goodInput());
  env.people.rows.push(['測試丁', 'Y']);
  assert.ok(get(env, { action: 'init', m: 'H2' }).inspectors.includes('測試丁'));
  env.people.rows[1][1] = 'N'; // 測試甲 停用
  assert.ok(!get(env, { action: 'init', m: 'H2' }).inspectors.includes('測試甲'));
  assert.equal(env.records.rows.length, 2);
  assert.equal(env.records.rows[1][3], '測試甲');
  assert.equal(post(env, goodInput({ recordId: '223e4567-e89b-42d3-a456-426614174000' })).ok, false);
});
test('doGet：缺 SPEC_SHEET_ID 時回錯誤而非例外', () => {
  const env = makeEnv({ props: { SPEC_SHEET_ID: '' } });
  assert.equal(get(env, { action: 'init', m: 'H2' }).ok, false);
});

// doPost
test('A3/A7/A10：submit 成功寫入一列，模號正規化、外觀格式、規格快照', () => {
  const env = makeEnv();
  const r = post(env, goodInput({ mold: ' ＴＷＧ-10g5by11-6 ', defects: ['塞孔', '針孔拉傷'] }));
  assert.deepEqual(r, { ok: true, recordId: GOOD_ID });
  assert.equal(env.records.rows.length, 2);
  const row = env.records.rows[1];
  assert.equal(row.length, 18);
  assert.equal(row[0], GOOD_ID);
  assert.equal(Object.prototype.toString.call(row[1]), '[object Date]');
  assert.equal(row[2], 'H2');
  assert.equal(row[5], 'TWG-10G5BY11-6');
  assert.equal(row[6], 'ABC-1');
  assert.equal(row[9], 1.8);
  assert.equal(row[10], 1.6); // 規格快照：最新一筆
  assert.equal(row[11], 2.1);
  assert.equal(row[12], '2026-12-03T01:00:00.000Z');
  assert.equal(row[13], '針孔拉傷、塞孔');
});
test('A10：之後規格變更，舊紀錄的快照不變', () => {
  const env = makeEnv();
  post(env, goodInput());
  env.specSheet.rows.push([new Date('2026-12-10T00:00:00Z'), 'ABC-1', 9, 10]);
  post(env, goodInput({ recordId: '223e4567-e89b-42d3-a456-426614174000' }));
  assert.equal(env.records.rows[1][10], 1.6);
  assert.equal(env.records.rows[2][10], 9);
});
test('A8：同一 recordId 重送兩次 → 只有一列，第二次 duplicate:true', () => {
  const env = makeEnv();
  assert.equal(post(env, goodInput()).ok, true);
  const second = post(env, goodInput());
  assert.deepEqual(second, { ok: true, duplicate: true });
  assert.equal(env.records.rows.length, 2);
});
test('A8：recordId 大小寫不同視為重複；不同 ID 各寫一列', () => {
  const env = makeEnv();
  post(env, goodInput());
  assert.equal(post(env, goodInput({ recordId: GOOD_ID.toUpperCase() })).duplicate, true);
  assert.equal(post(env, goodInput({ recordId: '223e4567-e89b-42d3-a456-426614174000' })).recordId !== undefined, true);
  assert.equal(env.records.rows.length, 3);
});
test('A4：後端拒絕品名不在規格、人員停用或不在名單，且不寫入', () => {
  const env = makeEnv();
  const a = post(env, goodInput({ product: '不存在' }));
  const b = post(env, goodInput({ inspector: '測試乙' }));
  const c = post(env, goodInput({ inspector: '路人' }));
  for (const r of [a, b, c]) {
    assert.equal(r.ok, false);
    assert.ok(r.error);
  }
  assert.equal(a.errors[0].field, 'product');
  assert.equal(b.errors[0].field, 'inspector');
  assert.equal(env.records.rows.length, 1);
});
test('A5：後端擋必填未填與非數字，訊息指出欄位', () => {
  const env = makeEnv();
  const r = post(env, goodInput({ thickness: 'abc', mold: '' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /產品厚度/);
  assert.match(r.error, /模號/);
  assert.equal(env.records.rows.length, 1);
});
test('A6：異常內容與處置措施可空白送出（OK 與 NG）', () => {
  const env = makeEnv();
  assert.equal(post(env, goodInput({ judgment: 'NG' })).ok, true);
  assert.equal(post(env, goodInput({ recordId: '223e4567-e89b-42d3-a456-426614174000', judgment: 'OK', abnormal: '', measure: '' })).ok, true);
  assert.equal(env.records.rows[1][14], 'NG');
  assert.equal(env.records.rows[1][15], '');
  assert.equal(env.records.rows[1][16], '');
});
test('A7：外觀檢查不選 → 空字串', () => {
  const env = makeEnv();
  post(env, goodInput({ defects: [] }));
  assert.equal(env.records.rows[1][13], '');
});
test('公式注入：寫入 Sheet 的字串以 \' 開頭', () => {
  const env = makeEnv();
  post(env, goodInput({ mold: '=HYPERLINK("http://x","y")', abnormal: '+1', measure: '@x' }));
  const row = env.records.rows[1];
  assert.ok(row[5].startsWith("'="));
  assert.equal(row[15], "'+1");
  assert.equal(row[16], "'@x");
});
test('鎖取得失敗 → 回錯誤、不寫入、未釋放不存在的鎖', () => {
  const env = makeEnv({ lockFails: true });
  const r = post(env, goodInput());
  assert.equal(r.ok, false);
  assert.ok(r.error);
  assert.equal(env.records.rows.length, 1);
  assert.equal(env.log.lockReleased, 0);
});
test('鎖：成功與驗證失敗路徑都會釋放', () => {
  const env = makeEnv();
  post(env, goodInput());
  post(env, goodInput({ product: 'NOPE' }));
  post(env, goodInput()); // duplicate
  assert.equal(env.log.lockAcquired, 3);
  assert.equal(env.log.lockReleased, 3);
});
test('鎖：例外（規格 Sheet 讀取失敗）時仍釋放鎖並回錯誤', () => {
  const env = makeEnv({ props: { SPEC_SHEET_ID: 'TEST_MISSING' } });
  const r = post(env, goodInput());
  assert.equal(r.ok, false);
  assert.equal(env.log.lockAcquired, 1);
  assert.equal(env.log.lockReleased, 1);
  assert.equal(env.records.rows.length, 1);
});
test('壞 JSON、未知 action、非物件 → ok:false，不丟例外', () => {
  const env = makeEnv();
  for (const body of ['{壞掉', '', 'null', '123', '[]', JSON.stringify({ action: 'delete' }), JSON.stringify({})]) {
    const r = post(env, body);
    assert.equal(r.ok, false, body);
    assert.ok(r.error);
  }
  assert.equal(JSON.parse(env.ctx.doPost(undefined).getContent()).ok, false);
  assert.equal(JSON.parse(env.ctx.doPost({}).getContent()).ok, false);
  assert.equal(env.records.rows.length, 1);
});
test('壞 JSON 不取得鎖', () => {
  const env = makeEnv();
  post(env, '{壞掉');
  assert.equal(env.log.lockAcquired, 0);
});
test('缺「檢查紀錄」分頁 → 回錯誤不丟例外，鎖仍釋放', () => {
  const env = makeEnv();
  env.active.sheets.splice(env.active.sheets.indexOf(env.records), 1);
  const r = post(env, goodInput());
  assert.equal(r.ok, false);
  assert.equal(env.log.lockReleased, 1);
});
test('回應為 JSON MIME', () => {
  const env = makeEnv();
  const out = env.ctx.doPost({ postData: { contents: JSON.stringify(goodInput()) } });
  assert.equal(out.getMimeType(), 'JSON');
});
test('不信任前端多餘欄位：不會寫入未知欄位或覆蓋規格快照', () => {
  const env = makeEnv();
  post(env, goodInput({ lower: 0, upper: 999, specTimestamp: 'x', serverTime: 'x' }));
  const row = env.records.rows[1];
  assert.equal(row[10], 1.6);
  assert.equal(row[11], 2.1);
  assert.equal(Object.prototype.toString.call(row[1]), '[object Date]');
});
