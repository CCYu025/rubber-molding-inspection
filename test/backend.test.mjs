import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, goodInput, post, get, GOOD_ID, uid, NEW_HEADERS, OLD_HEADERS, V37_OLD_HEADERS } from './fakes/env.mjs';

const HEADERS = NEW_HEADERS;

// setupSheets
test('setupSheets：空白試算表建立五個分頁（含 3.6 期的更正紀錄與隱藏的明細），標題與凍結列正確', () => {
  const env = makeEnv();
  env.active.sheets.length = 0;
  env.ctx.setupSheets();
  const names = env.active.sheets.map((s) => s.name);
  assert.deepEqual(names, ['檢查紀錄', '機台清單', '人員', '品名更正紀錄', '品名更正明細']);
  const rec = env.active.getSheetByName('檢查紀錄');
  assert.deepEqual(rec.rows, [HEADERS]);
  assert.equal(rec.frozenRows, 1);
  assert.deepEqual(env.active.getSheetByName('機台清單').rows, [['機台號碼', '區域']]);
  assert.deepEqual(env.active.getSheetByName('人員').rows, [['姓名', '啟用', '可更正']]);
  assert.deepEqual(env.active.getSheetByName('品名更正紀錄').rows, [Array.from(env.ctx.InspectionLogic.CORRECTION_HEADERS)]);
  assert.deepEqual(env.active.getSheetByName('品名更正明細').rows, [['更正ID', '紀錄ID']]);
  assert.equal(env.active.getSheetByName('品名更正明細').isSheetHidden(), true);
  assert.equal(env.active.getSheetByName('品名更正紀錄').isSheetHidden(), false);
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
  assert.equal(env.active.sheets.length, 5);
});
test('setupSheets：已存在且有內容的分頁（含未知分頁、工作表1）完全不動', () => {
  const env = makeEnv();
  const w = env.active.insertSheet('工作表1');
  w.rows.push(['保留']);
  env.ctx.setupSheets(); // 第一次：補建 3.6 期的兩個分頁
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
  assert.equal(post(env, goodInput({ recordId: uid('223e4567') })).ok, false);
});
test('doGet：SPEC_SHEET_ID 為空且綁定試算表沒有規格分頁時回錯誤而非例外', () => {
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
  assert.equal(row.length, 25);
  assert.deepEqual(row.slice(21), ['', '', '', '']); // 舊版網頁（沒有防爆膜鍵）、品名沒有防爆膜規格：全空白
  assert.equal(row[0], GOOD_ID);
  assert.equal(Object.prototype.toString.call(row[1]), '[object Date]');
  assert.equal(row[2], 'H2');
  assert.equal(row[5], 'TWG-10G5BY11-6');
  assert.equal(row[6], 'ABC-1');
  assert.deepEqual(row.slice(7, 13), [150, 148.5, 149, 150.5, 1.8, 1.9]);
  assert.equal(row[13], 1.6); // 規格快照：最新一筆
  assert.equal(row[14], 2.1);
  assert.equal(Object.prototype.toString.call(row[15]), '[object Date]');
  assert.equal(row[15].toISOString(), '2026-12-03T01:00:00.000Z');
  assert.equal(row[16], '針孔拉傷、塞孔');
});
test('A10：之後規格變更，舊紀錄的快照不變', () => {
  const env = makeEnv();
  post(env, goodInput());
  env.specSheet.rows.push([new Date('2026-12-10T00:00:00Z'), 'ABC-1', 9, 10]);
  post(env, goodInput({ recordId: uid('223e4567') }));
  assert.equal(env.records.rows[1][13], 1.6);
  assert.equal(env.records.rows[2][13], 9);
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
  assert.equal(post(env, goodInput({ recordId: uid('223e4567') })).recordId !== undefined, true);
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
  const r = post(env, goodInput({ thicknessMin: 'abc', mold: '' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /厚度最小值/);
  assert.match(r.error, /模號/);
  assert.equal(env.records.rows.length, 1);
});
test('A6：異常內容與處置措施可空白送出（OK 與 NG）', () => {
  const env = makeEnv();
  assert.equal(post(env, goodInput({ judgment: 'NG' })).ok, true);
  assert.equal(post(env, goodInput({ recordId: uid('223e4567'), judgment: 'OK', abnormal: '', measure: '' })).ok, true);
  assert.equal(env.records.rows[1][17], 'NG');
  assert.equal(env.records.rows[1][18], '');
  assert.equal(env.records.rows[1][19], '');
});
test('A7：外觀檢查不選 → 空字串', () => {
  const env = makeEnv();
  post(env, goodInput({ defects: [] }));
  assert.equal(env.records.rows[1][16], '');
});
test('公式注入：寫入 Sheet 的字串以 \' 開頭', () => {
  const env = makeEnv();
  post(env, goodInput({ mold: '=HYPERLINK("http://x","y")', abnormal: '+1', measure: '@x' }));
  const row = env.records.rows[1];
  assert.ok(row[5].startsWith("'="));
  assert.equal(row[18], "'+1");
  assert.equal(row[19], "'@x");
});
test('鎖取得失敗 → 回錯誤、不寫入、未釋放不存在的鎖', () => {
  const env = makeEnv({ lockFails: true });
  const r = post(env, goodInput());
  assert.equal(r.ok, false);
  assert.equal(r.error, '系統忙碌中，請稍後再試');
  assert.equal(env.records.rows.length, 1);
  assert.equal(env.log.lockReleased, 0);
  assert.deepEqual(env.log.guard.violations, []);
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
  assert.equal(row[13], 1.6);
  assert.equal(row[14], 2.1);
  assert.equal(Object.prototype.toString.call(row[1]), '[object Date]');
});

// ---- 第二輪新增 ----
const TEXT_COLS = [1, 3, 4, 5, 6, 7, 17, 18, 19, 20, 21];
test('setupSheets：新建「檢查紀錄」文字欄整欄為純文字格式，數字與時間欄不設', () => {
  const env = makeEnv();
  env.active.sheets.length = 0;
  env.ctx.setupSheets();
  const rec = env.active.getSheetByName('檢查紀錄');
  assert.deepEqual(Object.keys(rec.numberFormats).map(Number).sort((a, b) => a - b), TEXT_COLS);
  assert.ok(Object.values(rec.numberFormats).every((f) => f === '@'));
});
test('setupSheets：既有「檢查紀錄」補設格式，資料與寫入次數不變', () => {
  const env = makeEnv();
  post(env, goodInput());
  const rowsBefore = JSON.stringify(env.records.rows);
  const writes = env.records.writes;
  env.ctx.setupSheets();
  assert.equal(JSON.stringify(env.records.rows), rowsBefore);
  assert.equal(env.records.writes, writes);
  assert.deepEqual(Object.keys(env.records.numberFormats).map(Number).sort((a, b) => a - b), TEXT_COLS);
});
test('setupSheets：既有但完全空白的「檢查紀錄」補標題列並凍結', () => {
  const env = makeEnv();
  env.records.rows.length = 0;
  env.ctx.setupSheets();
  assert.deepEqual(env.records.rows, [HEADERS]);
  assert.equal(env.records.frozenRows, 1);
  env.ctx.setupSheets();
  assert.equal(env.records.rows.length, 1);
});
test('setupSheets：既有「檢查紀錄」標題不是舊版或新版 → 丟錯，不補標題、不凍結、不改任何東西', () => {
  const env = makeEnv({ recordHeaders: ['紀錄ID'] }); // 內容只有 ['紀錄ID']
  assert.throws(() => env.ctx.setupSheets(), /檢查紀錄/);
  assert.deepEqual(env.records.rows, [['紀錄ID']]);
  assert.equal(env.records.frozenRows, 0);
});
test('例外時記錄 console.error，但回應只有通用訊息（doGet、doPost）', () => {
  const env = makeEnv({ props: { SPEC_SHEET_ID: 'TEST_MISSING' } });
  const g = get(env, { action: 'init', m: 'H2' });
  const p = post(env, goodInput());
  for (const r of [g, p]) {
    assert.equal(r.ok, false);
    assert.equal(r.error, '伺服器錯誤，請稍後再試');
  }
  assert.equal(env.log.errors.length, 2);
  assert.match(env.log.errors[0], /找不到試算表/);
});
test('doGet init 回傳 skipped（列號與原因）', () => {
  const env = makeEnv({ specRows: [
    ['時間戳記', '品名', '下限', '上限'],
    [new Date('2026-12-01T00:00:00Z'), 'A', 1, 2],
    [new Date('2026-12-01T00:00:00Z'), '', 1, 2],
    ['亂碼', 'B', 1, 2],
  ] });
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.specs.length, 1);
  assert.deepEqual(r.skipped.map((s) => s.row), [3, 4]);
  assert.ok(r.skipped.every((s) => s.reason));
});
test('doGet init：zh-TW 字串時間戳記的規格可被選用', () => {
  const env = makeEnv({ specRows: [
    ['時間戳記', '品名', '下限', '上限'],
    ['2026/12/4 下午 1:54:05', 'ABC-1', 1.1, 2.2],
  ] });
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.specs[0].timestamp, '2026-12-04T05:54:05.000Z');
  assert.deepEqual(r.skipped, []);
});
test('action 不是 submit：即使欄位全合法也回未知操作且不寫入', () => {
  const env = makeEnv();
  for (const a of ['SUBMIT', 'save', '', undefined, 1]) {
    const r = post(env, goodInput({ action: a }));
    assert.equal(r.ok, false);
    assert.equal(r.error, '未知的操作');
  }
  assert.equal(env.records.rows.length, 1);
  assert.equal(env.log.lockAcquired, 0);
});
test('控制字元在後端同樣被擋，不寫入', () => {
  const env = makeEnv();
  assert.equal(post(env, goodInput({ mold: 'AB​C' })).ok, false);
  assert.equal(post(env, goodInput({ abnormal: 'x‮y' })).ok, false);
  assert.equal(post(env, goodInput({ measure: 'x\u0000y' })).ok, false);
  assert.equal(post(env, goodInput({ abnormal: '第一行\n第二行' })).ok, true);
  assert.equal(env.records.rows.length, 2);
});
test('後端：模號中間全形空白存成半形空白', () => {
  const env = makeEnv();
  post(env, goodInput({ mold: 'ab　cd' }));
  assert.equal(env.records.rows[1][5], 'AB CD');
});

// ---- 第三輪：寫入路徑 ----
const NASTY = ['001', '1E5', '1-2', 'TRUE'];
test('寫入：maxRows 等於目前列數時，新列文字欄為 @ 格式，模號 001/1E5/1-2/TRUE 原樣保存為字串', () => {
  for (const [i, mold] of NASTY.entries()) {
    const env = makeEnv();
    env.records.maxRows = env.records.rows.length; // 已滿，必須先 insertRowsAfter
    const r = post(env, goodInput({ mold, recordId: uid('323e4567') }));
    assert.equal(r.ok, true, mold);
    const row = env.records.rows.length;
    assert.equal(env.records.getMaxRows() >= row, true);
    for (const c of TEXT_COLS) assert.equal(env.records.cellFormats[row + ',' + c], '@', 'col ' + c);
    assert.equal(env.records.rows[row - 1][5], mold, mold);
    assert.equal(typeof env.records.rows[row - 1][5], 'string');
    assert.equal(i >= 0, true);
  }
});
test('寫入：其他文字欄（品名、異常內容）也不被轉型', () => {
  const env = makeEnv();
  env.records.maxRows = env.records.rows.length;
  post(env, goodInput({ abnormal: '1E5', measure: 'TRUE' }));
  const row = env.records.rows[1];
  assert.equal(row[18], '1E5');
  assert.equal(row[19], 'TRUE');
});
test('寫入：連續多筆跨越 maxRows 都正確', () => {
  const env = makeEnv();
  env.records.maxRows = env.records.rows.length + 1; // 只剩 1 列空間
  for (let i = 0; i < 5; i++) {
    const r = post(env, goodInput({ recordId: uid('4' + String(i) + '3e4567'), mold: i % 2 ? '001' : '1E5' }));
    assert.equal(r.ok, true);
  }
  assert.equal(env.records.rows.length, 6);
  assert.equal(env.records.getMaxRows() >= 6, true);
  assert.deepEqual(env.records.rows.slice(1).map((r) => r[5]), ['1E5', '001', '1E5', '001', '1E5']);
  for (let row = 2; row <= 6; row++) assert.equal(env.records.cellFormats[row + ',6'], '@');
});
test('寫入：沒有 insertRowsAfter 就會寫超出範圍而失敗（fake 能抓到漏做）', () => {
  const env = makeEnv();
  env.records.maxRows = env.records.rows.length;
  assert.throws(() => env.records.getRange(2, 1, 1, 1).setValues([['x']]));
});
test('寫入：重複 recordId 不寫入也不擴充列', () => {
  const env = makeEnv();
  env.records.maxRows = env.records.rows.length;
  post(env, goodInput());
  const max = env.records.getMaxRows();
  const writes = env.records.writes;
  assert.equal(post(env, goodInput()).duplicate, true);
  assert.equal(env.records.rows.length, 2);
  assert.equal(env.records.getMaxRows(), max);
  assert.equal(env.records.writes, writes);
});
test('寫入：鎖失敗不寫入、不擴充列', () => {
  const env = makeEnv({ lockFails: true });
  env.records.maxRows = env.records.rows.length;
  const r = post(env, goodInput());
  assert.equal(r.ok, false);
  assert.equal(r.error, '系統忙碌中，請稍後再試');
  assert.equal(env.records.rows.length, 1);
  assert.equal(env.records.getMaxRows(), 1);
  assert.deepEqual(env.log.guard.violations, []);
});
test('寫入：公式跳脫仍保留（寫入後 \' 前綴）', () => {
  const env = makeEnv();
  post(env, goodInput({ abnormal: '=1+1' }));
  assert.equal(env.records.rows[1][18], "'=1+1");
});
test('fake 自我檢查：非 @ 格式時 001 等字串會被轉型', () => {
  const env = makeEnv();
  const s = env.active.insertSheet('T');
  s.getRange(1, 1, 1, 1).setValues([['001']]);
  s.getRange(2, 1, 1, 1).setValues([['TRUE']]);
  assert.equal(s.rows[0][0], 1);
  assert.equal(s.rows[1][0], true);
});

// ---- 第三輪：機台清單 A 欄純文字 ----
test('setupSheets：「機台清單」A 欄整欄為 @（新建與既有都設），不動資料', () => {
  const env = makeEnv();
  const rowsBefore = JSON.stringify(env.machines.rows);
  const writes = env.machines.writes;
  env.ctx.setupSheets();
  assert.equal(env.machines.numberFormats[1], '@');
  assert.equal(env.machines.cellFormats['1,1'], '@');
  assert.equal(env.machines.cellFormats[env.machines.getMaxRows() + ',1'], '@');
  assert.equal(env.machines.numberFormats[2], undefined);
  assert.equal(JSON.stringify(env.machines.rows), rowsBefore);
  assert.equal(env.machines.writes, writes);
  const fresh = makeEnv();
  fresh.active.sheets.length = 0;
  fresh.ctx.setupSheets();
  assert.equal(fresh.active.getSheetByName('機台清單').numberFormats[1], '@');
});

// ---- 第四輪 ----
test('flush：順序為 waitLock → 讀取／寫入 → flush → releaseLock，且 flush 在鎖內', () => {
  const env = makeEnv();
  env.log.guard.calls.length = 0;
  assert.equal(post(env, goodInput()).ok, true);
  const calls = env.log.guard.calls;
  assert.equal(calls[0], 'waitLock');
  assert.deepEqual(calls.slice(-2), ['flush', 'releaseLock']);
  assert.equal(calls.filter((c) => c === 'flush').length, 1);
  const lastWrite = Math.max(calls.lastIndexOf('setValues'), calls.lastIndexOf('setNumberFormat'), calls.lastIndexOf('insertRowsAfter'));
  assert.ok(lastWrite >= 0 && lastWrite < calls.indexOf('flush'));
  assert.ok(calls.indexOf('read') > calls.indexOf('waitLock'));
  assert.equal(env.log.guard.violations.length, 0);
});
test('flush：重複 ID、驗證失敗不寫入也不呼叫 flush', () => {
  const env = makeEnv();
  post(env, goodInput());
  env.log.guard.calls.length = 0;
  post(env, goodInput());
  post(env, goodInput({ product: 'NOPE' }));
  assert.equal(env.log.guard.calls.includes('flush'), false);
  assert.equal(env.log.guard.calls.includes('setValues'), false);
});
test('fake：appendRow 一律丟錯', () => {
  const env = makeEnv();
  assert.throws(() => env.records.appendRow(['x']), /appendRow/);
});
test('fake 的鎖有狀態：寫入路徑上未持有鎖的寫入、格式、flush 都會被記為違規並丟錯', () => {
  const env = makeEnv();
  env.log.guard.enforce = true;
  assert.throws(() => env.records.getRange(2, 1, 1, 1).setValues([['x']]));
  assert.throws(() => env.records.insertRowsAfter(1, 1));
  assert.throws(() => env.records.getRange(2, 1).setNumberFormat('@'));
  assert.throws(() => env.records.getRangeList(['A2']).setNumberFormat('@'));
  assert.throws(() => env.ctx.SpreadsheetApp.flush());
  assert.deepEqual(env.log.guard.violations, ['setValues', 'insertRowsAfter', 'setNumberFormat', 'setNumberFormat', 'flush']);
  env.log.guard.enforce = false;
});
test('寫入路徑零違規；setupSheets（不在鎖內）不受限制', () => {
  const env = makeEnv();
  env.records.maxRows = env.records.rows.length;
  post(env, goodInput());
  post(env, goodInput({ recordId: uid('523e4567') }));
  assert.deepEqual(env.log.guard.violations, []);
  env.ctx.setupSheets();
  assert.deepEqual(env.log.guard.violations, []);
});
test('setupSheets：整欄格式範圍涵蓋第 1 列到 getMaxRows()，之外不設', () => {
  const env = makeEnv();
  env.ctx.setupSheets();
  const max = env.records.getMaxRows();
  for (const c of TEXT_COLS) {
    for (const r of [1, 2, 500, max]) assert.equal(env.records.cellFormats[r + ',' + c], '@', r + ',' + c);
    assert.equal(env.records.cellFormats[(max + 1) + ',' + c], undefined);
    for (let r = 1; r <= max; r++) assert.equal(env.records.cellFormats[r + ',' + c], '@');
  }
  for (const r of [1, max]) assert.equal(env.machines.cellFormats[r + ',1'], '@');
  assert.equal(env.records.cellFormats['1,2'], undefined);
});
test('重複檢查：既有 3 筆以上，重複 ID 在中間列也能擋下', () => {
  const env = makeEnv();
  const ids = [uid('623e4567'), uid('723e4567'), uid('823e4567'), uid('923e4567')];
  for (const id of ids) assert.equal(post(env, goodInput({ recordId: id })).recordId, id);
  assert.equal(env.records.rows.length, 5);
  assert.equal(post(env, goodInput({ recordId: ids[1] })).duplicate, true);
  assert.equal(post(env, goodInput({ recordId: ids[2].toUpperCase() })).duplicate, true);
  assert.equal(env.records.rows.length, 5);
});
test('每筆寫入只有 1 次格式呼叫，且只設 11 個文字欄', () => {
  const env = makeEnv();
  const before = env.records.formatCalls;
  post(env, goodInput());
  assert.equal(env.records.formatCalls - before, 1);
  const row = env.records.rows.length;
  for (const c of TEXT_COLS) assert.equal(env.records.cellFormats[row + ',' + c], '@');
  for (const c of [2, 8, 9, 10, 11, 12, 13, 14, 15, 16]) assert.equal(env.records.cellFormats[row + ',' + c], undefined, 'col ' + c);
});
test('fake：getLastRow 忽略尾端全空白列', () => {
  const env = makeEnv();
  env.records.rows.push([], ['', ''], [undefined, null]);
  assert.equal(env.records.getLastRow(), 1);
  assert.equal(post(env, goodInput()).ok, true);
  assert.equal(env.records.rows[1][0], GOOD_ID); // 寫在第 2 列，而非尾端空白列之後
  assert.equal(env.records.getLastRow(), 2);
});

// ---------- 2.1 期：規格來源 ----------
test('規格來源：SPEC_SHEET_ID 沒設 → 讀綁定試算表的「品名規格」分頁，不呼叫 openById', () => {
  const env = makeEnv({ specMode: 'active' });
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, true);
  assert.equal(r.specs.length, 2);
  assert.deepEqual(env.log.openById, []);
});
test('規格來源：SPEC_SHEET_ID 有值 → 照舊 openById（過渡期相容）', () => {
  const env = makeEnv();
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, true);
  assert.equal(env.log.openById.length, 1);
});
test('規格來源：預設分頁名稱為「品名規格」；SPEC_SHEET_NAME 可覆寫', () => {
  const env = makeEnv({ specMode: 'active' });
  assert.equal(get(env, { action: 'init', m: 'H2' }).ok, true);
  env.specSheet.name = '別的名字';
  assert.equal(get(env, { action: 'init', m: 'H2' }).ok, false);
  env.props.SPEC_SHEET_NAME = '別的名字';
  assert.equal(get(env, { action: 'init', m: 'H2' }).ok, true);
});
test('規格來源：綁定試算表沒有「品名規格」分頁 → 伺服器錯誤，log 寫明分頁名稱', () => {
  const env = makeEnv({ specMode: 'active' });
  env.active.sheets.splice(env.active.sheets.indexOf(env.specSheet), 1);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, false);
  assert.equal(r.error, '伺服器錯誤，請稍後再試');
  assert.match(env.log.errors[0], /品名規格/);
});
test('setupSheets：不建立「品名規格」分頁；既有的只補 F1「狀態」標題，資料列不動（3.4）', () => {
  const env = makeEnv();
  env.active.sheets.length = 0;
  env.ctx.setupSheets();
  assert.equal(env.active.getSheetByName('品名規格'), null);
  const env2 = makeEnv({ specMode: 'active' });
  const dataBefore = JSON.stringify(env2.specSheet.rows.slice(1));
  env2.ctx.setupSheets();
  assert.equal(JSON.stringify(env2.specSheet.rows.slice(1)), dataBefore);
  assert.equal(env2.specSheet.rows[0][5], '狀態');
  assert.deepEqual(env2.specSheet.rows[0].slice(6, 8), ['防爆膜下限', '防爆膜上限']); // 3.7 期：G1、H1 逐格各寫一次
  assert.equal(env2.specSheet.writes, 3);
  env2.ctx.setupSheets(); // 再執行一次：F1、G1、H1 都已有值，不再寫
  assert.equal(env2.specSheet.writes, 3);
});
test('submit 在綁定試算表規格模式下照常寫入', () => {
  const env = makeEnv({ specMode: 'active' });
  env.records.rows[0] = HEADERS;
  assert.equal(post(env, goodInput()).ok, true);
  assert.equal(env.records.rows.length, 2);
});

// ---------- 2.1 期：init.recent ----------
function recentRow(env, over = {}) {
  const o = { ageMs: 2 * 60000, machine: 'H2', mold: 'M1', judgment: 'OK', ...over };
  const row = new Array(21).fill('');
  row[0] = o.id || uid('a' + Math.floor(Math.random() * 1e6).toString(16).padStart(7, '0').slice(0, 7));
  row[1] = new Date(Date.now() - o.ageMs);
  row[2] = o.machine; row[3] = '測試甲'; row[4] = '巡檢'; row[5] = o.mold; row[6] = 'ABC-1'; row[17] = o.judgment;
  env.records.rows.push(row);
}
test('init.recent：沒有紀錄、只有標題列 → []', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  assert.deepEqual(get(env, { action: 'init', m: 'H2' }).recent, []);
});
test('init.recent：5 分鐘內同機台的紀錄（新到舊、同模號只取最新、最多 2 筆）', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  recentRow(env, { ageMs: 4 * 60000, mold: 'A' });
  recentRow(env, { ageMs: 1 * 60000, mold: 'B' });
  recentRow(env, { ageMs: 3 * 60000, mold: 'C' });
  recentRow(env, { ageMs: 2 * 60000, mold: 'B' });
  recentRow(env, { ageMs: 30 * 60000, mold: 'OLD' });
  recentRow(env, { ageMs: 1 * 60000, mold: 'OTHER', machine: 'G1' });
  const r = get(env, { action: 'init', m: 'h2' });
  assert.equal(r.recent.length, 2);
  assert.deepEqual(r.recent.map((x) => x.mold), ['B', 'C']);
  assert.deepEqual(Object.keys(r.recent[0]).sort(), ['category', 'inspector', 'judgment', 'minutesAgo', 'mold', 'product']);
  assert.equal(r.recent[0].minutesAgo, 1);
});
test('init.recent：只讀最後 300 列', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  recentRow(env, { ageMs: 60000, mold: 'FIRST' });
  for (let i = 0; i < 300; i++) recentRow(env, { ageMs: 60 * 60000, mold: 'X' + i });
  assert.equal(get(env, { action: 'init', m: 'H2' }).recent.length, 0); // 第一筆在 300 列之外
  recentRow(env, { ageMs: 60000, mold: 'LAST' });
  assert.deepEqual(get(env, { action: 'init', m: 'H2' }).recent.map((x) => x.mold), ['LAST']);
});
test('init.recent：讀「檢查紀錄」失敗（分頁不存在）→ recent: []，init 仍成功', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  env.active.sheets.splice(env.active.sheets.indexOf(env.records), 1);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.recent, []);
});
test('init.recent：讀取丟例外 → recent: []，init 仍成功，錯誤寫進 log', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  env.records.getRange = () => { throw new Error('boom'); };
  recentRow(env);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.recent, []);
  assert.match(env.log.errors.join('\n'), /boom/);
});
test('init.recent：submit 之後馬上 init 看得到那一筆；submit 行為不變（兩次同 ID 為 duplicate）', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  assert.equal(post(env, goodInput({ mold: 'zz-1' })).ok, true);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.recent.length, 1);
  assert.equal(r.recent[0].mold, 'ZZ-1');
  assert.equal(r.recent[0].inspector, '測試甲');
  assert.equal(post(env, goodInput({ mold: 'zz-1' })).duplicate, true);
});

// ---------- 2.2 期：addSpec、用戶端時間 ----------
const RID1 = uid('323e4567');
const RID2 = uid('423e4567');
const specBody = (extra = {}) => ({
  action: 'addSpec', requestId: RID1, product: 'twg-12h8', lower: '1.1', upper: '1.3', registrant: '測試甲', confirmUpdate: false, ...extra,
});
const activeEnv = (o = {}) => makeEnv({ specMode: 'active', ...o });

test('2.2 submit：用戶端時間欄寫台灣時間文字（非 ISO）', () => {
  const env = makeEnv();
  assert.equal(post(env, goodInput({ clientTime: '2026-12-05T01:42:22.118Z' })).ok, true);
  assert.equal(env.records.rows[1][20], '2026-12-05 09:42:22');
  assert.equal(env.records.cellFormats['2,18'], '@');
});
test('2.2 addSpec：新增寫一列，第 5 欄為登錄人員、第 6 欄狀態留空，品名正規化，回 spec 與 updated:false', () => {
  const env = activeEnv();
  const r = post(env, specBody());
  assert.equal(r.ok, true);
  assert.equal(r.updated, false);
  assert.equal(r.duplicate, undefined);
  assert.deepEqual({ ...r.spec, timestamp: undefined }, { product: 'TWG-12H8', lower: 1.1, upper: 1.3, timestamp: undefined, invalid: false, disabled: false, registrant: '測試甲', membrane: null });
  assert.ok(!Number.isNaN(Date.parse(r.spec.timestamp)));
  const row = env.specSheet.rows[env.specSheet.rows.length - 1];
  assert.equal(env.specSheet.rows.length, 5);
  assert.equal(row.length, 8);
  assert.equal(Object.prototype.toString.call(row[0]), '[object Date]');
  assert.deepEqual(row.slice(1), ['TWG-12H8', 1.1, 1.3, '測試甲', '', '', '']);
  assert.equal(env.specSheet.cellFormats['5,2'], '@');
  assert.equal(env.specSheet.cellFormats['5,5'], '@');
  assert.equal(env.specSheet.cellFormats['5,6'], '@');
  assert.equal(env.specSheet.rows[0][5], '狀態'); // F1 空白時補標題
  assert.equal(env.specSheet.writes, 2); // 標題 1 次 ＋ 資料列 1 次
});
test('2.2 addSpec：寫入後 init 立即讀到新品名；submit 可用新品名', () => {
  const env = activeEnv();
  post(env, specBody());
  const init = get(env, { action: 'init', m: 'H2' });
  const s = init.specs.find((x) => x.product === 'TWG-12H8');
  assert.equal(s.lower, 1.1);
  assert.equal(s.upper, 1.3);
  assert.equal(post(env, goodInput({ product: 'twg-12h8', thicknessMin: '1.2', thicknessMax: '1.2' })).ok, true);
});
test('2.2 addSpec：表單寫入的 Twg-12h8 與本系統新增的 TWG-12H8 視為同一品名、取較新', () => {
  const env = activeEnv();
  env.specSheet.rows.push([new Date('2026-12-02T00:00:00Z'), 'Twg-12h8', 3, 4]);
  const first = post(env, specBody());
  assert.equal(first.ok, false); // 同一品名，未確認
  assert.equal(first.errors[0].field, 'confirmUpdate');
  assert.equal(first.existing.lower, 3);
  const r = post(env, specBody({ confirmUpdate: true }));
  assert.equal(r.ok, true);
  assert.equal(r.updated, true);
  const init = get(env, { action: 'init', m: 'H2' });
  assert.equal(init.specs.filter((x) => x.product === 'TWG-12H8').length, 1);
  assert.equal(init.specs.find((x) => x.product === 'TWG-12H8').lower, 1.1);
  // 反過來：系統先寫、表單後寫的較新列取較新
  env.specSheet.rows.push([new Date('2099-01-01T00:00:00Z'), 'twg-12H8', 7, 8]);
  assert.equal(get(env, { action: 'init', m: 'H2' }).specs.find((x) => x.product === 'TWG-12H8').lower, 7);
});
test('2.2 addSpec：同 requestId 重送回 duplicate，不重寫、不改舊列', () => {
  const env = activeEnv();
  const a = post(env, specBody());
  const before = JSON.stringify(env.specSheet.rows);
  const b = post(env, specBody()); // 沒帶 confirmUpdate 也不會被誤判為「已存在」
  assert.equal(b.ok, true);
  assert.equal(b.duplicate, true);
  assert.equal(b.spec.product, 'TWG-12H8');
  assert.equal(b.spec.lower, 1.1);
  assert.equal(JSON.stringify(env.specSheet.rows), before);
  assert.equal(env.specSheet.rows.length, 5);
  assert.equal(a.ok, true);
  assert.equal(post(env, specBody({ requestId: RID1.toUpperCase() })).duplicate, true); // 大小寫不同
  const req = env.active.getSheetByName('_specRequests');
  assert.equal(req.rows.length, 2);
});
test('2.2 addSpec：不同 requestId 各自寫一列（更新＝新增一列，舊列不刪不改）', () => {
  const env = activeEnv();
  post(env, specBody());
  const snapshot = JSON.stringify(env.specSheet.rows);
  const r = post(env, specBody({ requestId: RID2, lower: 1.2, upper: 1.4, confirmUpdate: true }));
  assert.equal(r.ok, true);
  assert.equal(env.specSheet.rows.length, 6);
  assert.equal(JSON.stringify(env.specSheet.rows.slice(0, 5)), snapshot);
});
test('2.2 addSpec：鎖內重讀（取得鎖前別人剛新增同品名 → 第二個無確認請求被拒）', () => {
  const env = activeEnv();
  const orig = env.ctx.LockService.getScriptLock;
  let injected = false;
  env.ctx.LockService = {
    getScriptLock: () => {
      const l = orig();
      return {
        waitLock() {
          l.waitLock();
          if (!injected) { // 模擬等鎖期間，另一個請求已寫入同品名
            injected = true;
            env.specSheet.rows.push([new Date('2026-12-05T00:00:00Z'), 'TWG-12H8', 5, 6, '測試丙']);
          }
        },
        releaseLock: () => l.releaseLock(),
      };
    },
  };
  const r = post(env, specBody());
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].field, 'confirmUpdate');
  assert.equal(r.existing.lower, 5);
  assert.equal(env.specSheet.rows.length, 5); // 沒有多寫
  assert.equal(env.active.getSheetByName('_specRequests'), null);
});
test('2.2 addSpec：讀取與寫入都在鎖內（waitLock 在第一次 read 之前）', () => {
  const env = activeEnv();
  env.log.guard.calls.length = 0;
  post(env, specBody());
  const calls = env.log.guard.calls;
  assert.ok(calls.indexOf('waitLock') >= 0 && calls.indexOf('waitLock') < calls.indexOf('read'));
  assert.ok(calls.lastIndexOf('flush') < calls.indexOf('releaseLock'));
  assert.equal(env.log.lockReleased, 1);
});
test('2.2 addSpec：_specRequests 不存在時自動建立並隱藏；setupSheets 不建立它', () => {
  const env = activeEnv();
  env.ctx.setupSheets();
  assert.equal(env.active.getSheetByName('_specRequests'), null);
  post(env, specBody());
  const req = env.active.getSheetByName('_specRequests');
  assert.ok(req);
  assert.equal(req.isSheetHidden(), true);
  assert.deepEqual(req.rows[0], ['requestId', '伺服器時間', '品名']);
  assert.equal(req.rows[1][0], RID1);
  assert.equal(req.rows[1][2], 'TWG-12H8');
  assert.equal(env.active.sheets.filter((s) => s.name === '_specRequests').length, 1);
  post(env, specBody({ requestId: RID2, product: 'NEW-2' }));
  assert.equal(env.active.sheets.filter((s) => s.name === '_specRequests').length, 1);
  assert.equal(req.rows.length, 3);
  env.ctx.setupSheets();
  assert.equal(req.rows.length, 3);
});
test('2.2 addSpec：規格分頁不存在 → 伺服器錯誤（無 errors，可重試），不自動建立、不寫去重紀錄', () => {
  const env = makeEnv({ props: { SPEC_SHEET_ID: '' } }); // 綁定試算表沒有「品名規格」
  const r = post(env, specBody());
  assert.equal(r.ok, false);
  assert.equal(r.errors, undefined);
  assert.ok(r.error);
  assert.equal(env.active.getSheetByName('品名規格'), null);
  assert.equal(env.active.getSheetByName('_specRequests'), null);
  assert.equal(env.log.lockReleased, 1);
});
test('2.2 addSpec：過渡期設定（SPEC_SHEET_ID）也寫入該規格分頁；去重分頁在綁定試算表', () => {
  const env = makeEnv();
  const r = post(env, specBody());
  assert.equal(r.ok, true);
  assert.equal(env.specSheet.rows.length, 5);
  assert.ok(env.active.getSheetByName('_specRequests'));
});
test('2.2 addSpec：驗證錯誤不寫入、不建立去重分頁，回 errors', () => {
  const env = activeEnv();
  const cases = [
    [{ product: '中文品名' }, 'product'],
    [{ product: '=1+1' }, 'product'],
    [{ lower: '2', upper: '1' }, 'lower'],
    [{ upper: '51' }, 'upper'],
    [{ registrant: '測試乙' }, 'registrant'], // 停用
    [{ registrant: '不存在' }, 'registrant'],
    [{ requestId: 'bad' }, 'requestId'],
  ];
  for (const [extra, field] of cases) {
    const r = post(env, specBody(extra));
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.ok(r.errors.some((e) => e.field === field), JSON.stringify(extra));
  }
  assert.equal(env.specSheet.rows.length, 4);
  assert.equal(env.active.getSheetByName('_specRequests'), null);
});
test('2.2 addSpec：已存在無確認 → confirmUpdate 錯誤並附 existing；有確認通過，變動 >20% 回 warnings', () => {
  const env = activeEnv();
  const a = post(env, specBody({ product: 'abc-1' }));
  assert.equal(a.ok, false);
  assert.equal(a.errors[0].field, 'confirmUpdate');
  assert.equal(a.existing.product, 'ABC-1');
  assert.equal(a.existing.lower, 1.6);
  assert.equal(env.specSheet.rows.length, 4);
  const b = post(env, specBody({ product: 'abc-1', lower: '2', upper: '3', confirmUpdate: true }));
  assert.equal(b.ok, true);
  assert.equal(b.updated, true);
  assert.deepEqual(b.warnings, ['厚度規格變動超過 20%']);
  const c = post(env, specBody({ requestId: RID2, product: 'abc-1', lower: '2', upper: '2.9', confirmUpdate: true }));
  assert.equal(c.warnings, undefined);
});
test('2.2 addSpec：登錄人員在 Sheet 被停用後，請求被拒', () => {
  const env = activeEnv();
  env.people.rows[1][1] = 'N';
  const r = post(env, specBody());
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].field, 'registrant');
});
test('2.2 addSpec：取不到鎖 → 系統忙碌（無 errors），不寫入', () => {
  const env = activeEnv({ lockFails: true });
  const r = post(env, specBody());
  assert.equal(r.ok, false);
  assert.equal(r.errors, undefined);
  assert.equal(env.specSheet.rows.length, 4);
});
test('2.2 addSpec：規格分頁欄數不足時先補欄再寫第 5 欄', () => {
  const env = activeEnv();
  env.specSheet.maxCols = 4;
  assert.equal(post(env, specBody()).ok, true);
  assert.ok(env.specSheet.getMaxColumns() >= 5);
});
test('2.2 doPost：未知 action 仍被拒；submit 與 addSpec 以外不處理', () => {
  const env = activeEnv();
  assert.equal(post(env, { action: 'delete' }).ok, false);
  assert.equal(post(env, { ...specBody(), action: 'addspec' }).ok, false);
});

test('2.2 addSpec：每次請求都重讀規格（兩次請求之間外部寫入同品名，第二次要看到）', () => {
  const env = activeEnv();
  assert.equal(post(env, specBody({ product: 'FIRST-1' })).ok, true);
  // 模擬 Google 表單在兩次請求之間寫入另一個品名
  env.specSheet.rows.push([new Date('2026-12-06T00:00:00Z'), 'Form-Prod', 5, 6]);
  const r = post(env, specBody({ requestId: RID2, product: 'form-prod', lower: '1', upper: '2' }));
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].field, 'confirmUpdate');
  assert.equal(r.existing.lower, 5);
  // 外部更新既有品名後，existing 與警告都以最新列為準
  env.specSheet.rows.push([new Date('2026-12-07T00:00:00Z'), 'FIRST-1', 1.1, 1.3]);
  const w = post(env, specBody({ requestId: uid('523e4567'), product: 'first-1', lower: '2', upper: '3', confirmUpdate: true }));
  assert.equal(w.ok, true);
  assert.deepEqual(w.warnings, ['厚度規格變動超過 20%']);
});

// ---------- 2.3 期：init.recentProducts ----------
function productRow(env, over = {}) {
  const o = { ageMs: 2 * 60000, machine: 'H2', product: 'ABC-1', ...over };
  const row = new Array(21).fill('');
  row[0] = uid('b' + Math.floor(Math.random() * 1e6).toString(16).padStart(7, '0').slice(0, 7));
  row[1] = new Date(Date.now() - o.ageMs);
  row[2] = o.machine; row[3] = '測試甲'; row[4] = '巡檢'; row[5] = 'M1'; row[6] = o.product; row[17] = 'OK';
  env.records.rows.push(row);
}
test('init.recentProducts：沒有紀錄 → []', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  assert.deepEqual(get(env, { action: 'init', m: 'H2' }).recentProducts, []);
});
test('init.recentProducts：該機台最近的不重複品名，新到舊、最多 3 筆、不限 5 分鐘', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  productRow(env, { ageMs: 5 * 3600000, product: 'P-OLD' });
  productRow(env, { ageMs: 4 * 3600000, product: 'P-A' });
  productRow(env, { ageMs: 3 * 3600000, product: 'P-B' });
  productRow(env, { ageMs: 2 * 3600000, product: 'P-OTHER', machine: 'G1' });
  productRow(env, { ageMs: 1 * 3600000, product: 'p-a' });
  productRow(env, { ageMs: 60000, product: 'P-C' });
  const r = get(env, { action: 'init', m: 'h2' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.recentProducts.map((x) => x.product), ['P-C', 'p-a', 'P-B']);
  assert.deepEqual(Object.keys(r.recentProducts[0]).sort(), ['product', 'timestamp']);
  assert.ok(Number.isFinite(Date.parse(r.recentProducts[0].timestamp)));
});
test('init.recentProducts：分頁不存在 → []，init 與 recent 仍成功', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  env.active.sheets.splice(env.active.sheets.indexOf(env.records), 1);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.recentProducts, []);
  assert.deepEqual(r.recent, []);
});
test('init.recentProducts：讀取丟例外 → []，init 其他欄位正常，錯誤寫進 log', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  env.records.getRange = () => { throw new Error('boom2'); };
  productRow(env);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.recentProducts, []);
  assert.deepEqual(r.recent, []);
  assert.ok(r.inspectors.length > 0 && r.specs.length > 0);
  assert.match(env.log.errors.join('\n'), /boom2/);
});
test('init.recentProducts：只讀最後 300 列', () => {
  const env = makeEnv({ recordHeaders: HEADERS });
  productRow(env, { ageMs: 60000, product: 'FIRST-P' });
  for (let i = 0; i < 300; i++) productRow(env, { ageMs: 3600000, product: 'X-' + i, machine: 'G1' });
  assert.deepEqual(get(env, { action: 'init', m: 'H2' }).recentProducts, []);
});

// ---------- 3.2 期：標題檢查與欄位搬移 ----------
const dataRow = (id, over = {}) => {
  // 舊版 18 欄的一筆資料（下模溫度 148、產品厚度 1.8）
  const row = new Array(18).fill('');
  row[0] = id; row[1] = new Date('2026-12-05T01:00:00Z'); row[2] = 'H2'; row[3] = '測試甲'; row[4] = '巡檢';
  row[5] = 'M1'; row[6] = 'ABC-1'; row[7] = 150; row[8] = 148; row[9] = 1.8; row[10] = 1.6; row[11] = 2.1;
  row[12] = new Date('2026-12-03T01:00:00Z'); row[13] = '塞孔'; row[14] = 'OK'; row[15] = '異'; row[16] = '措';
  row[17] = '2026-12-05 09:00:00';
  Object.assign(row, over);
  return row;
};
const legacyEnv = (n = 2) => {
  const env = makeEnv({ recordHeaders: OLD_HEADERS });
  for (let i = 0; i < n; i++) env.records.rows.push(dataRow(uid('a23e4567', '4' + String(100 + i))));
  return env;
};
const runMigrate = (env, enforce = true) => {
  env.log.guard.enforce = enforce;
  try { return env.ctx.migrateRecords32(); } finally { env.log.guard.enforce = false; }
};

test('3.2 submit：標題不是新版 → 回錯誤、不寫入（舊版 18 欄）', () => {
  const env = legacyEnv(1);
  const before = JSON.stringify(env.records.rows);
  const r = post(env, goodInput());
  assert.deepEqual(r, { ok: false, error: '試算表欄位版本不符，請通知管理者' });
  assert.equal(JSON.stringify(env.records.rows), before);
  assert.equal(env.records.writes, 0);
});
test('3.2 submit：標題缺欄、順序不同、只有一欄都拒寫；新版照常寫入', () => {
  for (const h of [['紀錄ID'], NEW_HEADERS.slice(0, 20), [...NEW_HEADERS.slice(0, 19), NEW_HEADERS[20], NEW_HEADERS[19]], [...NEW_HEADERS.slice(0, 8), '插入', ...NEW_HEADERS.slice(8, 20)]]) {
    const env = makeEnv({ recordHeaders: h });
    const r = post(env, goodInput());
    assert.equal(r.ok, false);
    assert.equal(r.error, '試算表欄位版本不符，請通知管理者');
    assert.equal(env.records.rows.length, 1);
  }
  const ok = makeEnv();
  assert.equal(post(ok, goodInput()).ok, true);
});
test('3.2 submit：舊格式 payload 寫入新版試算表（下模溫度1／厚度最小值，其餘留空）', () => {
  const env = makeEnv();
  const body = goodInput({ tempLower: '147', thickness: '1.7' });
  for (const k of ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) delete body[k];
  assert.equal(post(env, body).ok, true);
  assert.deepEqual(env.records.rows[1].slice(7, 13), [150, 147, '', '', 1.7, '']);
});
test('3.2 submit：新欄位錯誤（min>max、缺下模溫度）→ 拒絕，errors 帶欄位名', () => {
  const env = makeEnv();
  const r = post(env, goodInput({ thicknessMin: '3', thicknessMax: '2', tempLower3: '' }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => e.field).sort(), ['tempLower3', 'thicknessMax']);
  assert.equal(env.records.rows.length, 1);
});

test('3.2 migrateRecords32：舊版 → 新版標題；資料隨插入位移、新欄空白、不改寫資料列', () => {
  const env = legacyEnv(2);
  const old = env.records.rows.map((r) => r.slice());
  const writes = env.records.writes;
  const res = runMigrate(env);
  assert.equal(res.migrated, true);
  assert.deepEqual(env.records.rows[0], V37_OLD_HEADERS);
  assert.equal(env.records.writes, writes + 1); // 只寫第 1 列標題
  assert.deepEqual(env.records.insertedColumns, [[9, 2], [12, 1]]);
  for (let i = 1; i < old.length; i++) {
    const o = old[i];
    const n = env.records.rows[i];
    assert.equal(n.length, 21);
    assert.deepEqual(n, [...o.slice(0, 9), '', '', o[9], '', ...o.slice(10)]);
    assert.equal(n[8], 148); // 舊下模溫度 → 下模溫度1
    assert.equal(n[11], 1.8); // 舊產品厚度 → 厚度最小值
    assert.equal(n[12], ''); // 厚度最大值不捏造
  }
  assert.equal(env.records.rows[1][1] instanceof Date, true);
});
test('3.2 migrateRecords32：重跑不再插欄、不改任何東西', () => {
  const env = legacyEnv(1);
  runMigrate(env);
  const snap = JSON.stringify(env.records.rows);
  const writes = env.records.writes;
  const calls = env.records.insertedColumns.length;
  const res2 = runMigrate(env);
  assert.equal(res2.migrated, false);
  assert.match(res2.message, /已是新版/);
  assert.equal(JSON.stringify(env.records.rows), snap);
  assert.equal(env.records.writes, writes);
  assert.equal(env.records.insertedColumns.length, calls);
  assert.equal(env.records.getMaxColumns(), 29);
});
test('3.2 migrateRecords32：已是新版的試算表（全新建立）不動', () => {
  const env = makeEnv();
  post(env, goodInput());
  const snap = JSON.stringify(env.records.rows);
  runMigrate(env);
  assert.equal(JSON.stringify(env.records.rows), snap);
  assert.equal(env.records.insertedColumns, undefined);
});
test('3.2 migrateRecords32：未知標題 → 丟錯、不插欄、不改任何東西', () => {
  for (const h of [['紀錄ID', '怪'], NEW_HEADERS.slice(0, 20), [...OLD_HEADERS.slice(0, 17), '別的'], [...OLD_HEADERS.slice(0, 8), '插入', ...OLD_HEADERS.slice(8)], ['x']]) {
    const env = makeEnv({ recordHeaders: h });
    const snap = JSON.stringify(env.records.rows);
    assert.throws(() => runMigrate(env));
    assert.equal(JSON.stringify(env.records.rows), snap);
    assert.equal(env.records.insertedColumns, undefined);
    assert.equal(env.records.writes, 0);
    assert.equal(env.records.formatCalls, 0);
    assert.equal(env.log.lockReleased, env.log.lockAcquired); // 出錯也釋放鎖
  }
});
test('3.2 migrateRecords32：在鎖內執行並釋放鎖；之後 submit 可寫入新版', () => {
  const env = legacyEnv(1);
  runMigrate(env, true); // enforce：未持有鎖就寫入會丟錯
  assert.deepEqual(env.log.guard.violations, []);
  assert.equal(env.log.lockAcquired, 1);
  assert.equal(env.log.lockReleased, 1);
  env.ctx.setupSheets(); // 3.7 期：搬移後還要執行 setupSheets 補防爆膜欄位
  assert.deepEqual(env.records.rows[0], NEW_HEADERS);
  assert.equal(post(env, goodInput({ recordId: uid('923e4567') })).ok, true);
  assert.equal(env.records.rows.length, 3);
});
test('3.2 migrateRecords32：搬移後文字欄為純文字格式，舊的文字欄格式跟著位移', () => {
  const env = legacyEnv(1);
  OLD_HEADERS.forEach((h, i) => { if (['紀錄ID', '機台', '檢查人員', '檢驗類別', '模號', '品名', '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間'].includes(h)) env.records.numberFormats[i + 1] = '@'; });
  runMigrate(env);
  assert.deepEqual(Object.keys(env.records.numberFormats).map(Number).sort((a, b) => a - b), TEXT_COLS);
  assert.ok(Object.values(env.records.numberFormats).every((f) => f === '@'));
});
test('3.2 migrateRecords32：找不到「檢查紀錄」分頁 → 丟錯並釋放鎖', () => {
  const env = makeEnv();
  env.active.sheets.splice(env.active.sheets.indexOf(env.records), 1);
  assert.throws(() => runMigrate(env), /檢查紀錄/);
  assert.equal(env.log.lockReleased, 1);
});
test('3.2 setupSheets：舊版試算表（尚未搬移）丟錯、不動格式也不寫入', () => {
  const env = legacyEnv(1);
  assert.throws(() => env.ctx.setupSheets());
  assert.deepEqual(env.records.numberFormats, {});
  assert.equal(env.records.writes, 0);
});
test('3.2 init：舊版與新版試算表的 recent／recentProducts 都能運作（新版判定欄讀對）', () => {
  const env = makeEnv();
  const row = new Array(21).fill('');
  row[0] = uid('c23e4567'); row[1] = new Date(Date.now() - 2 * 60000);
  row[2] = 'H2'; row[3] = '測試甲'; row[4] = '首模'; row[5] = 'M7'; row[6] = 'ABC-1';
  row[14] = 2.1; row[17] = 'NG';
  env.records.rows.push(row);
  const r = get(env, { action: 'init', m: 'H2' });
  assert.equal(r.recent[0].judgment, 'NG');
  assert.equal(r.recentProducts[0].product, 'ABC-1');
});

test('3.2 第 22 欄以後有內容（管理者自加備註欄）：submit 照常寫入、migrate 照常判斷', () => {
  const env = makeEnv({ recordHeaders: [...NEW_HEADERS, '備註', '另一欄'] });
  assert.equal(post(env, goodInput()).ok, true);
  assert.equal(env.records.rows.length, 2);
  const snap = JSON.stringify(env.records.rows);
  const res = runMigrate(env);
  assert.equal(res.migrated, false); // 判為已是新版，不動
  assert.equal(JSON.stringify(env.records.rows), snap);
  assert.equal(env.records.insertedColumns, undefined);
  // 舊版 + 第 19 欄以後的備註：仍判為舊版並搬移，備註隨插入位移
  const old = makeEnv({ recordHeaders: [...OLD_HEADERS, '我的備註'] });
  assert.equal(runMigrate(old).migrated, true);
  assert.deepEqual(old.records.rows[0].slice(0, 21), V37_OLD_HEADERS);
  assert.equal(old.records.rows[0][21], '我的備註');
  // 備註欄放在新版標題的第 22 欄與舊版判斷互不混淆：缺欄、順序不同仍拒寫
  const bad = makeEnv({ recordHeaders: [...NEW_HEADERS.slice(0, 20), '', '備註'] });
  assert.equal(post(bad, goodInput()).error, '試算表欄位版本不符，請通知管理者');
  assert.throws(() => runMigrate(bad));
});

// 3.3 期 A7：佇列補送時，已停用但仍在「人員」分頁的人可寫入
test('3.3 A7：啟用人員（不帶旗標）照常通過', () => {
  const env = makeEnv();
  assert.equal(post(env, goodInput()).ok, true);
  assert.equal(env.records.rows.length, 2);
});
test('3.3 A7：停用人員＋fromQueue:true 通過並寫入', () => {
  const env = makeEnv();
  const r = post(env, goodInput({ inspector: '測試乙', fromQueue: true }));
  assert.equal(r.ok, true);
  assert.equal(env.records.rows.length, 2);
  assert.ok(env.records.rows[1].includes('測試乙'));
});
test('3.3 A7：停用人員不帶旗標或 fromQueue:false 被拒（field: inspector），不寫入', () => {
  const env = makeEnv();
  for (const extra of [{}, { fromQueue: false }]) {
    const r = post(env, goodInput({ inspector: '測試乙', ...extra }));
    assert.equal(r.ok, false);
    assert.equal(r.errors[0].field, 'inspector');
  }
  assert.equal(env.records.rows.length, 1);
});
test('3.3 A7：不存在的人＋fromQueue:true 仍被拒', () => {
  const env = makeEnv();
  const r = post(env, goodInput({ inspector: '路人', fromQueue: true }));
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].field, 'inspector');
  assert.equal(env.records.rows.length, 1);
});
test('3.3 A7：fromQueue 只認布林 true（字串 "true"、1、"1"、物件都不放寬）', () => {
  const env = makeEnv();
  for (const v of ['true', 1, '1', {}, [true], 'TRUE']) {
    const r = post(env, goodInput({ inspector: '測試乙', fromQueue: v }));
    assert.equal(r.ok, false, JSON.stringify(v));
    assert.equal(r.errors[0].field, 'inspector');
  }
  assert.equal(env.records.rows.length, 1);
});
test('3.3 A7：init 回傳的 inspectors 仍只有啟用的人員', () => {
  const env = makeEnv();
  const r = get(env, { action: 'init', m: 'H2' });
  assert.ok(!r.inspectors.includes('測試乙'));
});
test('3.3 A7：fromQueue 放行時其他驗證照舊（品名錯仍被拒）', () => {
  const env = makeEnv();
  const r = post(env, goodInput({ inspector: '測試乙', fromQueue: true, product: '不存在' }));
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].field, 'product');
});
test('3.3 addSpec：registrant 仍須在啟用名單，fromQueue 不影響', () => {
  const env = makeEnv();
  const r = post(env, { action: 'addSpec', requestId: uid('323e4567'), product: 'NEW-1', lower: 1, upper: 2, registrant: '測試乙', fromQueue: true });
  assert.equal(r.ok, false);
});

test('3.3 Code.gs 閘：fromQueue 不是布林 true 時不讀取全部人員；true 才讀', () => {
  const env = makeEnv();
  let reads = 0;
  const orig = env.ctx.readAllInspectors_;
  assert.equal(typeof orig, 'function');
  env.ctx.readAllInspectors_ = (...a) => { reads++; return orig(...a); };
  for (const v of [undefined, false, 'true', 1, {}]) post(env, goodInput({ recordId: uid('423e4567'), fromQueue: v }));
  assert.equal(reads, 0);
  post(env, goodInput({ recordId: uid('523e4567'), fromQueue: true }));
  assert.equal(reads, 1);
});
